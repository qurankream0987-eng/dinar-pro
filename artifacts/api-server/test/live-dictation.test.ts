/** Text while recording: consent, ownership, words so far, the last words, metering and failure. Deepgram is a local stand-in. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { aiUsageReservations, db, pool } from "@workspace/db";
import app from "../src/app";
import { VOICE_NOTICE_VERSION } from "../src/lib/voice-consent";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
Object.assign(process.env, { DINAR_AI_CHAT: "true", DINAR_STT_ENGINE: "DEEPGRAM", DEEPGRAM_API_KEY: "never-in-an-answer", DINAR_LIVE_DICTATION: "true" });
delete process.env.BDINAR_BLOCK_MODEL_CALLS;

class Deepgram extends EventTarget {
  static all: Deepgram[] = [];
  readyState = 0;
  pieces = 0;
  constructor(readonly url: string, readonly protocols: string[]) {
    super();
    Deepgram.all.push(this);
    setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event("open")); }, 5);
  }
  say(event: unknown) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(event) })); }
  words(transcript: string, is_final: boolean, start = 0, duration = 2) { this.say({ type: "Results", is_final, start, duration, channel: { alternatives: [{ transcript }] } }); }
  send(data: unknown) {
    if (typeof data !== "string") { this.pieces += 1; return; }
    assert.equal(data, '{"type":"CloseStream"}');
    this.words("مستعملة", true, 2, 1.4);
    this.say({ type: "Metadata", duration: 3.4 });
  }
  close() { this.readyState = 3; }
  drop() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
}
(globalThis as any).WebSocket = Deepgram;

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => { server.close(); await pool.end(); });
let ip = 0;
const ask = async (path: string, method: string, body: unknown, cookie = "", type = "application/json") => {
  const response = await fetch(base + path, { method, headers: { "Content-Type": type, Cookie: cookie, "X-Forwarded-For": `198.44.8.${(ip++ % 250) + 1}` }, body: body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body) });
  const text = await response.text();
  assert.equal(text.includes("never-in-an-answer"), false);
  return { status: response.status, data: text.startsWith("{") ? JSON.parse(text) : undefined, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
};
const piece = (cookie: string, query = "") => ask(`/ai/voice-dictation${query}`, "POST", Buffer.from([1, 2, 3]), cookie, "audio/webm");
const register = async () => {
  const phoneNumber = String(51_600_000 + ((Date.now() + process.pid + ip * 7) % 90_000));
  const started = await ask("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await ask("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Voice-${randomUUID().slice(0, 12)}!`;
  const made = await ask("/auth/register", "POST", { displayName: "DINAR voice", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(made.status, 201);
  return { id: made.data.user.id as string, cookie: made.cookie };
};
const agree = (cookie: string) => ask("/ai/voice-consent", "PUT", { granted: true, version: VOICE_NOTICE_VERSION }, cookie);
const settled = async (userId: string) => {
  for (let i = 0; i < 40; i += 1) {
    const [row] = await db.select().from(aiUsageReservations).where(eq(aiUsageReservations.userId, userId)).orderBy(desc(aiUsageReservations.createdAt)).limit(1);
    if (row && row.status !== "RESERVED") return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("never settled");
};

const user = await register();
const stranger = await register();

test("LD-1 nothing is opened when it is off, for a visitor, or without the voice consent", async () => {
  process.env.DINAR_LIVE_DICTATION = "false";
  assert.equal((await piece(user.cookie)).status, 404);
  process.env.DINAR_LIVE_DICTATION = "true";
  assert.equal((await piece("")).data.code, "SIGN_IN_REQUIRED");
  assert.equal((await piece(user.cookie)).data.code, "VOICE_CONSENT_REQUIRED");
  assert.equal(Deepgram.all.length, 0);
});

test("LD-2 the words so far come back, then the whole text; a stranger reaches nothing; it is metered once", async () => {
  await agree(user.cookie);
  await agree(stranger.cookie);
  const first = await piece(user.cookie);
  assert.equal(first.status, 200);
  const deepgram = Deepgram.all.at(-1)!;
  assert.match(deepgram.url, /language=ar-KW/);
  assert.match(deepgram.url, /mip_opt_out=true/);
  const id = `?id=${first.data.id}`;
  assert.equal((await piece(stranger.cookie, id)).status, 404);
  deepgram.words("بدي", false);
  assert.equal((await piece(user.cookie, id)).data.text, "بدي");
  deepgram.words("بدي غسالة", true);
  assert.equal((await piece(user.cookie, id)).data.text, "بدي غسالة");
  assert.equal((await piece(user.cookie, `${id}&last=1`)).data.text, "بدي غسالة مستعملة");
  assert.equal(deepgram.pieces, 4);
  assert.equal((await piece(user.cookie, id)).status, 404);
  assert.equal((await settled(user.id)).outcome, "SUCCESS");
  assert.equal(Deepgram.all.length, 1);
});

test("LD-3 a lost provider is an honest refusal, so the page can send the whole recording", async () => {
  const first = await piece(user.cookie);
  Deepgram.all.at(-1)!.drop();
  const next = await piece(user.cookie, `?id=${first.data.id}`);
  assert.ok([404, 503].includes(next.status));
  assert.equal((await settled(user.id)).outcome, "PROVIDER_FAILED");
});
