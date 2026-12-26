import { and, eq } from "drizzle-orm";
import { accountExtraPurchases, businessSubscriptions, db, listingPromotions, promotionCampaigns } from "@workspace/db";
import { extraTitle } from "./paid-extras";
import { PRODUCT_TYPE_LABELS } from "./promotions";

export type PaymentState = "PENDING" | "PAID" | "FAILED" | "REFUNDED" | "ENDED";
export type PaymentStatus = { state: PaymentState; title: string; until?: string };

const SUBSCRIPTION: Record<string, PaymentState> = { ACTIVE: "PAID", CANCEL_AT_PERIOD_END: "PAID", PAST_DUE: "PAID", PENDING: "PENDING", PAYMENT_FAILED: "FAILED" };
const EXTRA: Record<string, PaymentState> = { PAID: "PAID", PENDING: "PENDING", REFUNDED: "REFUNDED" };
const AD: Record<string, PaymentState> = { PROVIDER_PAID: "PAID", PROVIDER_PENDING: "PENDING", PROVIDER_REFUNDED: "REFUNDED" };

/**
 * What our own records say about one checkout of this account, whatever was bought. They change only on
 * the provider's signed events, so a card that asks here never says «paid» because of a tap.
 */
export async function paymentStatus(userId: string, checkoutId: string): Promise<PaymentStatus | undefined> {
  const [subscription] = await db.select({ status: businessSubscriptions.status, name: businessSubscriptions.planNameSnapshot, end: businessSubscriptions.currentPeriodEnd }).from(businessSubscriptions)
    .where(and(eq(businessSubscriptions.userId, userId), eq(businessSubscriptions.providerCheckoutId, checkoutId)));
  if (subscription) {
    const state = SUBSCRIPTION[subscription.status] ?? "ENDED";
    return { state, title: `اشتراك ${subscription.name}`, ...(state === "PAID" && subscription.end ? { until: subscription.end.toISOString() } : {}) };
  }
  const [extra] = await db.select({ status: accountExtraPurchases.status, product: accountExtraPurchases.product }).from(accountExtraPurchases)
    .where(and(eq(accountExtraPurchases.userId, userId), eq(accountExtraPurchases.providerCheckoutId, checkoutId)));
  if (extra) return { state: EXTRA[extra.status] ?? "ENDED", title: extraTitle(extra.product) };
  // A campaign's own row first: its placements share its payment.
  const [campaign] = await db.select({ paid: promotionCampaigns.paymentStatus, status: promotionCampaigns.status }).from(promotionCampaigns)
    .where(and(eq(promotionCampaigns.sellerId, userId), eq(promotionCampaigns.paymentReference, checkoutId)));
  if (campaign) return { state: adState(campaign.paid, campaign.status), title: "حملتك الإعلانية" };
  const [promotion] = await db.select({ paid: listingPromotions.paymentStatus, status: listingPromotions.status, type: listingPromotions.productTypeSnapshot, end: listingPromotions.expiresAt }).from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, userId), eq(listingPromotions.paymentReference, checkoutId)));
  if (!promotion) return undefined;
  const state = adState(promotion.paid, promotion.status);
  return { state, title: PRODUCT_TYPE_LABELS[promotion.type] ?? "ترويج إعلانك", ...(state === "PAID" && promotion.status === "ACTIVE" ? { until: promotion.end.toISOString() } : {}) };
}

const adState = (paid: string, status: string): PaymentState => {
  const state = AD[paid] ?? "ENDED";
  return state === "PENDING" && status === "CANCELLED" ? "ENDED" : state;
};
