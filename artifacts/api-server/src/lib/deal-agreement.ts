/**
 * Deal thread PR-4: the final agreement card, without payment (DINAR_DEAL_THREAD).
 *
 * One party asks Jassim for an agreement («جهّز اتفاق استلام»). Every figure comes from server
 * rows, never from the message or a model: the unit price is the negotiation's agreed amount when
 * the seller accepted an offer, else the listing's own recorded price; the quantity is the
 * negotiation's, else the one asked (1 by default), bounded by the recorded stock. Payment is cash
 * at handover, outside Jassim. The card is sent like any message (review, then «أرسل») and the other
 * party confirms it the same way. On confirmation the thread closes as AGREED and the sale is
 * recorded for statistics in `sale_reports` as reported by both parties. Nothing here reserves
 * stock, creates an order or moves money.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, negotiations, offers } from "@workspace/db";
import { formatMinorAmount } from "./commercial-policy";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Market = { minorUnitScale: number; currencyCode: string };

export type DealHandover = "PICKUP" | "DELIVERY";
export const HANDOVER_LABELS: Record<DealHandover, string> = { PICKUP: "استلام من البائع", DELIVERY: "توصيل يتفق عليه الطرفان" };
export const PAYMENT_LABEL = "نقدًا عند التسليم، خارج جاسم";
export const AGREEMENT_NOTE = "اتفاق بين الطرفين بلا دفع عبر جاسم: لا يُنشئ طلبًا ولا يحجز المخزون ولا يضمن الدفع أو التسليم.";
export const MAX_AGREEMENT_QUANTITY = 999;

export type AgreementTerms = {
  listingId: string;
  quantity: number;
  unitMinor: number;
  totalMinor: number;
  currencyCode: string;
  minorUnitScale: number;
  handover: DealHandover;
  payment: "CASH_ON_HANDOVER";
  priceSource: "NEGOTIATION" | "LISTING";
  negotiationId: string | null;
};

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code });

/** The terms the server would write now for this listing and buyer. Throws a 4xx with the reason. */
export async function currentAgreementTerms(
  input: { listingId: string; buyerId: string; quantity?: number; handover: DealHandover; market: Market },
  tx: Tx | typeof db = db,
): Promise<AgreementTerms> {
  const [listing] = await tx.select().from(offers).where(eq(offers.id, input.listingId));
  if (!listing || listing.status !== "PUBLISHED") throw fail(409, "الإعلان لم يعد منشورًا، فلا يمكن كتابة اتفاق عليه.", "AGREEMENT_LISTING_UNAVAILABLE");
  const [negotiation] = await tx
    .select()
    .from(negotiations)
    .where(and(eq(negotiations.listingId, input.listingId), eq(negotiations.buyerId, input.buyerId)))
    .orderBy(desc(negotiations.updatedAt))
    .limit(1);
  if (negotiation && ["OPEN", "COUNTERED"].includes(negotiation.status) && negotiation.expiresAt.getTime() > Date.now())
    throw fail(409, "عرض السعر بينكما ما زال مفتوحًا. اتفقا على السعر أولًا (يقبل البائع العرض أو يرسل عرضًا مضادًا)، ثم اطلب الاتفاق.", "AGREEMENT_OFFER_OPEN");
  const agreed = negotiation?.status === "ACCEPTED" && (negotiation.agreedAmountMinor ?? 0) >= 1 ? negotiation : undefined;
  const unitMinor = agreed?.agreedAmountMinor ?? listing.unitPriceMinor;
  if (unitMinor === null || unitMinor === undefined || unitMinor < 1)
    throw fail(409, "لا يوجد سعر مسجل لهذا الإعلان ولا سعر متفق عليه. أرسل عرض سعر أولًا (مثل «أرسل له 100»)، ثم اطلب الاتفاق.", "AGREEMENT_NO_PRICE");
  const quantity = agreed?.quantity ?? input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_AGREEMENT_QUANTITY)
    throw fail(400, `الكمية يجب أن تكون بين 1 و${MAX_AGREEMENT_QUANTITY}.`, "AGREEMENT_QUANTITY_INVALID");
  if (listing.inventoryMode === "LIMITED") {
    const available = Math.max(0, (listing.availableQuantity ?? 0) - listing.reservedQuantity);
    if (available < quantity)
      throw fail(409, available === 0 ? "المخزون المسجل لهذا الإعلان صفر، فلا يمكن كتابة اتفاق عليه." : `المتاح في سجل جاسم ${available} فقط، أقل من الكمية المطلوبة (${quantity}).`, "AGREEMENT_STOCK");
  }
  const currencyCode = agreed?.currencyCode ?? input.market.currencyCode;
  const minorUnitScale = agreed?.minorUnitScale ?? input.market.minorUnitScale;
  return {
    listingId: listing.id,
    quantity,
    unitMinor,
    totalMinor: unitMinor * quantity,
    currencyCode,
    minorUnitScale,
    handover: input.handover,
    payment: "CASH_ON_HANDOVER",
    priceSource: agreed ? "NEGOTIATION" : "LISTING",
    negotiationId: agreed?.id ?? null,
  };
}

export function sameTerms(a: AgreementTerms, b: AgreementTerms): boolean {
  return (["listingId", "quantity", "unitMinor", "totalMinor", "currencyCode", "minorUnitScale", "handover", "payment", "priceSource", "negotiationId"] as const)
    .every((key) => a[key] === b[key]);
}

export function parseAgreementTerms(value: unknown): AgreementTerms | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const int = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  if (typeof v.listingId !== "string" || !int(v.quantity) || !int(v.unitMinor) || !int(v.totalMinor) || !int(v.minorUnitScale)) return undefined;
  if (typeof v.currencyCode !== "string" || (v.handover !== "PICKUP" && v.handover !== "DELIVERY") || v.payment !== "CASH_ON_HANDOVER") return undefined;
  if (v.priceSource !== "NEGOTIATION" && v.priceSource !== "LISTING") return undefined;
  if (v.negotiationId !== null && typeof v.negotiationId !== "string") return undefined;
  return v as unknown as AgreementTerms;
}

export function agreementLabels(terms: AgreementTerms) {
  const money = (minor: number) => formatMinorAmount(minor, terms.minorUnitScale, terms.currencyCode);
  return {
    quantityLabel: `${terms.quantity}`,
    unitLabel: money(terms.unitMinor),
    totalLabel: money(terms.totalMinor),
    handoverLabel: HANDOVER_LABELS[terms.handover],
    paymentLabel: PAYMENT_LABEL,
    priceSourceLabel: terms.priceSource === "NEGOTIATION" ? "السعر الذي قبله البائع في التفاوض" : "السعر المسجل في الإعلان",
  };
}

/** The message text both parties see; built by the server from the terms, never typed. */
export function agreementText(terms: AgreementTerms, title: string): string {
  const labels = agreementLabels(terms);
  return [
    `اتفاق مقترح على «${title}»:`,
    `الكمية: ${labels.quantityLabel}`,
    `سعر الوحدة: ${labels.unitLabel} (${labels.priceSourceLabel})`,
    `الإجمالي: ${labels.totalLabel}`,
    `التسليم: ${labels.handoverLabel}`,
    `الدفع: ${labels.paymentLabel}`,
  ].join("\n");
}

export const AGREEMENT_CONFIRMATION_TEXT = "أؤكد الاتفاق كما هو.";
