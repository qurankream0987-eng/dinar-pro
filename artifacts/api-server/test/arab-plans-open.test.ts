/** Go and Pro in every open Arab market (PURE MOCK of the provider: no network, no money). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { businessSubscriptions, commercialPolicies, db, markets, pool, promotionProducts, users } from "@workspace/db";
import { MARKET_MONTHLY_SPEND_MICROS } from "../src/lib/arab-markets-open";
import { openPlansInArabMarkets } from "../src/lib/arab-plans-open";
import { installWhopBilling, type WhopTransport } from "../src/lib/billing/whop";
import { businessPlans } from "../src/lib/business";
import { DEFAULT_COMMERCIAL_POLICY, getCommercialPolicy } from "../src/lib/commercial-policy";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { premiumAdsReadiness } from "../src/lib/premium-ads-gate";
import { startSubscriptionCheckout } from "../src/lib/subscription-checkout";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const USED = ["AE", "KW", "IQ", "QA", "OM"];
const before = await db.select().from(markets);
const policiesBefore = new Set((await db.select({ id: commercialPolicies.id }).from(commercialPolicies)).map((row) => row.id));
const productsBefore = new Set((await db.select({ id: promotionProducts.id }).from(promotionProducts)).map((row) => row.id));
const userId = randomUUID();
const sent: any[] = [];
const transport: WhopTransport = async ({ body }) => { sent.push(body); return { status: 201, json: { id: `ch_${sent.length}`, purchase_url: `https://sandbox.whop.com/checkout/ch_${sent.length}` } }; };
const uninstall = installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: `ws_${"ab12".repeat(16)}`, accountId: "biz_JassimTest", plans: { DINAR_GO: "plan_Go1", DINAR_PRO: "plan_Pro1" } } as any, transport);

after(async () => {
  uninstall();
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  for (const row of await db.select({ id: promotionProducts.id }).from(promotionProducts)) if (!productsBefore.has(row.id)) await db.delete(promotionProducts).where(eq(promotionProducts.id, row.id));
  for (const row of await db.select({ id: commercialPolicies.id }).from(commercialPolicies)) if (!policiesBefore.has(row.id)) await db.delete(commercialPolicies).where(eq(commercialPolicies.id, row.id));
  for (const row of before) await db.update(markets).set({ isActive: row.isActive, status: row.status }).where(eq(markets.id, row.id));
  await pool.end();
});

// Five open markets: two ready, one the provider refuses, one without a spending guard, one where an operator retired Go.
await db.update(markets).set({ isActive: false, status: "COMING_SOON" });
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(inArray(markets.id, USED));
const spend = (limitMicros: number | null) => ({ ...DEFAULT_COMMERCIAL_POLICY.aiUsage, spend: { ...DEFAULT_COMMERCIAL_POLICY.aiUsage.spend, global: { ...DEFAULT_COMMERCIAL_POLICY.aiUsage.spend.global, limitMicros } } });
await appendCommercialPolicy({ marketId: "JO", policy: { subscriptionPlans: DEFAULT_COMMERCIAL_POLICY.subscriptionPlans }, actorId: null });
const retired = structuredClone(DEFAULT_COMMERCIAL_POLICY.subscriptionPlans);
retired.plans.DINAR_GO.status = "RETIRED";
for (const id of USED)
  await appendCommercialPolicy({ marketId: id, policy: { aiUsage: spend(id === "QA" ? null : MARKET_MONTHLY_SPEND_MICROS), subscriptionPlans: id === "OM" ? retired : DEFAULT_COMMERCIAL_POLICY.subscriptionPlans }, actorId: null });
const marketOf = async (id: string) => ({ ...(await db.select().from(markets).where(eq(markets.id, id)))[0]!, operationMode: "FULL" }) as any;

test("AP-1 without the approved prices switch nothing is written", async () => {
  delete process.env.DINAR_APPROVED_PRICES;
  assert.equal(await openPlansInArabMarkets(), undefined);
});

test("AP-2 Go 10 USD and Pro 20 USD where they can be sold; the others are named, and a second run adds nothing", async () => {
  process.env.DINAR_APPROVED_PRICES = "true";
  assert.deepEqual(await openPlansInArabMarkets(), { added: ["AE", "KW"], providerRefuses: ["IQ"], noSpendGuard: ["QA"], operatorDecided: ["OM"] });
  const version = (await getCommercialPolicy("AE")).version;
  assert.deepEqual((await openPlansInArabMarkets())!.added, []);
  assert.equal((await getCommercialPolicy("AE")).version, version, "no new policy version");
  for (const id of ["AE", "KW"]) {
    const plans = (await businessPlans(await marketOf(id))).filter((plan) => plan.planCode !== null);
    assert.deepEqual(plans.map((plan) => [plan.planCode, plan.priceLabel, plan.planStatus]).sort(), [["DINAR_GO", "10.00 USD", "ACTIVE"], ["DINAR_PRO", "20.00 USD", "ACTIVE"]], id);
  }
  assert.equal((await getCommercialPolicy("AE")).aiUsage.spend.global.limitMicros, MARKET_MONTHLY_SPEND_MICROS, "the spending guard is kept");
});

test("AP-3 a buyer in the new market reaches the provider's page for the same plan", async () => {
  await db.insert(users).values({ id: userId, displayName: "مشترٍ تجريبي", normalizedPhone: `+97150${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, passwordHash: "x", activeMarketId: "AE", accountCountry: "AE", phoneCountryCode: "+971", phoneNumber: "500000000", city: "دبي", status: "ACTIVE" } as any);
  const market = await marketOf("AE");
  const go = (await businessPlans(market)).find((plan) => plan.planCode === "DINAR_GO")!;
  const started = await startSubscriptionCheckout({ actorId: userId, market, planId: go.id, idempotencyKey: `ap-${randomUUID()}` });
  assert.equal(sent.at(-1).variant_id, "plan_Go1");
  assert.match(started.checkout.checkoutUrl, /^https:\/\/sandbox\.whop\.com\//);
});

test("AP-4 readiness names the markets left without a plan, not the one the provider refuses", async () => {
  process.env.DINAR_PREMIUM_ADS_GATE = "true";
  assert.deepEqual((await premiumAdsReadiness()).marketsWithoutPlan, ["OM", "QA"]);
});
