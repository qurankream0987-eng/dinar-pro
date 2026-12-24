/**
 * Jassim Live, the caller's side. The voice service hears and speaks; each thing it hears comes here
 * and is sent as an ordinary message of this chat, so cards, confirmations and limits stay the same.
 */
import { api } from "@/account/Account";
import { speakableText } from "./voice-output";

export type LiveChat = {
  /** A reply is being written, or its result is being checked: nothing can be sent yet. */
  busy(): boolean;
  /** The newest finished answer of the open conversation. */
  reply(): { id: string; text: string } | undefined;
  /** The answer being written now, before the server has checked it. */
  draft?(): string | undefined;
  send(text: string): void;
  stop(): void;
  /** The open conversation, when there is one already. */
  conversationId(): string | undefined;
};
/** Every phase comes from something that happened; none is guessed. */
export type LivePhase = "PERMISSION" | "CONNECTING" | "LISTENING" | "HEARING" | "THINKING" | "SPEAKING" | "INTERRUPTED" | "RECONNECTING";

const SPOKEN_CHARS = 420;
/** How long a new sentence waits for the answer before it. */
const PATIENCE_MS = 8_000;
/** In a quick call it waits only this long; then both sentences are asked as one. */
const QUICK_PATIENCE_MS = 1_200;
/** Words that may already be changing something: they are never sent a second time. */
const ACTS = /^(?:نعم|اي|ايوه|ايوا|اه|اوك|اوكي|تمام|موافق|ماشي)(?=\s|[.!،؟]|$)|اكد|تاكيد|اضف|ضيف|زيد|شيل|احذف|حذف|الغ|اطلب|اشتر|احجز|ادفع|انشر|ارسل|ابعث|راسل|قدم|اقبل|اوافق|وافق|ارفض|غير|عدل|احفظ|فعل|وقف|شغل/u;
const mayAct = (text: string) => ACTS.test(text.normalize("NFKC").replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا").trim());
export const ON_SCREEN = "النتيجة قدامك على الشاشة.";
const NO_SERVICE = "خدمة المكالمات غير متاحة الآن. يمكنك المتابعة بالكتابة.";
const NOT_SENT = "ما قدرت أرسل طلبك. راجع المحادثة على الشاشة.";

const CURRENCY: Record<string, string> = { KWD: "دينار كويتي", JOD: "دينار أردني", BHD: "دينار بحريني", SAR: "ريال سعودي", QAR: "ريال قطري", OMR: "ريال عماني", AED: "درهم", USD: "دولار", EGP: "جنيه" };
const CODES = Object.keys(CURRENCY).join("|");
/** «1,250.000 KWD» is said «1250 دينار كويتي»: a price is heard as an amount, not as digits. */
export function spokenMoney(text: string): string {
  const amount = (raw: string) => raw.replace(/,/g, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return text
    .replace(new RegExp(`\\b(${CODES})\\s?(\\d[\\d,]*(?:\\.\\d+)?)`, "g"), (_, code, raw) => `${amount(raw)} ${CURRENCY[code]}`)
    .replace(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s?(${CODES})\\b`, "g"), (_, raw, code) => `${amount(raw)} ${CURRENCY[code]}`)
    .replace(/(\d[\d,]*(?:\.\d+)?)(?= (?:دينار|ريال|درهم))/gu, amount);
}

/** Two sentences at most. A question at the end is kept: without it the caller would not know Jassim is waiting. */
function briefly(clean: string, most: number): string {
  const sentences = clean.split(/(?<=[.!؟?])\s+/u);
  const last = sentences.at(-1)!;
  const question = sentences.length > 1 && /[؟?]$/u.test(last) && last.length <= most / 2 ? last : "";
  const room = most - question.length;
  const first = sentences[0]!;
  const second = sentences.length > (question ? 2 : 1) ? `${first} ${sentences[1]}` : first;
  const head = second.length <= room ? second : first.length <= room ? first : clean.slice(0, Math.max(clean.lastIndexOf(" ", room), 1));
  return `${head} ${question || "والباقي قدامك على الشاشة."}`;
}

/** What is read aloud: the answer's words, cut at a sentence, with the rest left to the screen. */
export function spokenAnswer(text: string, most = SPOKEN_CHARS): string {
  const clean = spokenMoney(speakableText(text)).replace(/\s+/gu, " ").trim();
  if (!clean) return ON_SCREEN;
  if (clean.length <= most) return clean;
  if (most < SPOKEN_CHARS) return briefly(clean, most);
  const head = clean.slice(0, SPOKEN_CHARS);
  const sentence = Math.max(...[".", "!", "؟", "?"].map((mark) => head.lastIndexOf(`${mark} `)));
  return `${sentence > 80 ? head.slice(0, sentence + 1) : head.slice(0, Math.max(head.lastIndexOf(" "), 1))} والباقي قدامك على الشاشة.`;
}

/** Words that state a price, a number, a find or a finished act: heard only after the server has checked them. */
const CHECKED_FIRST = /[0-9٠-٩a-z]|(?:^|\s)و?(?:تم|تمت|انتهى|خلصت)(?=\s|[.!؟?،]|$)|سعر|دينار|دنانير|ليرة|ريال|درهم|دولار|جنيه|قرش|مجان|خصم|عرض|عروض|ضمان|كفال|توصيل|شحن|طلب|سل[ةه]|سلتك|دفع|دفعت|فاتور|رصيد|حساب|اشتراك|باق[ةت]|حجز|موعد|اكد|تاكيد|اضف|ضفت|نشر|حذف|الغي|الغا|عدلت|حفظ|ارسل|بعت|اشتري|لقيت|وجدت|متوفر|موجود|متاح|ارخص|اغلى|واحد|اثن|ثنتين|ثلاث|اربع|خمس|ست[ةه]|سبع|ثمان|تسع|عشر|مي[ةه]|مئ|(?:^|\s)الف|مليون|نصف/iu;
/** The first sentence of an unfinished answer, when it is complete and says nothing that must be checked. */
export function openingSentence(draft: string): string | undefined {
  const clean = speakableText(draft).replace(/\s+/gu, " ").trim();
  const first = /^(.{4,160}?[.!؟?])\s+\S/u.exec(clean)?.[1];
  return first && !CHECKED_FIRST.test(first.normalize("NFKC").replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا")) ? first : undefined;
}

type Clock = { now(): number; sleep(ms: number): Promise<void> };
const clock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** Turns what the voice service heard into chat messages, one at a time. A newer one waits for the
 * work under way, so «خليها 250» changes the search it follows; only a long wait gives the work up. */
export function liveTurns(chat: LiveChat, time: Clock = clock, spokenChars?: number, /** Has a sentence spoken now; false when it was not. */ sayFirst?: (id: string, sentence: string) => Promise<boolean>, /** A sentence that adds to an unanswered one is joined to it. */ quick = false) {
  let current = "";
  /** What is being answered now, until the caller hears some of the answer. */
  let unanswered = "";
  // A repeated delivery of one turn must not send the message twice.
  const taken = new Map<string, Promise<string>>();
  const until = async (ready: () => boolean, ms: number, id: string) => {
    const end = time.now() + ms;
    while (!ready()) {
      if (current !== id || time.now() >= end) return false;
      await time.sleep(100);
    }
    return current === id;
  };
  const run = async (id: string, text: string): Promise<string> => {
      const earlier = quick && unanswered && !mayAct(unanswered) ? unanswered : "";
      const answered = chat.reply()?.id;
      if (chat.busy() && !(await until(() => !chat.busy(), earlier ? QUICK_PATIENCE_MS : PATIENCE_MS, id))) {
        if (current !== id) return "";
        chat.stop();
        if (!(await until(() => !chat.busy(), 15_000, id))) return current === id ? NOT_SENT : "";
        // Its answer came after all: then the new sentence stands alone.
        if (earlier && chat.reply()?.id === answered && earlier.length + text.length < 600) text = `${earlier} ${text}`;
      }
      const before = chat.reply()?.id;
      unanswered = text;
      chat.send(text);
      if (!(await until(() => chat.busy() || chat.reply()?.id !== before, 4_000, id))) return current === id ? NOT_SENT : "";
      let opening: { sentence: string; spoken: Promise<boolean> } | undefined;
      const finished = () => {
        if (!chat.busy()) return true;
        const sentence = sayFirst && !opening ? openingSentence(chat.draft?.() ?? "") : undefined;
        if (sentence) {
          unanswered = "";
          opening = { sentence, spoken: sayFirst!(id, sentence).catch(() => false) };
        }
        return false;
      };
      if (!(await until(finished, 70_000, id))) return "";
      const answer = chat.reply();
      if (!answer || answer.id === before) return NOT_SENT;
      unanswered = "";
      if (opening && (await opening.spoken)) {
        const whole = speakableText(answer.text).replace(/\s+/gu, " ").trim();
        // The checked answer says it too: only the rest is left. Otherwise the checked answer is said whole.
        if (whole.startsWith(opening.sentence)) {
          const rest = whole.slice(opening.sentence.length).trim();
          return rest && spokenAnswer(rest, spokenChars && Math.max(80, spokenChars - opening.sentence.length));
        }
      }
      return spokenAnswer(answer.text, spokenChars);
  };
  return {
    turn(id: string, text: string): Promise<string> {
      const known = taken.get(id);
      if (known) return known;
      current = id;
      const answer = run(id, text);
      taken.set(id, answer);
      return answer;
    },
    stop(id: string) {
      if (current !== id) return;
      current = "";
      unanswered = "";
      if (chat.busy()) chat.stop();
    },
  };
}

export const liveAvailable = () =>
  api("/ai/live").then((value: any) => value?.enabled === true && typeof RTCPeerConnection === "function").catch(() => false);

export type LiveHandle = {
  mute(muted: boolean): void;
  /** Silences Jassim and leaves a request still being worked on. */
  hush(): void;
  end(): void;
  /** The loudness now, 0–1, of whoever is speaking: drawn as it is, never made up. */
  level(): { caller: number; jassim: number };
};

type Meter = { read(): number; close(): void };
function meter(context: AudioContext, track: MediaStreamTrack): Meter {
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  return {
    read() {
      analyser.getByteTimeDomainData(samples);
      return loudness(samples);
    },
    close: () => source.disconnect(),
  };
}
/** Speech is quiet on a linear scale, so the scale is lifted; silence stays zero. */
export function loudness(samples: Uint8Array): number {
  let sum = 0;
  for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
  const level = Math.sqrt(sum / samples.length);
  return level < 0.008 ? 0 : Math.min(1, Math.sqrt(level) * 1.6);
}

/** The voice for the answer to these words, chosen by the server; undefined when it does not say in time. */
export const nextVoice = (text: string, ask: () => Promise<any> = () => api("/ai/voices/next", "POST", { text: text.slice(0, 2_000) }), patience = 1_500): Promise<string | undefined> =>
  Promise.race([ask().then((value) => (typeof value?.voice === "string" ? value.voice : undefined), () => undefined), clock.sleep(patience).then(() => undefined)]);

/** Starts a call. `onEnd` is told once, with a message when the call ended by a fault. */
export async function startCall(chat: LiveChat, on: { phase(phase: LivePhase): void; heard(text: string, final: boolean): void; /** Jassim cannot be heard; the answers are in the chat. */ silent?(): void; end(message?: string): void }): Promise<LiveHandle> {
  // The microphone is asked for first: a refusal must not use up a call.
  on.phase("PERMISSION");
  const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  on.phase("CONNECTING");
  let call: { url: string; token: string; room: string; maxSeconds: number; spokenChars?: number; voiceProfiles?: boolean; quick?: boolean } | undefined;
  let ended = false;
  let close = () => {};
  const finish = (message?: string) => {
    if (ended) return;
    ended = true;
    microphone.getTracks().forEach((track) => track.stop());
    close();
    window.removeEventListener("pagehide", leaving);
    // keepalive: the page may be closing, and the unused minutes return only if this arrives.
    if (call) void fetch("/api/ai/live/calls/end", { method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ room: call.room }) }).catch(() => undefined);
    on.end(message);
  };
  const leaving = () => finish();
  try {
    const [{ DisconnectReason, Room, RoomEvent, Track }, started] = await Promise.all([import("livekit-client"), api("/ai/live/calls", "POST", { conversationId: chat.conversationId() })]);
    call = started as NonNullable<typeof call>;
    const room = new Room({ adaptiveStream: false, dynacast: false });
    const audio: HTMLMediaElement[] = [];
    const context = new AudioContext();
    const own = meter(context, microphone.getAudioTracks()[0]!);
    let jassim: Meter | undefined;
    let settled = 0;
    let phase: LivePhase = "CONNECTING";
    let before: LivePhase = "LISTENING";
    const show = (next: LivePhase) => { phase = next; on.phase(next); };
    let greeted = false;
    let voiceless = false;
    close = () => {
      audio.forEach((element) => element.remove());
      own.close();
      jassim?.close();
      void context.close().catch(() => undefined);
      void room.disconnect();
    };
    const agentIdentity = () => [...room.remoteParticipants.values()].find((participant) => participant.isAgent)?.identity;
    // Asked for while the answer is being written, so it adds no wait. Without it the voice stays as it is.
    let voice: { id: string; key: Promise<string | undefined> } | undefined;
    const voiceOf = (id: string) => (voice?.id === id ? voice.key : Promise.resolve(undefined));
    const turns = liveTurns(chat, clock, call.spokenChars, async (id, text) => {
      const destinationIdentity = agentIdentity();
      if (!destinationIdentity) return false;
      return JSON.parse(await room.localParticipant.performRpc({ destinationIdentity, method: "jassim.first", payload: JSON.stringify({ id, text, voice: await voiceOf(id) }), responseTimeout: 3_000 })).spoken === true;
    }, call.quick);
    const read = (payload: string) => JSON.parse(payload) as { id: string; text: string };
    room.registerRpcMethod("jassim.turn", async ({ payload }) => {
      const { id, text } = read(payload);
      on.heard(text, true);
      if (call?.voiceProfiles && voice?.id !== id) voice = { id, key: nextVoice(text) };
      const speech = await turns.turn(id, text);
      // The voice was refused: the answer is already in the chat, so nothing is awaited while the service tries again.
      if (voiceless && phase === "THINKING") show("LISTENING");
      return JSON.stringify({ speech, voice: await voiceOf(id) });
    });
    room.registerRpcMethod("jassim.stop", async ({ payload }) => { turns.stop(read(payload).id); return "{}"; });
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      const element = track.attach();
      jassim?.close();
      jassim = meter(context, track.mediaStreamTrack);
      element.hidden = true;
      document.body.append(element);
      audio.push(element);
    });
    room.on(RoomEvent.ParticipantAttributesChanged, (changed, participant) => {
      if (participant.isAgent && changed["lk.agent.state"] === "speaking") greeted = true;
      const state = participant.isAgent ? changed["lk.agent.state"] : undefined;
      // «قاطعته» and «يسمعك» stay until the caller's sentence is taken.
      if (state === "listening" && phase !== "INTERRUPTED" && phase !== "HEARING") show("LISTENING");
      if (state === "thinking") show("THINKING");
      if (state === "speaking") { voiceless = false; show("SPEAKING"); }
    });
    room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
      if (topic !== "jassim.event" || !participant?.isAgent) return;
      const event = JSON.parse(new TextDecoder().decode(payload)) as { type: string; text?: string; final?: boolean };
      if (event.type === "heard" && event.text) {
        on.heard(event.text, event.final === true);
        if (phase === "LISTENING" || phase === "INTERRUPTED") show("HEARING");
        // Words that needed no answer («وقف») leave Jassim listening.
        window.clearTimeout(settled);
        if (event.final) settled = window.setTimeout(() => { if (phase === "HEARING" && !ended) show("LISTENING"); }, 4_000);
      }
      if (event.type === "voice_failed") { voiceless = true; on.silent?.(); }
      if (event.type === "interrupted") show("INTERRUPTED");
      if (event.type === "resumed") show("SPEAKING");
    });
    const lost = () => { if (phase !== "RECONNECTING") { before = phase; show("RECONNECTING"); } };
    room.on(RoomEvent.SignalReconnecting, lost);
    room.on(RoomEvent.Reconnecting, lost);
    room.on(RoomEvent.Reconnected, () => { if (phase === "RECONNECTING") show(before === "SPEAKING" || before === "THINKING" ? before : "LISTENING"); });
    // Leaving before a word means the voice service could not work (a wrong key, say), not a finished call.
    room.on(RoomEvent.ParticipantDisconnected, () => finish(greeted ? undefined : NO_SERVICE));
    room.on(RoomEvent.Disconnected, (reason) => {
      const closed = reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.CLIENT_INITIATED;
      finish(closed ? undefined : "انقطع الاتصال وانتهت المكالمة. محادثتك محفوظة.");
    });
    window.addEventListener("pagehide", leaving);
    await room.connect(call.url, call.token);
    if (ended) return { mute: () => undefined, hush: () => undefined, end: () => undefined, level: () => ({ caller: 0, jassim: 0 }) };
    void context.resume().catch(() => undefined);
    void room.startAudio().catch(() => undefined);
    await room.localParticipant.publishTrack(microphone.getAudioTracks()[0]!, { source: Track.Source.Microphone });
    // A voice service that never comes must not leave the caller talking to an empty room.
    window.setTimeout(() => { if (!ended && room.remoteParticipants.size === 0) finish(NO_SERVICE); }, 15_000);
    return {
      mute(muted) { microphone.getAudioTracks().forEach((track) => { track.enabled = !muted; }); },
      hush() {
        const destinationIdentity = agentIdentity();
        if (destinationIdentity) void room.localParticipant.performRpc({ destinationIdentity, method: "jassim.hush", payload: "{}" }).catch(() => undefined);
      },
      end: () => finish(),
      level: () => ({ caller: own.read(), jassim: jassim?.read() ?? 0 }),
    };
  } catch (error) {
    ended = true;
    microphone.getTracks().forEach((track) => track.stop());
    close();
    window.removeEventListener("pagehide", leaving);
    if (call) void api("/ai/live/calls/end", "POST", { room: call.room }).catch(() => undefined);
    throw error;
  }
}
