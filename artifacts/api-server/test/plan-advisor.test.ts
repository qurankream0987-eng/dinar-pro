/**
 * Contextual Plan Advisor PR-1..3 (flag DINAR_PLAN_ADVISOR): which plan is suggested for a spent
 * allowance, approved limits only, nothing unbuilt or inactive offered as paid, once per trigger per
 * day, 7 days of silence after «ليس الآن», and the card inside the refusal turn. Disposable loopback
 * database; no model, no provider, no payment.
 */
process.env.DINAR_PLAN_ADVISOR = "true";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessSubscriptions, commercialPolicies, db, planAdvisorDailyStats, planAdvisorState, promotionProducts, users } from "@workspace/db";
import { readFile } from "node:fs/promises";
import app from "../src/app";
import { marketFor } from "../src/lib/markets";
import { AI_RESOURCE_LABELS, DEFAULT_AI_USAGE_POLICY } from "../src/lib/ai-usage-policy";
import { DEFAULT_SUBSCRIPTION_PLANS_POLICY } from "../src/lib/subscription-plans";
import type { AiUsageOwner, AiUsageRefusal } from "../src/lib/ai-usage";
import { aiUsagePolicyFor, aiUsageSummary, periodForTier, reserveAiUsage, settleAiUsage } from "../src/lib/ai-usage";
import { plansCardView } from "../src/ai/usage-turn";
import { claimPlanSuggestion, dismissPlanSuggestion, planCardForRefusal, recommendPlanForFeature, recommendPlanForRefusal } from "../src/lib/plan-advisor";
import { executeCommerceTurn } from "../src/ai/commerce-turn";
import { assertPremiumAdProductAllowed, premiumAdsAllowed, PremiumAdsPlanRequired, PREMIUM_ADS_REFUSAL } from "../src/lib/premium-ads-gate";
import { approveBirdCampaign, BirdError, createBirdDraft } from "../src/lib/ads/jassim-bird";
import { premiumAdsRefusalTurn } from "../src/ai/premium-ads-turn";
import { recommendPlanForPremiumAds } from "../src/lib/plan-advisor";
import { GUEST_BIRD_SIGNUP_MESSAGE } from "../src/ai/jassim-bird-turn";
import { usageRefusalTurn } from "../src/ai/smart-turn";
import { PLAN_HINT_MARKER } from "../src/ai/usage-turn";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
const market = await marketFor({ actor: { activeMarketId: "JO" } } as never);
const renewsAt = new Date(Date.now() + 86_400_000);
const refusal = (tier: AiUsageRefusal["tier"], reason: AiUsageRefusal["reason"] = "USER_ALLOWANCE_EXHAUSTED", resource: AiUsageRefusal["resource"] = "TEXT_REQUEST"): AiUsageRefusal =>
  ({ ok: false, reason, resource, tier, renewsAt });
const user = (): AiUsageOwner => ({ kind: "USER", userId: `pa-${randomUUID()}`, market });
const guest = (): AiUsageOwner => ({ kind: "GUEST", guestKey: `guest:pa-${randomUUID()}`, market });
const versions: number[] = [];

async function setPolicy(options: { approved: boolean; goActive: boolean; proActive: boolean; proSameAsGo?: boolean; freeDaily?: number }) {
  const version = 70_000 + versions.length;
  versions.push(version);
  const tiers = structuredClone(DEFAULT_AI_USAGE_POLICY.tiers);
  if (options.proSameAsGo) tiers.BUSINESS_PRO = structuredClone(tiers.BUSINESS_GO);
  if (options.freeDaily !== undefined) tiers.FREE.requests.TEXT_REQUEST = options.freeDaily;
  const plans = structuredClone(DEFAULT_SUBSCRIPTION_PLANS_POLICY.plans);
  plans.DINAR_GO.status = options.goActive ? "ACTIVE" : "PROPOSED";
  plans.DINAR_PRO.status = options.proActive ? "ACTIVE" : "PROPOSED";
  const { routing: _routing, ...aiUsage } = {
    ...DEFAULT_AI_USAGE_POLICY,
    approved: options.approved,
    tiers,
    ...(options.freeDaily !== undefined ? { tierPeriods: { FREE: { kind: "CALENDAR_DAY" as const, timeZone: "UTC" } } } : {}),
  };
  await db.insert(commercialPolicies).values({
    id: randomUUID(),
    marketId: "JO",
    version,
    // Explicitly in the past: the column default is the database clock (microseconds), which can be
    // a fraction of a millisecond after the app's own «now» in the very next read.
    effectiveFrom: new Date(Date.now() - 1_000),
    policy: { aiUsage, subscriptionPlans: { ...DEFAULT_SUBSCRIPTION_PLANS_POLICY, plans } },
  });
}

