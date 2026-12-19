import { useEffect, useState } from "react";
import { Square, Volume2 } from "lucide-react";

/**
 * Batch 2 (A1, A2): reading a reply aloud in the browser and the composer's optional
 * "send the transcript at once". Both run on the device only: the browser's own speech engine
 * reads the text already on screen, and nothing is sent to the server.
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
export function ListenButton({ text, speech = browserSpeech() }: { text: string; speech?: BrowserSpeech }) {
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => () => { if (speaking) speech?.stop(); }, [speaking, speech]);
  if (!speech || !text.trim()) return null;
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
          speech.stop();
          setSpeaking(false);
          return;
        }
        setSpeaking(true);
        speech.speak(text, () => setSpeaking(false));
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
