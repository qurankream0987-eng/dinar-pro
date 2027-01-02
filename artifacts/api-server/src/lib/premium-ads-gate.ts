/**
 * Premium ads gate (owner decision 2026-12-21, flag DINAR_PREMIUM_ADS_GATE, off by default):
 * creating a Jassim Bird campaign and buying the paid «روح بِع لي» (DEMAND_CAPTURE) are for
 * Jassim Go and Jassim Pro subscribers only, even when the seller would pay. Everything else
 * stays open: every registered account (Free included) plays Bird challenges, and every other
 * paid promotion (hero, sidebar, sponsored search, featured …) is open to every registered seller
 * with no free promotion allowance in any plan.
 *
 * The tier comes only from the server's live subscription (aiPlanFor). Switch the flag on together
 * with activating Go and Pro; while they are only proposed it would refuse every seller.
 */
import { and, eq, ne, notInArray } from "drizzle-orm";
import { birdCampaigns, db } from "@workspace/db";
import { approvedPricesEnabled, sandboxPaymentsEnabled } from "./sandbox-payments";
import { aiPlanFor } from "./business";

export const PREMIUM_AD_PRODUCT_TYPES: ReadonlySet<string> = new Set(["DEMAND_CAPTURE"]);
export type PremiumAdFeature = "JASSIM_BIRD_CAMPAIGN" | "GO_SELL_PAID";

export const PREMIUM_ADS_REFUSAL: Record<PremiumAdFeature, string> = {
  JASSIM_BIRD_CAMPAIGN: "إنشاء حملة جاسم الطائر متاح لمشتركي جاسم جو وجاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.",
  GO_SELL_PAID: "«روح بِع لي» المدفوع متاح لمشتركي جاسم جو وجاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.",
};

/** The registered, unsubscribed account's one Bird campaign is already used (DINAR_BIRD_ONCE_FOR_REGISTERED). */
export const BIRD_ONCE_USED_REFUSAL =
  "استخدمت حملة جاسم الطائر المتاحة لك مرة واحدة دون اشتراك. لحملة أخرى اشترك في جاسم جو أو جاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.";

/**
 * Owner decision 2026-12-30 (flag DINAR_BIRD_ONCE_FOR_REGISTERED, off by default): a registered
 * account without Go or Pro may buy ONE Jassim Bird campaign at the same price; a second one
 * asks for a subscription. A campaign counts as used once it left the draft (paid: active,
 * paused, exhausted or ended); a draft, also one waiting on its payment page, and a cancelled one do not.
 */
export const birdOnceForRegisteredEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.DINAR_BIRD_ONCE_FOR_REGISTERED?.trim().toLowerCase() === "true";

export async function birdCampaignAllowed(
  actorId: string,
  market: { id: string },
  exceptCampaignId?: string,
): Promise<{ allowed: true; once: boolean } | { allowed: false; message: string }> {
  if (await premiumAdsAllowed(actorId, market)) return { allowed: true, once: false };
  if (!birdOnceForRegisteredEnabled()) return { allowed: false, message: PREMIUM_ADS_REFUSAL.JASSIM_BIRD_CAMPAIGN };
  const used = await db
    .select({ id: birdCampaigns.id })
    .from(birdCampaigns)
    .where(and(
      eq(birdCampaigns.sellerId, actorId),
      notInArray(birdCampaigns.status, ["DRAFT", "CANCELLED"]),
      ...(exceptCampaignId ? [ne(birdCampaigns.id, exceptCampaignId)] : []),
    ))
    .limit(1);
  return used.length ? { allowed: false, message: BIRD_ONCE_USED_REFUSAL } : { allowed: true, once: true };
}

export function premiumAdsGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // The Sandbox payments test runs with the approved rules, so what is tried is what will be sold.
  return env.DINAR_PREMIUM_ADS_GATE?.trim().toLowerCase() === "true" || sandboxPaymentsEnabled(env);
}

/** True when this account may use the premium ad feature now (always true with the gate off). */
export async function premiumAdsAllowed(actorId: string, market: { id: string }): Promise<boolean> {
  if (!premiumAdsGateEnabled()) return true;
  const { tier } = await aiPlanFor(actorId, market);
  return tier === "BUSINESS_GO" || tier === "BUSINESS_PRO";
}

export class PremiumAdsPlanRequired extends Error {
  readonly status = 403;
  readonly code = "PREMIUM_ADS_PLAN_REQUIRED";
  readonly expose = true;
  constructor(readonly feature: PremiumAdFeature) {
    super(PREMIUM_ADS_REFUSAL[feature]);
  }
}