await test("setup: Go and Pro products exist in JO (test configuration only)", async () => {
  await db.update(promotionProducts).set({ enabled: false }).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS")));
  for (const [name, priceMinor, key] of [["Go", 5_000, "AI_USAGE_BUSINESS_GO"], ["Pro", 15_000, "AI_USAGE_BUSINESS_PRO"]] as const)
    await db.insert(promotionProducts).values({
      id: randomUUID(), marketId: "JO", name: `Plan advisor ${name}`, productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION",
      priceMinor, currencyCode: "JOD", durationDays: 30, businessEntitlements: [key], enabled: true,
    });
});

await test("PA-1 defaults (unapproved quotas, proposed plans): Guest→Free only; no paid plan, no numbers", async () => {
  await setPolicy({ approved: false, goActive: false, proActive: false });
  const free = await recommendPlanForRefusal(refusal("GUEST"), market);
  assert.equal(free?.targetTier, "FREE");
  assert.equal(free?.action.kind, "REGISTER");
  assert.equal(free?.priceLabel, "مجانًا");
  assert.deepEqual(free?.limits, [], "no unapproved numbers on the card");
  assert.match(free?.limitsNote ?? "", /قيد الاعتماد/u);
  assert.equal(free?.dismiss.label, "ليس الآن");
  assert.equal(await recommendPlanForRefusal(refusal("FREE"), market), null, "a proposed Go is never offered as paid");
  assert.equal(await recommendPlanForRefusal(refusal("FREE", "GLOBAL_BUDGET_EXHAUSTED"), market), null, "a platform pause is not sold as a plan");
  assert.equal(await recommendPlanForRefusal(refusal("FREE", "ACCOUNT_SPEND_EXHAUSTED"), market), null);
  assert.equal(await recommendPlanForRefusal(refusal("BUSINESS_PRO"), market), null, "nothing above Pro");
});

await test("PA-2 approved quotas and an active Go: Free→Go with the server price and approved limits; no pay button", async () => {
  await setPolicy({ approved: true, goActive: true, proActive: false });
  const go = await recommendPlanForRefusal(refusal("FREE"), market);
  assert.equal(go?.targetTier, "BUSINESS_GO");
  assert.equal(go?.priceLabel, "5.000 JOD لكل 30 يومًا");
  assert.deepEqual(go?.action, { kind: "SEND", label: "قارن الباقات", message: "اعرض الباقات" }, "the only action is the plan comparison");
  assert.equal(go?.limits[0]?.value, `${DEFAULT_AI_USAGE_POLICY.tiers.BUSINESS_GO.requests.TEXT_REQUEST} شهريًا`);
  assert.equal(go?.limitsNote, undefined);
  assert.match(go?.note ?? "", /لا دفع من هنا/u);
  assert.equal(await recommendPlanForRefusal(refusal("BUSINESS_GO"), market), null, "Pro is proposed: not offered");
  const image = await recommendPlanForRefusal(refusal("FREE", "USER_ALLOWANCE_EXHAUSTED", "IMAGE_UNDERSTANDING"), market);
  assert.deepEqual(image?.limits.map((item) => item.label), [AI_RESOURCE_LABELS.TEXT_REQUEST, AI_RESOURCE_LABELS.IMAGE_UNDERSTANDING]);
});

