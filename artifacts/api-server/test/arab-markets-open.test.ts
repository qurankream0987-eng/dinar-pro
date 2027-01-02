/** Opening every Arab market in one owner action (2026-12-29). Local database only; no network, no money. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { db, markets, pool, promotionProducts, users } from "@workspace/db";
import { convertedAdPriceMinor } from "../src/lib/ads/sandbox-ad-prices";
import { MARKET_MONTHLY_SPEND_MICROS, openArabMarkets } from "../src/lib/arab-markets-open";
import { getCommercialPolicy, startedMarkets } from "../src/lib/commercial-policy";
import { marketLegalCapabilityOverview } from "../src/lib/d16-readiness";
import { ARAB_MARKET_IDS } from "../src/lib/market-technical-readiness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const ENV = { ...process.env, DINAR_APPROVED_PRICES: "true" };
const adminId = randomUUID();
await db.insert(users).values({ id: adminId, displayName: "مدير تجريبي", role: "ADMIN", normalizedPhone: `+96279${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, passwordHash: "x", activeMarketId: "JO", phoneCountryCode: "+962", accountCountry: "JO", phoneNumber: `079${Math.floor(1_000_000 + Math.random() * 8_999_999)}` } as any);
const before = await db.select({ id: markets.id, status: markets.status, isActive: markets.isActive }).from(markets).where(inArray(markets.id, [...ARAB_MARKET_IDS]));
await db.update(markets).set({ status: "COMING_SOON", isActive: false }).where(inArray(markets.id, ARAB_MARKET_IDS.filter((id) => id !== "JO")));
after(async () => {
  await db.delete(promotionProducts).where(and(inArray(promotionProducts.marketId, ARAB_MARKET_IDS.filter((id) => id !== "JO")), like(promotionProducts.id, "sandbox-ad-%")));
  for (const row of before) await db.update(markets).set({ status: row.status, isActive: row.isActive }).where(eq(markets.id, row.id));
  await pool.end();
});

test("AO-1 a JOD price converts to a price a person reads easily, never below one step", () => {
  assert.equal(convertedAdPriceMinor(1.5, 5.289139, 2), 800, "7.93 riyals become 8.00");
  assert.equal(convertedAdPriceMinor(1, 0.4337, 3), 400, "0.434 dinars become 0.400");
  assert.equal(convertedAdPriceMinor(30, 5.179831, 2), 15500, "155.39 dirhams become 155");
  assert.equal(convertedAdPriceMinor(3, 76.00845, 2), 22800, "228.03 Egyptian pounds become 228");
  assert.equal(convertedAdPriceMinor(3, 4.414668, 3), 13200, "13.24 Tunisian dinars become 13.200");
  assert.equal(convertedAdPriceMinor(0.01, 0.5, 3), 100, "never below a tenth of a unit");
});

test("AO-2 opens every Arab market, shares Jordan's AI policy under a cap of its own, writes converted prices and records no legal approval", async () => {
  const present = before.map((row) => row.id);
  assert.ok(present.includes("SA") && present.includes("EG") && present.includes("IQ"), "the seed holds the Arab markets");
  const jordanBefore = (await getCommercialPolicy("JO")).aiUsage;
  const report = await openArabMarkets(adminId, ENV);
  assert.ok(report.opened.includes("SA") && report.opened.includes("EG"));
  const open = await db.select().from(markets).where(inArray(markets.id, present));
  assert.ok(open.every((row) => row.isActive && ["ACTIVE", "LIMITED"].includes(row.status)), "all open");

  const jordan = (await getCommercialPolicy("JO")).aiUsage;
  assert.deepEqual(jordan, jordanBefore, "Jordan's own policy is left as it is");
  for (const id of ["SA", "EG", "IQ"]) {
    const ai = (await getCommercialPolicy(id)).aiUsage;
    assert.deepEqual(ai.spend.global, { period: { kind: "CALENDAR_MONTH", timeZone: "UTC" }, limitMicros: MARKET_MONTHLY_SPEND_MICROS }, `${id}: 50 USD a month`);
    assert.deepEqual(ai.tiers, jordan.tiers, `${id} keeps the plan allowances`);
  }
  assert.ok((await startedMarkets(["SA", "EG"]))?.has("SA"), "a market with the guard counts as started");

  assert.ok(report.adPrices.SA > 0, "Saudi Arabia gets the table in riyals");
  const [featured] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, "sandbox-ad-featured-3d-sa"));
  assert.equal(featured?.currencyCode, "SAR");
  assert.equal(featured?.priceMinor, 800);
  assert.ok(report.adPricesNoProviderCurrency.includes("IQ"), "Iraq: blocked country and currency the provider does not take");
  assert.ok(report.adPrices.EG > 0, "Egypt gets the table in pounds at the fixed rate");
  const [egypt] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, "sandbox-ad-featured-7d-eg"));
  assert.equal(egypt?.currencyCode, "EGP");
  assert.equal(egypt?.priceMinor, 22800);
  assert.deepEqual(report.adPricesNoRate, [], "every currency the provider takes has a rate");

  const legal = await marketLegalCapabilityOverview("SA");
  assert.equal(legal.capabilities.find((c) => c.capability === "ELECTRONIC_PAYMENT")?.enabled, false, "electronic payment stays closed");
  assert.equal(report.electronicPaymentStillWaitsOnLegal, true);
});

test("AO-3 running it again changes nothing", async () => {
  const report = await openArabMarkets(adminId, ENV);
  assert.deepEqual(report.opened, []);
  assert.deepEqual(report.spendUnified, []);
  assert.equal(report.adPrices.SA, 0);
});

test("AO-4 without DINAR_APPROVED_PRICES no price is written", async () => {
  await db.delete(promotionProducts).where(and(eq(promotionProducts.marketId, "AE"), like(promotionProducts.id, "sandbox-ad-%")));
  const report = await openArabMarkets(adminId, { ...process.env, DINAR_APPROVED_PRICES: "", DINAR_SANDBOX_PAYMENTS: "" });
  assert.equal(report.adPrices.AE ?? 0, 0);
});
