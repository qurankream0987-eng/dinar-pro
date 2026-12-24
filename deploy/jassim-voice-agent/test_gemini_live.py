"""Gemini Live against a local stand-in that speaks its protocol. Nothing leaves this machine."""

import asyncio
import base64
import contextlib
import json
import time
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import websockets
from livekit.agents import APIConnectOptions, tts
from livekit.agents.voice import io
from livekit.plugins import google

import agent
import gemini_live

QUICK = APIConnectOptions(max_retry=0, retry_interval=0.1, timeout=2.0)
SOUND = {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": base64.b64encode(b"\0\0" * 2400).decode()}}]}}}


class Gemini:
    """Says a sound when asked to speak; `hear()` plays a caller whose words need the chat."""

    def __init__(self, silent=False):
        self.silent, self.setup, self.told, self.results = silent, None, [], asyncio.Queue()
        self.socket = None

    async def serve(self, socket):
        self.socket = socket
        with contextlib.suppress(websockets.ConnectionClosed):
            async for raw in socket:
                message = json.loads(raw)
                if "setup" in message:
                    self.setup = message["setup"]
                    await self.send({"setupComplete": {}})
                elif content := message.get("clientContent") or message.get("client_content"):
                    self.told.append(json.dumps(content, ensure_ascii=False))
                    if (content.get("turnComplete") or content.get("turn_complete")) and not self.silent:
                        await self.speak()
                elif result := message.get("toolResponse") or message.get("tool_response"):
                    await self.results.put(json.dumps(result, ensure_ascii=False))
                    await self.speak()

    async def send(self, message):
        await self.socket.send(json.dumps(message))

    async def speak(self):
        await self.send(SOUND)
        await self.send({"serverContent": {"generationComplete": True}})
        await self.send({"serverContent": {"turnComplete": True}})

    async def hear(self, words, call="1"):
        await self.send({"serverContent": {"inputTranscription": {"text": words}}})
        await self.send({"toolCall": {"functionCalls": [{"id": call, "name": "to_chat", "args": {}}]}})
        return await asyncio.wait_for(self.results.get(), 6)


class Ear(io.AudioOutput):
    """Plays at once whatever it is given."""

    def __init__(self):
        super().__init__(label="ear", capabilities=io.AudioOutputCapabilities(pause=False), sample_rate=24000)
        self.held = 0.0

    async def capture_frame(self, frame):
        await super().capture_frame(frame)
        if not self.held:
            self.on_playback_started(created_at=time.time())
        self.held += frame.duration

    def flush(self):
        super().flush()
        self.clear_buffer()

    def clear_buffer(self):
        if self.held:
            held, self.held = self.held, 0.0
            self.on_playback_finished(playback_position=held, interrupted=False)


class Usual(tts.TTS):
    """The usual path's voice: it only notes what it was asked to say."""

    def __init__(self):
        super().__init__(capabilities=tts.TTSCapabilities(streaming=False), sample_rate=24000, num_channels=1)
        self.said = []

    def synthesize(self, text, *, conn_options=None):
        self.said.append(text)
        raise RuntimeError("no sound in tests")


class GeminiLiveTest(unittest.IsolatedAsyncioTestCase):
    async def call(self, gemini, answer="لقيت لك خيارين", reachable=True):
        server = await websockets.serve(gemini.serve, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        if not reachable:
            server.close()
            await server.wait_closed()
        # Google's client always speaks TLS; the stand-in does not.
        plain = patch("google.genai.live.ws_connect", lambda _uri, additional_headers=None, **_: websockets.connect(f"ws://127.0.0.1:{port}", proxy=None))
        plain.start()
        self.addCleanup(plain.stop)
        model = google.realtime.RealtimeModel(model=gemini_live.MODELS[0], api_key="test", vertexai=False, conn_options=QUICK)
        self.asked = []

        async def rpc(*, method, payload, **_):
            self.asked.append((method, json.loads(payload).get("text")))
            return json.dumps({"speech": answer})

        room = MagicMock()
        room.local_participant.perform_rpc = rpc
        room.local_participant.publish_data = AsyncMock()
        self.usual = Usual()
        budget = agent.Budget(5000)
        voice = agent.JassimVoice(room, "caller", budget)
        live = gemini_live.GeminiCall(voice, model)
        session = agent.make_session(None, self.usual, None)
        speaker = agent.Speaker(session, voice, budget, live)
        agent.watch(session, voice, room, agent.Timings(), speaker)
        session.output.audio = Ear()
        await session.start(agent=live)
        if reachable:
            await self.until(lambda: gemini.setup)

        async def close():
            await session.aclose()
            server.close()

        self.addAsyncCleanup(close)
        return session, voice, live, speaker

    async def until(self, ready, seconds=8):
        for _ in range(seconds * 20):
            if ready():
                return
            await asyncio.sleep(0.05)
        self.fail("it did not happen in time")

    async def test_gemini_greets_and_the_callers_own_words_reach_the_chat_once(self):
        gemini = Gemini()
        _, _, live, speaker = await self.call(gemini)
        speaker.greet()
        await self.until(lambda: speaker.greeted)
        self.assertIn(agent.GREETING, gemini.told[-1])
        result = await gemini.hear("بدي آيفون مستعمل")
        self.assertIn("لقيت لك خيارين", result)
        self.assertEqual(self.asked, [(agent.TURN_METHOD, "بدي آيفون مستعمل")])
        self.assertEqual((live.requests, self.usual.said, speaker.fell_back), (1, [], False))

    async def test_a_bare_yes_confirms_only_what_the_chat_asked(self):
        gemini = Gemini()
        await self.call(gemini, answer="أضيفه للسلة؟")
        self.assertIn("لم يُرسل", await gemini.hear("نعم", "1"))
        self.assertEqual(self.asked, [])
        await gemini.hear("ضيف السماعة للسلة", "2")
        await asyncio.sleep(0.3)
        await gemini.hear("نعم", "3")
        self.assertEqual([text for _, text in self.asked], ["ضيف السماعة للسلة", "نعم"])

    async def test_the_model_cannot_put_words_in_the_callers_mouth(self):
        gemini = Gemini()
        await self.call(gemini)
        tools = json.dumps(gemini.setup, ensure_ascii=False)
        self.assertIn("to_chat", tools)
        self.assertNotIn('"request"', tools)
        self.assertIn("gemini-3.8-live", tools)
        # Called twice for one sentence, it is sent once; called when nobody spoke, not at all.
        await gemini.send({"toolCall": {"functionCalls": [{"id": "0", "name": "to_chat", "args": {}}]}})
        self.assertIn("لم يصل", await asyncio.wait_for(gemini.results.get(), 6))
        await gemini.hear("كم سعر الشاحن", "1")
        await gemini.send({"toolCall": {"functionCalls": [{"id": "2", "name": "to_chat", "args": {}}]}})
        self.assertIn("من قبل", await asyncio.wait_for(gemini.results.get(), 6))
        self.assertEqual(len(self.asked), 1)

    async def test_an_unreachable_gemini_gives_the_call_to_the_usual_path(self):
        session, voice, _, speaker = await self.call(Gemini(), reachable=False)
        speaker.greet()
        await self.until(lambda: self.usual.said)
        self.assertEqual(self.usual.said[0], agent.GREETING)
        self.assertTrue(speaker.fell_back)
        self.assertIs(session.current_agent, voice)

    async def test_a_silent_gemini_gives_way_too(self):
        session, voice, _, speaker = await self.call(Gemini(silent=True))
        speaker.greet()
        await self.until(lambda: self.usual.said, 10)
        self.assertEqual(self.usual.said[0], agent.GREETING)
        self.assertIs(session.current_agent, voice)

    async def test_a_gemini_lost_in_mid_call_gives_way_and_the_call_goes_on(self):
        gemini = Gemini()
        session, voice, _, speaker = await self.call(gemini)
        speaker.greet()
        await self.until(lambda: speaker.greeted)
        await gemini.socket.close(1011, "gone")
        await self.until(lambda: self.usual.said)
        self.assertEqual(self.usual.said[0], agent.AGAIN)
        self.assertIs(session.current_agent, voice)

    def test_it_is_off_unless_everything_is_right(self):
        on = {"DINAR_GEMINI_LIVE_ENABLED": "true", "GOOGLE_API_KEY": "k"}
        self.assertTrue(gemini_live.enabled(on))
        self.assertTrue(gemini_live.enabled({**on, "DINAR_GEMINI_LIVE_MODEL": "gemini-3.8-live", "DINAR_GEMINI_LIVE_PROVIDER": "google"}))
        for change in ({"DINAR_GEMINI_LIVE_ENABLED": "false"}, {"GOOGLE_API_KEY": " "}, {"DINAR_GEMINI_LIVE_MODEL": "other"}, {"DINAR_GEMINI_LIVE_PROVIDER": "x"}):
            self.assertFalse(gemini_live.enabled({**on, **change}))
        self.assertFalse(gemini_live.enabled({}))
        self.assertNotIn("secret", gemini_live.problem({**on, "GOOGLE_API_KEY": "secret", "DINAR_GEMINI_LIVE_MODEL": "x"}))

    def test_bare_answers(self):
        for text in ("نعم", "أيوه", "اه تمام.", "لا", "OK"):
            self.assertTrue(gemini_live.bare(text), text)
        for text in ("نعم ضيف السماعة", "لا بدي الأسود", "كم السعر"):
            self.assertFalse(gemini_live.bare(text), text)

    def test_the_model_is_made_as_configured(self):
        with patch.dict("os.environ", {"GOOGLE_API_KEY": "k"}):
            self.assertEqual(gemini_live.make_model().model, "gemini-3.8-live")


if __name__ == "__main__":
    unittest.main()
