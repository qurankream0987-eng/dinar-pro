"""Jassim Live voice service: hears the caller, speaks Jassim's answers, and lets the caller interrupt.

It holds no Jassim account access and writes no answers of its own. What the caller says goes back to
the caller's open chat (LiveKit RPC «jassim.turn»), which sends it as an ordinary message and returns
the text to read aloud. Conversation text and audio are never logged or recorded here.
With DINAR_GEMINI_LIVE_ENABLED=true ordinary talk is answered by Gemini Live instead (gemini_live.py).
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
import sys
import time
import uuid
from collections.abc import AsyncIterable
from typing import Any
from urllib.parse import urlparse

from livekit import rtc
from livekit.agents import Agent, AgentServer, AgentSession, JobContext, StopResponse, cli, inference, llm, room_io
from livekit.agents.types import FlushSentinel
from livekit.plugins import deepgram, elevenlabs, silero

import gemini_live

if gemini_live.enabled():
    # Loaded only when used, and here because LiveKit registers plugins on the main thread.
    from livekit.plugins import google  # noqa: F401

logger = logging.getLogger("jassim-voice")


_make_record = logging.Logger.makeRecord

REFUSALS = {
    "permission": r"permission",
    "key": r"api.?key|authenticat|unauthori[sz]ed",
    "credit": r"quota|credit|payment|limit",
    "plan": r"subscription|upgrade|free user|tier|\bplan\b",
    "voice": r"voice",
    "model": r"model",
    "unusual_activity": r"unusual",
}


def refusal(error: str) -> str:
    """What a provider's error is about, in our own words, so a log never holds what was said."""
    return ",".join(name for name, words in REFUSALS.items() if re.search(words, error, re.I)) or "other"


def _without_speech(self: logging.Logger, *args: Any, **kwargs: Any) -> logging.LogRecord:
    """LiveKit puts what people say in `lk.pii.*` log fields, even in warnings: they are removed.

    Done where every logger builds its records. A filter on a parent logger never sees a child's
    records, and a record factory runs before the extra fields are added.
    """
    record = _make_record(self, *args, **kwargs)
    # A provider's refusal sits in those fields too: its subject is kept, never its text.
    if self.name.startswith("livekit.plugins.") and (error := record.__dict__.get("lk.pii.error")):
        record.__dict__["refused_for"] = refusal(str(error))
    for name in [name for name in record.__dict__ if name.startswith("lk.pii")]:
        del record.__dict__[name]
    return record


logging.Logger.makeRecord = _without_speech  # type: ignore[method-assign]

