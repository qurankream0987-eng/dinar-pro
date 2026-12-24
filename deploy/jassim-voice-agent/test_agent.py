"""python -m unittest test_agent: no network, no provider."""

import asyncio
import json
import logging
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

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
    return [part async for part in voice.llm_node(heard(text), [], None) if isinstance(part, str)]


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
        self.assertEqual(slow, [agent.WAITING[0], "جاهز"])
        failed = await spoken(agent.JassimVoice(Chat(error=rtc.RpcError(1500, "x")), "c", agent.Budget(1000)), "سؤال")
        self.assertEqual(failed, [agent.FAILED])

    async def test_waiting_words_are_released_at_once_and_a_long_wait_is_told(self):
        with patch.object(agent, "WAIT_BEFORE_SECOND_FILLER", 0.05):
            voice = agent.JassimVoice(Chat("جاهز", 0.2), "c", agent.Budget(1000))
            parts = [part async for part in voice.llm_node(heard("سؤال"), [], None)]
        self.assertEqual([part if isinstance(part, str) else "|" for part in parts], [agent.WAITING[0], "|", agent.STILL_WORKING, "|", "جاهز"])

    async def test_the_first_sentence_is_spoken_before_the_rest_and_only_for_its_own_turn(self):
        voice = agent.JassimVoice(Chat("والباقي.", 0.04), "c", agent.Budget(1000))
        self.assertFalse(voice.begin("", "أهلًا."), "nothing was asked")
        answer = voice.llm_node(heard("سؤال"), [], None)
        opening = asyncio.ensure_future(anext(answer))
        await asyncio.sleep(0.01)
        self.assertFalse(voice.begin("other", "أهلًا."))
        self.assertTrue(voice.begin(voice._turn, "أهلًا."))
        self.assertFalse(voice.begin(voice._turn, "أهلًا."), "once")
        self.assertEqual(await opening, "أهلًا.")
        self.assertEqual([part async for part in answer if isinstance(part, str)], ["والباقي."])

    async def interrupted(self, chat):
        voice = Voice(chat, "c", agent.Budget(1000))
        answer = voice.llm_node(heard("سؤال"), [], None)
        self.assertEqual(await anext(answer), agent.WAITING[0])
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
        self.assertEqual(await spoken(voice, "سؤال ثان"), [agent.WAITING[1], "قديم"])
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

    def test_what_people_say_never_reaches_a_child_loggers_handlers(self):
        for name in ("livekit.agents.voice", "livekit.plugins.elevenlabs", "another"):
            log = logging.getLogger(name)
            with self.assertLogs(log, "WARNING") as logs:
                log.warning("skipping", extra={"lk.pii.user_input": "بدي ثلاجة", "room": "r"})
            self.assertNotIn("lk.pii.user_input", logs.records[0].__dict__)
            self.assertEqual(logs.records[0].room, "r")

    def test_a_refusal_is_logged_by_subject_only(self):
        with self.assertLogs("livekit.plugins.elevenlabs", "ERROR") as logs:
            logging.getLogger("livekit.plugins.elevenlabs").error("refused", extra={"lk.pii.error": "Free users cannot use library voices: بدي ثلاجة"})
        self.assertEqual(logs.records[0].refused_for, "plan,voice")
        self.assertNotIn("ثلاجة", str(logs.records[0].__dict__))
        self.assertEqual([agent.refusal(text) for text in ("invalid_api_key", "quota_exceeded", "بدي ثلاجة")], ["key", "credit", "other"])

    async def test_the_caller_is_told_once_when_the_voice_is_refused(self):
        handlers, room = {}, MagicMock()
        room.local_participant.publish_data = AsyncMock()
        session = MagicMock()
        session.on = lambda name: lambda handler: handlers.setdefault(name, handler)
        agent.watch(session, agent.JassimVoice(room, "c", agent.Budget(10)), room, agent.Timings())
        for kind, recoverable, code in (("stt_error", False, 1008), ("tts_error", True, 500), ("tts_error", True, 1008), ("tts_error", False, 1008)):
            handlers["error"](SimpleNamespace(error=SimpleNamespace(type=kind, recoverable=recoverable, error=SimpleNamespace(status_code=code))))
        await asyncio.sleep(0)
        self.assertEqual([json.loads(call.args[0]) for call in room.local_participant.publish_data.call_args_list], [{"type": "voice_failed"}])

    def test_the_voice_and_whether_elevenlabs_may_keep_it(self):
        voice = agent.call_settings('{"voiceId": "JBFqnCBsd6RMkjVDRZzb"}')["voice"]
        self.assertEqual(agent.call_settings('{"voiceId": "../../v1/user"}')["voice"], agent.DEFAULT_VOICE)
        for value, keeps in (("", True), ("false", True), ("true", False)):
            with patch.dict(os.environ, {**{name: "x" for name in agent.REQUIRED}, "DINAR_ELEVEN_ZERO_RETENTION": value}, clear=True):
                self.assertIsNone(agent.configuration_problem())
                with patch.object(agent.elevenlabs, "TTS") as tts:
                    agent.make_tts(voice)
            self.assertEqual((tts.call_args.kwargs["voice_id"], tts.call_args.kwargs["enable_logging"]), (voice, keeps))

    def voices(self):
        tts = MagicMock()
        return tts, agent.Voices(tts, {"JASSIM_MAIN": "main000000", "ZARKA": "zarka00000"}, "main000000")

    async def test_the_voice_changes_within_a_call_only_among_the_given_ones(self):
        tts, voices = self.voices()
        chat = Chat("جاهز")
        voice = agent.JassimVoice(chat, "c", agent.Budget(1000), None, voices)
        for name in ("JASSIM_MAIN", "OTHER", "zarka00000", None, 5, {}):
            voices.choose(name)
        tts.update_options.assert_not_called()
        answer = chat.perform_rpc

        async def named(**call):
            return json.dumps({**json.loads(await answer(**call)), "voice": "ZARKA"})

        chat.perform_rpc = named
        self.assertEqual(await spoken(voice, "احكي زرقاوي"), ["جاهز"])
        tts.update_options.assert_called_once_with(voice_id="zarka00000")
        self.assertEqual(await spoken(voice, "كمل"), ["جاهز"])
        self.assertEqual((tts.update_options.call_count, voices.changes), (1, 1), "the same voice is not set again")

    async def test_the_opening_sentence_is_said_in_the_chosen_voice(self):
        tts, voices = self.voices()
        voice = agent.JassimVoice(Chat("والباقي.", 0.04), "c", agent.Budget(1000), None, voices)
        answer = voice.llm_node(heard("سؤال"), [], None)
        opening = asyncio.ensure_future(anext(answer))
        await asyncio.sleep(0.01)
        self.assertFalse(voice.begin("other", "أهلًا.", "ZARKA"))
        tts.update_options.assert_not_called()
        self.assertTrue(voice.begin(voice._turn, "أهلًا.", "ZARKA"))
        tts.update_options.assert_called_once_with(voice_id="zarka00000")
        await opening
        await answer.aclose()

    async def test_a_refused_voice_gives_way_to_the_main_one_and_is_not_tried_again(self):
        handlers, room = {}, MagicMock()
        room.local_participant.publish_data = AsyncMock()
        session = MagicMock()
        session.on = lambda name: lambda handler: handlers.setdefault(name, handler)
        tts, voices = self.voices()
        voices.choose("ZARKA")
        agent.watch(session, agent.JassimVoice(room, "c", agent.Budget(10), None, voices), room, agent.Timings())
        refused = SimpleNamespace(error=SimpleNamespace(type="tts_error", recoverable=True, error=SimpleNamespace(status_code=1008)))
        handlers["error"](refused)
        await asyncio.sleep(0)
        self.assertEqual(tts.update_options.call_args.kwargs, {"voice_id": "main000000"})
        room.local_participant.publish_data.assert_not_called()
        voices.choose("ZARKA")
        self.assertEqual(tts.update_options.call_count, 2)
        handlers["error"](refused)
        await asyncio.sleep(0)
        room.local_participant.publish_data.assert_called_once()

    def test_the_voices_of_a_call_are_checked(self):
        given = {"JASSIM_MAIN": "0LJYSB76Qjg4ZYdLRV2l", "bad key": "0LJYSB76Qjg4ZYdLRV2l", "ZARKA": "../v1", "X": 5}
        self.assertEqual(agent.call_settings(json.dumps({"voices": given}))["voices"], {"JASSIM_MAIN": "0LJYSB76Qjg4ZYdLRV2l"})
        self.assertEqual(agent.call_settings('{"voices": ["a"]}')["voices"], {})

    async def test_no_consent_no_call(self):
        for metadata in ("{}", '{"voiceConsent": "true"}'):
            ctx = MagicMock()
            ctx.job.metadata = metadata
            ctx.connect = AsyncMock()
            await agent.run_call(ctx)
            ctx.connect.assert_not_called()
            ctx.shutdown.assert_called_once()

    def test_the_start_message_tells_unset_from_empty_and_shows_no_value(self):
        given = {"LIVEKIT_URL": "wss://secret.example", "LIVEKIT_API_KEY": "secret", "LIVEKIT_API_SECRET": "secret", "ELEVEN_API_KEY": "  "}
        with patch.dict(os.environ, given, clear=True):
            said = agent.configuration_problem()
        self.assertIn("not set: DEEPGRAM_API_KEY;", said)
        self.assertIn("set but empty: ELEVEN_API_KEY", said)
        self.assertNotIn("secret", said)

    def test_what_people_say_never_reaches_the_log(self):
        with self.assertLogs("livekit.agents", "WARNING") as logs:
            logging.getLogger("livekit.agents").warning("skipping", extra={"lk.pii.user_input": "بدي ثلاجة", "room": "r"})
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
        self.assertEqual(good, {"language": "ar-JO", "keyterms": ["هسا"], "max_seconds": 300, "voice": agent.DEFAULT_VOICE, "consented": False, "voices": {}, "quiet_seconds": 60.0, "goodbye_seconds": 30.0})
        for bad in (None, "", "no", "[]", json.dumps({"language": "en&x=1", "keyterms": "x", "maxSeconds": -1})):
            self.assertEqual(agent.call_settings(bad), {"language": "ar", "keyterms": [], "max_seconds": 300, "voice": agent.DEFAULT_VOICE, "consented": False, "voices": {}, "quiet_seconds": 60.0, "goodbye_seconds": 30.0})
        short = agent.call_settings(json.dumps({"quietSeconds": 20, "goodbyeSeconds": 10}))
        self.assertEqual((short["quiet_seconds"], short["goodbye_seconds"]), (20.0, 10.0))
        for bad in ({"quietSeconds": 1, "goodbyeSeconds": 0}, {"quietSeconds": "20", "goodbyeSeconds": True}):
            kept = agent.call_settings(json.dumps(bad))
            self.assertEqual((kept["quiet_seconds"], kept["goodbye_seconds"]), (60.0, 30.0))
        self.assertEqual(agent.call_settings('{"maxSeconds": 999999}')["max_seconds"], agent.MAX_CALL_SECONDS)


if __name__ == "__main__":
    unittest.main()
