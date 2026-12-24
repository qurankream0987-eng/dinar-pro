/** Jassim's voices (DINAR_VOICE_PROFILES): one list, the dialect read from words, the user's choice first. No provider is called. */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { startLiveCall } from "../src/lib/live-call";
import { dialectOf } from "../src/lib/spoken-dialect";
import { synthesizeSpeech } from "../src/lib/voice-speech";
import { changedPreference, chooseVoice, DEFAULT_PREFERENCE, MAIN_VOICE, providerVoices, VOICES, voiceCommand, voiceSample } from "../src/lib/voices";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.6.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string, spoken = false) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID(), ...(spoken ? { spoken } : {}) }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  const payloads = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload);
  return { payloads, payload: payloads.find((p: any) => p?.managementPreview) ?? payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}
const newChat = async (cookie: string) => {
  const created = (await req("/ai/conversations", "POST", {}, cookie)).data;
  return (created.id ?? created.conversation?.id) as string;
};

const on = async <T>(run: () => Promise<T>) => {
  process.env.DINAR_VOICE_PROFILES = "true";
  try {
    return await run();
  } finally {
    delete process.env.DINAR_VOICE_PROFILES;
  }
};
const MAIN = "0LJYSB76Qjg4ZYdLRV2l";
const ZARKA = "tglHiMC7CBbjFOm4pnhe";
const card = (reply: any) => reply.payloads.map((p: any) => p?.advice?.voiceSettings).find(Boolean);

test("VO-1 four voices in one list, Jassim Main first and by default", () => {
  assert.deepEqual(VOICES.map((voice) => [voice.name, voice.providerVoiceId, voice.dialect]), [
    ["Jassim Main", MAIN, "AMMANI"], ["Jassim", "KxHuNlhf5ptGlATRIdqZ", "AMMANI"], ["Jassim1", "OrB9UEK4g3g0QkjwNAH5", "AMMANI"], ["Zarka", ZARKA, "ZARQAWI"],
  ]);
  assert.deepEqual([MAIN_VOICE, DEFAULT_PREFERENCE.voice, Object.keys(providerVoices())[0]], ["JASSIM_MAIN", "JASSIM_MAIN", "JASSIM_MAIN"]);
});

test("VO-2 the dialect: several signs over several messages, never one word or a city's name", () => {
  const read = (...said: string[]) => dialectOf(said).dialect;
  assert.equal(read("هسع وينتا بتوصل", "هاظ اشي غالي يا خوي"), "ZARQAWI");
  assert.equal(read("انا من الزرقاء"), "ZARQAWI");
  assert.equal(read("هلأ بدي تلفون", "كتير منيح، عنجد"), "AMMANI");
  assert.equal(read("هل يمكنني معرفة السعر؟", "لماذا لم يصل الطلب الذي أرسلته"), "FUSHA");
  for (const said of [["هسا بدي ثلاجة"], ["هاظ وينتا هسع ولك هيتش"], ["توصيل للزرقاء"], ["بدي شقة في الزرقاء", "قديش التوصيل للزرقا"], ["أنا مش من الزرقاء"], ["نعم"], []])
    assert.equal(read(...said), "UNKNOWN", said.join(" | "));
  const sure = dialectOf(["هسع وينتا بتوصل", "هاظ اشي غالي", "هيتش منيح"]);
  assert.ok(sure.confidence > dialectOf(["هسع وينتا بتوصل", "هاظ اشي غالي"]).confidence && sure.confidence < 1);
});

test("VO-3 a reading does not flicker, and is read again", () => {
  const zarqawi = ["هسع وينتا بتوصل", "هاظ اشي غالي"];
  const voice = (...said: string[]) => chooseVoice(DEFAULT_PREFERENCE, said).voice;
  assert.equal(voice(...zarqawi, "نعم", "1200", "هلأ"), "ZARKA", "short answers and one other word change nothing");
  assert.equal(voice(...zarqawi, "هلأ كتير", "عنجد هلأ", "هلق كتير", "هلأ عنجد"), "JASSIM_MAIN");
  assert.equal(voice(...zarqawi, "احكي بالفصحى لو سمحت", "هاظ"), "JASSIM_MAIN", "no dialect for who asks for standard Arabic");
  assert.equal(chooseVoice({ voice: "JASSIM_1", auto: false }, zarqawi).voice, "JASSIM_1", "the user's own choice wins");
});