REQUIRED = ("LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "DEEPGRAM_API_KEY", "ELEVEN_API_KEY")
# «Bilal A», the owner's choice. The app names the voice of each call; this copy must match its default
# (artifacts/api-server/src/lib/voice-speech.ts; a test compares them).
DEFAULT_VOICE = "jN2L0WufWIAXnexEWTfh"
AGENT_NAME = "jassim-live"
TURN_METHOD = "jassim.turn"
STOP_METHOD = "jassim.stop"
HUSH_METHOD = "jassim.hush"
FIRST_METHOD = "jassim.first"
EVENT_TOPIC = "jassim.event"
GREETING = "أهلًا، أنا جاسم. كيف بقدر أساعدك؟"
# Said in turn, so that a long talk does not repeat itself.
WAITING = ("لحظة، بشوف لك.", "ثواني معك.", "طيب، خليني أشوف.")
STILL_WORKING = "لسا عم بشوف، خليك معي."
FAILED = "ما قدرت أكمل طلبك الآن. جرّب مرة ثانية أو اكتبه في المحادثة."
ENDING = "خلص وقت المكالمة. بتقدر تكمل معي بالكتابة."
AGAIN = "انقطع الصوت لحظة. أنا معك، عيد علي آخر شي قلته."
STILL_THERE = "لسا معي؟"
GOODBYE = "بسكر المكالمة الآن. اتصل فيني متى ما بدك."
# A forgotten call costs minutes. The caller may be reading the cards, so it is not hurried.
QUIET_SECONDS = 60.0
QUIET_AFTER_ASKING = 30.0
WAIT_BEFORE_FILLER = 1.2
WAIT_BEFORE_SECOND_FILLER = 7.0
LATE_CHECK = 0.5
TURN_TIMEOUT = 75.0
MAX_ANSWER_CHARS = 700
MAX_CALL_SECONDS = 30 * 60
# Speech is bought by the character: about half of a call can be Jassim speaking.
CHARS_PER_SECOND_OF_CALL = 8


def call_settings(metadata: str | None) -> dict[str, Any]:
    """The app's own settings for this call, bounded again here."""
    try:
        raw = json.loads(metadata or "{}")
    except ValueError:
        raw = {}
    if not isinstance(raw, dict):
        raw = {}
    language = raw.get("language")
    terms = raw.get("keyterms")
    voice = raw.get("voiceId")
    seconds = raw.get("maxSeconds")

    voices = raw.get("voices")
    voices = {
        key: value
        for key, value in (voices.items() if isinstance(voices, dict) else ())
        if re.fullmatch(r"[A-Z0-9_]{2,20}", key) and isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9]{10,40}", value)
    }

    def wait(name: str, least: int, most: int, usual: float) -> float:
        value = raw.get(name)
        return float(value) if type(value) is int and least <= value <= most else usual

    return {
        "language": language if isinstance(language, str) and re.fullmatch(r"ar(-[A-Z]{2})?", language) else "ar",
        "voice": voice if isinstance(voice, str) and re.fullmatch(r"[A-Za-z0-9]{10,40}", voice) else DEFAULT_VOICE,
        # The voices this call may use by name, the main one first. Empty: one voice for the whole call.
        "voices": dict(list(voices.items())[:8]),
        "consented": raw.get("voiceConsent") is True,
        "keyterms": [t for t in terms if isinstance(t, str) and 0 < len(t) <= 40][:70] if isinstance(terms, list) else [],
        "max_seconds": min(seconds, MAX_CALL_SECONDS) if type(seconds) is int and seconds > 0 else 300,
        "quiet_seconds": wait("quietSeconds", 10, 120, QUIET_SECONDS),
        "goodbye_seconds": wait("goodbyeSeconds", 5, 60, QUIET_AFTER_ASKING),
    }


class Budget:
    """Characters this call may still speak."""

    def __init__(self, characters: int) -> None:
        self.left = characters

    def take(self, text: str) -> str:
        """`text` when it fits; otherwise nothing, so no sentence is cut short."""
        if len(text) > self.left:
            return ""
        self.left -= len(text)
        return text


class Voices:
    """The voice of the next words. The app names it; only voices given at the call's start are used.

    Every sentence opens its own stream, so a change is heard from the next sentence, in the same call.
    """

    def __init__(self, tts: Any, known: dict[str, str], speaking: str) -> None:
        self._tts, self._known, self._speaking = tts, dict(known), speaking
        self.changes = 0

    def _use(self, voice: str) -> None:
        self._tts.update_options(voice_id=voice)
        self._speaking = voice

    def choose(self, name: Any) -> None:
        voice = self._known.get(name) if isinstance(name, str) else None
        if voice and voice != self._speaking:
            self._use(voice)
            self.changes += 1

    def fall_back(self) -> bool:
        """The provider refused this voice: the main one speaks for the rest of the call."""
        main = next(iter(self._known.values()), None)
        if main is None or self._speaking == main:
            return False
        self._known = {name: voice for name, voice in self._known.items() if voice != self._speaking}
        self._use(main)
        return True


class NoModel(llm.LLM):
    """AgentSession wants a model to know that replies exist; Jassim's chat writes them instead."""

    def chat(self, **_: Any) -> llm.LLMStream:
        raise RuntimeError("the voice service never calls a model")


