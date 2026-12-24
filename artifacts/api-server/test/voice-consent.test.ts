/** The separate voice consent: asked before any voice provider, kept with its time, withdrawn as easily. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db, policyConsentEvents, pool, privacyConsentEvents } from "@workspace/db";
import app from "../src/app";
import { currentPolicies } from "../src/lib/policies";
import { VOICE_NOTICE_VERSION } from "../src/lib/voice-consent";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const settings = { DINAR_AI_CHAT: "true", DINAR_JASSIM_LIVE: "true", LIVEKIT_URL: "ws://127.0.0.1:9", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret-that-is-long-enough-for-hs256", DINAR_TTS_ENGINE: "ELEVENLABS", ELEVEN_API_KEY: "k" };
Object.assign(process.env, settings);
delete process.env.BDINAR_BLOCK_MODEL_CALLS;
// No provider is ever called: anything but this test's own server is refused and counted.
const outside: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url?.url ?? url).startsWith(base)) return realFetch(url, init);
  outside.push(String(url?.url ?? url));
  throw new Error("blocked");
}) as typeof fetch;
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => { globalThis.fetch = realFetch; server.close(); await pool.end(); });

let ip = 0;
const ask = async (path: string, method = "GET", body?: unknown, cookie = "", type = "application/json") => {
  const response = await fetch(base + path, { method, headers: { ...(method === "GET" ? {} : { "Content-Type": type }), Cookie: cookie, "X-Forwarded-For": `198.44.7.${(ip++ % 250) + 1}` }, body: body === undefined ? undefined : body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, data: text.startsWith("{") ? JSON.parse(text) : undefined, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
};
const recording = (cookie = "") => ask("/ai/voice-transcription", "POST", Buffer.from([1, 2, 3]), cookie, "audio/webm");

let user: { id: string; cookie: string };
test("VC-1 signing up records agreement to every current policy, and no voice consent", async () => {
  const phoneNumber = String(51_600_000 + ((Date.now() + process.pid) % 90_000));
  const started = await ask("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await ask("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Voice-${randomUUID().slice(0, 12)}!`;
  const made = await ask("/auth/register", "POST", { displayName: "DINAR voice", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(made.status, 201);
  user = { id: made.data.user.id, cookie: made.cookie };
  const agreed = await db.select().from(policyConsentEvents).where(eq(policyConsentEvents.userId, user.id));
  assert.deepEqual(agreed.map((row) => row.policyKey).sort(), currentPolicies().map((policy) => policy.key).sort());
  assert.deepEqual((await ask("/ai/voice-consent", "GET", undefined, user.cookie)).data, { granted: false, version: VOICE_NOTICE_VERSION, at: null });
});

test("VC-2 without the consent nothing reaches a provider: message, call or spoken reply; a visitor signs in first", async () => {
  outside.length = 0;
  const visitor = await recording();
  assert.deepEqual([visitor.status, visitor.data.code], [401, "SIGN_IN_REQUIRED"]);
  const message = await recording(user.cookie);
  assert.deepEqual([message.status, message.data.code], [403, "VOICE_CONSENT_REQUIRED"]);
  const call = await ask("/ai/live/calls", "POST", {}, user.cookie);
  assert.deepEqual([call.status, call.data.code], [403, "VOICE_CONSENT_REQUIRED"]);
  assert.equal((await ask("/ai/speech-config", "GET", undefined, user.cookie)).data.engine, "BROWSER");
  assert.equal((await ask("/ai/speech", "POST", { text: "مرحبا" }, user.cookie)).data.code, "BROWSER_ONLY");
  assert.deepEqual(outside, []);
});

test("VC-3 one tap opens voice, is kept with its time and notice, and withdrawing closes it again", async () => {
  assert.equal((await ask("/ai/voice-consent", "PUT", { granted: true, version: "voice-old" }, user.cookie)).data.code, "STALE_NOTICE");
  assert.equal((await ask("/ai/voice-consent", "PUT", { granted: true, version: VOICE_NOTICE_VERSION })).status, 401);
  for (let i = 0; i < 2; i += 1) {
    const given = await ask("/ai/voice-consent", "PUT", { granted: true, version: VOICE_NOTICE_VERSION }, user.cookie);
    assert.equal(given.data.granted, true);
    assert.ok(Date.now() - Date.parse(given.data.at) < 60_000);
  }
  assert.equal((await ask("/ai/speech-config", "GET", undefined, user.cookie)).data.engine, "ELEVENLABS");
  assert.notEqual((await recording(user.cookie)).data.code, "VOICE_CONSENT_REQUIRED");
  assert.equal((await ask("/ai/voice-consent", "PUT", { granted: false, version: "any" }, user.cookie)).data.granted, false);
  assert.equal((await recording(user.cookie)).data.code, "VOICE_CONSENT_REQUIRED");
  const kept = await db.select().from(privacyConsentEvents).where(eq(privacyConsentEvents.userId, user.id)).orderBy(privacyConsentEvents.createdAt);
  assert.deepEqual(kept.map((row) => [row.consentKey, row.granted, row.policyVersion]), [["VOICE_PROCESSING", true, VOICE_NOTICE_VERSION], ["VOICE_PROCESSING", false, VOICE_NOTICE_VERSION]]);
});

test("VC-4 the browser shows the notice the server records", () => {
  const page = readFileSync(new URL("../../dinar/src/features/ai/voice-consent.ts", import.meta.url), "utf8");
  assert.equal(/VOICE_NOTICE_VERSION = "([^"]+)"/.exec(page)?.[1], VOICE_NOTICE_VERSION);
  for (const name of ["Groq", "Deepgram", "LiveKit", "ElevenLabs"]) assert.ok(page.includes(name), name);
});
