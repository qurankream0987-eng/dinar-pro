"""Jassim Live voice service: hears the caller, speaks Jassim's answers, and lets the caller interrupt.

It holds no Jassim account access and writes no answers of its own. What the caller says goes back to
the caller's open chat (LiveKit RPC «jassim.turn»), which sends it as an ordinary message and returns
the text to read aloud. Conversation text and audio are never logged or recorded here.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sys
import uuid
from collections.abc import AsyncIterable
from typing import Any

from livekit import rtc
from livekit.agents import Agent, AgentServer, AgentSession, JobContext, cli, llm
from livekit.plugins import deepgram, elevenlabs, silero

logger = logging.getLogger("jassim-voice")

REQUIRED = ("LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "DEEPGRAM_API_KEY", "ELEVEN_API_KEY", "DINAR_ELEVEN_VOICE_ID")
AGENT_NAME = "jassim-live"
TURN_METHOD = "jassim.turn"
STOP_METHOD = "jassim.stop"
GREETING = "أهلًا، أنا جاسم. كيف بقدر أساعدك؟"
WAITING = "لحظة، بشوف لك."
FAILED = "ما قدرت أكمل طلبك الآن. جرّب مرة ثانية أو اكتبه في المحادثة."
ENDING = "خلص وقت المكالمة. بتقدر تكمل معي بالكتابة."
WAIT_BEFORE_FILLER = 2.5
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
    seconds = raw.get("maxSeconds")
    return {
        "language": language if isinstance(language, str) and re.fullmatch(r"ar(-[A-Z]{2})?", language) else "ar",
        "keyterms": [t for t in terms if isinstance(t, str) and 0 < len(t) <= 40][:70] if isinstance(terms, list) else [],
        "max_seconds": min(seconds, MAX_CALL_SECONDS) if type(seconds) is int and seconds > 0 else 300,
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


class NoModel(llm.LLM):
    """AgentSession wants a model to know that replies exist; Jassim's chat writes them instead."""

    def chat(self, **_: Any) -> llm.LLMStream:
        raise RuntimeError("the voice service never calls a model")


class JassimVoice(Agent):
    def __init__(self, room: rtc.Room, caller: str, budget: Budget) -> None:
        super().__init__(instructions="")
        self._room = room
        self._caller = caller
        self._budget = budget

    async def _rpc(self, method: str, payload: dict[str, Any], timeout: float) -> str:
        return await self._room.local_participant.perform_rpc(
            destination_identity=self._caller,
            method=method,
            payload=json.dumps(payload, ensure_ascii=False),
            response_timeout=timeout,
        )

    async def _ask(self, turn: str, text: str) -> str:
        try:
            answer = json.loads(await self._rpc(TURN_METHOD, {"id": turn, "text": text[:2000]}, TURN_TIMEOUT))
            speech = answer.get("speech") if isinstance(answer, dict) else None
            return speech.strip()[:MAX_ANSWER_CHARS] if isinstance(speech, str) and speech.strip() else ""
        except (rtc.RpcError, ValueError) as error:
            logger.warning("turn failed: %s", type(error).__name__)
            return FAILED

    async def llm_node(self, chat_ctx: llm.ChatContext, tools: Any, model_settings: Any) -> AsyncIterable[str]:
        said = next((item for item in reversed(chat_ctx.items) if item.type == "message" and item.role == "user"), None)
        text = (said.text_content or "").strip() if said else ""
        if not text:
            return
        turn = str(uuid.uuid4())
        asking = asyncio.create_task(self._ask(turn, text))
        try:
            done, _ = await asyncio.wait({asking}, timeout=WAIT_BEFORE_FILLER)
            if not done and (filler := self._budget.take(WAITING)):
                yield filler + " "
            if answer := self._budget.take(await asking):
                yield answer
        finally:
            # The caller spoke again before the answer came: their chat is told to stop working on it.
            if not asking.done():
                asking.cancel()
                self._stopping = asyncio.create_task(self._stop(turn))

    async def _stop(self, turn: str) -> None:
        try:
            await self._rpc(STOP_METHOD, {"id": turn}, 5.0)
        except rtc.RpcError:
            pass


def make_stt(settings: dict[str, Any]) -> Any:
    return deepgram.STT(
        model="nova-3",
        language=settings["language"],
        keyterm=settings["keyterms"],
        smart_format=True,
        mip_opt_out=True,
    )


def make_tts() -> Any:
    return elevenlabs.TTS(
        voice_id=os.environ["DINAR_ELEVEN_VOICE_ID"],
        model=os.environ.get("DINAR_ELEVEN_MODEL") or "eleven_flash_v2_5",
        language="ar",
        api_key=os.environ["ELEVEN_API_KEY"],
    )


def make_session(stt: Any, tts: Any, vad: Any) -> AgentSession:
    return AgentSession(
        stt=stt,
        tts=tts,
        vad=vad,
        llm=NoModel(),
        turn_handling={
            # Local voice detection only: LiveKit's hosted detectors are billed and are not needed.
            "turn_detection": "vad",
            "endpointing": {"min_delay": 0.6, "max_delay": 3.0},
            "interruption": {"mode": "vad", "min_duration": 0.5},
            # A guess at an unfinished sentence would be sent to the chat as a real message.
            "preemptive_generation": {"enabled": False},
        },
    )


async def run_call(ctx: JobContext, *, stt: Any = None, tts: Any = None, vad: Any = None) -> None:
    settings = call_settings(ctx.job.metadata)
    await ctx.connect()
    try:
        caller = await asyncio.wait_for(ctx.wait_for_participant(), 45)
    except asyncio.TimeoutError:
        ctx.shutdown(reason="nobody joined")
        return
    budget = Budget(settings["max_seconds"] * CHARS_PER_SECOND_OF_CALL)
    session = make_session(stt or make_stt(settings), tts or make_tts(), vad or silero.VAD.load())
    session.on("close", lambda _event: ctx.shutdown(reason="call ended"))
    await session.start(agent=JassimVoice(ctx.room, caller.identity, budget), room=ctx.room, record=False)
    session.say(budget.take(GREETING), allow_interruptions=True)

    async def hang_up() -> None:
        # The app counted this many seconds and no more.
        await asyncio.sleep(max(5, settings["max_seconds"] - 8))
        try:
            await asyncio.wait_for(session.say(ENDING, allow_interruptions=False).wait_for_playout(), 8)
        except Exception:  # noqa: BLE001 - the call ends on time whatever happens to the goodbye
            pass
        await ctx.delete_room()

    timer = asyncio.create_task(hang_up())
    ctx.add_shutdown_callback(lambda: _cancel(timer))


async def _cancel(task: asyncio.Task[None]) -> None:
    task.cancel()


# No spare processes: the default is one per CPU, which costs memory all day. A call starts about two seconds later.
server = AgentServer(num_idle_processes=0)


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    await run_call(ctx)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("start", "dev"):
        missing = [name for name in REQUIRED if not os.environ.get(name, "").strip()]
        if missing:
            sys.exit(f"missing variables: {', '.join(missing)}")
    cli.run_app(server)
