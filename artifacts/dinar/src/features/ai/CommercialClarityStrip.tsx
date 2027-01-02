import React, { memo } from "react";
import { ArrowRight, CheckCircle2, Clock3, ShieldAlert, XCircle } from "lucide-react";
import type { Negotiation } from "./surface/commerce-adapters";

export type CommercialAgreementClass = "PROPOSED" | "CONFIRMED_AGREEMENT" | "CLOSED";

export interface CommercialClarityModel {
  agreementClass: CommercialAgreementClass;
  agreementBadgeAr: string;
  agreementBadgeEn: string;
  buyerRequestAr: string;
  currentOfferAr: string;
  offerOwnerAr: string;
  acceptedConfirmed: boolean;
  availableOptionsAr: string[];
  nextStepAr: string;
  historyStepsAr: string[];
}

function fmt(val: string | null | undefined, currency?: string): string | null {
  if (!val) return null;
  const n = Number(val);
  const clean = Number.isFinite(n) ? String(n) : val;
  return `${clean} ${currency ?? ""}`.trim();
}

const DECISION_LABELS_AR: Record<string, string> = {
  ACCEPT: "قبول العرض",
  COUNTER: "تقديم عرض مضاد",
  REJECT: "رفض العرض",
  WITHDRAW: "سحب العرض",
};

/**
 * Pure server-payload mapper answering the 7 mandatory G-UX-03 commercial clarity questions.
 * Never computes prices, never invents discounts, and strictly separates proposed offers
 * from server-confirmed agreements (`status === "ACCEPTED"`).
 */
export function deriveCommercialClarity(neg: Negotiation): CommercialClarityModel {
  const status = neg.status ?? (neg.view === "REVIEW" || neg.view === "HYPOTHETICAL" ? "DRAFT" : "UNKNOWN");
  const isAccepted = status === "ACCEPTED";
  const isClosed = status === "REJECTED" || status === "WITHDRAWN" || status === "EXPIRED";

  const agreementClass: CommercialAgreementClass = isAccepted
    ? "CONFIRMED_AGREEMENT"
    : isClosed
      ? "CLOSED"
      : "PROPOSED";

  const agreementBadgeAr = isAccepted
    ? "اتفاق مؤكد في السجل"
    : isClosed
      ? "مغلق — لا يوجد اتفاق"
      : "عرض مقترح — لم يُؤكَّد اتفاق بعد";

  const agreementBadgeEn = isAccepted
    ? "Confirmed Agreement"
    : isClosed
      ? "Closed — No Agreement"
      : "Proposed Offer — Not Yet Confirmed";

  const listed = fmt(neg.listedPrice, neg.currency);
  const buyerOffer = fmt(neg.offerAmount, neg.currency);
  const sellerCounter = fmt(neg.counterAmount, neg.currency);
  const agreed = fmt(neg.agreedAmount, neg.currency);
  const qtyText = neg.quantity && neg.quantity > 1 ? ` (الكمية: ${neg.quantity})` : "";

  const buyerRequestAr = neg.priceRequest
    ? `طلب عرض سعر بدون مبلغ محدد${qtyText}`
    : buyerOffer
      ? `شراء «${neg.title ?? "العرض"}» بسعر مقترح ${buyerOffer}${qtyText}`
      : `شراء «${neg.title ?? "العرض"}»${qtyText}`;

  const currentOfferAr = agreed
    ? `السعر المتفق عليه رسمياً: ${agreed}`
    : sellerCounter
      ? `عرض مضاد من البائع: ${sellerCounter}`
      : buyerOffer
        ? `عرض مقدم من المشتري: ${buyerOffer}`
        : listed
          ? `السعر المعلن: ${listed}`
          : "لم يُحدَّد مبلغ نهائي بعد";

  const offerOwnerAr = sellerCounter
    ? "البائع (عرض مضاد)"
    : buyerOffer
      ? "المشتري"
      : "إعلان البائع الأصلي";

  const availableOptionsAr = (neg.decisions ?? []).map((d) => DECISION_LABELS_AR[d] ?? d);

  let nextStepAr = "راجع تفاصيل العرض أدناه.";
  if (neg.view === "REVIEW") {
    nextStepAr = neg.action === "ACCEPT_NEGOTIATION" ? "أكّد قبول السعر من البطاقة."
      : neg.action === "REJECT_NEGOTIATION" ? "أكّد رفض العرض من البطاقة."
        : neg.action === "WITHDRAW_NEGOTIATION" ? "أكّد سحب العرض من البطاقة."
          : "أكّد إرسال العرض من أزرار البطاقة ليُسجَّل رسمياً.";
  } else if (neg.view === "HYPOTHETICAL") {
    nextStepAr = "هذه حسبة توضيحية فقط؛ لم يُرسَل أي عرض بعد.";
  } else if (isAccepted) {
    nextStepAr = neg.role === "SELLER"
      ? neg.ordered ? "وصل طلب المشتري بهذا السعر؛ تابعه من بطاقة الطلب." : "قُبل العرض. ننتظر أن يرسل المشتري طلبه بهذا السعر."
      : neg.ordered
      ? "تم استخدام هذا الاتفاق في طلب فعلي؛ تابع حالة الطلب والتوصيل."
      : "تم قبول العرض رسمياً؛ يمكنك المتابعة لإتمام الطلب وفق شروط البائع.";
  } else if (isClosed) {
    nextStepAr = neg.role === "SELLER" ? "انتهت جولة التفاوض هذه دون التزام." : "انتهت جولة التفاوض هذه دون التزام؛ يمكنك بدء عرض جديد إذا كان الإعلان متاحاً.";
  } else if (availableOptionsAr.length > 0) {
    nextStepAr = `دورك الآن: يمكنك (${availableOptionsAr.join("، ")}).`;
  } else {
    nextStepAr = neg.role === "BUYER" ? "بانتظار رد البائع على عرضك." : "بانتظار رد المشتري.";
  }

  const historyStepsAr: string[] = [];
  if (listed) historyStepsAr.push(`السعر المعلن: ${listed}`);
  if (buyerOffer) historyStepsAr.push(`عرض المشتري: ${buyerOffer}`);
  if (sellerCounter) historyStepsAr.push(`رد البائع المضاد: ${sellerCounter}`);
  if (agreed) historyStepsAr.push(`الاتفاق المؤكد: ${agreed}`);

  return {
    agreementClass,
    agreementBadgeAr,
    agreementBadgeEn,
    buyerRequestAr,
    currentOfferAr,
    offerOwnerAr,
    acceptedConfirmed: isAccepted,
    availableOptionsAr,
    nextStepAr,
    historyStepsAr,
  };
}