await test("PA-3 Go→Pro only when Pro is active and actually gives more", async () => {
  await setPolicy({ approved: true, goActive: true, proActive: true });
  assert.equal((await recommendPlanForRefusal(refusal("BUSINESS_GO"), market))?.targetTier, "BUSINESS_PRO");
  assert.equal((await recommendPlanForRefusal(refusal("BUSINESS_GO", "TOKEN_ALLOWANCE_EXHAUSTED"), market))?.limits.at(-1)?.label, "معالجة الذكاء (الرموز)");
  await setPolicy({ approved: true, goActive: true, proActive: true, proSameAsGo: true });
  assert.equal(await recommendPlanForRefusal(refusal("BUSINESS_GO"), market), null, "Pro with the same allowance is not a solution");
});

await test("PA-4 frequency: once per trigger per UTC day; «ليس الآن» silences it for 7 days", async () => {
  const owner = user();
  const day = new Date("2026-12-21T08:00:00Z");
  const at = (days: number, hours = 0) => new Date(day.getTime() + days * 86_400_000 + hours * 3_600_000);
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", day), true);
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(0, 10)), false, "same UTC day");
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_NEAR", at(0, 10)), true, "each trigger has its own slot");
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(1)), true, "next day");
  await dismissPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(1, 1));
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(3)), false, "dismissed");
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(8)), false, "still inside 7 days of the dismissal");
  assert.equal(await claimPlanSuggestion(owner, "QUOTA_EXHAUSTED", at(8, 2)), true, "after 7 days");
  const [row] = await db.select().from(planAdvisorState).where(eq(planAdvisorState.subjectKey, `user:${(owner as { userId: string }).userId}`)).limit(1);
  assert.deepEqual(Object.keys(row!).sort(), ["dismissedUntil", "lastShownOn", "subjectKey", "trigger", "updatedAt"], "keys and dates only");
  const parallel = user();
  const claims = await Promise.all(Array.from({ length: 6 }, () => claimPlanSuggestion(parallel, "QUOTA_EXHAUSTED")));
  assert.equal(claims.filter(Boolean).length, 1, "parallel turns show the card once");
});

await test("PA-5 the refusal turn: reason always, card once a day, no text plan hint while the advisor is on", async () => {
  await setPolicy({ approved: true, goActive: true, proActive: false });
  const owner = user();
  const ownerId = (owner as { userId: string }).userId;
  const first = (await usageRefusalTurn(refusal("FREE"), owner, randomUUID(), market as never, ownerId)).result as { prompt: string; advice: Record<string, unknown> };
  assert.match(first.prompt, /وصلت إلى حد/u, "the reason is shown");
  assert.ok(!first.prompt.includes(PLAN_HINT_MARKER), "the card replaces the text hint");
  assert.equal((first.advice.planRecommendation as { targetTier: string }).targetTier, "BUSINESS_GO");
  assert.equal(first.advice.modelStatus, "USAGE_LIMIT");
  const second = (await usageRefusalTurn(refusal("FREE"), owner, randomUUID(), market as never, ownerId)).result as { prompt: string; advice: Record<string, unknown> };
  assert.match(second.prompt, /وصلت إلى حد/u, "the reason stays");
  assert.equal(second.advice.planRecommendation, undefined, "no second card the same day");
  assert.equal((await planCardForRefusal(refusal("GUEST"), guest()))?.targetTier, "FREE", "a visitor is offered the free account");
});

await test("PA-6 «ليس الآن» endpoint: guest or account, known triggers only; 404 with the advisor off", async () => {
  const ok = await fetch(`${base}/ai/plan-advisor/dismiss`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trigger: "QUOTA_EXHAUSTED" }) });
  assert.equal(ok.status, 200);
  const until = Date.parse((await ok.json()).dismissedUntil);
  assert.ok(Math.abs(until - (Date.now() + 7 * 86_400_000)) < 60_000);
  const bad = await fetch(`${base}/ai/plan-advisor/dismiss`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trigger: "PAY_NOW" }) });
  assert.equal(bad.status, 400);
  process.env.DINAR_PLAN_ADVISOR = "false";
  try {
    const off = await fetch(`${base}/ai/plan-advisor/dismiss`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trigger: "QUOTA_EXHAUSTED" }) });
    assert.equal(off.status, 404);
    assert.equal(await planCardForRefusal(refusal("GUEST"), guest()), undefined, "no card with the advisor off");
  } finally {
    process.env.DINAR_PLAN_ADVISOR = "true";
  }
});

