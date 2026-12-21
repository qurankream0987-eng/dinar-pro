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
import { aiPlanFor } from "./business";

export const PREMIUM_AD_PRODUCT_TYPES: ReadonlySet<string> = new Set(["DEMAND_CAPTURE"]);
export type PremiumAdFeature = "JASSIM_BIRD_CAMPAIGN" | "GO_SELL_PAID";

export const PREMIUM_ADS_REFUSAL: Record<PremiumAdFeature, string> = {
  JASSIM_BIRD_CAMPAIGN: "إنشاء حملة جاسم الطائر متاح لمشتركي جاسم جو وجاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.",
  GO_SELL_PAID: "«روح بِع لي» المدفوع متاح لمشتركي جاسم جو وجاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.",
};

export function premiumAdsGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_PREMIUM_ADS_GATE?.trim().toLowerCase() === "true";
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
