/**
 * Wholesale network, step 1 (DINAR_WHOLESALE_ORDERS, off by default): an order is priced by the
 * seller's own quantity tiers and refused below the seller's own minimum. The tiers are read by the
 * same function that shows them on the listing, so a buyer pays what the card said and never a
 * number of ours. A price the two agreed on wins over both: it was made for that buyer and quantity.
 */
import type { offers } from "@workspace/db";
import { MAX_ORDER_QUANTITY } from "./market-pricing";
import { computeServerOfferSummary } from "./offer-metadata";
import { summaryForViewer } from "./trader-prices";

export const wholesaleOrdersOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_WHOLESALE_ORDERS?.trim().toLowerCase() === "true";

type Priced = Pick<typeof offers.$inferSelect, "sellerId" | "unitPriceMinor" | "pricingMode" | "data">;
export type WholesaleTerms = { tiers: { minQuantity: number; unitPriceMinor: number }[]; minimum: number };

/** The seller's live tiers (smallest quantity first) and minimum; empty when the feature is off. */
export function wholesaleTermsOf(offer: Priced, scale: number, now = new Date()): WholesaleTerms {
  if (!wholesaleOrdersOn()) return { tiers: [], minimum: 1 };
  const summary = summaryForViewer(computeServerOfferSummary({ unitPriceMinor: offer.unitPriceMinor, pricingMode: offer.pricingMode, data: offer.data as Record<string, unknown>, minorUnitScale: scale, now }), offer.sellerId);
  const live = offer.pricingMode === "FIXED" && offer.unitPriceMinor !== null && !summary.expired;
  return {
    tiers: live ? summary.wholesaleTiers.filter((tier) => tier.minQuantity <= MAX_ORDER_QUANTITY).map(({ minQuantity, unitPriceMinor }) => ({ minQuantity, unitPriceMinor })) : [],
    minimum: Math.max(1, summary.minOrderQuantity ?? 1),
  };
}

/** The price of one piece when this many are bought: the cheapest tier reached, never above the listed price. */
export const unitPriceAt = (listedMinor: number, tiers: WholesaleTerms["tiers"], quantity: number) =>
  tiers.reduce((unit, tier) => (tier.minQuantity <= quantity ? Math.min(unit, tier.unitPriceMinor) : unit), listedMinor);
