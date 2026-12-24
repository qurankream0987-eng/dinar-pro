"""DINAR_GEMINI_LIVE_ENABLED=true: Gemini Live hears the caller and speaks, so ordinary talk is immediate.

It holds nothing of Jassim's. Whatever concerns the market, a price, an account or an action goes to the
caller's open chat, as in the usual path, in the caller's own words: the model only decides *that* a
sentence goes there and never writes it, so it cannot ask for, or confirm, something nobody said.
When Gemini cannot be reached the usual path (Deepgram, Jassim's chat, ElevenLabs) takes the call over.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import uuid
from collections.abc import Mapping
from typing import Any

from livekit.agents import Agent, APIConnectOptions, function_tool

MODELS = ("gemini-3.8-live",)
DEFAULT_VOICE = "Charon"
# The usual path takes over when Gemini has not begun its greeting by then.
FIRST_SOUND_SECONDS = 6.0
# Every reply is billed for all the talk kept so far; past the first number it is cut to the second.
KEPT_TOKENS, KEPT_AFTER_CUT = 5_000, 2_500
WORDS_PATIENCE = 1.5

INSTRUCTIONS = """أنت جاسم، مساعد سوق عربي، في مكالمة صوتية. تكلم مثل إنسان على الهاتف: لهجة أردنية خفيفة، وإن تكلم المتصل بلهجة أو لغة أخرى فجاره.
رد بجملة إلى ثلاث جمل قصيرة ودافئة على ما قيل للتو. بلا قوائم وبلا روابط. لا تكرر الترحيب.
الكلام العام والأسئلة العامة: أجب بنفسك.
استدع to_chat فورًا، قبل أن تجيب، لكل ما يخص: البحث عن منتج أو خدمة، سعر، توفر، بائع، متجر، إعلان، سلة، طلب، دفع، توصيل، حجز، حساب المتصل أو اشتراكه، أو أي طلب لفعل شيء أو تأكيده أو إلغائه، أو معلومة حديثة لا تعرفها يقينًا. إن ترددت فاستدعها. قل قبلها كلمتين فقط مثل «لحظة أشوف لك».
كلمات المتصل تصل إلى المحادثة كما قالها، فلا تطلب منه أن يعيدها. ما يرجع منها هو الجواب: قله بالمعنى نفسه، والأرقام والأسماء والأسئلة كما هي، ولا تزد عليه.
لا تذكر من عندك سعرًا أو توفرًا أو بائعًا أو حالة طلب، ولا تقل إن شيئًا تم إلا إذا رجع ذلك من to_chat. لا تعرض من عندك فعل شيء بسؤال جوابه نعم أو لا؛ اسأل «شو بدك أدور لك عليه؟».
لا تطلب رقم بطاقة أو كلمة سر أو رمز تحقق. إن قالها المتصل فقل له ألا يشاركها ولا تعدها."""

TOOL = "يرسل آخر ما قاله المتصل، بكلماته، إلى محادثة جاسم التي تبحث في السوق وتعرض البطاقات وتنفذ، ويرجع جوابها. لا يأخذ أي مدخلات."
UNHEARD = "لم يصل كلام واضح. اطلب من المتصل أن يعيد طلبه."
ALREADY = "أُرسل هذا الكلام من قبل. لا تقل شيئًا جديدًا عنه."
NEWER = "طلب المتصل شيئًا أحدث. لا تقل شيئًا عن هذا."
SAY_WHAT = "لم يُرسل: الكلمة وحدها لا تكفي. اسأل المتصل ماذا يريد بالتحديد."

# A bare yes or no answers the chat only when the chat spoke last.
_BARE = re.compile(r"^(?:(?:نعم|اي|ايوه|ايوا|اه|لا|لأ|اوك|اوكي|تمام|موافق|ماشي|اكيد|اكد|طيب|خلص|yes|yeah|no|ok|okay|sure)\s*)+$")


def bare(text: str) -> bool:
    plain = re.sub(r"[\u064b-\u0652\u0640]", "", text).translate(str.maketrans("أإآ", "ااا"))
    return bool(_BARE.match(re.sub(r"[^\w\s]", " ", plain).lower().strip()))


def enabled(env: Mapping[str, str] = os.environ) -> bool:
    return env.get("DINAR_GEMINI_LIVE_ENABLED", "").strip().lower() == "true" and problem(env) is None


def problem(env: Mapping[str, str] = os.environ) -> str | None:
    """Why Gemini Live is not used although it was asked for; never a value."""
    if env.get("DINAR_GEMINI_LIVE_ENABLED", "").strip().lower() != "true":
        return None
    if env.get("DINAR_GEMINI_LIVE_PROVIDER", "google").strip().lower() not in ("", "google"):
        return "DINAR_GEMINI_LIVE_PROVIDER may only be google"
    if (env.get("DINAR_GEMINI_LIVE_MODEL", "").strip() or MODELS[0]) not in MODELS:
        return f"DINAR_GEMINI_LIVE_MODEL may only be {' or '.join(MODELS)}"
    return None if env.get("GOOGLE_API_KEY", "").strip() else "GOOGLE_API_KEY is not set"


def make_model() -> Any:
    from google.genai import types
    from livekit.plugins import google

    return google.realtime.RealtimeModel(
        model=os.environ.get("DINAR_GEMINI_LIVE_MODEL", "").strip() or MODELS[0],
        voice=os.environ.get("DINAR_GEMINI_LIVE_VOICE", "").strip() or DEFAULT_VOICE,
        # Named, so that a Vertex setting elsewhere never sends the call to another product.
        vertexai=False,
        context_window_compression=types.ContextWindowCompressionConfig(
            trigger_tokens=KEPT_TOKENS, sliding_window=types.SlidingWindow(target_tokens=KEPT_AFTER_CUT)
        ),
        conn_options=APIConnectOptions(max_retry=1, retry_interval=0.5, timeout=5.0),
    )


class GeminiCall(Agent):
    """Speaks for `voice`, which keeps the line to the chat: one request at a time, stop and hush included."""

    def __init__(self, voice: Any, model: Any) -> None:
        super().__init__(instructions=INSTRUCTIONS, llm=model, stt=None, tts=None, turn_handling={"turn_detection": "realtime_llm"})
        self._voice = voice
        self._said = ""
        self._over = True
        self._sent = False
        self._chat_spoke_last = False
        self.spoke = asyncio.Event()
        self.requests = 0

    def heard(self, text: str, final: bool) -> None:
        """What the caller is saying, growing until it is final."""
        if self._over and text != self._said:
            self._chat_spoke_last, self._sent = self._sent, False
        self._said, self._over = text, final

    @function_tool(name="to_chat", description=TOOL)
    async def to_chat(self) -> str:
        waited = 0.0
        # The words can arrive a moment after the model has understood them.
        while (not self._said.strip() or self._sent) and waited < WORDS_PATIENCE:
            await asyncio.sleep(0.1)
            waited += 0.1
        words = self._said.strip()
        if self._sent:
            return ALREADY
        if not words:
            return UNHEARD
        if bare(words) and not self._chat_spoke_last:
            return SAY_WHAT
        self._sent = True
        self.requests += 1
        turn = self._voice._turn = str(uuid.uuid4())
        answer = await self._voice._ask(turn, words)
        if self._voice._turn != turn:
            return NEWER
        return json.dumps({"answer": answer}, ensure_ascii=False)


def exactly(text: str) -> str:
    return f"قل هذه الجملة كما هي ولا تزد عليها ولا تستدع أي أداة: «{text}»"
