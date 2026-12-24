/**
 * Text in the composer while the user speaks. The recording goes up in small pieces, one request at
 * a time, and each answer carries the words so far. On any trouble it goes quiet and the caller
 * sends the whole recording as before.
 */
export const PIECE_MS = 400;
/** Safari's older recordings (audio/mp4) cannot be read in pieces. */
export const canDictateLive = (mimeType: string) => /^audio\/(webm|ogg)/.test(mimeType);

// The server said the feature is off: do not ask again until the page is reloaded.
let off = false;

export class LiveDictation {
  private id?: string;
  private waiting: Blob[] = [];
  private sending?: Promise<void>;
  private failed = off;

  constructor(private readonly mimeType: string, private readonly onText: (text: string) => void) {}

  add(piece: Blob): void {
    if (this.failed) return;
    this.waiting.push(piece);
    this.sending ??= this.drain().finally(() => { this.sending = undefined; });
  }

  /** The whole text, or undefined when the recording must be sent the usual way. */
  async finish(): Promise<string | undefined> {
    await this.sending;
    if (this.failed || !this.id) return undefined;
    const text = await this.post(true);
    return text?.trim() || undefined;
  }

  /** The recording was dropped: nothing more is written, and the server ends it by itself. */
  cancel(): void {
    this.failed = true;
    this.waiting = [];
  }

  private async drain(): Promise<void> {
    while (this.waiting.length && !this.failed) {
      const text = await this.post(false);
      if (text && !this.failed) this.onText(text);
    }
  }

  private async post(last: boolean): Promise<string | undefined> {
    const type = this.mimeType.split(";")[0]!;
    const body = new Blob(this.waiting.splice(0), { type });
    const query = new URLSearchParams({ ...(this.id ? { id: this.id } : {}), ...(last ? { last: "1" } : {}) });
    try {
      const response = await fetch(`/api/ai/voice-dictation?${query}`, { method: "POST", credentials: "include", headers: { "Content-Type": type }, body, signal: AbortSignal.timeout(8_000) });
      if (!response.ok) {
        if (response.status === 404 && !this.id) off = true;
        this.failed = true;
        return undefined;
      }
      const heard = (await response.json()) as { id: string; text: string };
      this.id = heard.id;
      return heard.text;
    } catch {
      this.failed = true;
      return undefined;
    }
  }
}