class Timings:
    """How long each step took, in milliseconds. Numbers only: no words are kept."""

    def __init__(self) -> None:
        self.steps: dict[str, list[int]] = {}

    def add(self, step: str, seconds: float | None) -> None:
        if seconds is not None and 0 <= seconds < 600:
            self.steps.setdefault(step, []).append(round(seconds * 1000))

    def summary(self) -> dict[str, dict[str, int]]:
        out = {}
        for step, values in self.steps.items():
            ordered = sorted(values)
            at = lambda share: ordered[min(len(ordered) - 1, math.ceil(share * len(ordered)) - 1)]  # noqa: E731
            out[step] = {"n": len(ordered), "p50": at(0.5), "p95": at(0.95)}
        return out


def _words(text: str) -> list[str]:
    return re.sub(r"[^\w\s]|[\u064b-\u0652\u0640]", " ", text).lower().split()


def only_noise(text: str) -> bool:
    """«آه»، «ممم»: listening sounds, not a request."""
    words = _words(text)
    return bool(words) and all(re.fullmatch(r"[اآأ]+ه+[اآ]*|[اآأ]?م{2,}|ه+م+|u+h+|u+m+|m*h+m+", word) for word in words)


def only_stop(text: str) -> bool:
    """A request to be quiet. «إلغاء» is not one: it can answer a confirmation in the chat."""
    words = [word for word in _words(text) if word not in ("جاسم", "يا", "لو", "سمحت")]
    return bool(words) and len(words) <= 2 and all(word in ("وقف", "اوقف", "توقف", "اسكت", "بس", "خلص", "stop") for word in words)


