/** Test payments on Acceptance (PURE MOCK of the provider: no network, no money). */
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { accountExtraPurchases, businessSubscriptions, conversations, db, markets, pool, promotionProducts, users } from "@workspace/db";
import { executeCommerceTurn } from "../src/ai/commerce-turn";
import { plansCardPrompt, plansCardView } from "../src/ai/usage-turn";
import { installWhopBilling, type WhopTransport } from "../src/lib/billing/whop";
import { businessPlans } from "../src/lib/business";
import { extrasView, quotaOfferView, startExtraCheckout } from "../src/lib/paid-extras";
import { promotionPaymentAvailability } from "../src/lib/promotion-payments";
import { isPaidAdsPaymentsEnabled } from "../src/lib/promotion-policy";
import { ensureSandboxAdPrices, SANDBOX_AD_PRICES } from "../src/lib/ads/sandbox-ad-prices";
import { assertPremiumAdProductAllowed, premiumAdsGateEnabled, subscriberDiscountPolicyBps, subscriberPromotionPrice } from "../src/lib/premium-ads-gate";
import { approvedPricesEnabled, ensureSandboxPlans, sandboxPaymentsEnabled } from "../src/lib/sandbox-payments";
import { startSubscriptionCheckout } from "../src/lib/subscription-checkout";
import { normalizeCommercial } from "../../dinar/src/features/ai/commercial-types";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const SANDBOX = { DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox" };
const [jordan] = await db.select().from(markets).where(eq(markets.id, "JO"));
const market = { ...jordan!, operationMode: "PRE_LEGAL" } as any;
const userId = randomUUID();
await db.insert(users).values({ id: userId, displayName: "مشترٍ تجريبي", normalizedPhone: `+96279${Math.floor(1_000_000 + Math.random() * 8_999_999)}`, passwordHash: "x", activeMarketId: "JO", phoneCountryCode: "+962", accountCountry: "JO", phoneNumber: `079${Math.floor(1_000_000 + Math.random() * 8_999_999)}` } as any);
const plansBefore = await db.select({ id: promotionProducts.id, enabled: promotionProducts.enabled }).from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS")));
await db.update(promotionProducts).set({ enabled: false }).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS")));
const sent: any[] = [];
const addedAds: string[] = [];
const transport: WhopTransport = async ({ body }) => { sent.push(body); return { status: 201, json: { id: `ch_${sent.length}`, purchase_url: `https://sandbox.whop.com/checkout/ch_${sent.length}` } }; };
const uninstall = installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: `ws_${"ab12".repeat(16)}`, accountId: "biz_JassimTest", plans: { DINAR_GO: "plan_Go1", DINAR_PRO: "plan_Pro1" } }, transport);
Object.assign(process.env, { DINAR_LISTING_LIMITS: "true", DINAR_PAID_EXTRAS: "true", DINAR_VOICE_SAVINGS: "true", BDINAR_PROMOTIONS_ENABLED: "true" });
beforeEach(() => { for (const key of Object.keys(SANDBOX)) delete process.env[key]; });
after(async () => {
  uninstall();
  for (const id of addedAds) await db.delete(promotionProducts).where(eq(promotionProducts.id, id));
  await db.delete(accountExtraPurchases).where(eq(accountExtraPurchases.userId, userId));
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, userId));
  await db.delete(conversations).where(eq(conversations.ownerUserId, userId));
  await db.delete(promotionProducts).where(eq(promotionProducts.id, "sandbox-dinar-go-jo"));
  await db.delete(promotionProducts).where(eq(promotionProducts.id, "sandbox-dinar-pro-jo"));
  for (const plan of plansBefore) await db.update(promotionProducts).set({ enabled: plan.enabled }).where(eq(promotionProducts.id, plan.id));
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
});

test("SP-1 only a staging deployment on Whop's Sandbox opens test payments", () => {
  assert.equal(sandboxPaymentsEnabled(SANDBOX), true);
  for (const wrong of [{ DINAR_SANDBOX_PAYMENTS: "" }, { DINAR_DEPLOYMENT_ENV: "production" }, { DINAR_DEPLOYMENT_ENV: undefined }, { DINAR_WHOP_ENVIRONMENT: "production" }, { DINAR_WHOP_ENVIRONMENT: undefined }])
    assert.equal(sandboxPaymentsEnabled({ ...SANDBOX, ...wrong }), false, JSON.stringify(wrong));
});

