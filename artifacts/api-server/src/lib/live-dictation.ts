/**
 * Text while the user is still recording (DINAR_LIVE_DICTATION, off by default). The page sends the
 * recording in small pieces and each answer carries what was heard so far; Deepgram listens behind
 * one socket per recording. It needs DEEPGRAM_API_KEY. When it is off or fails, the page sends the
 * whole recording as before (voice-transcription.ts). Audio and text are never logged or stored.
 * Recordings live in this process: with more than one replica, a piece that lands elsewhere is
 * answered 404 and the page falls back.
 */
import { randomUUID } from "node:crypto";
import { deepgramEnabled, deepgramLanguage } from "./voice-transcription";

/** Priced apart from the whole-recording model: listening live costs more. */
export const LIVE_DICTATION_MODEL = { provider: "DEEPGRAM", model: "nova-3-streaming" } as const;
export const liveDictationEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.DINAR_LIVE_DICTATION === "true" && deepgramEnabled(env) && env.BDINAR_BLOCK_MODEL_CALLS !== "1";

// The page stops at 60 seconds; these hold for a page that does not.
const MAX_MS = 75_000;
const MAX_BYTES = 3 * 1024 * 1024;
const IDLE_MS = 10_000;
const LAST_WORDS_MS = 4_000;
const MAX_OPEN = 40;

export type Heard = { text: string; seconds: number; failed: boolean };
type Socket = Pick<WebSocket, "send" | "close" | "addEventListener" | "readyState">;
type Open = (url: string, key: string) => Socket;
const openSocket: Open = (url, key) => new WebSocket(url, ["token", key]);

export class Dictation {
  readonly id = randomUUID();
  readonly done: Promise<Heard>;
  private settle!: (heard: Heard) => void;
  private waiting: Uint8Array[] = [];
  private finals: string[] = [];
  private guess = "";
  private seconds = 0;
  private bytes = 0;
  private ending = false;
  private closed = false;
  private idle?: NodeJS.Timeout;
  private readonly limit: NodeJS.Timeout;
  private readonly socket: Socket;

  constructor(readonly userId: string, language: string, terms: readonly string[], key: string, open: Open) {
    this.done = new Promise((resolve) => (this.settle = resolve));
    // mip_opt_out: the recording is not kept to improve Deepgram's models.
    const query = new URLSearchParams({ model: "nova-3", language, smart_format: "true", interim_results: "true", mip_opt_out: "true" });
    for (const term of terms) query.append("keyterm", term);
    this.socket = open(`wss://api.deepgram.com/v1/listen?${query}`, key);
    this.socket.addEventListener("open", () => {
      for (const piece of this.waiting.splice(0)) this.socket.send(piece);
      if (this.ending) this.socket.send('{"type":"CloseStream"}');
    });
    this.socket.addEventListener("message", (event) => this.read(String(event.data)));
    this.socket.addEventListener("error", () => this.finish(true));
    this.socket.addEventListener("close", () => this.finish(!this.ending));
    this.limit = setTimeout(() => void this.end(), MAX_MS).unref();
    this.touch();
  }

  get text(): string {
    return [...this.finals, this.guess].filter(Boolean).join(" ");
  }
  get over(): boolean {
    return this.closed;
  }

  hear(piece: Uint8Array): void {
    if (this.closed || this.ending || !piece.length) return;
    this.bytes += piece.length;
    if (this.bytes > MAX_BYTES) return void this.end();
    this.touch();
    if (this.socket.readyState === 1) this.socket.send(piece);
    else this.waiting.push(piece);
  }

  /** No more sound: the last words arrive, then the socket closes. */
  end(): Promise<Heard> {
    if (!this.ending && !this.closed) {
      this.ending = true;
      clearTimeout(this.idle);
      if (this.socket.readyState === 1) this.socket.send('{"type":"CloseStream"}');
      setTimeout(() => this.finish(!this.finals.length), LAST_WORDS_MS).unref();
    }
    return this.done;
  }

  private touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.end(), IDLE_MS).unref();
  }

  private read(raw: string): void {
    let event: { type?: unknown; is_final?: unknown; start?: unknown; duration?: unknown; channel?: { alternatives?: { transcript?: unknown }[] } };
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    const at = Number(event.start ?? 0) + Number(event.duration ?? 0);
    if (Number.isFinite(at)) this.seconds = Math.max(this.seconds, at);
    if (event.type === "Metadata" && this.ending) return this.finish(false);
    const said = event.channel?.alternatives?.[0]?.transcript;
    if (event.type !== "Results" || typeof said !== "string") return;
    if (event.is_final) {
      if (said.trim()) this.finals.push(said.trim());
      this.guess = "";
    } else this.guess = said.trim();
  }

  private finish(failed: boolean): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    clearTimeout(this.limit);
    this.waiting = [];
    this.socket.close();
    this.settle({ text: this.text.slice(0, 4000), seconds: Math.ceil(this.seconds), failed });
  }
}

const running = new Map<string, Dictation>();
export const dictationOf = (id: string, userId: string): Dictation | undefined => {
  const found = running.get(id);
  return found?.userId === userId ? found : undefined;
};
/** One recording per account at a time; undefined when this server is already listening to many. */
export function startDictation(input: { userId: string; countryCode: string; terms: readonly string[] }, env: NodeJS.ProcessEnv = process.env, open: Open = openSocket): Dictation | undefined {
  for (const other of running.values()) if (other.userId === input.userId) void other.end();
  if (running.size >= MAX_OPEN) return undefined;
  const dictation = new Dictation(input.userId, deepgramLanguage(input.countryCode), input.terms, env.DEEPGRAM_API_KEY!.trim(), open);
  running.set(dictation.id, dictation);
  void dictation.done.then(() => running.delete(dictation.id));
  return dictation;
}