class JassimVoice(Agent):
    def __init__(self, room: rtc.Room, caller: str, budget: Budget, timings: Timings | None = None, voices: Voices | None = None) -> None:
        super().__init__(instructions="")
        self._room = room
        self._caller = caller
        self._budget = budget
        self._timings = timings or Timings()
        self.voices = voices or Voices(None, {}, "")
        self._turn = ""
        self._late: asyncio.Task[None] | None = None
        self._first: asyncio.Future[str] | None = None
        self._waits = 0
        # The caller began speaking while Jassim was speaking or working.
        self.talking_over = False
        # Said when this path takes a call over.
        self.opening = ""

    async def on_enter(self) -> None:
        if self.opening:
            self.session.say(self.opening)

    async def _rpc(self, method: str, payload: dict[str, Any], timeout: float) -> str:
        return await self._room.local_participant.perform_rpc(
            destination_identity=self._caller,
            method=method,
            payload=json.dumps(payload, ensure_ascii=False),
            response_timeout=timeout,
        )

    async def _ask(self, turn: str, text: str) -> str:
        started = time.monotonic()
        try:
            answer = json.loads(await self._rpc(TURN_METHOD, {"id": turn, "text": text[:2000]}, TURN_TIMEOUT))
            speech = answer.get("speech") if isinstance(answer, dict) else None
            # A newer sentence chooses its own voice.
            if turn == self._turn and isinstance(answer, dict):
                self.voices.choose(answer.get("voice"))
            self._timings.add("jassim_answer", time.monotonic() - started)
            return speech.strip()[:MAX_ANSWER_CHARS] if isinstance(speech, str) and speech.strip() else ""
        except (rtc.RpcError, ValueError) as error:
            logger.warning("turn failed: %s", type(error).__name__)
            return FAILED

    async def stt_node(self, audio: Any, model_settings: Any) -> AsyncIterable[Any]:
        async for event in Agent.default.stt_node(self, audio, model_settings):
            heard = getattr(event, "alternatives", None)
            # Dropped, the sound counts as a false interruption and Jassim carries on speaking.
            # In a silence «آه» can be a yes, so there it is kept.
            if heard and self.talking_over and only_noise(heard[0].text):
                continue
            yield event

    async def on_user_turn_completed(self, turn_ctx: llm.ChatContext, new_message: llm.ChatMessage) -> None:
        if self.talking_over and only_stop(new_message.text_content or ""):
            await self.stop_work()
            raise StopResponse()

    async def stop_work(self) -> None:
        """An explicit stop: silence, and the chat is told to leave a request it is still working on."""
        turn, self._turn = self._turn, ""
        if turn:
            try:
                await self._rpc(STOP_METHOD, {"id": turn}, 5.0)
            except rtc.RpcError:
                pass

    async def llm_node(self, chat_ctx: llm.ChatContext, tools: Any, model_settings: Any) -> AsyncIterable[str | FlushSentinel]:
        said = next((item for item in reversed(chat_ctx.items) if item.type == "message" and item.role == "user"), None)
        text = (said.text_content or "").strip() if said else ""
        if not text:
            return
        turn = self._turn = str(uuid.uuid4())
        first = self._first = asyncio.get_running_loop().create_future()
        asking = asyncio.create_task(self._ask(turn, text))
        given = False
        try:
            for patience, words in ((WAIT_BEFORE_FILLER, WAITING[self._waits % len(WAITING)]), (WAIT_BEFORE_SECOND_FILLER, STILL_WORKING)):
                done, _ = await asyncio.wait({asking, first}, timeout=patience, return_when=asyncio.FIRST_COMPLETED)
                if done:
                    break
                self._waits += 1
                if filler := self._budget.take(words):
                    yield filler
                    # Without it the words are held until the answer comes, when they are of no use.
                    yield FlushSentinel()
            await asyncio.wait({asking, first}, return_when=asyncio.FIRST_COMPLETED)
            if first.done():
                yield first.result()
                yield FlushSentinel()
            answer = await asyncio.shield(asking)
            given = True
            if answer := self._budget.take(answer):
                yield answer
        finally:
            if self._first is first:
                self._first = None
            # A sound while Jassim was still working silences the voice, never the work itself.
            if not given:
                self._late = asyncio.create_task(self._speak_late(turn, asking))

    def begin(self, turn: str, text: str, voice: Any = None) -> bool:
        """The answer's first sentence, while the rest is being written. False: say it with the rest."""
        if turn != self._turn or self._first is None or self._first.done() or not text or not self._budget.take(text):
            return False
        self.voices.choose(voice)
        self._first.set_result(text)
        return True

    async def _speak_late(self, turn: str, asking: asyncio.Task[str]) -> None:
        answer = await asking
        # A new sentence takes this answer's place; it stays readable in the chat.
        for _ in range(100):
            await asyncio.sleep(LATE_CHECK)
            if self._turn != turn:
                return
            if self.session.user_state != "speaking" and self.session.agent_state == "listening":
                if answer := self._budget.take(answer):
                    self.session.say(answer)
                return


def make_stt(settings: dict[str, Any]) -> Any:
    return deepgram.STT(
        model="nova-3",
        language=settings["language"],
        keyterm=settings["keyterms"],
        smart_format=True,
        mip_opt_out=True,
    )


def zero_retention() -> bool:
    """ElevenLabs granted this account Zero Retention (Enterprise only; it refuses the request otherwise)."""
    return os.environ.get("DINAR_ELEVEN_ZERO_RETENTION", "").strip().lower() == "true"


def configuration_problem() -> str | None:
    """Why the service must not start, by variable name only. Unset and empty are told apart."""
    unset = [name for name in REQUIRED if name not in os.environ]
    empty = [name for name in REQUIRED if name in os.environ and not os.environ[name].strip()]
    said = [f"{label}: {', '.join(names)}" for label, names in (("not set", unset), ("set but empty", empty)) if names]
    return "; ".join(said) or None


def make_tts(voice: str = DEFAULT_VOICE) -> Any:
    return elevenlabs.TTS(
        enable_logging=not zero_retention(),
        voice_id=voice,
        model=os.environ.get("DINAR_ELEVEN_MODEL") or "eleven_flash_v2_5",
        language="ar",
        api_key=os.environ["ELEVEN_API_KEY"],
    )