test("SP-2 without it every payment stays refused before legal approval and no plan is added", async () => {
  assert.deepEqual(await ensureSandboxPlans("JO"), []);
  assert.equal(await ensureSandboxAdPrices("JO"), 0);
  assert.deepEqual((await extrasView(userId, market))!.offers, []);
  await assert.rejects(startExtraCheckout({ userId, market, product: "EXTRA_LISTINGS" }), { code: "LEGAL_APPROVAL_REQUIRED_FOR_PAYMENTS" });
  assert.equal(isPaidAdsPaymentsEnabled(), false);
  assert.equal(sent.length, 0);
});

test("SP-3 with it: plans at the owner's prices, listings, top-up and ads all reach the Sandbox page", async () => {
  Object.assign(process.env, SANDBOX);
  assert.deepEqual(await ensureSandboxPlans("JO"), ["DINAR_GO", "DINAR_PRO"]);
  assert.deepEqual(await ensureSandboxPlans("JO"), [], "added once");
  const plans = await businessPlans(market);
  const go = plans.find((plan) => plan.planCode === "DINAR_GO")!;
  const [row] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, go.id));
  assert.deepEqual([row!.priceMinor, row!.currencyCode, row!.durationDays], [1_000, "USD", 30]);

  const listings = await startExtraCheckout({ userId, market, product: "EXTRA_LISTINGS" });
  assert.match(listings.checkoutUrl, /^https:\/\/sandbox\.whop\.com\//);
  assert.deepEqual([sent.at(-1).plan.initial_price, sent.at(-1).plan.currency], [1.41, "usd"]);
  assert.deepEqual(await quotaOfferView(userId, market), { offers: [], upgrades: ["Go", "Pro"] }, "the top-up is for subscribers");

  const started = await startSubscriptionCheckout({ actorId: userId, market, planId: go.id, idempotencyKey: `sp-${randomUUID()}` });
  assert.equal(sent.at(-1).variant_id, "plan_Go1");
  assert.match(started.checkout.checkoutUrl, /^https:/);
  await db.update(businessSubscriptions).set({ status: "ACTIVE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000 * 20) }).where(eq(businessSubscriptions.id, started.subscriptionId));
  const offer = await quotaOfferView(userId, market);
  assert.deepEqual([offer!.offers.map((item) => item.product), offer!.upgrades], [["VOICE_TOPUP"], ["Pro"]]);
  await startExtraCheckout({ userId, market, product: "VOICE_TOPUP" });
  assert.deepEqual([sent.at(-1).plan.initial_price, sent.at(-1).plan.currency], [5, "usd"]);
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, userId));

  assert.equal((await promotionPaymentAvailability(market)).available, true);

  // The table approved on 2026-12-21, added once.
  const added = await ensureSandboxAdPrices("JO");
  const rows = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), like(promotionProducts.id, "sandbox-ad-%")));
  addedAds.push(...rows.map((row) => row.id));
  assert.equal(rows.length, added);
  assert.equal(await ensureSandboxAdPrices("JO"), 0, "added once");
  // A refresh row added at the old half dinar follows the new price; an operator's own row keeps its price.
  const [first, second] = rows.filter((row) => row.productType === "REFRESH_LISTING");
  await db.update(promotionProducts).set({ priceMinor: 500 }).where(eq(promotionProducts.id, first!.id));
  await db.update(promotionProducts).set({ priceMinor: 700 }).where(eq(promotionProducts.id, second!.id));
  await ensureSandboxAdPrices("JO");
  const stored = async (id: string) => (await db.select().from(promotionProducts).where(eq(promotionProducts.id, id)))[0]!.priceMinor;
  assert.deepEqual([await stored(first!.id), await stored(second!.id)], [1_000, 700]);
  const price = (type: string, days: number) => [...new Set(rows.filter((row) => row.productType === type && row.durationDays === days && row.enabled).map((row) => row.priceMinor))];
  assert.deepEqual([price("FEATURED_LISTING", 3), price("FEATURED_LISTING", 7), price("FEATURED_LISTING", 30)], [[1_500], [3_000], [9_000]]);
  assert.deepEqual([price("VIP_LISTING", 3), price("VIP_LISTING", 7), price("REFRESH_LISTING", 1)], [[3_000], [6_000], [1_000]]);
  assert.deepEqual(SANDBOX_AD_PRICES.filter((row) => row.type === "DEMAND_CAPTURE").map((row) => [row.days, row.jod]), [[7, 4], [30, 12]]);
  // The spots approved on 2026-12-26.
  assert.deepEqual([price("HERO_BANNER", 3), price("HERO_BANNER", 7), price("HERO_BANNER", 14)], [[5_000], [10_000], [18_000]]);
  assert.deepEqual([price("SIDEBAR_AD", 7), price("SIDEBAR_AD", 30), price("STORE_BOOST", 7), price("STORE_BOOST", 30)], [[4_000], [12_000], [6_000], [20_000]]);
  assert.deepEqual([price("FEATURED_STORE", 7), price("FEATURED_STORE", 30)], [[10_000], [30_000]]);
  assert.deepEqual(rows.filter((row) => !row.enabled).map((row) => row.priceMinor).sort((x, y) => x - y), [1_000, 2_000, 15_000]);

  // Go pays 20% less, a non-subscriber the table price, and «روح بِع لي» is not discounted twice.
  assert.equal(premiumAdsGateEnabled(), true);
  assert.equal(subscriberDiscountPolicyBps(0), 2_000);
  const featured = rows.find((row) => row.id === "sandbox-ad-featured-7d-jo")!;
  const demand = { ...featured, productType: "DEMAND_CAPTURE", priceMinor: 12_000 };
  const pays = async (product: typeof featured) => (await subscriberPromotionPrice(product, userId, market, 0)).priceMinor;
  assert.equal(await pays(featured), 3_000);
  await assert.rejects(assertPremiumAdProductAllowed(userId, market, "DEMAND_CAPTURE"), { code: "PREMIUM_ADS_PLAN_REQUIRED" });
  const subscriptionId = randomUUID();
  await db.insert(businessSubscriptions).values({ id: subscriptionId, userId, marketId: "JO", planId: go.id, planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: `sp-${subscriptionId}`, currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000) });
  assert.deepEqual([await pays(featured), await pays(demand)], [2_400, 12_000]);
  await assertPremiumAdProductAllowed(userId, market, "DEMAND_CAPTURE");
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.id, subscriptionId));
});

