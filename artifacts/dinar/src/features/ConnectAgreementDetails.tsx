import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ConnectAgreement } from "@workspace/api-zod/connect-platform";
import { minorToDecimal } from "@workspace/global";
import { formatDurationAr } from "./agreement-diff";

const EVENT_LABELS: Record<string, string> = {
  PURCHASE_COMPLETED: "شراء مكتمل",
  BOOKING_CONFIRMED: "حجز مؤكد",
  SERVICE_COMPLETED: "خدمة مكتملة",
};

export function ConnectAgreementDetails({
  terms,
  changedKeys,
  defaultLongTextOpen = false,
}: {
  terms: ConnectAgreement;
  /** Optional list of field keys changed compared to the previous version. */
  changedKeys?: Set<string>;
  defaultLongTextOpen?: boolean;
}) {
  const [longTextOpen, setLongTextOpen] = useState(defaultLongTextOpen);
  const isChanged = (key: string) => Boolean(changedKeys?.has(key));
  const changedBadge = (
    <span className="ms-1.5 inline-block rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
      مُحدَّث
    </span>
  );

  return (
    <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]" data-testid="connect-agreement-details">
      {/* Section 1: Commission & Exclusions */}
      <section className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-2" data-testid="agreement-section-commission">
        <h4 className="text-xs font-bold text-foreground">
          1. العمولة والاستثناءات
          {(isChanged("commission") || isChanged("categoryRates") || isChanged("excludedProducts") || isChanged("excludedCategories")) && changedBadge}
        </h4>
        <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">العمولة</dt>
            <dd className="font-semibold">
              <bdi dir="ltr">
                {terms.commission.kind === "PERCENTAGE"
                  ? `${terms.commission.basisPoints / 100}%`
                  : minorToDecimal(terms.commission.amountMinor, terms.currency)}{" "}
                — {terms.currency}
              </bdi>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">النسب الخاصة</dt>
            <dd>
              {terms.categoryRates.map((rate) => `${rate.categoryId}: ${rate.basisPoints / 100}%`).join("، ") || "لا توجد"}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-muted-foreground">الاستثناءات</dt>
            <dd className="break-all text-xs">
              المنتجات: {terms.excludedProductIds.join("، ") || "لا توجد"}؛ التصنيفات:{" "}
              {terms.excludedCategoryIds.join("، ") || "لا توجد"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Section 2: Attribution & Effective Windows */}
      <section className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-2" data-testid="agreement-section-windows">
        <h4 className="text-xs font-bold text-foreground">
          2. الفترات والإسناد
          {(isChanged("attributionWindowSeconds") || isChanged("reportingGraceSeconds") || isChanged("effectivePeriod") || isChanged("settlementDueDays")) && changedBadge}
        </h4>
        <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">مدة الإسناد</dt>
            <dd>{formatDurationAr(terms.attributionWindowSeconds)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">مهلة تأكيد التحويل بعد انتهاء الإسناد</dt>
            <dd>{formatDurationAr(terms.reportingGraceSeconds)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">موعد الاستحقاق</dt>
            <dd>{terms.settlementDueDays} يومًا من الحدث المؤهل</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">فترة سريان الاتفاقية</dt>
            <dd className="text-xs">
              {new Date(terms.effectiveFrom).toLocaleString("ar")} —{" "}
              {terms.effectiveUntil ? new Date(terms.effectiveUntil).toLocaleString("ar") : "دون تاريخ انتهاء محدد"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Section 3: Policies & Eligible Events */}
      <section className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-2" data-testid="agreement-section-policies">
        <h4 className="text-xs font-bold text-foreground">
          3. الأحداث المؤهلة وسياسات الحساب والاسترداد
          {(isChanged("eligibleEvents") || isChanged("rounding") || isChanged("refundPolicy")) && changedBadge}
        </h4>
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">الأحداث المؤهلة</dt>
            <dd>{terms.eligibleEvents.map((event) => EVENT_LABELS[event] ?? event).join("، ")}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">قاعدة الحساب</dt>
            <dd className="text-xs">
              تُثبّت نسخة الاتفاقية عند الإحالة؛{" "}
              {terms.rounding === "FLOOR"
                ? "التقريب إلى وحدة العملة الصغرى الأدنى"
                : "التقريب إلى أقرب وحدة عملة صغرى، والنصف إلى الأعلى"}
              . لا يوجد تحويل عملات تلقائي.
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">الإلغاء والاسترداد</dt>
            <dd className="whitespace-pre-wrap text-xs">
              {terms.cancellationPolicy} —{" "}
              {terms.refundPolicy === "PRO_RATA_ELIGIBLE_BASE"
                ? "تخفيض العمولة بحسب الأساس المؤهل المسترد"
                : "عكس العمولة كاملة عند أي استرداد"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Section 4: Long Commercial & Legal Text (Collapsible for readability) */}
      <section className="rounded-xl border border-border/70 bg-muted/20 p-3 space-y-2" data-testid="agreement-section-legal">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-bold text-foreground">
            4. النصوص التجارية والخصوصية
            {(isChanged("termsText") || isChanged("paymentTerms") || isChanged("privacyPolicyVersion")) && changedBadge}
          </h4>
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground"
            aria-expanded={longTextOpen}
            data-testid="agreement-long-text-toggle"
            onClick={() => setLongTextOpen((open) => !open)}
          >
            <span>{longTextOpen ? "إخفاء النصوص التفصيلية" : "عرض النصوص التفصيلية"}</span>
            {longTextOpen ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
          </button>
        </div>

        <p className="text-xs text-muted-foreground">
          نسخة إشعار الخصوصية: <bdi dir="ltr" className="font-medium text-foreground">{terms.privacyPolicyVersion}</bdi>
        </p>

        {longTextOpen && (
          <div className="space-y-3 border-t border-border/60 pt-2.5 text-sm" data-testid="agreement-long-text-body">
            <div>
              <p className="text-xs font-semibold text-muted-foreground">شروط الدفع</p>
              <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed">{terms.paymentTerms}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">نص الاتفاقية الكامل</p>
              <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed">{terms.termsText}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">إشعار مشاركة معرّف الإحالة</p>
              <p className="mt-0.5 text-xs leading-relaxed">{terms.attributionNotice}</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
