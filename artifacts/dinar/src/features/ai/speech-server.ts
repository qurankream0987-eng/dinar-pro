import { getAiSpeechConfig, synthesizeAiSpeech } from "@workspace/api-client-react";
import type { AudioPlayer, SpeechServer } from "./voice-output";

/** The server voice, asked once per page load; any failure means the device reads replies. */
let config: Promise<{ engine: string; maxChars: number }> | undefined;
export const speechServer: SpeechServer = {
  config: () => (config ??= getAiSpeechConfig().catch((error) => { config = undefined; throw error; })),
  speak: (text) => synthesizeAiSpeech({ text }),
};

export const playAudio: AudioPlayer = (clip) => {
  const url = URL.createObjectURL(clip);
  const audio = new Audio(url);
  const done = new Promise<void>((resolve) => {
    const end = () => { URL.revokeObjectURL(url); resolve(); };
    audio.onended = end;
    audio.onerror = end;
    audio.onpause = end;
    audio.play().catch(end);
  });
  return { done, stop: () => audio.pause() };
};
