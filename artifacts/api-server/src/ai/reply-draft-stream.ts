import { AsyncLocalStorage } from "node:async_hooks";

/**
 * G-05 — provisional reply streaming. While the model writes its structured turn, the text of the
 * `conversationalReply` field is surfaced as a provisional draft. The server's validated final text
 * (sent in `delta`/`complete`) always replaces it; cards, actions and receipts are never streamed.
 */
export type ReplyDraftSink = (text: string) => void;

const store = new AsyncLocalStorage<ReplyDraftSink>();

export function withReplyDraftSink<T>(sink: ReplyDraftSink, run: () => Promise<T>): Promise<T> {
  return store.run(sink, run);
}

export function currentReplyDraftSink(env: NodeJS.ProcessEnv = process.env): ReplyDraftSink | undefined {
  if (env.DINAR_AI_STREAMING?.trim().toLowerCase() === "false") return undefined;
  return store.getStore();
}

export type ReplyDraftEvent = { type: "draft"; seq: number; at: number; text: string };
/**
 * The model hands over the whole text at every token. Only what was added goes to the browser, at most
 * every `everyMs`: `text` replaces everything from character `at` on. (A long answer sent whole each time
 * was a megabyte.) What is left at the end comes with the final text.
 */
export function replyDraftSender(send: (event: ReplyDraftEvent) => void, everyMs = 60, now: () => number = Date.now): ReplyDraftSink {
  let sent = "";
  let seq = 0;
  let last = -Infinity;
  return (text) => {
    if (text === sent || now() - last < everyMs) return;
    const at = text.startsWith(sent) ? sent.length : 0;
    send({ type: "draft", seq: ++seq, at, text: text.slice(at) });
    sent = text;
    last = now();
  };
}

const FIELD = /"conversationalReply"\s*:\s*"/;

/**
 * Decodes the JSON string value of `conversationalReply` from partial tool-call arguments.
 * Stops before an incomplete escape sequence; returns undefined until the field has started.
 */
export function extractReplyDraft(partialArguments: string): string | undefined {
  const match = FIELD.exec(partialArguments);
  if (!match) return undefined;
  let i = match.index + match[0].length;
  let out = "";
  while (i < partialArguments.length) {
    const ch = partialArguments[i]!;
    if (ch === '"') return out;
    if (ch !== "\\") {
      out += ch;
      i += 1;
      continue;
    }
    const next = partialArguments[i + 1];
    if (next === undefined) return out;
    if (next === "u") {
      const hex = partialArguments.slice(i + 2, i + 6);
      if (hex.length < 4) return out;
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return out;
      const code = parseInt(hex, 16);
      // A high surrogate needs its low pair before it can be shown.
      if (code >= 0xd800 && code <= 0xdbff) {
        const low = partialArguments.slice(i + 6, i + 12);
        if (low.length < 6 || !/^\\u[dD][c-fC-F][0-9a-fA-F]{2}$/.test(low)) return out;
        out += String.fromCharCode(code, parseInt(low.slice(2), 16));
        i += 12;
        continue;
      }
      out += String.fromCharCode(code);
      i += 6;
      continue;
    }
    const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };
    out += simple[next] ?? next;
    i += 2;
  }
  return out;
}
