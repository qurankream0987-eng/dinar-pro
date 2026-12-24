"""python -m unittest test_agent: no network, no provider."""

import asyncio
import json
import unittest

from livekit import rtc
from livekit.agents import llm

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


def heard(text):
    context = llm.ChatContext.empty()
    context.add_message(role="user", content=text)
    return context


async def spoken(voice, text):
    return [part async for part in voice.llm_node(heard(text), [], None)]


class VoiceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        agent.WAIT_BEFORE_FILLER = 0.05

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

    async def test_an_interrupted_turn_is_stopped_in_the_chat(self):
        chat = Chat(delay=5)
        voice = agent.JassimVoice(chat, "c", agent.Budget(1000))
        answer = voice.llm_node(heard("سؤال"), [], None)
        self.assertEqual(await anext(answer), agent.WAITING + " ")
        await answer.aclose()
        await voice._stopping
        self.assertEqual([call[1] for call in chat.calls], ["jassim.turn", "jassim.stop"])
        self.assertEqual(chat.calls[0][2]["id"], chat.calls[1][2]["id"])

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


if __name__ == "__main__":
    unittest.main()
