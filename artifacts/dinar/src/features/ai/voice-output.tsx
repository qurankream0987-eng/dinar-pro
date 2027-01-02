import { isFormula, speakableMath } from "./math-text";
import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";

/**
 * Batch 2 (A1, A2) and step 3: reading a reply aloud and the composer's optional "send the
 * transcript at once". «استمع» uses the server voice the owner chose (ElevenLabs, Azure, Groq Orpheus or Piper) for
 * Arabic when one is offered, and the device's own voice otherwise or when the server voice fails.
 */

type SpeechHost = {
  speechSynthesis?: { speak(utterance: unknown): void; cancel(): void };
  SpeechSynthesisUtterance?: new (text: string) => { lang: string; onend: (() => void) | null; onerror: (() => void) | null };
};

/** The browser's speech engine, or undefined when it has none (the button is then not shown). */
export function browserSpeech(host: SpeechHost | undefined = typeof window === "undefined" ? undefined : (window as unknown as SpeechHost)) {
  if (!host?.speechSynthesis || typeof host.SpeechSynthesisUtterance !== "function") return undefined;
  const engine = host.speechSynthesis;
  const Utterance = host.SpeechSynthesisUtterance;
  return {
    /** Reads `text` in Arabic when it holds Arabic letters, otherwise in English. */
    speak(text: string, onDone: () => void) {
      engine.cancel();
      const utterance = new Utterance(text);
      utterance.lang = speechLanguage(text);
      utterance.onend = onDone;
      utterance.onerror = onDone;
      engine.speak(utterance);
    },
    stop() {
      engine.cancel();
    },
  };
}
export type BrowserSpeech = NonNullable<ReturnType<typeof browserSpeech>>;

export const speechLanguage = (text: string) => (/[\u0600-\u06FF]/u.test(text) ? "ar" : "en");

/** The server voice (ElevenLabs, Azure, Groq Orpheus or Piper), injected so this file needs no network client. */
export type SpeechServer = {
  config(): Promise<{ engine: string; maxChars: number }>;
  speak(text: string): Promise<Blob>;
};
/** Plays one audio clip; `done` settles when it ends or fails. */
export type AudioPlayer = (clip: Blob) => { done: Promise<void>; stop(): void };

/** Client copy of the server's segmenting: sentence, then word boundaries, at most `max` characters. */
export function speechSegments(text: string, max: number): string[] {
  const out: string[] = [];
  for (const sentence of text.replace(/\s+/gu, " ").trim().split(/(?<=[.!؟?،:\n])\s+/u)) {
    let rest = sentence;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > max / 2 ? cut : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (!rest) continue;
    const last = out.at(-1);
    if (last !== undefined && last.length + 1 + rest.length <= max) out[out.length - 1] = `${last} ${rest}`;
    else out.push(rest);
  }
  return out.filter(Boolean);
}

/**
 * Reads `text` aloud: the server voice for Arabic when the server offers one, segment by segment;
 * the device's own voice otherwise, and for whatever is left the moment the server voice fails.
 * Resolves when reading ends or `control.stopped()` turns true.
 */
export async function readAloud(input: {
  text: string;
  speech?: BrowserSpeech;
  server?: SpeechServer;
  play?: AudioPlayer;
  control: { stopped(): boolean; onStop(stop: () => void): void };
}): Promise<"SERVER" | "BROWSER" | "NONE"> {
  const { text, speech, server, play, control } = input;
  const viaBrowser = (rest: string) =>
    speech ? new Promise<"BROWSER">((resolve) => { control.onStop(() => speech.stop()); speech.speak(rest, () => resolve("BROWSER")); }) : Promise.resolve("NONE" as const);
  const config = server && play && speechLanguage(text) === "ar" ? await server.config().catch(() => undefined) : undefined;
  if (!config || config.engine === "BROWSER" || config.maxChars < 1) return viaBrowser(text);
  const segments = speechSegments(text, config.maxChars);
  for (const [index, segment] of segments.entries()) {
    if (control.stopped()) return "SERVER";
    let clip: Blob;
    try {
      clip = await server!.speak(segment);
    } catch {
      return control.stopped() ? "SERVER" : viaBrowser(segments.slice(index).join(" "));
    }
    if (control.stopped()) return "SERVER";
    const playback = play!(clip);
    control.onStop(() => playback.stop());
    await playback.done;
  }
  return "SERVER";
}

