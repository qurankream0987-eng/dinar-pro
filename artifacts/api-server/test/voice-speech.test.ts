/**
 * Step 3 voice output: engine choice, Groq Orpheus Arabic with its daily cap, Piper on a private
 * address, and honest fallback to the device voice. Providers are test doubles; no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { transcribeVoiceRecording } from "../src/ai/model-gateway";
import { conversationGuidance } from "../src/ai/conversation-guidance";
import { MAX_SERVER_CONTEXT } from "../src/ai/model-turn";
import { voiceVocabulary, withoutVocabularyEcho } from "../src/lib/voice-dialect";
import { azureSpeech, createDailyCounter, GROQ_TTS_MODEL, groqVoice, piperUrl, speechEngine, speechSegments, synthesizeSpeech } from "../src/lib/voice-speech";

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

test("VS-5 Azure Jordanian voices: request, safe text, daily characters and fallback", async () => {
  const env = { DINAR_TTS_ENGINE: "AZURE", DINAR_AZURE_SPEECH_KEY: "k", DINAR_AZURE_SPEECH_REGION: "uaenorth", DINAR_AZURE_TTS_DAILY_CHAR_LIMIT: "50" };
  assert.equal(speechEngine(env), "AZURE");
  assert.equal(speechEngine({ ...env, DINAR_AZURE_SPEECH_KEY: "" }), "BROWSER");
  assert.equal(azureSpeech({ ...env, DINAR_AZURE_SPEECH_REGION: "evil.example/" }), undefined, "only a plain region name");
  const sent: { url: string; init: RequestInit }[] = [];
  const azure = (status = 200) => (async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response(new Uint8Array(80), { status }); }) as typeof fetch;
  const asked: unknown[] = [];
  const allowance = async (...args: unknown[]) => { asked.push(args); return true; };
  const ok = await synthesizeSpeech({ text: "شو بدك؟ <break/> & \"كاش\"", accountId: "a" }, env, { fetchImpl: azure(), counter: createDailyCounter(), allowance });
  assert.ok(ok.ok && ok.engine === "AZURE" && ok.contentType === "audio/mpeg");
  assert.equal(sent[0]!.url, "https://uaenorth.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.equal((sent[0]!.init.headers as Record<string, string>)["Ocp-Apim-Subscription-Key"], "k");
  assert.match(String(sent[0]!.init.body), /name="ar-JO-TaimNeural">شو بدك؟ &lt;break\/&gt; &amp; &quot;كاش&quot;<\/voice>/);
  assert.deepEqual(asked, [["SPEECH", "AZURE", 24, 50]]);
  await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, { ...env, DINAR_AZURE_TTS_VOICE: "sana" }, { fetchImpl: azure(), counter: createDailyCounter(), allowance });
  assert.match(String(sent[1]!.init.body), /ar-JO-SanaNeural/);
  const down = { ok: false, reason: "UNAVAILABLE" };
  assert.deepEqual(await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, env, { fetchImpl: azure(500), counter: createDailyCounter(), allowance }), down);
  for (const refused of [async () => false, async () => { throw new Error("db down"); }])
    assert.deepEqual(await synthesizeSpeech({ text: "مرحبا", accountId: "a" }, env, { fetchImpl: azure(), counter: createDailyCounter(), allowance: refused }), down);
  assert.equal(sent.length, 3, "nothing is bought past the cap or when the count cannot be read");
});

test("VS-6 hearing: the Groq key alone is enough; the Jordanian words are sent only when switched on", async () => {
  const sent: any[] = [];
  const client = (text: string) => ({ audio: { transcriptions: { create: async (body: any) => { sent.push(body); return { text, duration: 2 }; } } } }) as any;
  const audio = Buffer.from("x");
  const env = { GROQ_API_KEY: "k", DINAR_AI_PROVIDER: "OPENROUTER" } as NodeJS.ProcessEnv;
  assert.deepEqual(await transcribeVoiceRecording(audio, "audio/webm", env, { client: client(" بدي غسالة ") }), { text: "بدي غسالة", durationSeconds: 2 });
  assert.equal("prompt" in sent[0], false);
  assert.equal(voiceVocabulary("JO", {}), undefined);
  const vocabulary = voiceVocabulary("jo", { DINAR_DIALECT_STYLE: "true" })!;
  assert.ok(vocabulary.length < 400);
  assert.equal((await transcribeVoiceRecording(audio, "audio/webm", env, { vocabulary, client: client("هسا، هلأ، قديش، وين") })).text, "", "silence answered with the list itself is not speech");
  assert.equal(sent[1].prompt, vocabulary);
  assert.equal(withoutVocabularyEcho("بدي سيارة مستعملة", vocabulary), "بدي سيارة مستعملة");
  await assert.rejects(transcribeVoiceRecording(audio, "audio/webm", { DINAR_AI_PROVIDER: "GROQ" } as NodeJS.ProcessEnv, { client: client("x") }));
  await assert.rejects(transcribeVoiceRecording(audio, "audio/webm", { ...env, BDINAR_BLOCK_MODEL_CALLS: "1" }, { client: client("x") }));
  assert.equal(sent.length, 2);
});

test("VS-7 answering: the Jordanian style replaces only Jordan's market default and still fits", () => {
  const market = (countryCode: string) => ({ id: countryCode, countryCode, currencyCode: "JOD" }) as any;
  const before = JSON.stringify(conversationGuidance(market("JO"), true, true));
  assert.match(before, /"colloquial Jordanian Arabic"/);
  process.env.DINAR_DIALECT_STYLE = "true";
  try {
    const after = JSON.stringify(conversationGuidance(market("JO"), true, true));
    assert.match(after, /no Egyptian or Gulf words/);
    assert.match(after, /not evidence of the user's nationality/);
    assert.ok(after.length <= MAX_SERVER_CONTEXT, `${after.length}`);
    assert.match(JSON.stringify(conversationGuidance(market("KW"), true, true)), /"colloquial Kuwaiti Arabic"/);
  } finally {
    delete process.env.DINAR_DIALECT_STYLE;
  }
});
