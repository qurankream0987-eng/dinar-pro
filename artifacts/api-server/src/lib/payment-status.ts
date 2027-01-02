import { and, eq } from "drizzle-orm";
import { accountExtraPurchases, businessSubscriptions, db, listingPromotions, markets, promotionCampaigns } from "@workspace/db";
import { extraTitle } from "./paid-extras";
import { chargeNote } from "./promotion-billing";
import { PRODUCT_TYPE_LABELS } from "./promotions";
import { TEST_PROVIDER_KEY } from "./test-payments";

export type PaymentState = "PENDING" | "PAID" | "FAILED" | "REFUNDED" | "ENDED";
/** `price` is there for the one-time purchases a saved card may pay; a subscription is paid in the provider's form. */
export type PaymentStatus = { state: PaymentState; title: string; until?: string; price?: { minor: number; currencyCode: string; scale: number; label: string } };
const priceOf = (minor: number, currencyCode: string, scale: number, provider: string | null) => ({ price: { minor, currencyCode, scale, label: `${(minor / 10 ** scale).toLocaleString("en", { minimumFractionDigits: minor % 10 ** scale ? Math.min(scale, 2) : 0, maximumFractionDigits: scale })} ${CURRENCY[currencyCode] ?? currencyCode}${chargeNote(provider, { minor, currencyCode, scale })}` } });
const CURRENCY: Record<string, string> = { USD: "دولار", JOD: "دينار أردني" };

const titled = (title: string, provider: string | null) => (provider === TEST_PROVIDER_KEY ? `تجريبي: ${title}` : title);
const SUBSCRIPTION: Record<string, PaymentState> = { ACTIVE: "PAID", CANCEL_AT_PERIOD_END: "PAID", PAST_DUE: "PAID", PENDING: "PENDING", PAYMENT_FAILED: "FAILED" };
const EXTRA: Record<string, PaymentState> = { PAID: "PAID", PENDING: "PENDING", REFUNDED: "REFUNDED" };
const AD: Record<string, PaymentState> = { PROVIDER_PAID: "PAID", PROVIDER_PENDING: "PENDING", PROVIDER_REFUNDED: "REFUNDED" };

/**
 * What our own records say about one checkout of this account, whatever was bought. They change only on
 * the provider's signed events, so a card that asks here never says «paid» because of a tap.
 */
export async function paymentStatus(userId: string, checkoutId: string): Promise<PaymentStatus | undefined> {
  const [subscription] = await db.select({ provider: businessSubscriptions.providerKey, status: businessSubscriptions.status, name: businessSubscriptions.planNameSnapshot, end: businessSubscriptions.currentPeriodEnd }).from(businessSubscriptions)
    .where(and(eq(businessSubscriptions.userId, userId), eq(businessSubscriptions.providerCheckoutId, checkoutId)));
  if (subscription) {
    const state = SUBSCRIPTION[subscription.status] ?? "ENDED";
    return { state, title: titled(`اشتراك ${subscription.name}`, subscription.provider), ...(state === "PAID" && subscription.end ? { until: subscription.end.toISOString() } : {}) };
  }
  const [extra] = await db.select({ provider: accountExtraPurchases.providerKey, status: accountExtraPurchases.status, product: accountExtraPurchases.product, minor: accountExtraPurchases.priceMinor, currency: accountExtraPurchases.currencyCode, scale: accountExtraPurchases.minorUnitScale }).from(accountExtraPurchases)
    .where(and(eq(accountExtraPurchases.userId, userId), eq(accountExtraPurchases.providerCheckoutId, checkoutId)));
  if (extra) return { state: EXTRA[extra.status] ?? "ENDED", title: titled(extraTitle(extra.product), extra.provider), ...priceOf(extra.minor, extra.currency, extra.scale, extra.provider) };
  // A campaign's own row first: its placements share its payment.
  const [campaign] = await db.select({ provider: promotionCampaigns.paymentProviderKey, paid: promotionCampaigns.paymentStatus, status: promotionCampaigns.status, minor: promotionCampaigns.totalMinor, currency: promotionCampaigns.currencyCode, scale: markets.minorUnitScale }).from(promotionCampaigns).innerJoin(markets, eq(markets.id, promotionCampaigns.marketId))
    .where(and(eq(promotionCampaigns.sellerId, userId), eq(promotionCampaigns.paymentReference, checkoutId)));
  if (campaign) return { state: adState(campaign.paid, campaign.status), title: titled("حملتك الإعلانية", campaign.provider), ...priceOf(campaign.minor, campaign.currency, campaign.scale, campaign.provider) };
  const [promotion] = await db.select({ provider: listingPromotions.paymentProviderKey, paid: listingPromotions.paymentStatus, status: listingPromotions.status, type: listingPromotions.productTypeSnapshot, end: listingPromotions.expiresAt, minor: listingPromotions.priceMinorSnapshot, currency: listingPromotions.currencyCodeSnapshot, scale: markets.minorUnitScale }).from(listingPromotions).leftJoin(markets, eq(markets.id, listingPromotions.marketId))
    .where(and(eq(listingPromotions.sellerId, userId), eq(listingPromotions.paymentReference, checkoutId)));
  if (!promotion) return undefined;
  const state = adState(promotion.paid, promotion.status);
  return { state, title: titled(PRODUCT_TYPE_LABELS[promotion.type] ?? "ترويج إعلانك", promotion.provider), ...(promotion.scale === null ? {} : priceOf(promotion.minor, promotion.currency, promotion.scale, promotion.provider)), ...(state === "PAID" && promotion.status === "ACTIVE" ? { until: promotion.end.toISOString() } : {}) };
}

const adState = (paid: string, status: string): PaymentState => {
  const state = AD[paid] ?? "ENDED";
  return state === "PENDING" && status === "CANCELLED" ? "ENDED" : state;
};