/** The words of a reply, without what only the eye reads: Markdown marks, code, links and emoji. */
export function speakableText(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/\$\$([^$]+)\$\$|\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]/g, (_, a?: string, b?: string, c?: string) => speakableMath((a ?? b ?? c)!))
    .replace(/\$(?![\s$])([^$\n]+?)(?<!\s)\$(?![\d$])/g, (whole, inside: string) => (isFormula(inside) ? speakableMath(inside) : whole))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "رابط")
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, "")
    .replace(/^[ \t]*(?:#{1,6}|[-*+>])[ \t]+/gm, "")
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, "$1")
    .replace(/\|/g, "، ")
    .replace(/[*_`~]+/g, "")
    .replace(/د\.\s?[أك]\.?/gu, "دينار")
    .replace(/ر\.\s?س\.?/gu, "ريال")
    .replace(/د\.\s?إ\.?/gu, "درهم")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

// One reply is read at a time: starting another, or recording, stops the one being read.
let stopActive: (() => void) | null = null;
export const stopReading = () => stopActive?.();

// A spoken message can have its reply read aloud. The composer notes that it sent one; the newest
// reply takes the note once, and an unused note lapses.
const SPOKEN_TURN_MS = 3 * 60_000;
let spokenTurnAt: number | null = null;
export const noteSpokenTurn = (now = Date.now()) => { spokenTurnAt = now; };
export function takeSpokenTurn(now = Date.now()): boolean {
  const waiting = spokenTurnAt !== null && now - spokenTurnAt < SPOKEN_TURN_MS;
  spokenTurnAt = null;
  return waiting;
}

/** `newest`: this is the conversation's last message, so it is the reply to a message just spoken. */
export function ListenButton({ text: shown, speech = browserSpeech(), server, play, newest }: { text: string; speech?: BrowserSpeech; server?: SpeechServer; play?: AudioPlayer; newest?: boolean }) {
  const [speaking, setSpeaking] = useState(false);
  const run = useRef<{ stopped: boolean; stops: Array<() => void>; halt: () => void } | null>(null);
  const text = speakableText(shown);
  const stop = () => {
    const current = run.current;
    run.current = null;
    if (!current) return;
    current.stopped = true;
    for (const halt of current.stops) halt();
    speech?.stop();
    if (stopActive === current.halt) stopActive = null;
  };
  const start = () => {
    stopReading();
    const current = { stopped: false, stops: [] as Array<() => void>, halt: () => { stop(); setSpeaking(false); } };
    run.current = current;
    stopActive = current.halt;
    setSpeaking(true);
    void readAloud({ text, speech, server, play, control: { stopped: () => current.stopped, onStop: (halt) => current.stops.push(halt) } })
      .finally(() => { if (run.current === current) current.halt(); });
  };
  const available = Boolean((speech || (server && play)) && text);
  useEffect(() => () => stop(), []);
  useEffect(() => {
    if (newest && available && takeSpokenTurn()) start();
  }, [newest, available]);
  if (!available) return null;
  return (
    <button
      type="button"
      className="ai-message-action"
      data-testid="button-listen-message"
      aria-pressed={speaking}
      aria-label={speaking ? "إيقاف القراءة" : "استمع"}
      title={speaking ? "إيقاف القراءة" : "استمع"}
      onClick={() => (speaking ? run.current?.halt() : start())}
    >
      {speaking ? <Square size={15} aria-hidden /> : <Volume2 size={16} aria-hidden />}
      <span className="sr-only">{speaking ? "إيقاف" : "استمع"}</span>
    </button>
  );
}

const AUTO_SEND_KEY = "jassim.voice.autoSend";
const REPLIES_KEY = "jassim.voice.replies";
type Store = Pick<Storage, "getItem" | "setItem">;
const localStore = (): Store | undefined => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

/** Both choices are off unless the user turned them on on this device. */
function readChoice(key: string, store: Store | undefined): boolean {
  try {
    return store?.getItem(key) === "1";
  } catch {
    return false;
  }
}
function writeChoice(key: string, value: boolean, store: Store | undefined) {
  try {
    store?.setItem(key, value ? "1" : "0");
  } catch {
    // A private window without storage keeps the choice for this page only.
  }
}
export const readVoiceAutoSend = (store: Store | undefined = localStore()) => readChoice(AUTO_SEND_KEY, store);
export const writeVoiceAutoSend = (value: boolean, store: Store | undefined = localStore()) => writeChoice(AUTO_SEND_KEY, value, store);
export const readVoiceReplies = (store: Store | undefined = localStore()) => readChoice(REPLIES_KEY, store);
export const writeVoiceReplies = (value: boolean, store: Store | undefined = localStore()) => writeChoice(REPLIES_KEY, value, store);

/** What happens to a finished transcript: sent at once only when chosen and the chat can send. */
export function transcriptAction(input: { autoSend: boolean; transcript: string; busy: boolean; offline: boolean }): "SEND" | "REVIEW" {
  return input.autoSend && input.transcript.trim() && !input.busy && !input.offline ? "SEND" : "REVIEW";
}

export function VoiceAutoSendToggle({ checked, onChange, disabled }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <label className="ai-composer-voice-option" data-testid="voice-autosend-option">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        data-testid="voice-autosend"
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>أرسل النص المحوّل فورًا</span>
    </label>
  );
}

export function VoiceRepliesToggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="ai-composer-voice-option" data-testid="voice-replies-option">
      <input type="checkbox" checked={checked} data-testid="voice-replies" onChange={(event) => onChange(event.currentTarget.checked)} />
      <span>اقرأ رد جاسم بصوت بعد رسالتي الصوتية</span>
    </label>
  );
}
