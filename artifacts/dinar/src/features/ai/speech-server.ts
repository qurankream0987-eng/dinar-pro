import { getAiSpeechConfig, synthesizeAiSpeech } from "@workspace/api-client-react";
import type { AudioPlayer, SpeechServer } from "./voice-output";

/** The server voice, asked once per page load; any failure means the device reads replies. */
let config: Promise<{ engine: string; maxChars: number }> | undefined;
// Listening again costs nothing: the last clips stay in this page's memory.
const KEPT_CLIPS = 20;
const clips = new Map<string, Blob>();
/** Kept clips are in the voice that read them: another voice reads again. */
export const forgetClips = () => clips.clear();
export const speechServer: SpeechServer = {
  config: () => (config ??= getAiSpeechConfig().catch((error) => { config = undefined; throw error; })),
  async speak(text) {
    const kept = clips.get(text);
    if (kept) return kept;
    const clip = await synthesizeAiSpeech({ text });
    if (clips.size >= KEPT_CLIPS) clips.delete(clips.keys().next().value!);
    clips.set(text, clip);
    return clip;
  },
};

// One element for every clip: phones let it play later only if a tap has started it once.
let element: HTMLAudioElement | undefined;
const shared = () => (element ??= new Audio());

const silence = () => {
  const bytes = new Uint8Array(44 + 160);
  const view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  word(0, "RIFF"); view.setUint32(4, 36 + 160, true); word(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, 160, true);
  return new Blob([bytes], { type: "audio/wav" });
};
/** Called from the microphone tap, so the reply that comes later may be read aloud. */
export function allowReading() {
  playAudio(silence());
  try {
    window.speechSynthesis?.speak(new SpeechSynthesisUtterance(""));
  } catch {
    // No device voice here.
  }
}

export const playAudio: AudioPlayer = (clip) => {
  const audio = shared();
  const url = URL.createObjectURL(clip);
  let end = () => {};
  const done = new Promise<void>((resolve) => {
    end = () => {
      audio.onended = audio.onerror = audio.onpause = audio.onplaying = null;
      URL.revokeObjectURL(url);
      resolve();
    };
  });
  audio.onended = end;
  audio.onerror = end;
  // A pause left over from the clip before must not end this one.
  audio.onpause = null;
  audio.onplaying = () => { audio.onpause = end; };
  audio.src = url;
  audio.play().catch(() => end());
  return { done, stop: () => { end(); audio.pause(); } };
};
