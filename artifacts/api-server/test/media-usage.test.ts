/** Voice savings: each account's own daily and monthly allowance, kept in the database, and lean tool lists. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { accountMediaUsageDaily, db, embeddingUsageDaily, markets, pool, users } from "@workspace/db";
import app from "../src/app";
import { relevantTools } from "../src/ai/lean-tools";
import { modelToolDefinitions } from "../src/ai/tool-registry";
import { startLiveCall, endLiveCall } from "../src/lib/live-call";
import { databaseAllowance, monthUsed } from "../src/lib/daily-allowance";
import { mediaLeft, mediaLimits, mediaQuota, mediaUsageReport, returnMedia, takeMedia, voiceSavingsEnabled, withinMediaQuota } from "../src/lib/media-usage";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const [person] = await db.select({ id: users.id }).from(users).limit(1);
const [market] = await db.select({ id: markets.id }).from(markets).limit(1);
const userId = person!.id;
const clear = () => db.delete(accountMediaUsageDaily).where(eq(accountMediaUsageDaily.userId, userId));
const units = async () => (await db.select().from(accountMediaUsageDaily).where(eq(accountMediaUsageDaily.userId, userId))).reduce((sum, row) => sum + row.units, 0);
const on = { DINAR_VOICE_SAVINGS: "true" } as NodeJS.ProcessEnv;
const calls = { ...on, DINAR_JASSIM_LIVE: "true", DINAR_ELEVEN_ZERO_RETENTION: "true", LIVEKIT_URL: "wss://jassim.livekit.cloud", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret-that-is-long-enough-for-hs256" } as NodeJS.ProcessEnv;
after(async () => { await clear(); await pool.end(); });

test("MU-1 quotas are settings: replaced one by one, and an unusable value changes nothing", () => {
  assert.equal(voiceSavingsEnabled({}), false);
  assert.equal(mediaQuota("FREE", {}).callMinutes, 5);
  const env = { DINAR_MEDIA_QUOTAS: '{"FREE":{"callMinutes":3}}' } as NodeJS.ProcessEnv;
  assert.deepEqual([mediaQuota("FREE", env).callMinutes, mediaQuota("FREE", env).webSearches, mediaQuota("BUSINESS_PRO", env).callMinutes], [3, 10, 120]);
  for (const bad of ["no", '{"FREE":{"callMinutes":-1}}', '{"FREE":{"cal":1}}', '{"X":{}}'])
    assert.equal(mediaQuota("FREE", { DINAR_MEDIA_QUOTAS: bad } as NodeJS.ProcessEnv).callMinutes, 5, bad);
  assert.deepEqual(mediaLimits(mediaQuota("BUSINESS_GO", {}), "CALL_SECONDS"), { month: 2400, day: 600 });
});

test("MU-2 a day and a month: parallel takes never pass either, returns are exact, a new month starts empty", async () => {
  await clear();
  const limits = { month: 300, day: 200 };
  const at = (day: string) => new Date(`${day}T10:00:00Z`);
  const take = (day: string, want: number, min?: number) => takeMedia({ userId, kind: "CALL_SECONDS", want, min, limits, now: at(day) }, on);
  const together = await Promise.all(Array.from({ length: 8 }, () => take("2001-01-10", 50)));
  assert.equal(together.reduce((sum, n) => sum + n, 0), 200);
  await returnMedia(userId, "CALL_SECONDS", 30, "2001-01-10", on);
  assert.equal(await mediaLeft(userId, "CALL_SECONDS", limits, at("2001-01-10")), 30);
  assert.equal(await take("2001-01-11", 200, 30), 130, "what is left of the month");
  assert.equal(await take("2001-01-12", 200, 30), 0);
  assert.equal(await take("2001-02-01", 200, 30), 200);
  await returnMedia(userId, "CALL_SECONDS", 9_999, "2001-02-01", on);
  const rows = await db.select().from(accountMediaUsageDaily).where(eq(accountMediaUsageDaily.userId, userId));
  const january = rows.filter((row) => row.day.startsWith("2001-01"));
  assert.equal(january.reduce((sum, row) => sum + row.units, 0), 300);
  assert.ok(Math.abs(january.reduce((sum, row) => sum + row.estimatedCostMicros, 0) - 125_000) <= 10, "five minutes at the estimated 2.5 cents");
  assert.deepEqual(rows.filter((row) => row.day === "2001-02-01").map((row) => [row.units, row.estimatedCostMicros]), [[0, 0]]);
});

test("MU-3 a call: no longer than what is left, charged for its real seconds, and redialling gains nothing", async () => {
  await clear();
  const rooms: any[] = [];
  let at = Date.now();
  const deps = { rooms: { createRoom: async (room: any) => { rooms.push(room); return {} as any; }, deleteRoom: async () => undefined }, allowance: async () => true, titles: async () => [], now: () => at };
  const start = (limits = { month: 300, day: 120 }) => startLiveCall({ accountId: userId, market: { id: market!.id, countryCode: "JO" }, limits }, calls, deps);
  const first = await start();
  assert.ok(first.ok);
  assert.equal(first.maxSeconds, 120);
  const metadata = JSON.parse(rooms[0].agents[0].metadata);
  assert.deepEqual([metadata.maxSeconds, metadata.quietSeconds, metadata.goodbyeSeconds], [120, 20, 10]);
  at += 40_000;
  await endLiveCall(userId, first.room, calls, deps);
  assert.equal(await units(), 40);
  const second = await start();
  assert.ok(second.ok);
  assert.equal(second.maxSeconds, 80);
  at += 1_000;
  const third = await start();
  assert.ok(third.ok, "the call before it is closed and settled first");
  assert.equal(third.maxSeconds, 65, "a one second call is charged fifteen");
  at += 60_000;
  await endLiveCall(userId, undefined, calls, deps);
  assert.deepEqual(await start(), { ok: false, reason: "PLAN_LIMIT" });
  assert.deepEqual(await start({ month: 0, day: 0 }), { ok: false, reason: "PLAN_LIMIT" });
  await clear();
  assert.deepEqual(await startLiveCall({ accountId: userId, market: { id: market!.id, countryCode: "JO" }, limits: { month: 300, day: 300 } }, calls, { ...deps, allowance: async () => false }), { ok: false, reason: "DAILY_LIMIT" });
  assert.equal(await units(), 0, "a call the site cannot take costs the account nothing");
});

test("MU-4 one purchase: refused before it is bought, returned when not used, untouched when off", async () => {
  await clear();
  let bought = 0;
  const buy = (used: boolean) => async () => { bought += 1; return { used, value: "x" }; };
  const input = { userId, market: { id: market!.id }, kind: "WEB_SEARCHES" as const, units: 1 };
  assert.deepEqual(await withinMediaQuota(input, buy(true)), { value: "x" });
  assert.equal(await units(), 0, "off: nothing is counted");
  Object.assign(process.env, { ...on, DINAR_MEDIA_QUOTAS: '{"FREE":{"webSearches":1},"BUSINESS_GO":{"webSearches":1},"BUSINESS_PRO":{"webSearches":1}}' });
  try {
    await withinMediaQuota(input, buy(false));
    await assert.rejects(withinMediaQuota(input, async () => { throw new Error("down"); }));
    assert.equal(await units(), 0);
    assert.ok(await withinMediaQuota(input, buy(true)));
    bought = 0;
    assert.equal(await withinMediaQuota(input, buy(true)), undefined);
    assert.equal(bought, 0);
    const report = await mediaUsageReport();
    assert.equal(report.accounts.find((row) => row.userId === userId)?.webSearches, 1);
    assert.equal(report.estimatedCostMicros, 8_000);
  } finally {
    delete process.env.DINAR_VOICE_SAVINGS;
    delete process.env.DINAR_MEDIA_QUOTAS;
  }
});

test("MU-7 the provider's month adds its days, and neither another month nor another provider", async () => {
  const mine = eq(embeddingUsageDaily.endpoint, "MU7");
  await db.delete(embeddingUsageDaily).where(mine);
  for (const [provider, day, n] of [["A", "2001-01-31", 5], ["A", "2001-02-01", 10], ["A", "2001-02-09", 20], ["B", "2001-02-09", 40]] as const) await databaseAllowance("MU7", provider, n, 100, day);
  assert.equal(await monthUsed("MU7", "A", "2001-02-09"), 30);
  assert.equal(await monthUsed("MU7", "A", "2001-03-01"), 0);
  await db.delete(embeddingUsageDaily).where(mine);
});

test("MU-5 the report is for operators only", async () => {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  assert.equal((await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/admin/media-usage`)).status, 401);
  server.close();
});

test("MU-6 lean tools: only a subject nobody mentioned is left out; anything unclear keeps them all", () => {
  const all = modelToolDefinitions(undefined, ["BUYER", "SELLER"]);
  const lean = { DINAR_LEAN_TOOLS: "on" } as NodeJS.ProcessEnv;
  const names = (message: string, history: string[] = []) => relevantTools(all, message, history.map((body) => ({ body })), lean).map((tool) => tool.name);
  assert.equal(relevantTools(all, "ليش السما زرقا", [], {}), all, "off: the same list");
  const general = names("ليش السماء زرقاء");
  assert.ok(general.includes("searchListings") && general.includes("describeDinarCapabilities"));
  for (const name of ["readInventory", "readCart", "prepareNegotiationProposal", "searchDomains"]) assert.equal(general.includes(name), false, name);
  const size = (list: string[]) => JSON.stringify(all.filter((tool) => list.includes(tool.name))).length;
  console.log("LEAN_TOOLS_CHARS", JSON.stringify({ all: size(all.map((tool) => tool.name)), general: size(general) }));
  for (const [message, needed] of [
    ["وين وصل طلبي", "readFulfillment"], ["ضيف الأول للسلة", "prepareCartChange"], ["بدي أفاوضه", "prepareNegotiationProposal"], ["شو ناقص بالمخزون", "readInventory"],
    ["نزّل سعر الثلاجة لـ 200", "prepareBusinessListingAction"], ["اكتبلي إعلان لسيارتي", "prepareListingDraft"], ["اسأل البائع إذا متوفر", "prepareInquiryMessage"],
    ["كم بقي من حصتي", "readAiUsage"], ["شو سياسة الاسترجاع", "readPolicy"], ["بدي احجز موعد", "findConnectTools"], ["دورلي على دومين", "searchDomains"],
  ] as const) assert.ok(names(message).includes(needed), `${message} → ${needed}`);
  assert.ok(names("الثاني أحسن", ["ضيف الأول للسلة"]).includes("prepareCartChange"), "the talk before it counts");
  for (const unclear of ["what about mine", "شو صار بالكيا", "أكّد"]) assert.equal(names(unclear).length, all.length, unclear);
});