test("SP-3b the active card says the same about renewal as the review the buyer paid from", async () => {
  const { subscriptionView } = await import("../src/lib/business");
  const end = new Date(Date.now() + 20 * 86_400_000);
  const row = (status: string, providerKey: string | null) =>
    ({ id: "s", status, providerKey, currentPeriodEnd: end, planId: "p", planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, entitlementsSnapshot: [], planCodeSnapshot: "DINAR_GO" }) as never;
  const view = (status: string, providerKey: string | null) => subscriptionView(row(status, providerKey), market) as { renewalNote: string; autoRenew: boolean };
  const live = view("ACTIVE", "whop");
  assert.match(live.renewalNote, /^يتجدد تلقائيًا في \d{4}-\d{2}-\d{2} حتى تلغيه/u);
  assert.equal(live.autoRenew, true);
  const stopped = view("CANCEL_AT_PERIOD_END", "whop");
  assert.match(stopped.renewalNote, /أُوقف التجديد/u);
  assert.equal(stopped.autoRenew, false);
  assert.match(view("PENDING", "whop").renewalNote, /بعد الدفع يتجدد/u);
  assert.match(view("ACTIVE", null).renewalNote, /^لا تجديد تلقائي/u, "a wallet-paid test plan never renews");
});

test("SP-4 «اشترك في Go» with the provider connected opens the review with its confirm button, and the cards carry no quota numbers", async () => {
  Object.assign(process.env, SANDBOX);
  await ensureSandboxPlans("JO");
  const conversationId = randomUUID();
  await db.insert(conversations).values({ id: conversationId, ownerUserId: userId, marketId: "JO", kind: "AI", title: "اشتراك" });
  const turn = await executeCommerceTurn({ message: "اشترك في Go", conversationId, actorId: userId, market } as any);
  const commerce = (turn!.result as any).commerce;
  assert.equal(commerce.view, "BUSINESS_PLAN_REVIEW");
  assert.equal(commerce.action.status, "PENDING");
  assert.equal(commerce.review.plan.planCode, "DINAR_GO", "a USD plan is reviewed for the provider, not the JOD wallet");
  assert.match(commerce.review.renewalNote, /يتجدد/u);
  const card = normalizeCommercial(JSON.parse(JSON.stringify(commerce)));
  assert.ok(card?.providerPayment, "the confirm button names the provider, not a simulation");
  const shown = (await executeCommerceTurn({ message: "اعرض الباقات", conversationId, actorId: userId, market } as any))!.result as any;
  for (const message of ["بدي اشترك مع جاسم في خطة برو او جو", "جاسم أريد أن أشترك", "بدي اشترك في جاسم"])
    assert.equal(((await executeCommerceTurn({ message, conversationId, actorId: userId, market } as any))!.result as any).commerce.view, "AI_PLANS", message);
  const view = await plansCardView(userId, market);
  assert.ok(view.tiers.every((tier) => tier.benefits.length >= 3 && tier.benefits.every((line) => !/[0-9٠-٩]/u.test(line))));
  assert.doesNotMatch(plansCardPrompt(view), /المحادثات الذكية \d/u);
  assert.ok(normalizeCommercial(JSON.parse(JSON.stringify(shown.commerce))), "the app accepts the card");
});

