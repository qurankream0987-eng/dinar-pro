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
import { birdCampaigns, promotionCampaigns, businessSubscriptions, commercialPolicies, db, markets, pool, promotionProducts } from "@workspace/db";
import { account, conversation, publish, request, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { DEFAULT_SUBSCRIPTION_PLANS_POLICY } from "../src/lib/subscription-plans";
import { BIRD_ONCE_USED_REFUSAL, birdCampaignAllowed, premiumAdsAllowed, premiumAdsReadiness, PREMIUM_ADS_REFUSAL } from "../src/lib/premium-ads-gate";
import { serveAutomaticBird } from "../src/lib/ads/jassim-bird";
import { wantsJassimPlan } from "../src/ai/intent";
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

test("PR8-05 a registered account without a plan buys ONE Bird campaign; the second asks for a plan (DINAR_BIRD_ONCE_FOR_REGISTERED)", async () => {
  gate(true);
  try {
    const free = await account("pr8-once");
    delete process.env.DINAR_BIRD_ONCE_FOR_REGISTERED;
    assert.equal((await birdCampaignAllowed(free.id, market)).allowed, false, "flag off: Go/Pro only, as before");
    process.env.DINAR_BIRD_ONCE_FOR_REGISTERED = "true";
    assert.deepEqual(await birdCampaignAllowed(free.id, market), { allowed: true, once: true });
    const listingId = await publish(free, `PR8 طائر ${randomUUID().slice(0, 4)}`, "5");
    const row = (status: string) => ({ id: randomUUID(), sellerId: free.id, marketId: "JO", listingId, status });
    const cancelled = row("CANCELLED");
    await db.insert(birdCampaigns).values(cancelled as any);
    assert.equal((await birdCampaignAllowed(free.id, market)).allowed, true, "a cancelled draft is not the one campaign");
    // A paid (live) campaign carries its promotion campaign, dates, price and reward (bird_campaigns_live_paid).
    const campaignId = randomUUID();
    await db.insert(promotionCampaigns).values({ id: campaignId, sellerId: free.id, marketId: "JO", subjectKind: "LISTING", listingId, currencyCode: "JOD", totalMinor: 500, itemsCount: 1, idempotencyKey: `pr8-once-${randomUUID()}` } as any);
    const first = { ...row("ACTIVE"), campaignId, startsAt: new Date(), endsAt: new Date(Date.now() + 3 * 86_400_000), priceMinor: 500, priceCurrency: "JOD", rewardKind: "COUPON", inventoryTotal: 3 };
    await db.insert(birdCampaigns).values(first as any);
    assert.deepEqual(await birdCampaignAllowed(free.id, market, first.id), { allowed: true, once: true }, "the one campaign itself is not counted against itself");
    assert.deepEqual(await birdCampaignAllowed(free.id, market), { allowed: false, message: BIRD_ONCE_USED_REFUSAL });
    // In the conversation: buying a second one shows the plans card with the plain reason.
    const chat = await conversation(free);
    const second = await turn(free, chat, "جاسم اشتري لي حملة جاسم الطائر");
    assert.match(JSON.stringify(second), /استخدمت حملة جاسم الطائر/);
    // A new registered account without a plan gets its one campaign's draft from the same words.
    const fresh = await account("pr8-once-first");
    await publish(fresh, `PR8 أول ${randomUUID().slice(0, 4)}`, "5");
    const draft = await turn(fresh, await conversation(fresh), "جاسم اشتري لي حملة جاسم الطائر");
    assert.doesNotMatch(JSON.stringify(draft), /متاح لمشتركي جاسم جو|استخدمت حملة/, JSON.stringify(draft).slice(0, 600));
    assert.equal((await db.select({ id: birdCampaigns.id }).from(birdCampaigns).where(and(eq(birdCampaigns.sellerId, fresh.id), eq(birdCampaigns.status, "DRAFT")))).length, 1, "its draft waits for the card's confirmation and payment");
  } finally {
    delete process.env.DINAR_BIRD_ONCE_FOR_REGISTERED;
    gate(false);
  }
});

test("PR8-06 «جاسم ادفع لي الاشتراك» asks for the plans card, whose buttons confirm each price", () => {
  for (const said of ["جاسم ادفع لي الاشتراك", "ادفع اشتراك جو", "جاسم جدد اشتراكي"]) assert.equal(wantsJassimPlan(said), true, said);
  for (const said of ["جاسم ادفع لي", "ادفع للبائع", "ما بدي اشترك"]) assert.equal(wantsJassimPlan(said), false, said);
});