/** Throws PremiumAdsPlanRequired for a premium product type when the account is not Go/Pro. */
export async function assertPremiumAdProductAllowed(actorId: string, market: { id: string }, productType: string): Promise<void> {
  if (!PREMIUM_AD_PRODUCT_TYPES.has(productType)) return;
  if (!(await premiumAdsAllowed(actorId, market))) throw new PremiumAdsPlanRequired("GO_SELL_PAID");
}

/**
 * The market policy's discount. A policy that sets none uses the approved 20% (owner, 2026-12-26) wherever the
 * approved prices run: the Sandbox test, or a deployment with DINAR_APPROVED_PRICES=true (owner, 2026-12-29 «شغّلهما»).
 */
export const subscriberDiscountPolicyBps = (policyBps: number, env: NodeJS.ProcessEnv = process.env) =>
  policyBps > 0 ? policyBps : approvedPricesEnabled(env) ? 2_000 : 0;

/** With the gate on, a subscriber-only product is priced for subscribers already: no second discount. */
export const alreadySubscriberPrice = (productType: string) => premiumAdsGateEnabled() && PREMIUM_AD_PRODUCT_TYPES.has(productType);

/**
 * Subscriber promotion price (owner decision 2026-12-21): a live Go/Pro subscription pays the
 * market policy's `subscriberPromotionDiscountBps` less on fixed-price promotion; everyone else the
 * base price. Server state only; the result is what gets snapshotted on the order, never recomputed.
 * Rounded half up to the market's smallest unit, once per priced line. Prepaid budgets, metered
 * charges and plan subscriptions are not discounted (a budget is the seller's own spend).
 */
export async function subscriberDiscountBps(actorId: string, market: { id: string }, policyBps: number): Promise<number> {
  policyBps = subscriberDiscountPolicyBps(policyBps);
  if (policyBps <= 0) return 0;
  const { tier } = await aiPlanFor(actorId, market);
  return tier === "BUSINESS_GO" || tier === "BUSINESS_PRO" ? policyBps : 0;
}

export function discountedMinor(priceMinor: number, bps: number): number {
  return bps > 0 ? Math.floor((priceMinor * (10_000 - bps) + 5_000) / 10_000) : priceMinor;
}

export async function subscriberPromotionPrice<P extends { priceMinor: number; chargingMode: string; productType: string }>(
  product: P,
  actorId: string,
  market: { id: string },
  policyBps: number,
): Promise<P & { basePriceMinor?: number; subscriberDiscountBps?: number }> {
  if (alreadySubscriberPrice(product.productType) || product.chargingMode !== "FIXED" || product.productType === "DINAR_BUSINESS" || product.priceMinor <= 0) return product;
  const bps = await subscriberDiscountBps(actorId, market, policyBps);
  if (!bps) return product;
  return { ...product, priceMinor: discountedMinor(product.priceMinor, bps), basePriceMinor: product.priceMinor, subscriberDiscountBps: bps };
}

export type PremiumAdsReadiness = "off" | "ready" | "no_plan_available";

/**
 * PR-A8 (2026-12-22): with the gate on, every open market must sell Jassim Go or Jassim Pro (an
 * owner-approved ACTIVE plan with an enabled catalog product); otherwise every seller there would be
 * refused. Reported in /readyz as a warning (informational, never blocks traffic) and logged with
 * the market codes only. Off when the gate is off.
 */
export async function premiumAdsReadiness(env: NodeJS.ProcessEnv = process.env): Promise<{ status: PremiumAdsReadiness; marketsWithoutPlan: string[] }> {
  if (!premiumAdsGateEnabled(env)) return { status: "off", marketsWithoutPlan: [] };
  const [{ and, eq }, { db, markets }, { resolveMarket }, { businessPlans }, { getSubscriptionBillingProvider }] = await Promise.all([
    import("drizzle-orm"),
    import("@workspace/db"),
    import("./markets"),
    import("./business"),
    import("./subscription-billing"),
  ]);
  const provider = getSubscriptionBillingProvider();
  const open = await db.select().from(markets).where(and(eq(markets.isActive, true), eq(markets.status, "ACTIVE")));
  const missing: string[] = [];
  for (const row of open) {
    // Nobody can pay there, for a plan or for an ad: no plan is missing.
    if (provider && !provider.supportsBuyerCountry(row.countryCode)) continue;
    const plans = await businessPlans(await resolveMarket(row));
    const sells = plans.some((plan) => (plan.planCode === "DINAR_GO" || plan.planCode === "DINAR_PRO") && plan.planStatus === "ACTIVE");
    if (!sells) missing.push(row.id);
  }
  return { status: missing.length ? "no_plan_available" : "ready", marketsWithoutPlan: missing.sort() };
}