def smart_interruption() -> bool:
    host = urlparse(os.environ.get("LIVEKIT_URL", "")).hostname or ""
    return host.endswith(".livekit.cloud") and os.environ.get("DINAR_LIVE_SMART_INTERRUPTION", "").strip().lower() != "false"


def make_session(stt: Any, tts: Any, vad: Any, quiet_seconds: float = QUIET_SECONDS) -> AgentSession:
    return AgentSession(
        stt=stt,
        tts=tts,
        vad=vad,
        llm=NoModel(),
        user_away_timeout=quiet_seconds,
        turn_handling={
            # The model that tells a finished sentence from a pause runs in this process, free, Arabic included.
            "turn_detection": inference.TurnDetector(version="v1-mini"),
            # People pause to think in the middle of a sentence: an unfinished one is given three seconds.
            "endpointing": {"min_delay": 0.35, "max_delay": 3.0},
            # On LiveKit Cloud a model tells «ممم» from a real interruption. The free plan stops at its
            # allowance without charge and the voice detector takes over; a paid plan bills past it.
            "interruption": {
                "mode": "adaptive" if smart_interruption() else "vad",
                "min_duration": 0.4,
                "resume_false_interruption": True,
                "false_interruption_timeout": 1.5,
            },
            # A guess at an unfinished sentence would be sent to the chat as a real message.
            "preemptive_generation": {"enabled": False},
        },
    )


class Speaker:
    """Who speaks in this call: Gemini Live while it works, otherwise the usual path, for good."""

    def __init__(self, session: AgentSession, voice: JassimVoice, budget: Budget, live: gemini_live.GeminiCall | None) -> None:
        self._session, self._voice, self._budget, self.live = session, voice, budget, live
        self.greeted = False
        self.fell_back = False
        self._started = False
        self._failed_early = ""
        self._work: set[asyncio.Task[None]] = set()

    def say(self, text: str, **options: Any) -> Any:
        # One voice for the whole call: Gemini says the service's own sentences too.
        if self.live:
            return self._session.generate_reply(instructions=gemini_live.exactly(text), **options)
        return self._session.say(text, **options)

    def greet(self) -> None:
        self._started = True
        if self._failed_early:
            self.fall_back(self._failed_early)
            return
        if not self.live:
            self._session.say(self._budget.take(GREETING), allow_interruptions=True)
            return

        async def first_sound() -> None:
            try:
                self.say(GREETING)
                await asyncio.wait_for(self.live.spoke.wait(), gemini_live.FIRST_SOUND_SECONDS)
                self.greeted = True
            except Exception:  # noqa: BLE001 - whatever went wrong, the caller must hear someone
                self.fall_back("no first sound")

        task = asyncio.create_task(first_sound())
        self._work.add(task)
        task.add_done_callback(self._work.discard)

    def fall_back(self, why: str) -> None:
        if not self.live:
            return
        if not self._started:  # LiveKit changes the speaker only in a call that has begun.
            self._failed_early = why
            return
        logger.warning("gemini live gave way to the usual path: %s", why)
        self.greeted = self.greeted or self.live.spoke.is_set()
        self.live, self.fell_back = None, True
        self._voice.opening = self._budget.take(AGAIN if self.greeted else GREETING)
        # A sentence Gemini still owes would hold the change back.
        self._session.interrupt(force=True)
        self._session.update_agent(self._voice)