export interface CommercialClarityStripProps {
  negotiation: Negotiation;
  dir?: "rtl" | "ltr";
}

/**
 * G-UX-03 — Commercial State & Negotiation Clarity Banner.
 * Explicitly distinguishes PROPOSED offers from CONFIRMED agreements.
 */
export const CommercialClarityStrip = memo(function CommercialClarityStrip({
  negotiation,
  dir = "rtl",
}: CommercialClarityStripProps) {
  if (negotiation.view === "LIST" || negotiation.view === "UNAVAILABLE") return null;
  const isEn = dir === "ltr";
  const model = deriveCommercialClarity(negotiation);

  const badgeTone =
    model.agreementClass === "CONFIRMED_AGREEMENT"
      ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
      : model.agreementClass === "CLOSED"
        ? "border-border bg-muted/50 text-muted-foreground"
        : "border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-300";

  return (
    <div
      dir={dir}
      data-testid="commercial-clarity-strip"
      data-agreement-class={model.agreementClass}
      data-accepted={String(model.acceptedConfirmed)}
      className="mt-3 max-w-xl space-y-2 rounded-xl border border-border/80 bg-card/90 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-bold ${badgeTone}`}>
          {model.agreementClass === "CONFIRMED_AGREEMENT" ? (
            <CheckCircle2 size={13} aria-hidden="true" />
          ) : model.agreementClass === "CLOSED" ? (
            <XCircle size={13} aria-hidden="true" />
          ) : (
            <Clock3 size={13} aria-hidden="true" />
          )}
          {isEn ? model.agreementBadgeEn : model.agreementBadgeAr}
        </span>
        {/* Once agreed there is no current offer, so it has no owner. */}
        {!model.acceptedConfirmed && (
          <span className="text-[11px] text-muted-foreground">
            صاحب العرض الحالي: <strong className="text-foreground">{model.offerOwnerAr}</strong>
          </span>
        )}
      </div>

      <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <div>
          <dt className="text-[11px] text-muted-foreground">طلب المشتري</dt>
          <dd className="font-semibold text-foreground">{model.buyerRequestAr}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{model.acceptedConfirmed ? "الاتفاق" : "العرض الحالي"}</dt>
          <dd className="font-semibold text-foreground">{model.currentOfferAr}</dd>
        </div>
      </dl>

      {model.historyStepsAr.length > 1 && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 text-[11px] text-muted-foreground"
          data-testid="commercial-negotiation-timeline"
        >
          {model.historyStepsAr.map((step, idx) => (
            <React.Fragment key={step}>
              {idx > 0 && <ArrowRight size={11} className="rtl:rotate-180" aria-hidden="true" />}
              <span className="rounded bg-muted/50 px-1.5 py-0.5 text-foreground">{step}</span>
            </React.Fragment>
          ))}
        </div>
      )}

      <p className="flex items-start gap-1.5 border-t border-border/60 pt-2 font-medium text-foreground" data-testid="commercial-next-step">
        <ShieldAlert size={13} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        <span>الخطوة التالية: {model.nextStepAr}</span>
      </p>
    </div>
  );
});