await test("PA-7 per-tier period: Free counts per UTC day while Go and Pro count per month", async () => {
  await setPolicy({ approved: true, goActive: true, proActive: false, freeDaily: 2 });
  const policy = await aiUsagePolicyFor(market);
  assert.equal(periodForTier(policy, "FREE").kind, "CALENDAR_DAY");
  assert.equal(periodForTier(policy, "BUSINESS_GO").kind, "CALENDAR_MONTH", "unlisted tiers keep the policy period");
  assert.equal(periodForTier(policy, "BUSINESS_PRO").kind, "CALENDAR_MONTH");
  const userId = `pa-${randomUUID()}`;
  const digits = String(Date.now()).slice(-7);
  await db.insert(users).values({
    id: userId, displayName: "حساب اختبار المستشار", phoneCountryCode: "+962", phoneNumber: `79${digits}`, normalizedPhone: `+96279${digits}`,
    accountCountry: "JO", activeMarketId: "JO", passwordHash: "x", phoneVerified: true,
  });
  const owner: AiUsageOwner = { kind: "USER", userId, market };
  const summary = await aiUsageSummary(owner);
  assert.equal(summary.period.kind, "CALENDAR_DAY");
  const midnight = new Date(); midnight.setUTCHours(24, 0, 0, 0);
  assert.equal(Date.parse(summary.period.renewsAt), midnight.getTime(), "a Free allowance renews at the next UTC midnight");
  for (let index = 0; index < 2; index += 1) {
    const reserved = await reserveAiUsage({ owner, resource: "TEXT_REQUEST", idempotencyKey: `pa7-${randomUUID()}` });
    assert.equal(reserved.ok, true, JSON.stringify(reserved));
    if (reserved.ok) await settleAiUsage(reserved.reservation.id, { outcome: "SUCCESS", providerCalls: 1, inputTokens: 100, outputTokens: 20 });
  }
  const refused = await reserveAiUsage({ owner, resource: "TEXT_REQUEST", idempotencyKey: `pa7-${randomUUID()}` });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.reason, "USER_ALLOWANCE_EXHAUSTED");
    assert.equal(refused.renewsAt.getTime(), midnight.getTime(), "the refusal names tomorrow, not next month");
  }
  const plans = await plansCardView(`pa-${randomUUID()}`, market as never);
  assert.deepEqual(plans.tiers.map((tier) => [tier.tier, tier.periodLabel]), [["FREE", "يوميًا"], ["BUSINESS_GO", "شهريًا"], ["BUSINESS_PRO", "شهريًا"]]);
  const card = await recommendPlanForRefusal(refused as AiUsageRefusal, market);
  assert.equal(card?.limits[0]?.value, `${DEFAULT_AI_USAGE_POLICY.tiers.BUSINESS_GO.requests.TEXT_REQUEST} شهريًا`, "the card states the target plan's own period");
});

