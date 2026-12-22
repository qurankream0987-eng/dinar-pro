/**
 * PR-A7 (2026-12-22): a product promotion that carries an offer already on the listing — a wholesale
 * price for a stated quantity, or a time-limited discount. No new placement, no new price: the
 * product-promotion catalog prices are unchanged.
 *
 * The offer is never stored on the campaign and never taken from the seller's words or a model: it is
 * read from the listing's own server-checked terms (`computeServerOfferSummary`) every time a card is
 * built or served. An offer that does not exist, or a discount whose time has ended, is not shown; the
 * promotion then shows the plain listing as before. No text promises sales.
 */
import { computeServerOfferSummary, formatMinorAmount } from "../offer-metadata";

export type PromotedOfferKind = "WHOLESALE" | "DISCOUNT";
export type PromotedOffer =
  | { kind: "WHOLESALE"; minQuantity: number; unitPriceMinor: number; unitPrice: string; label: string }
  | { kind: "DISCOUNT"; priceMinor: number; price: string; wasPriceMinor: number; wasPrice: string; percent: number; endsAt: string; label: string };

type Listing = { unitPriceMinor: number | null; pricingMode: string; data: unknown };
type MarketMoney = { minorUnitScale: number; currencyCode: string };

const WHOLESALE_WORDS = /(?:عرض|سعر|اسعار|أسعار|بيع)\s*(?:ال)?جمل[ةه]|\bwholesale\b/iu;
const DISCOUNT_WORDS = /(?:عرض|كود)?\s*(?:ال)?(?:خصم|تخفيض|تنزيلات)|\bdiscount\b|\bsale\b/iu;

/** Which offer the seller asked to promote, if any. Wholesale wins when both words appear. */
export function promotedOfferIntent(message: string): PromotedOfferKind | null {
  if (WHOLESALE_WORDS.test(message)) return "WHOLESALE";
  if (/روّ?ج|اعلن|أعلن|إعلان|اعلان|حمل[ةه]/u.test(message) && DISCOUNT_WORDS.test(message)) return "DISCOUNT";
  return null;
}

const money = (minor: number, market: MarketMoney) => `${formatMinorAmount(minor, market.minorUnitScale)} ${market.currencyCode === "JOD" ? "د.أ" : market.currencyCode}`;

/**
 * The offer as the server holds it now, or null. `kind` asks for one offer; without it the running
 * discount is shown first (it ends), then the best wholesale tier.
 */
export function listingPromotedOffer(listing: Listing, market: MarketMoney, kind?: PromotedOfferKind | null, now = new Date()): PromotedOffer | null {
  const summary = computeServerOfferSummary({
    unitPriceMinor: listing.unitPriceMinor,
    pricingMode: listing.pricingMode,
    data: (listing.data ?? {}) as Record<string, unknown>,
    minorUnitScale: market.minorUnitScale,
    now,
  });
  if (summary.expired) return null;
  const discount = (): PromotedOffer | null => {
    const t = summary.temporaryOffer;
    if (!t || listing.unitPriceMinor == null || Date.parse(t.endsAt) <= now.getTime()) return null;
    const ends = new Date(t.endsAt).toISOString().slice(0, 10);
    return {
      kind: "DISCOUNT",
      priceMinor: t.priceMinor,
      price: formatMinorAmount(t.priceMinor, market.minorUnitScale),
      wasPriceMinor: listing.unitPriceMinor,
      wasPrice: formatMinorAmount(listing.unitPriceMinor, market.minorUnitScale),
      percent: t.percent,
      endsAt: t.endsAt,
      label: `خصم ${t.percent}%: ${money(t.priceMinor, market)} بدل ${money(listing.unitPriceMinor, market)} حتى ${ends}`,
    };
  };
  const wholesale = (): PromotedOffer | null => {
    const best = [...summary.wholesaleTiers].sort((a, b) => a.unitPriceMinor - b.unitPriceMinor || a.minQuantity - b.minQuantity)[0];
    if (!best) return null;
    return {
      kind: "WHOLESALE",
      minQuantity: best.minQuantity,
      unitPriceMinor: best.unitPriceMinor,
      unitPrice: best.unitPrice,
      label: `سعر الجملة: ${money(best.unitPriceMinor, market)} للقطعة عند شراء ${best.minQuantity} فأكثر`,
    };
  };
  if (kind === "WHOLESALE") return wholesale();
  if (kind === "DISCOUNT") return discount();
  return discount() ?? wholesale();
}

export function missingOfferMessage(kind: PromotedOfferKind, title: string): string {
  return kind === "WHOLESALE"
    ? `لا يوجد سعر جملة محفوظ على «${title}». أضف سعر الجملة وكميته إلى الإعلان أولًا، ثم اطلب ترويج العرض. لم يُخصم أي مبلغ.`
    : `لا يوجد خصم قائم بمدة على «${title}». أضف الخصم ومدته إلى الإعلان أولًا، ثم اطلب ترويجه. لم يُخصم أي مبلغ.`;
}