test("SP-5 every wording of an allowance or a plan opens its own card, with what is really left", async () => {
  Object.assign(process.env, SANDBOX, { DINAR_LISTING_LIMITS: "true", DINAR_PAID_EXTRAS: "true" });
  const conversationId = randomUUID();
  await db.insert(conversations).values({ id: conversationId, ownerUserId: userId, marketId: "JO", kind: "AI", title: "الحصص" });
  const ask = async (message: string) => {
    const turn = await executeCommerceTurn({ message, conversationId, actorId: userId, market } as any);
    assert.ok(turn, message);
    const commerce = (turn!.result as any).commerce;
    assert.ok(normalizeCommercial(JSON.parse(JSON.stringify(commerce))), `the app accepts the card for ${message}`);
    return { commerce, said: JSON.stringify(turn) };
  };
  for (const message of ["جاسم رصيد إعلاناتي انتهى", "بدي أشتري إعلانات زيادة"]) {
    const { commerce, said } = await ask(message);
    assert.equal(commerce.view, "AI_USAGE", message);
    assert.ok(commerce.usage.extras.offers.some((offer: any) => offer.product === "EXTRA_LISTINGS"));
    assert.deepEqual(commerce.usage.extras.upgrades, ["Go", "Pro"]);
    assert.doesNotMatch(said, /انتهت إعلاناتك لهذا الشهر/u, "a claim is not repeated while listings are left");
    assert.match(said, /متبقٍ لك \d+ من إعلانات هذا الشهر/u);
  }
  assert.equal((await ask("خلصت دقائق المكالمات")).commerce.view, "AI_USAGE");
  for (const message of ["جدد اشتراكي", "اشتراكي انتهى", "شو الباقات عندكم؟", "كم سعر الاشتراك؟"]) assert.equal((await ask(message)).commerce.view, "AI_PLANS", message);
  const go = (await plansCardView(userId, market)).tiers.find((tier) => tier.tier === "BUSINESS_GO")!;
  const id = randomUUID();
  await db.insert(businessSubscriptions).values({ id, userId, marketId: "JO", planId: go.planId, planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: `sp-${id}`, currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 864e6) } as any);
  const active = await ask("اشتراكي انتهى");
  assert.equal(active.commerce.view, "BUSINESS_STATUS");
  assert.match(active.said, /لا تحتاج إلى اشتراك جديد/u);
  assert.deepEqual((await ask("بدي دقائق زيادة")).commerce.usage.extras.offers.map((offer: any) => offer.product).sort(), ["EXTRA_LISTINGS", "VOICE_TOPUP"]);
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.id, id));
});

test("SP-9 DINAR_APPROVED_PRICES writes the approved prices outside the Sandbox but opens no payment by itself", async () => {
  assert.equal(approvedPricesEnabled({}), false);
  assert.equal(approvedPricesEnabled({ DINAR_APPROVED_PRICES: "true", DINAR_DEPLOYMENT_ENV: "production", DINAR_WHOP_ENVIRONMENT: "production" }), true);
  assert.equal(approvedPricesEnabled({ ...SANDBOX }), true, "the Sandbox keeps writing them");
  process.env.DINAR_APPROVED_PRICES = "true";
  try {
    assert.equal(sandboxPaymentsEnabled(), false, "it is not the Sandbox");
    await ensureSandboxPlans("JO");
    await ensureSandboxAdPrices("JO");
    await assert.rejects(startExtraCheckout({ userId, market, product: "EXTRA_LISTINGS" }), { code: "LEGAL_APPROVAL_REQUIRED_FOR_PAYMENTS" });
    assert.equal(isPaidAdsPaymentsEnabled(), false);
  } finally {
    delete process.env.DINAR_APPROVED_PRICES;
  }
});

test("SP-10 the approved 20% subscriber ad discount follows the approved prices outside the Sandbox too", () => {
  assert.equal(subscriberDiscountPolicyBps(0, {}), 0, "no approved prices, no discount");
  assert.equal(subscriberDiscountPolicyBps(0, { DINAR_APPROVED_PRICES: "true", DINAR_DEPLOYMENT_ENV: "production", DINAR_WHOP_ENVIRONMENT: "production" }), 2_000);
  assert.equal(subscriberDiscountPolicyBps(0, { ...SANDBOX }), 2_000);
  assert.equal(subscriberDiscountPolicyBps(1_000, { DINAR_APPROVED_PRICES: "true" }), 1_000, "a market policy's own discount wins");
});