test("VO-4 commands are whole requests about the voice, nothing else", () => {
  const change = (said: string) => { const command = voiceCommand(said); return command?.kind === "CHANGE" ? command.change : command?.kind; };
  for (const said of ["احكي زرقاوي", "يا جاسم احكي معي زرقاوي", "تكلم باللهجة الزرقاوية", "بدي الصوت الزرقاوي", "احكيلي بالزرقاوي لو سمحت"]) assert.deepEqual(change(said), { voice: "ZARKA" }, said);
  for (const said of ["ارجع للصوت الأساسي", "ارجع لصوتك الأصلي", "احكي عمّاني", "لا تحكي زرقاوي", "بدي الصوت الأساسي"]) assert.deepEqual(change(said), { voice: "JASSIM_MAIN" }, said);
  assert.deepEqual(change("غير صوتك حسب لهجتي"), { auto: true });
  assert.deepEqual(change("لا تغير صوتك"), { auto: false });
  for (const said of ["إعدادات الصوت", "غير صوتك", "شو أصواتك"]) assert.equal(change(said), "SETTINGS", said);
  for (const said of ["بدي توصيل للزرقاء", "ارجع للصفحة الأساسية", "بدي سماعة صوتها عالي", "احكي مع البائع", "ارجع المنتج الأساسي", "سعر جهاز الصوت", "احكي عربي"]) assert.equal(voiceCommand(said), undefined, said);
  assert.deepEqual(changedPreference({ voice: "ZARKA", auto: false }, { auto: true }), { voice: "JASSIM_MAIN", auto: true });
  assert.deepEqual(changedPreference({ voice: "JASSIM", auto: false }, { auto: true }), { voice: "JASSIM", auto: true });
});

test("VO-5 off, nothing exists; on, the choice is saved for its own account only", async () => {
  const [one, two] = [await seller("voice one"), await seller("voice two")];
  assert.equal((await req("/ai/voices", "GET", undefined, one)).status, 404);
  assert.equal(card(await turn(one, await newChat(one), "إعدادات الصوت")), undefined);
  await on(async () => {
    assert.equal((await req("/ai/voices")).status, 401);
    const first = (await req("/ai/voices", "GET", undefined, one)).data;
    assert.deepEqual([first.selected, first.auto, first.current, first.voices.length, first.preview], ["JASSIM_MAIN", true, "JASSIM_MAIN", 4, false]);
    assert.equal(JSON.stringify(first).includes(MAIN), false, "the provider's ids stay on the server");
    assert.equal((await req("/ai/voices", "PUT", { voice: "ZARKA" }, one)).data.selected, "ZARKA");
    for (const bad of [{ voice: ZARKA }, { voice: "OTHER" }, { auto: "yes" }, { voice: "ZARKA", auto: true }, {}]) assert.equal((await req("/ai/voices", "PUT", bad, one)).status, 400, JSON.stringify(bad));
    assert.equal((await req("/ai/voices/next", "POST", { text: "مرحبا" }, one)).data.voice, "ZARKA");
    assert.equal((await req("/ai/voices/next", "POST", { text: "مرحبا" }, two)).data.voice, "JASSIM_MAIN");
    assert.equal((await req("/ai/voices", "GET", undefined, two)).data.selected, "JASSIM_MAIN");
    assert.equal((await req("/ai/voices/ZARKA/sample", "GET", undefined, one)).status, 404, "no key, no sample");
  });
});

test("VO-6 the voice changes and comes back; the search, the cards and the words stay those of the same chat", () => on(async () => {
  const [cookie, control] = [await seller("voice context"), await seller("voice control")];
  const next = async (text: string, who = cookie) => (await req("/ai/voices/next", "POST", { text }, who)).data.voice;
  const seen = (reply: any) => ({ body: reply.body, search: reply.payload.searchState, card: reply.payload.card?.surfaceType, surface: reply.payload.surface });
  const [conv, plain] = [await newChat(cookie), await newChat(control)];
  // The control account types and never touches the voice; this one speaks and changes it twice.
  const same = async (said: string) => {
    const [spoken, typed] = [seen(await turn(cookie, conv, said, true)), seen(await turn(control, plain, said))];
    assert.deepEqual(spoken, typed, said);
    return spoken;
  };
  assert.equal((await same("دورلي على ثلاجة")).search.search, "ثلاجة");
  assert.equal(await next("احكي زرقاوي"), "ZARKA", "its own answer is already in that voice");
  const zarqawi = await turn(cookie, conv, "احكي زرقاوي", true);
  assert.match(zarqawi.body, /الزرقاوي/u);
  assert.deepEqual([card(zarqawi).selected, card(zarqawi).auto], ["ZARKA", false]);
  assert.equal(await next("كمل"), "ZARKA");
  assert.deepEqual((await same("دورلي على مورد أرخص")).search, { search: "ثلاجة", filters: [], sort: "PRICE_ASC" });
  const back = await turn(cookie, conv, "ارجع للصوت الأساسي", true);
  assert.equal(card(back).selected, "JASSIM_MAIN");
  assert.equal((await same("أقل من 300")).search.search, "ثلاجة");
  assert.equal(await next("هسع وينتا بتوصل"), "JASSIM_MAIN");
}));

