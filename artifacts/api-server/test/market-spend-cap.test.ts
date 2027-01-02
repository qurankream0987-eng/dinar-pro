/** 50 USD a month for the model in each Arab market but Jordan, each on its own counter (no model is called). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { commercialPolicies, db, markets, pool, users } from "@workspace/db";
import { aiSpendSummary, spendScopeOf } from "../src/lib/ai-spend";
import { reserveAiUsage } from "../src/lib/ai-usage";
import { ensureMarketSpendCaps, marketSpendStatus, MARKET_MONTHLY_SPEND_MICROS } from "../src/lib/arab-markets-open";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { DEFAULT_COMMERCIAL_POLICY, getCommercialPolicy } from "../src/lib/commercial-policy";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const policiesBefore = new Set((await db.select({ id: commercialPolicies.id }).from(commercialPolicies)).map((row) => row.id));
const people: string[] = [];
after(async () => {
  for (const row of await db.select({ id: commercialPolicies.id }).from(commercialPolicies)) if (!policiesBefore.has(row.id)) await db.delete(commercialPolicies).where(eq(commercialPolicies.id, row.id));
  await pool.end();
});
const usage = DEFAULT_COMMERCIAL_POLICY.aiUsage;
const withLimit = (limitMicros: number | null, hold = usage.spend.holdMicros.TEXT_REQUEST) =>
  ({ ...usage, spend: { ...usage.spend, global: { ...usage.spend.global, limitMicros }, holdMicros: { ...usage.spend.holdMicros, TEXT_REQUEST: hold } } });
const ask = async (marketId: string) => {
  const userId = randomUUID();
  people.push(userId);
  await db.insert(users).values({ id: userId, displayName: "سقف السوق (اختبار)", normalizedPhone: `+96278${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, passwordHash: "x", activeMarketId: marketId, accountCountry: "JO", phoneCountryCode: "+962", phoneNumber: `78${Math.floor(1_000_000 + Math.random() * 8_999_999)}` } as any);
  const [market] = await db.select().from(markets).where(eq(markets.id, marketId));
  return reserveAiUsage({ owner: { kind: "USER", userId, market: market as any }, resource: "TEXT_REQUEST", idempotencyKey: `cap:${randomUUID()}` });
};

test("MC-1 a billion-dollar guard becomes 50 a month; Jordan, a smaller cap and a market never started are kept", async () => {
  await appendCommercialPolicy({ marketId: "JO", policy: { aiUsage: withLimit(200_000_000) }, actorId: null });
  for (const id of ["SA", "AE", "KW"]) await appendCommercialPolicy({ marketId: id, policy: { aiUsage: withLimit(1_000_000_000_000_000) }, actorId: null });
  const small = withLimit(20_000_000);
  small.spend.global.period = { kind: "CALENDAR_MONTH", timeZone: "UTC" };
  await appendCommercialPolicy({ marketId: "QA", policy: { aiUsage: small }, actorId: null });
  await appendCommercialPolicy({ marketId: "OM", policy: { aiUsage: withLimit(null) }, actorId: null });
  assert.equal(await marketSpendStatus(), "over_cap");
  const capped = await ensureMarketSpendCaps();
  assert.equal(await marketSpendStatus(), "capped");
  for (const id of ["SA", "AE", "KW"]) assert.ok(capped.includes(id), id);
  for (const id of ["JO", "QA", "OM"]) assert.ok(!capped.includes(id), id);
  assert.deepEqual((await getCommercialPolicy("SA")).aiUsage.spend.global, { period: { kind: "CALENDAR_MONTH", timeZone: "UTC" }, limitMicros: MARKET_MONTHLY_SPEND_MICROS });
  assert.equal((await getCommercialPolicy("JO")).aiUsage.spend.global.limitMicros, 200_000_000);
  assert.deepEqual(await ensureMarketSpendCaps(), [], "a second start writes nothing");
});

test("MC-2 a market that used its cap stops alone: another market and Jordan go on", async () => {
  assert.deepEqual([spendScopeOf("JO"), spendScopeOf("SA"), spendScopeOf(undefined)], ["spend:global", "spend:market:SA", "spend:global"]);
  const sa = (await getCommercialPolicy("SA")).aiUsage;
  // Each question holds 30 dollars here, so the second one does not fit under 50.
  const big = { ...sa, spend: { ...sa.spend, holdMicros: { ...sa.spend.holdMicros, TEXT_REQUEST: 30_000_000 } } };
  for (const id of ["SA", "AE"]) await appendCommercialPolicy({ marketId: id, policy: { aiUsage: big }, actorId: null });
  assert.equal((await ask("SA")).ok, true);
  const refused = await ask("SA");
  assert.equal(refused.ok === false && refused.reason, "GLOBAL_SPEND_EXHAUSTED");
  assert.equal((await ask("AE")).ok, true, "the Emirates count their own money");
  assert.equal((await ask("JO")).ok, true, "Jordan is not touched");
  assert.equal((await aiSpendSummary(big, new Date(), "SA")).global.reservedMicros, 30_000_000);
});