await test("PA-8 context trigger: the advanced market pulse suggests the cheapest active plan that grants it, once a day", async () => {
  const go = and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.name, "Plan advisor Go"));
  const pro = and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.name, "Plan advisor Pro"));
  await db.update(promotionProducts).set({ businessEntitlements: ["AI_USAGE_BUSINESS_GO", "MARKET_PULSE_ADVANCED"] }).where(go);
  await db.update(promotionProducts).set({ businessEntitlements: ["AI_USAGE_BUSINESS_PRO", "MARKET_PULSE_ADVANCED"] }).where(pro);
  await setPolicy({ approved: true, goActive: false, proActive: false });
  assert.equal(await recommendPlanForFeature("PULSE_ADVANCED", "MARKET_PULSE_ADVANCED", market), null, "no active plan: nothing offered as paid");
  await setPolicy({ approved: true, goActive: false, proActive: true });
  assert.equal((await recommendPlanForFeature("PULSE_ADVANCED", "MARKET_PULSE_ADVANCED", market))?.targetTier, "BUSINESS_PRO", "only Pro is active");
  await setPolicy({ approved: true, goActive: true, proActive: true });
  const card = await recommendPlanForFeature("PULSE_ADVANCED", "MARKET_PULSE_ADVANCED", market);
  assert.equal(card?.targetTier, "BUSINESS_GO", "the cheapest plan that grants it");
  assert.equal(card?.priceLabel, "5.000 JOD لكل 30 يومًا");
  assert.equal(card?.action.kind, "SEND");
  assert.equal(card?.dismiss.trigger, "PULSE_ADVANCED");
  assert.equal(await recommendPlanForFeature("PULSE_ADVANCED", "BUSINESS_REPORTING", market), null, "an unbuilt business tool is never offered");

  const actorId = `pa-${randomUUID()}`;
  const ask = () => executeCommerceTurn({ conversationId: randomUUID(), message: "نبض السوق قارن الطلب بالاسبوع الماضي", actorId, market } as never);
  const first = (await ask())?.result as { surface: string; prompt: string; advice: Record<string, unknown> };
  assert.equal(first.surface, "ADVICE");
  assert.match(first.prompt, /غير مشمول في حسابك/u);
  assert.ok(!first.prompt.includes("بزنس"), "no wrong plan named in the text");
  assert.equal((first.advice.planRecommendation as { targetTier: string }).targetTier, "BUSINESS_GO");
  const second = (await ask())?.result as { prompt: string; advice: Record<string, unknown> };
  assert.match(second.prompt, /غير مشمول في حسابك/u, "the notice stays");
  assert.equal(second.advice.planRecommendation, undefined, "no second card the same day");
  const ok = await fetch(`${base}/ai/plan-advisor/dismiss`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trigger: "PULSE_ADVANCED" }) });
  assert.equal(ok.status, 200, "the new trigger can be dismissed");
});

async function insertUser(label: string) {
  const id = `pa-${randomUUID()}`;
  const digits = String(Date.now() + Math.floor(Math.random() * 1_000_000)).slice(-7);
  await db.insert(users).values({
    id, displayName: `حساب ${label}`, phoneCountryCode: "+962", phoneNumber: `78${digits}`, normalizedPhone: `+96278${digits}`,
    accountCountry: "JO", activeMarketId: "JO", passwordHash: "x", phoneVerified: true,
  });
  return id;
}