async def run_call(ctx: JobContext, *, stt: Any = None, tts: Any = None, vad: Any = None, live_model: Any = None) -> None:
    settings = call_settings(ctx.job.metadata)
    if not settings["consented"]:
        # The app starts calls only for callers who agreed to voice processing.
        ctx.shutdown(reason="no voice consent")
        return
    await ctx.connect()
    try:
        caller = await asyncio.wait_for(ctx.wait_for_participant(), 45)
    except asyncio.TimeoutError:
        ctx.shutdown(reason="nobody joined")
        return
    budget = Budget(settings["max_seconds"] * CHARS_PER_SECOND_OF_CALL)
    tts = tts or make_tts(settings["voice"])
    session = make_session(stt or make_stt(settings), tts, vad or silero.VAD.load(), settings["quiet_seconds"])
    timings = Timings()
    voice = JassimVoice(ctx.room, caller.identity, budget, timings, Voices(tts, settings["voices"], settings["voice"]))
    live = None
    if live_model or gemini_live.enabled():
        try:
            live = gemini_live.GeminiCall(voice, live_model or gemini_live.make_model())
        except Exception as error:  # noqa: BLE001 - the call goes on without it
            logger.warning("gemini live not used: %s", type(error).__name__)
    speaker = Speaker(session, voice, budget, live)
    watch(session, voice, ctx.room, timings, speaker)
    session.on("close", lambda _event: ctx.shutdown(reason="call ended"))
    answered_at = time.monotonic()
    await session.start(
        agent=live or voice,
        room=ctx.room,
        # Jassim's words are already in the chat; what is heard goes out on our own channel.
        room_options=room_io.RoomOptions(text_output=False),
        record=False,
    )
    speaker.greet()

    async def hang_up() -> None:
        # The app counted this many seconds and no more.
        await asyncio.sleep(max(5, settings["max_seconds"] - 8))
        try:
            await asyncio.wait_for(speaker.say(ENDING, allow_interruptions=False).wait_for_playout(), 8)
        except Exception:  # noqa: BLE001 - the call ends on time whatever happens to the goodbye
            pass
        await ctx.delete_room()

    timer = asyncio.create_task(hang_up())

    async def nobody_there() -> None:
        speaker.say(STILL_THERE)
        await asyncio.sleep(settings["goodbye_seconds"])
        try:
            await asyncio.wait_for(speaker.say(GOODBYE, allow_interruptions=False).wait_for_playout(), 8)
        except Exception:  # noqa: BLE001 - the call ends whatever happens to the goodbye
            pass
        await ctx.delete_room()

    waiting: asyncio.Task[None] | None = None

    @session.on("user_state_changed")
    def quiet(event: Any) -> None:
        nonlocal waiting
        if waiting:
            waiting.cancel()
            waiting = None
        if event.new_state == "away":
            waiting = asyncio.create_task(nobody_there())

    async def finish() -> None:
        timer.cancel()
        if waiting:
            waiting.cancel()
        logger.info("call summary %s", json.dumps({**call_summary(session, timings, time.monotonic() - answered_at), "voice_changes": voice.voices.changes, **({"gemini": {"to_chat": live.requests, "fell_back": speaker.fell_back}} if live else {})}))

    ctx.add_shutdown_callback(finish)


