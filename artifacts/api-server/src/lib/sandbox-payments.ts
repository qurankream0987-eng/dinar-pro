/**
 * Test payments on Acceptance: DINAR_SANDBOX_PAYMENTS=true lets every paid path (plans, top-up, extra
 * listings, ad campaigns) be tried with Whop's Sandbox, where no money moves, before the market's legal
 * file is complete. It works only on a deployment labelled "staging" whose Whop is the Sandbox, so it
 * cannot open a real payment anywhere. It records no legal approval, and marketplace orders keep their gate.
 */
import { and, eq } from "drizzle-orm";
import { db, promotionProducts } from "@workspace/db";
import { logger } from "./logger";
import { inTestPayment } from "./test-payments";

type Env = Record<string, string | undefined>;
export function sandboxPaymentsEnabled(env: Env = process.env): boolean {
  return env.DINAR_SANDBOX_PAYMENTS?.trim().toLowerCase() === "true"
    && env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() === "staging"
    && env.DINAR_WHOP_ENVIRONMENT?.trim().toLowerCase() === "sandbox";
}

/**
 * DINAR_APPROVED_PRICES=true (off by default) writes the owner's approved Go/Pro plans and ad price table
 * into a market that sells none, outside the Sandbox too, so a real deployment sells the same prices that
 * Acceptance tried. Insert-only: a row an operator set is kept. It opens no payment by itself: the
 * market's legal capability, the commercial policy and the provider still decide.
 */
export function approvedPricesEnabled(env: Env = process.env): boolean {
  return sandboxPaymentsEnabled(env) || env.DINAR_APPROVED_PRICES?.trim().toLowerCase() === "true";
}

/** Electronic payment is refused in a market open only on technical readiness, except for Sandbox tests. */
export const paymentsClosedBeforeLegal = (market: { operationMode?: string }, env: Env = process.env) =>
  market.operationMode === "PRE_LEGAL" && !sandboxPaymentsEnabled(env) && !inTestPayment();

const PLANS = { DINAR_GO: "AI_USAGE_BUSINESS_GO", DINAR_PRO: "AI_USAGE_BUSINESS_PRO" } as const;

/** Gives the test market the owner's Go and Pro prices when it sells neither; an existing plan is never changed. */
export async function ensureSandboxPlans(marketId: string, env: Env = process.env) {
  if (!approvedPricesEnabled(env)) return [];
  const { getCommercialPolicy } = await import("./commercial-policy");
  const policy = (await getCommercialPolicy(marketId)).subscriptionPlans;
  const added: string[] = [];
  for (const code of Object.keys(PLANS) as (keyof typeof PLANS)[]) {
    const [sold] = await db.select({ id: promotionProducts.id }).from(promotionProducts)
      .where(and(eq(promotionProducts.marketId, marketId), eq(promotionProducts.planCode, code), eq(promotionProducts.enabled, true))).limit(1);
    if (sold) continue;
    const plan = policy.plans[code];
    const rows = await db.insert(promotionProducts).values({
      id: `sandbox-${code.toLowerCase().replace("_", "-")}-${marketId.toLowerCase()}`, marketId, name: plan.nameAr, productType: "DINAR_BUSINESS", placement: "NONE",
      chargingMode: "SUBSCRIPTION", priceMinor: plan.referencePrice.amountMinor, currencyCode: plan.referencePrice.currencyCode, durationDays: 30, planCode: code, businessEntitlements: [PLANS[code]],
    }).onConflictDoNothing().returning({ id: promotionProducts.id });
    if (rows.length) added.push(code);
  }
  return added;
}

/** One line at start: what each paid path lacks. Settings and counts only; no secrets, no accounts. */
export async function reportPaymentReadiness(marketId = "JO") {
  try {
    const [{ allMarkets }, { businessPlans }, { promotionPaymentAvailability }, { paidExtrasEnabled }, { subscriptionBillingStatus }, { commercialProducts }, { ensureSandboxAdPrices }, { getCommercialPolicy }, { subscriberDiscountPolicyBps, premiumAdsGateEnabled }] = await Promise.all([
      import("./markets"), import("./business"), import("./promotion-payments"), import("./paid-extras"), import("./subscription-billing"), import("./promotions"), import("./ads/sandbox-ad-prices"), import("./commercial-policy"), import("./premium-ads-gate"),
    ]);
    const market = (await allMarkets()).find((row) => row.id === marketId);
    if (!market || !subscriptionBillingStatus().connected) return;
    const added = await ensureSandboxPlans(market.id);
    const adPricesAdded = await ensureSandboxAdPrices(market.id);
    const [plans, ads, products] = await Promise.all([businessPlans(market as any), promotionPaymentAvailability(market as any), commercialProducts(market as any)]);
    logger.info({
      event: "payment_readiness", marketId, sandbox: sandboxPaymentsEnabled(), closedBeforeLegal: paymentsClosedBeforeLegal(market as any),
      plans: plans.map((plan) => `${plan.planCode ?? "LEGACY"}:${plan.priceLabel}`), plansAdded: added,
      extras: paidExtrasEnabled(), ads: ads.available ? "OPEN" : ads.code, adProducts: products.filter((product) => product.productType !== "DINAR_BUSINESS").length, adPricesAdded,
      subscriberAdDiscountPercent: subscriberDiscountPolicyBps((await getCommercialPolicy(market.id)).subscriberPromotionDiscountBps) / 100, subscriberOnlyAds: premiumAdsGateEnabled(),
    }, "Payment readiness");
  } catch (error) {
    logger.warn({ event: "payment_readiness_failed", reason: error instanceof Error ? error.name : "unknown" }, "Payment readiness was not read");
  }
}
