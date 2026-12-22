/**
 * PR-A8: the Go/Pro gate for the Bird and the paid «روح بِع لي» gets a readiness check. Disposable local
 * PostgreSQL only; no provider, no network.
 *
 *  PR8-01 gate off: «off», whatever the plans; /readyz does not carry the field.
 *  PR8-02 gate on with Go and Pro only proposed: the market is reported (no_plan_available) and
 *         /readyz says so as a warning, without blocking traffic.
 *  PR8-03 gate on with Go owner-approved and for sale: the market is ready.
 *  PR8-04 the gate itself: a Free seller is refused with the plan text, a Go subscriber passes, and
 *         playing the Bird stays open to every registered account.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessSubscriptions, commercialPolicies, db, markets, pool, promotionProducts } from "@workspace/db";
import { account, request, server } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { DEFAULT_SUBSCRIPTION_PLANS_POLICY } from "../src/lib/subscription-plans";
import { premiumAdsAllowed, premiumAdsReadiness, PREMIUM_ADS_REFUSAL } from "../src/lib/premium-ads-gate";
import { serveAutomaticBird } from "../src/lib/ads/jassim-bird";
import { marketFor } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
after(async () => {
  server.close();
  await pool.end();
});
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const market = await marketFor({ actor: { activeMarketId: "JO" } } as never);
let version = 80_000;
async function plansPolicy(goActive: boolean) {
  const plans = structuredClone(DEFAULT_SUBSCRIPTION_PLANS_POLICY.plans);
  plans.DINAR_GO.status = goActive ? "ACTIVE" : "PROPOSED";
  plans.DINAR_PRO.status = "PROPOSED";
  await db.insert(commercialPolicies).values({
    id: randomUUID(), marketId: "JO", version: version++, effectiveFrom: new Date(Date.now() - 1_000),
    policy: { subscriptionPlans: { ...DEFAULT_SUBSCRIPTION_PLANS_POLICY, plans } },
  } as any);
}
await db.update(promotionProducts).set({ enabled: false }).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS")));
const goProduct = randomUUID();
await db.insert(promotionProducts).values({
  id: goProduct, marketId: "JO", name: "PR8 Go", productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION",
  priceMinor: 5_000, currencyCode: "JOD", durationDays: 30, businessEntitlements: ["AI_USAGE_BUSINESS_GO"], enabled: true,
} as any);
const gate = (on: boolean) => {
  if (on) process.env.DINAR_PREMIUM_ADS_GATE = "true";
  else delete process.env.DINAR_PREMIUM_ADS_GATE;
};

test("PR8-01 gate off: off", async () => {
  gate(false);
  await plansPolicy(false);
  assert.deepEqual(await premiumAdsReadiness(), { status: "off", marketsWithoutPlan: [] });
});

test("PR8-02 gate on, Go and Pro only proposed: the market is reported, traffic is not blocked", async () => {
  gate(true);
  await plansPolicy(false);
  const readiness = await premiumAdsReadiness();
  assert.equal(readiness.status, "no_plan_available");
  assert.ok(readiness.marketsWithoutPlan.includes("JO"), JSON.stringify(readiness));
  const ready = await request("/readyz");
  assert.equal(ready.data.checks.premiumAds, "no_plan_available", ready.raw);
  gate(false);
  const off = await request("/readyz");
  assert.equal("premiumAds" in off.data.checks, false, "with the gate off the probe reads exactly as before");
  assert.equal(off.data.status, ready.data.status, "the warning never changes readiness");
});

test("PR8-03 gate on, Go approved and for sale: the market is ready", async () => {
  gate(true);
  await plansPolicy(true);
  const readiness = await premiumAdsReadiness();
  assert.ok(!readiness.marketsWithoutPlan.includes("JO"), JSON.stringify(readiness));
  gate(false);
});

test("PR8-04 Free is refused with the plan text, Go passes, playing the Bird stays open", async () => {
  gate(true);
  try {
    const free = await account("pr8-free");
    const go = await account("pr8-go");
    await db.insert(businessSubscriptions).values({
      id: randomUUID(), userId: go.id, marketId: "JO", planId: goProduct, planNameSnapshot: "Go", priceMinorSnapshot: 5_000, currencyCodeSnapshot: "JOD",
      periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], planCodeSnapshot: "DINAR_GO",
      status: "ACTIVE", idempotencyKey: `pr8-${randomUUID()}`, currentPeriodStart: new Date(Date.now() - 1000), currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
    } as any);
    assert.equal(await premiumAdsAllowed(free.id, market), false);
    assert.equal(await premiumAdsAllowed(go.id, market), true);
    assert.match(PREMIUM_ADS_REFUSAL.JASSIM_BIRD_CAMPAIGN, /جاسم جو وجاسم برو/);
    process.env.DINAR_JASSIM_ADS = "true";
    const served = await serveAutomaticBird({ userId: free.id, market });
    assert.notEqual(served.status === "NONE" ? served.reason : null, "HIDDEN", "a Free account is never shut out of playing");
  } finally {
    gate(false);
  }
});