await test("PA-10 premium ads gate: Bird campaigns and paid «روح بِع لي» are Go/Pro only; normal promotion stays open", async () => {
  await setPolicy({ approved: true, goActive: true, proActive: true });
  const free = await insertUser("مجاني");
  const go = await insertUser("جو");
  const [goProduct] = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.name, "Plan advisor Go"))).limit(1);
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId: go, marketId: "JO", planId: goProduct!.id, planNameSnapshot: "Go", priceMinorSnapshot: 5_000, currencyCodeSnapshot: "JOD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1,
    entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: `pa10-${randomUUID()}`, currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
  const previous = process.env.DINAR_PREMIUM_ADS_GATE;
  try {
    delete process.env.DINAR_PREMIUM_ADS_GATE;
    assert.equal(await premiumAdsAllowed(free, market), true, "gate off by default: nothing changes");
    await assertPremiumAdProductAllowed(free, market, "DEMAND_CAPTURE");
    await assert.rejects(createBirdDraft({ actorId: free, market: market as never, listingId: randomUUID() }), (error: unknown) => error instanceof BirdError && error.status === 404);

    process.env.DINAR_PREMIUM_ADS_GATE = "true";
    assert.equal(await premiumAdsAllowed(free, market), false);
    assert.equal(await premiumAdsAllowed(go, market), true, "a live Go subscription");
    await assert.rejects(assertPremiumAdProductAllowed(free, market, "DEMAND_CAPTURE"), (error: unknown) => error instanceof PremiumAdsPlanRequired && error.status === 403);
    await assertPremiumAdProductAllowed(go, market, "DEMAND_CAPTURE");
    for (const type of ["FEATURED_LISTING", "SPONSORED_SEARCH", "HERO_BANNER", "SIDEBAR_AD", "VIP_LISTING"])
      await assertPremiumAdProductAllowed(free, market, type); // every other paid promotion stays open to Free
    await assert.rejects(
      createBirdDraft({ actorId: free, market: market as never, listingId: randomUUID() }),
      (error: unknown) => error instanceof BirdError && error.status === 403 && error.code === "PREMIUM_ADS_PLAN_REQUIRED",
      "checked before anything is created",
    );
    await assert.rejects(createBirdDraft({ actorId: go, market: market as never, listingId: randomUUID() }), (error: unknown) => error instanceof BirdError && error.status === 404, "Go passes the gate (then ownership)");
    const refused = await approveBirdCampaign({ actorId: free, market: market as never, id: randomUUID() });
    assert.deepEqual(refused, { status: "REFUSED", code: "PREMIUM_ADS_PLAN_REQUIRED", message: PREMIUM_ADS_REFUSAL.JASSIM_BIRD_CAMPAIGN }, "no charge without Go/Pro");

    assert.equal((await recommendPlanForPremiumAds("حملات جاسم الطائر", market))?.targetTier, "BUSINESS_GO", "the cheapest of Go/Pro");
    const first = (await premiumAdsRefusalTurn("GO_SELL_PAID", "commerce", free, market as never)).result as { prompt: string; advice: Record<string, unknown> };
    assert.equal(first.prompt, PREMIUM_ADS_REFUSAL.GO_SELL_PAID);
    assert.equal((first.advice.planRecommendation as { trigger: string }).trigger, "PREMIUM_ADS");
    const second = (await premiumAdsRefusalTurn("JASSIM_BIRD_CAMPAIGN", "sellerListingManagement", free, market as never)).result as { prompt: string; advice: Record<string, unknown> };
    assert.equal(second.prompt, PREMIUM_ADS_REFUSAL.JASSIM_BIRD_CAMPAIGN, "the refusal stays");
    assert.equal(second.advice.planRecommendation, undefined, "one PREMIUM_ADS card a day");
    await setPolicy({ approved: true, goActive: false, proActive: false });
    assert.equal(await recommendPlanForPremiumAds("حملات جاسم الطائر", market), null, "Go/Pro only proposed: no card");
  } finally {
    if (previous === undefined) delete process.env.DINAR_PREMIUM_ADS_GATE; else process.env.DINAR_PREMIUM_ADS_GATE = previous;
  }
});

