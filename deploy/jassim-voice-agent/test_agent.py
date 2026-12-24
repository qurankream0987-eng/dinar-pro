"""python -m unittest test_agent: no network, no provider."""

import asyncio
import json
import logging
import os
import unittest
from unittest.mock import patch

from livekit import rtc
from livekit.agents import StopResponse, llm

import agent


class Chat:
    """The caller's open chat, as the voice service sees it."""

    def __init__(self, answer="تمام", delay=0.0, error=None):
        self.answer, self.delay, self.error = answer, delay, error
        self.calls = []
        self.local_participant = self

    async def perform_rpc(self, *, destination_identity, method, payload, response_timeout):
        self.calls.append((destination_identity, method, json.loads(payload)))
        if method == agent.TURN_METHOD:
            await asyncio.sleep(self.delay)
            if self.error:
                raise self.error
            return json.dumps({"speech": self.answer})
        return "{}"


class Session:
    user_state, agent_state = "listening", "listening"

    def __init__(self):
        self.said = []

    def say(self, text):
        self.said.append(text)


class Voice(agent.JassimVoice):
    def __init__(self, *args):
        super().__init__(*args)
        self.quiet = Session()

    session = property(lambda self: self.quiet)


def heard(text):
    context = llm.ChatContext.empty()
    context.add_message(role="user", content=text)
    return context


async def spoken(voice, text):
    return [part async for part in voice.llm_node(heard(text), [], None)]


class VoiceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        agent.WAIT_BEFORE_FILLER = 0.05
        agent.LATE_CHECK = 0.05

    async def test_what_is_heard_goes_to_the_callers_chat_and_its_answer_is_spoken(self):
        chat = Chat("وجدت 3 عروض.")
        self.assertEqual(await spoken(agent.JassimVoice(chat, "caller-1", agent.Budget(1000)), " بدي غسالة "), ["وجدت 3 عروض."])
        (who, method, payload), = chat.calls
        self.assertEqual((who, method, payload["text"]), ("caller-1", "jassim.turn", "بدي غسالة"))

    async def test_a_slow_answer_is_announced_and_a_failed_one_is_never_a_success(self):
        slow = await spoken(agent.JassimVoice(Chat("جاهز", 0.1), "c", agent.Budget(1000)), "سؤال")
        self.assertEqual(slow, [agent.WAITING + " ", "جاهز"])
        failed = await spoken(agent.JassimVoice(Chat(error=rtc.RpcError(1500, "x")), "c", agent.Budget(1000)), "سؤال")
        self.assertEqual(failed, [agent.FAILED])

    async def interrupted(self, chat):
        voice = Voice(chat, "c", agent.Budget(1000))
        answer = voice.llm_node(heard("سؤال"), [], None)
        self.assertEqual(await anext(answer), agent.WAITING + " ")
        await answer.aclose()
        return voice

    async def test_a_sound_during_work_silences_the_voice_but_not_the_work(self):
        chat = Chat("جاهز", 0.15)
        voice = await self.interrupted(chat)
        await voice._late
        self.assertEqual([call[1] for call in chat.calls], ["jassim.turn"], "nothing was cancelled")
        self.assertEqual(voice.session.said, ["جاهز"], "the answer is spoken once the caller is quiet")

    async def test_a_new_sentence_replaces_the_late_answer(self):
        voice = await self.interrupted(Chat("قديم", 0.15))
        self.assertEqual(await spoken(voice, "سؤال ثان"), [agent.WAITING + " ", "قديم"])
        await voice._late
        self.assertEqual(voice.session.said, [])

    async def test_only_an_explicit_stop_leaves_the_work(self):
        chat = Chat("جاهز", 0.15)
        voice = await self.interrupted(chat)
        voice.talking_over = True
        with self.assertRaises(StopResponse):
            await voice.on_user_turn_completed(None, heard("خلص وقف").items[0])
        await voice._late
        self.assertEqual([call[1] for call in chat.calls], ["jassim.turn", "jassim.stop"])
        self.assertEqual(chat.calls[0][2]["id"], chat.calls[1][2]["id"])
        self.assertEqual(voice.session.said, [])

    def test_noises_and_stop_words(self):
        for text in ("آه", "اه اه", "ممم", "امم...", "Mhm", "هممم"):
            self.assertTrue(agent.only_noise(text), text)
        for text in ("", "آه بدي ثلاجة", "لا", "نعم", "أهلا", "ماما", "أم"):
            self.assertFalse(agent.only_noise(text), text)
        for text in ("وقف", "بس يا جاسم", "اسكت", "خلص"):
            self.assertTrue(agent.only_stop(text), text)
        for text in ("إلغاء", "بس بدي أرخص", "نعم", "وقف الطلب"):
            self.assertFalse(agent.only_stop(text), text)

    def test_what_people_say_never_reaches_child_logger_handlers(self):
        child = logging.getLogger("livekit.agents.pipeline.test")
        with self.assertLogs(child, "WARNING") as logs:
            child.warning("skipping", extra={"lk.pii.user_input": "بدي ثلاجة", "room": "r"})
        self.assertNotIn("lk.pii.user_input", logs.records[0].__dict__)
        self.assertEqual(logs.records[0].room, "r")

    def test_timings_hold_numbers_only(self):
        timings = agent.Timings()
        for value in range(1, 101):
            timings.add("caller_waited", value / 100)
        timings.add("caller_waited", None)
        self.assertEqual(timings.summary(), {"caller_waited": {"n": 100, "p50": 500, "p95": 950}})

    async def test_speech_is_bounded(self):
        self.assertEqual(await spoken(agent.JassimVoice(Chat("ن" * 50), "c", agent.Budget(40)), "سؤال"), [])
        long = await spoken(agent.JassimVoice(Chat("ن" * 5000), "c", agent.Budget(9000)), "سؤال")
        self.assertEqual(len(long[0]), agent.MAX_ANSWER_CHARS)

    def test_settings_are_bounded_again(self):
        good = agent.call_settings(json.dumps({"language": "ar-JO", "keyterms": ["هسا", 5, "x" * 41], "maxSeconds": 300}))
        self.assertEqual(good, {"language": "ar-JO", "keyterms": ["هسا"], "max_seconds": 300})
        for bad in (None, "", "no", "[]", json.dumps({"language": "en&x=1", "keyterms": "x", "maxSeconds": -1})):
            self.assertEqual(agent.call_settings(bad), {"language": "ar", "keyterms": [], "max_seconds": 300})
        self.assertEqual(agent.call_settings('{"maxSeconds": 999999}')["max_seconds"], agent.MAX_CALL_SECONDS)


    def test_elevenlabs_tts_refuses_without_explicit_zero_retention_confirmation(self):
        with patch.dict(os.environ, {
            "DINAR_ELEVEN_VOICE_ID": "selected-voice-id",
            "DINAR_ELEVEN_MODEL": "eleven_flash_v2_5",
            "ELEVEN_API_KEY": "test-key",
        }, clear=True):
            with self.assertRaises(RuntimeError):
                agent.make_tts()

    def test_elevenlabs_tts_uses_zero_retention_and_streaming(self):
        with patch.dict(os.environ, {
            "DINAR_ELEVEN_VOICE_ID": "selected-voice-id",
            "DINAR_ELEVEN_MODEL": "eleven_flash_v2_5",
            "ELEVEN_API_KEY": "test-key",
            "DINAR_ELEVEN_ZERO_RETENTION": "true",
        }, clear=True):
            with patch.object(agent.elevenlabs, "TTS") as tts:
                agent.make_tts()
        options = tts.call_args.kwargs
        self.assertFalse(options["enable_logging"])
        self.assertTrue(options["auto_mode"])
        self.assertEqual(options["model"], "eleven_flash_v2_5")


if __name__ == "__main__":
    unittest.main()
