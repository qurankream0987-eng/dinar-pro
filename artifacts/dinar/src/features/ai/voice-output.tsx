import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";

/**
 * Batch 2 (A1, A2) and step 3: reading a reply aloud and the composer's optional "send the
 * transcript at once". «استمع» uses the server voice the owner chose (Groq Orpheus or Piper) for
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

/** «استمع»: reads the visible reply text; pressed again it stops. Hidden when unsupported. */
/** The server voice (Groq Orpheus or Piper), injected so this file needs no network client. */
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

export function ListenButton({ text, speech = browserSpeech(), server, play }: { text: string; speech?: BrowserSpeech; server?: SpeechServer; play?: AudioPlayer }) {
  const [speaking, setSpeaking] = useState(false);
  const run = useRef<{ stopped: boolean; stops: Array<() => void> } | null>(null);
  const stop = () => {
    const current = run.current;
    run.current = null;
    if (current) {
      current.stopped = true;
      for (const halt of current.stops) halt();
    }
    speech?.stop();
  };
  useEffect(() => () => stop(), []);
  if ((!speech && !(server && play)) || !text.trim()) return null;
  return (
    <button
      type="button"
      className="ai-message-action"
      data-testid="button-listen-message"
      aria-pressed={speaking}
      aria-label={speaking ? "إيقاف القراءة" : "استمع"}
      title={speaking ? "إيقاف القراءة" : "استمع"}
      onClick={() => {
        if (speaking) {
          stop();
          setSpeaking(false);
          return;
        }
        const current = { stopped: false, stops: [] as Array<() => void> };
        run.current = current;
        setSpeaking(true);
        void readAloud({ text, speech, server, play, control: { stopped: () => current.stopped, onStop: (halt) => current.stops.push(halt) } })
          .finally(() => { if (run.current === current) { run.current = null; setSpeaking(false); } });
      }}
    >
      {speaking ? <Square size={15} aria-hidden /> : <Volume2 size={16} aria-hidden />}
      <span className="sr-only">{speaking ? "إيقاف" : "استمع"}</span>
    </button>
  );
}

const AUTO_SEND_KEY = "jassim.voice.autoSend";
type Store = Pick<Storage, "getItem" | "setItem">;
const localStore = (): Store | undefined => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

/** Off unless the user turned it on on this device (today's behaviour is the default). */
export function readVoiceAutoSend(store: Store | undefined = localStore()): boolean {
  try {
    return store?.getItem(AUTO_SEND_KEY) === "1";
  } catch {
    return false;
  }
}
export function writeVoiceAutoSend(value: boolean, store: Store | undefined = localStore()) {
  try {
    store?.setItem(AUTO_SEND_KEY, value ? "1" : "0");
  } catch {
    // A private window without storage keeps the choice for this page only.
  }
}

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