await test("PA-9 a visitor asking for Jassim Bird gets the free sign-up card and no Bird content", async () => {
  const ask = (message: string) =>
    fetch(`${base}/ai/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Forwarded-For": "203.0.113.77", cookie: "bdinar_guest_market=JO" },
      body: JSON.stringify({ message, marketId: "JO" }),
    }).then(async (response) => ({ status: response.status, raw: await response.text() }));
  const previous = process.env.DINAR_JASSIM_ADS;
  process.env.DINAR_JASSIM_ADS = "true";
  try {
    for (const message of ["أريد حملة جاسم الطائر", "ابي العب جاسم الطائر", "أنشئ حملة الطائر لمنتجي"]) {
      const reply = await ask(message);
      assert.equal(reply.status, 200, message);
      assert.ok(reply.raw.includes(GUEST_BIRD_SIGNUP_MESSAGE.slice(0, 30)), message);
      assert.match(reply.raw, /"surface":"AUTH"/u);
      assert.match(reply.raw, /"authMode":"REGISTER"/u);
      assert.doesNotMatch(reply.raw, /JASSIM_BIRD/u, "no Bird card before sign-up");
    }
    process.env.DINAR_JASSIM_ADS = "false";
    assert.ok(!(await ask("أريد حملة جاسم الطائر")).raw.includes(GUEST_BIRD_SIGNUP_MESSAGE.slice(0, 30)), "Bird off: no Bird sign-up text");
  } finally {
    if (previous === undefined) delete process.env.DINAR_JASSIM_ADS; else process.env.DINAR_JASSIM_ADS = previous;
  }
});

await test("PA-11 analytics: text-free daily counts of SHOWN, DISMISSED and ACTION; admin only", async () => {
  await setPolicy({ approved: false, goActive: false, proActive: false });
  const day = new Date().toISOString().slice(0, 10);
  const count = async (event: string) =>
    (await db.select().from(planAdvisorDailyStats).where(and(eq(planAdvisorDailyStats.day, day), eq(planAdvisorDailyStats.trigger, "QUOTA_EXHAUSTED"), eq(planAdvisorDailyStats.target, "FREE"), eq(planAdvisorDailyStats.event, event))))[0]?.count ?? 0;
  const before = { shown: await count("SHOWN"), dismissed: await count("DISMISSED"), action: await count("ACTION") };
  assert.equal((await planCardForRefusal(refusal("GUEST"), guest()))?.targetTier, "FREE");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await count("SHOWN"), before.shown + 1, "the server counts what it showed");
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post("/ai/plan-advisor/dismiss", { trigger: "QUOTA_EXHAUSTED", target: "FREE" })).status, 200);
  assert.equal(await count("DISMISSED"), before.dismissed + 1);
  assert.equal((await post("/ai/plan-advisor/event", { trigger: "QUOTA_EXHAUSTED", target: "FREE", event: "ACTION" })).status, 204);
  assert.equal(await count("ACTION"), before.action + 1);
  assert.equal((await post("/ai/plan-advisor/event", { trigger: "QUOTA_EXHAUSTED", target: "FREE", event: "SHOWN" })).status, 400, "the client cannot inflate SHOWN");
  assert.equal((await post("/ai/plan-advisor/event", { trigger: "QUOTA_EXHAUSTED", target: "FREE", event: "ACTION", text: "hi" })).status, 400, "no extra fields, no text");
  assert.deepEqual(Object.keys((await db.select().from(planAdvisorDailyStats).limit(1))[0]!).sort(), ["count", "day", "event", "target", "trigger"], "counts only: no user, guest or conversation");
  assert.ok([401, 403].includes((await fetch(`${base}/admin/plan-advisor/stats`)).status), "admin only");
});

await test("PA-12 normal paid promotion never consumes or checks the AI allowance (open to Free past its quota)", async () => {
  for (const file of ["../src/lib/promotions.ts", "../src/lib/promotion-payments.ts", "../src/lib/promotion-campaigns.ts"]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /reserveAiUsage|aiUsageSummary|from "\.\/ai-usage"/u, `${file} is independent of the AI allowance`);
  }
  const free = await insertUser("ترويج");
  const previous = process.env.DINAR_PREMIUM_ADS_GATE;
  process.env.DINAR_PREMIUM_ADS_GATE = "true";
  try {
    for (const type of ["FEATURED_LISTING", "VIP_LISTING", "REFRESH_LISTING", "SPONSORED_SEARCH", "SPONSORED_RECOMMENDATION", "HERO_BANNER", "SIDEBAR_AD", "PROMOTION_BUNDLE"])
      await assertPremiumAdProductAllowed(free, market, type);
  } finally {
    if (previous === undefined) delete process.env.DINAR_PREMIUM_ADS_GATE; else process.env.DINAR_PREMIUM_ADS_GATE = previous;
  }
});

await test("cleanup: test policies removed", async () => {
  for (const version of versions) await db.delete(commercialPolicies).where(and(eq(commercialPolicies.marketId, "JO"), eq(commercialPolicies.version, version)));
  server.close();
});