test("VO-6b the dialect of one account is heard from its own messages only, and is not stored", () => on(async () => {
  const [one, two] = [await seller("dialect one"), await seller("dialect two")];
  const next = async (text: string, who: string) => (await req("/ai/voices/next", "POST", { text }, who)).data.voice;
  await turn(one, await newChat(one), "هسع وينتا بتوصل الثلاجة");
  assert.equal(await next("هاظ اشي غالي", one), "ZARKA");
  assert.equal(await next("هاظ اشي غالي", two), "JASSIM_MAIN");
  assert.equal(await next("احكي بالفصحى", one), "JASSIM_MAIN");
  assert.deepEqual((await pool.query("SELECT 1 FROM account_voice_preferences p JOIN conversations c ON c.owner_user_id = p.user_id JOIN messages m ON m.conversation_id = c.id WHERE m.body = 'هسع وينتا بتوصل الثلاجة' AND c.created_at > now() - interval '1 minute'")).rowCount, 0);
}));

test("VO-7 a call carries the four voices and starts in the account's own", async () => {
  const env = { DINAR_JASSIM_LIVE: "true", LIVEKIT_URL: "wss://x.livekit.cloud", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret-that-is-long-enough-for-hs256" } as NodeJS.ProcessEnv;
  const rooms: any[] = [];
  const deps = { rooms: { createRoom: async (room: any) => { rooms.push(room); return {} as any; }, deleteRoom: async () => {} }, allowance: async () => true, titles: async () => [] };
  const market = { id: "m", countryCode: "JO" };
  await startLiveCall({ accountId: "vo-7", market, voices: { start: "ZARKA", ids: providerVoices() } }, env, deps);
  await startLiveCall({ accountId: "vo-7b", market }, env, deps);
  const [given, without] = rooms.map((room) => JSON.parse(room.agents[0].metadata));
  assert.deepEqual([given.voiceId, given.voices.JASSIM_MAIN, Object.keys(given.voices).length], [ZARKA, MAIN, 4]);
  assert.equal("voices" in without, false);
});

test("VO-8 reading aloud: the account's voice, and the main one when it is refused, counted once", async () => {
  const env = { DINAR_TTS_ENGINE: "ELEVENLABS", ELEVEN_API_KEY: "k" } as NodeJS.ProcessEnv;
  const read = async (refused: string[]) => {
    const asked: string[] = [];
    const counted: number[] = [];
    const result = await synthesizeSpeech({ text: "مرحبا", accountId: randomUUID(), consented: true, voices: [ZARKA, MAIN] }, env, {
      fetchImpl: (async (url: string) => { const id = /text-to-speech\/(\w+)/.exec(url)![1]!; asked.push(id); return refused.includes(id) ? new Response("no", { status: 403 }) : new Response("sound"); }) as typeof fetch,
      allowance: async (_usage, _engine, units) => { counted.push(units); return true; }, month: async () => 0,
    });
    return [result.ok, asked, counted];
  };
  assert.deepEqual(await read([]), [true, [ZARKA], [5]]);
  assert.deepEqual(await read([ZARKA]), [true, [ZARKA, MAIN], [5]]);
  assert.deepEqual(await read([ZARKA, MAIN]), [false, [ZARKA, MAIN], [5]]);
});

test("VO-9 a sample is the provider's own clip, from its own addresses, and synthesizes nothing", async () => {
  const env = { ELEVEN_API_KEY: "k" } as NodeJS.ProcessEnv;
  const ask = async (preview: string) => {
    const asked: string[] = [];
    const audio = await voiceSample("JASSIM", env, (async (url: string | URL) => { asked.push(String(url)); return asked.length === 1 ? Response.json({ preview_url: preview }) : new Response("clip"); }) as typeof fetch);
    return [audio?.toString(), asked.length, asked.some((url) => url.includes("text-to-speech"))];
  };
  for (const bad of ["http://storage.googleapis.com/a.mp3", "https://169.254.169.254/x", "https://evil.example/a.mp3", "https://storage.googleapis.com.evil.example/a", "no"]) assert.deepEqual(await ask(bad), [undefined, 1, false], bad);
  assert.deepEqual(await ask("https://storage.googleapis.com/eleven/a.mp3"), ["clip", 2, false]);
  assert.deepEqual(await ask("https://evil.example/a.mp3"), ["clip", 0, false], "kept");
  assert.equal(await voiceSample("ZARKA", {}, (() => { throw new Error("no key, no request"); }) as unknown as typeof fetch), undefined);
});