def watch(session: AgentSession, voice: JassimVoice, room: rtc.Room, timings: Timings, speaker: Speaker | None = None) -> None:
    """Real events only: what the caller's screen shows, and the timings."""
    sending: set[asyncio.Task[None]] = set()
    spoke_over_at: float | None = None

    def tell(event: dict[str, Any]) -> None:
        async def send() -> None:
            try:
                await room.local_participant.publish_data(json.dumps(event, ensure_ascii=False), topic=EVENT_TOPIC)
            except Exception:  # noqa: BLE001 - the screen's hint is never worth the call
                pass

        task = asyncio.create_task(send())
        sending.add(task)
        task.add_done_callback(sending.discard)

    @session.on("user_state_changed")
    def user(event: Any) -> None:
        nonlocal spoke_over_at
        if event.new_state == "speaking":
            voice.talking_over = session.agent_state in ("speaking", "thinking")
            spoke_over_at = event.created_at if session.agent_state == "speaking" else None
        else:
            spoke_over_at = None

    silent = False

    @session.on("error")
    def failed(event: Any) -> None:
        # 1008 is a refusal: trying again cannot help, so the caller is told at once.
        nonlocal silent
        error = event.error
        if speaker and getattr(error, "type", "") == "realtime_model_error":
            if not error.recoverable:
                # Said to be recoverable, it does not end the call: the usual path carries on.
                error.recoverable = True
                speaker.fall_back(refusal(str(error.error)))
            return
        if silent or getattr(error, "type", "") != "tts_error":
            return
        if not error.recoverable or getattr(error.error, "status_code", None) == 1008:
            if voice.voices.fall_back():
                logger.warning("voice refused: the main voice speaks instead")
                # LiveKit tries a recoverable one again by itself, now with the main voice.
                if not error.recoverable:
                    tell({"type": "voice_failed"})
                return
            silent = True
            tell({"type": "voice_failed"})

    @session.on("agent_state_changed")
    def agent(event: Any) -> None:
        nonlocal spoke_over_at
        if speaker and speaker.live and event.new_state == "speaking":
            speaker.live.spoke.set()
        if event.old_state == "speaking" and spoke_over_at is not None:
            timings.add("voice_stopped", event.created_at - spoke_over_at)
            spoke_over_at = None
            tell({"type": "interrupted"})

    @session.on("user_input_transcribed")
    def heard(event: Any) -> None:
        if speaker and speaker.live:
            speaker.live.heard(event.transcript, event.is_final)
        tell({"type": "heard", "text": event.transcript[:400], "final": event.is_final})

    @session.on("agent_false_interruption")
    def resumed(event: Any) -> None:
        if event.resumed:
            tell({"type": "resumed"})

    @session.on("conversation_item_added")
    def item(event: Any) -> None:
        if getattr(event.item, "type", None) != "message":
            return
        metrics = event.item.metrics or {}
        for step, field in (
            ("words_ready", "transcription_delay"),
            ("sentence_ended", "end_of_turn_delay"),
            ("first_sound", "tts_node_ttfb"),
            ("caller_waited", "e2e_latency"),
        ):
            timings.add(step, metrics.get(field))

    @room.local_participant.register_rpc_method(FIRST_METHOD)
    async def first(data: rtc.RpcInvocationData) -> str:
        said = json.loads(data.payload)
        spoken = data.caller_identity == voice._caller and voice.begin(str(said["id"]), str(said["text"])[:200].strip(), said.get("voice"))
        return json.dumps({"spoken": spoken})

    @room.local_participant.register_rpc_method(HUSH_METHOD)
    async def hush(data: rtc.RpcInvocationData) -> str:
        if data.caller_identity == voice._caller:
            await session.interrupt()
            await voice.stop_work()
        return "{}"


def call_summary(session: Any, timings: Timings, seconds: float) -> dict[str, Any]:
    """What the call cost, in units the providers bill, and how fast it was."""
    used: dict[str, float] = {"call_seconds": round(seconds)}
    for usage in session.usage.model_usage:
        if usage.type == "llm_usage":
            # Gemini Live bills tokens, speech and text at different prices.
            for field in ("input_audio_tokens", "input_text_tokens", "input_cached_tokens", "output_audio_tokens", "output_text_tokens"):
                if value := getattr(usage, field, 0):
                    used[field] = used.get(field, 0) + value
        if usage.type not in ("stt_usage", "tts_usage"):
            continue
        for field in ("audio_duration", "characters_count"):
            if value := getattr(usage, field, 0):
                name = f"{'heard' if usage.type == 'stt_usage' else 'spoken'}_{'seconds' if field == 'audio_duration' else 'characters'}"
                used[name] = round(used.get(name, 0) + value, 1)
    return {"used": used, "ms": timings.summary()}


# No spare processes: the default is one per CPU, which costs memory all day. A call starts about two seconds later.
server = AgentServer(num_idle_processes=0)


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    await run_call(ctx)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("start", "dev"):
        problem = configuration_problem()
        if problem:
            sys.exit(f"cannot start: {problem}")
        if problem := gemini_live.problem():
            logger.warning("gemini live is off: %s", problem)
    cli.run_app(server)
