/**
 * Step 3 voice output: engine choice, Groq Orpheus Arabic with its daily cap, Piper on a private
 * address, and honest fallback to the device voice. Providers are test doubles; no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDailyCounter, GROQ_TTS_MODEL, groqVoice, piperUrl, speechEngine, speechSegments, synthesizeSpeech } from "../src/lib/voice-speech";

const wav = () => new Response(new Uint8Array(100));
const groqDouble = (sent: any[], fail = false) => ({
  audio: { speech: { create: async (body: any) => { sent.push(body); if (fail) throw new Error("429"); return wav(); } } },
}) as any;
const piperDouble = (sent: any[], ok = true) => (async (url: string, init: RequestInit) => { sent.push({ url, body: JSON.parse(String(init.body)) }); return ok ? wav() : new Response("x", { status: 500 }); }) as typeof fetch;

test("VS-1 engine: BROWSER unless the chosen engine has its key or a safe address", () => {
  assert.equal(speechEngine({}), "BROWSER");
  assert.equal(speechEngine({ DINAR_TTS_ENGINE: "GROQ" }), "BROWSER", "no Groq key");
  assert.equal(speechEngine({ DINAR_TTS_ENGINE: "groq", GROQ_API_KEY: "k" }), "GROQ");
  assert.equal(speechEngine({ DINAR_TTS_ENGINE: "PIPER", DINAR_PIPER_TTS_URL: "http://piper.railway.internal:5000" }), "PIPER");
  assert.equal(piperUrl({ DINAR_PIPER_TTS_URL: "http://evil.example:5000" }), undefined, "plain http only on Railway's private network");
  assert.equal(piperUrl({ DINAR_PIPER_TTS_URL: "http://127.0.0.1:5000", NODE_ENV: "production" }), undefined);
  assert.equal(piperUrl({ DINAR_PIPER_TTS_URL: "https://user:pw@tts.example" }), undefined);
  assert.equal(groqVoice({ DINAR_GROQ_TTS_VOICE: "Noura" }), "noura");
  assert.equal(groqVoice({ DINAR_GROQ_TTS_VOICE: "nobody" }), "abdullah");
});

test("VS-2 Groq Orpheus Arabic: exact model and voice, Arabic only, at most 200 characters", async () => {
  const env = { DINAR_TTS_ENGINE: "GROQ", GROQ_API_KEY: "k", DINAR_GROQ_TTS_VOICE: "fahad" };
  const sent: any[] = [];
  const ok = await synthesizeSpeech({ text: "أهلاً بك في جاسم", accountId: "a" }, env, { groq: groqDouble(sent), counter: createDailyCounter() });
  assert.ok(ok.ok && ok.engine === "GROQ");
  assert.deepEqual(sent, [{ model: GROQ_TTS_MODEL, voice: "fahad", input: "أهلاً بك في جاسم", response_format: "wav" }]);
  assert.deepEqual(await synthesizeSpeech({ text: "Hello", accountId: "a" }, env, { groq: groqDouble(sent), counter: createDailyCounter() }), { ok: false, reason: "NOT_ARABIC" });
  assert.deepEqual(await synthesizeSpeech({ text: "ا".repeat(201), accountId: "a" }, env, { groq: groqDouble(sent), counter: createDailyCounter() }), { ok: false, reason: "TOO_LONG" });
  assert.deepEqual(await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, { ...env, BDINAR_BLOCK_MODEL_CALLS: "1" }, { groq: groqDouble(sent), counter: createDailyCounter() }), { ok: false, reason: "BLOCKED" });
  assert.equal(sent.length, 1, "refused requests never reach Groq");
});

test("VS-3 the Groq daily cap and errors fall back to Piper, then to the device", async () => {
  const env = { DINAR_TTS_ENGINE: "GROQ", GROQ_API_KEY: "k", DINAR_GROQ_TTS_DAILY_LIMIT: "1", DINAR_PIPER_TTS_URL: "http://piper.railway.internal:5000" };
  const counter = createDailyCounter();
  const groq: any[] = [];
  const piper: any[] = [];
  assert.equal((await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, env, { groq: groqDouble(groq), fetchImpl: piperDouble(piper), counter }) as any).engine, "GROQ");
  assert.equal((await synthesizeSpeech({ text: "مرحبا", accountId: "b" }, env, { groq: groqDouble(groq), fetchImpl: piperDouble(piper), counter }) as any).engine, "PIPER", "Groq's daily cap reached");
  assert.equal(groq.length, 1);
  assert.deepEqual(piper[0], { url: "http://piper.railway.internal:5000/synthesize", body: { text: "مرحبا", voice: "ar_JO-kareem-medium" } });
  const down = await synthesizeSpeech({ text: "مرحبا", accountId: "c" }, { ...env, DINAR_PIPER_TTS_URL: "" }, { groq: groqDouble([], true), counter: createDailyCounter() });
  assert.deepEqual(down, { ok: false, reason: "UNAVAILABLE" }, "the client then reads it with the device voice");
});

test("VS-4 per-account daily limit; Piper alone; segments", async () => {
  const env = { DINAR_TTS_ENGINE: "PIPER", DINAR_PIPER_TTS_URL: "https://tts.example", DINAR_TTS_PER_ACCOUNT_DAILY_LIMIT: "2" };
  const counter = createDailyCounter();
  const piper: any[] = [];
  for (let i = 0; i < 2; i++) assert.ok((await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, env, { fetchImpl: piperDouble(piper), counter })).ok);
  assert.deepEqual(await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, env, { fetchImpl: piperDouble(piper), counter }), { ok: false, reason: "DAILY_LIMIT" });
  assert.deepEqual(await synthesizeSpeech({ text: "مرحبا", accountId: "b" }, env, { fetchImpl: piperDouble([], false), counter }), { ok: false, reason: "UNAVAILABLE" });
  const parts = speechSegments("جملة أولى. جملة ثانية أطول من الأولى بكثير، وفيها كلمات.", 20);
  assert.ok(parts.every((p) => p.length <= 20) && parts.length >= 3);
});
