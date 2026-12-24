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
  send(text: string): void;
  stop(): void;
};
export type LivePhase = "CONNECTING" | "LISTENING" | "THINKING" | "SPEAKING";

const SPOKEN_CHARS = 420;
export const ON_SCREEN = "النتيجة قدامك على الشاشة.";
const NO_SERVICE = "خدمة المكالمات غير متاحة الآن. يمكنك المتابعة بالكتابة.";
const NOT_SENT = "ما قدرت أرسل طلبك. راجع المحادثة على الشاشة.";

/** What is read aloud: the answer's words, cut at a sentence, with the rest left to the screen. */
export function spokenAnswer(text: string): string {
  const clean = speakableText(text).replace(/\s+/gu, " ").trim();
  if (!clean) return ON_SCREEN;
  if (clean.length <= SPOKEN_CHARS) return clean;
  const head = clean.slice(0, SPOKEN_CHARS);
  const sentence = Math.max(...[".", "!", "؟", "?"].map((mark) => head.lastIndexOf(`${mark} `)));
  return `${sentence > 80 ? head.slice(0, sentence + 1) : head.slice(0, Math.max(head.lastIndexOf(" "), 1))} والباقي قدامك على الشاشة.`;
}

type Clock = { now(): number; sleep(ms: number): Promise<void> };
const clock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** Turns what the voice service heard into chat messages, one at a time; a newer one replaces an unfinished one. */
export function liveTurns(chat: LiveChat, time: Clock = clock) {
  let current = "";
  const until = async (ready: () => boolean, ms: number, id: string) => {
    const end = time.now() + ms;
    while (!ready()) {
      if (current !== id || time.now() >= end) return false;
      await time.sleep(100);
    }
    return current === id;
  };
  return {
    async turn(id: string, text: string): Promise<string> {
      current = id;
      if (chat.busy()) {
        chat.stop();
        if (!(await until(() => !chat.busy(), 15_000, id))) return current === id ? NOT_SENT : "";
      }
      const before = chat.reply()?.id;
      chat.send(text);
      if (!(await until(() => chat.busy() || chat.reply()?.id !== before, 4_000, id))) return current === id ? NOT_SENT : "";
      if (!(await until(() => !chat.busy(), 70_000, id))) return "";
      const answer = chat.reply();
      return answer && answer.id !== before ? spokenAnswer(answer.text) : NOT_SENT;
    },
    stop(id: string) {
      if (current !== id) return;
      current = "";
      if (chat.busy()) chat.stop();
    },
  };
}

export const liveAvailable = () =>
  api("/ai/live").then((value: any) => value?.enabled === true && typeof RTCPeerConnection === "function").catch(() => false);

export type LiveHandle = { mute(muted: boolean): Promise<void>; end(): void };

/** Starts a call. `onEnd` is told once, with a message when the call ended by a fault. */
export async function startCall(chat: LiveChat, on: { phase(phase: LivePhase): void; heard(text: string): void; end(message?: string): void }): Promise<LiveHandle> {
  // The microphone is asked for first: a refusal must not use up a call.
  const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  let call: { url: string; token: string; room: string; maxSeconds: number } | undefined;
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
    const [{ Room, RoomEvent, Track }, started] = await Promise.all([import("livekit-client"), api("/ai/live/calls", "POST", {})]);
    call = started as NonNullable<typeof call>;
    const room = new Room({ adaptiveStream: false, dynacast: false });
    const audio: HTMLMediaElement[] = [];
    let greeted = false;
    close = () => {
      audio.forEach((element) => element.remove());
      void room.disconnect();
    };
    const turns = liveTurns(chat);
    const read = (payload: string) => JSON.parse(payload) as { id: string; text: string };
    room.registerRpcMethod("jassim.turn", async ({ payload }) => {
      const { id, text } = read(payload);
      on.heard(text);
      return JSON.stringify({ speech: await turns.turn(id, text) });
    });
    room.registerRpcMethod("jassim.stop", async ({ payload }) => { turns.stop(read(payload).id); return "{}"; });
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      const element = track.attach();
      element.hidden = true;
      document.body.append(element);
      audio.push(element);
    });
    room.on(RoomEvent.ParticipantAttributesChanged, (changed, participant) => {
      if (participant.isAgent && changed["lk.agent.state"] === "speaking") greeted = true;
      const state = participant.isAgent ? changed["lk.agent.state"] : undefined;
      if (state === "listening") on.phase("LISTENING");
      if (state === "thinking") on.phase("THINKING");
      if (state === "speaking") on.phase("SPEAKING");
    });
    // Leaving before a word means the voice service could not work (a wrong key, say), not a finished call.
    room.on(RoomEvent.ParticipantDisconnected, () => finish(greeted ? undefined : NO_SERVICE));
    room.on(RoomEvent.Disconnected, () => finish());
    window.addEventListener("pagehide", leaving);
    await room.connect(call.url, call.token);
    if (ended) return { mute: async () => undefined, end: () => undefined };
    void room.startAudio().catch(() => undefined);
    await room.localParticipant.publishTrack(microphone.getAudioTracks()[0]!, { source: Track.Source.Microphone });
    // A voice service that never comes must not leave the caller talking to an empty room.
    window.setTimeout(() => { if (!ended && room.remoteParticipants.size === 0) finish(NO_SERVICE); }, 15_000);
    return {
      async mute(muted) { microphone.getAudioTracks().forEach((track) => { track.enabled = !muted; }); },
      end: () => finish(),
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
