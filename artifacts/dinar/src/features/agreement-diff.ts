import type { ConnectAgreement } from "@workspace/api-zod/connect-platform";
import { minorToDecimal } from "@workspace/global";

export interface AgreementDiffItem {
  key: string;
  label: string;
  before: string;
  after: string;
}

export function formatDurationAr(seconds: number): string {
  if (seconds <= 0) return `${seconds} ثانية`;
  if (seconds % 86400 === 0) {
    const days = seconds / 86400;
    return `${days} ${days === 1 ? "يوم" : days === 2 ? "يومان" : "أيام"} (${seconds} ثانية)`;
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} ${hours === 1 ? "ساعة" : "ساعات"} (${seconds} ثانية)`;
  }
  if (seconds % 60 === 0) {
    const mins = seconds / 60;
    return `${mins} دقيقة (${seconds} ثانية)`;
  }
  return `${seconds} ثانية`;
}

function formatCommission(terms: ConnectAgreement): string {
  return terms.commission.kind === "PERCENTAGE"
    ? `${terms.commission.basisPoints / 100}% (${terms.currency})`
    : `${minorToDecimal(terms.commission.amountMinor, terms.currency)} ${terms.currency}`;
}

const REFUND_LABELS: Record<ConnectAgreement["refundPolicy"], string> = {
  PRO_RATA_ELIGIBLE_BASE: "تخفيض العمولة بحسب الأساس المؤهل المسترد",
  FULL_REVERSAL_ON_ANY_REFUND: "عكس العمولة كاملة عند أي استرداد",
};

const ROUNDING_LABELS: Record<ConnectAgreement["rounding"], string> = {
  FLOOR: "وحدة العملة الصغرى الأدنى",
  HALF_UP: "أقرب وحدة صغرى والنصف إلى الأعلى",
};

/**
 * Pure diff comparator between two server `ConnectAgreement` versions.
 * Highlights every meaningful change between an older version and a newer version
 * without mutating or interpreting server rules.
 */
export function diffConnectAgreements(
  previous: ConnectAgreement,
  current: ConnectAgreement,
): AgreementDiffItem[] {
  const diffs: AgreementDiffItem[] = [];
  const pushIf = (key: string, label: string, before: string, after: string) => {
    if (before !== after) diffs.push({ key, label, before, after });
  };

  pushIf("commission", "العمولة والعملة", formatCommission(previous), formatCommission(current));
  pushIf(
    "attributionWindowSeconds",
    "مدة الإسناد",
    formatDurationAr(previous.attributionWindowSeconds),
    formatDurationAr(current.attributionWindowSeconds),
  );
  pushIf(
    "reportingGraceSeconds",
    "مهلة تأكيد التحويل",
    formatDurationAr(previous.reportingGraceSeconds),
    formatDurationAr(current.reportingGraceSeconds),
  );
  pushIf(
    "effectivePeriod",
    "فترة السريان",
    `${previous.effectiveFrom} → ${previous.effectiveUntil ?? "مفتوحة"}`,
    `${current.effectiveFrom} → ${current.effectiveUntil ?? "مفتوحة"}`,
  );
  pushIf(
    "settlementDueDays",
    "موعد الاستحقاق",
    `${previous.settlementDueDays} يومًا`,
    `${current.settlementDueDays} يومًا`,
  );
  pushIf(
    "refundPolicy",
    "سياسة الاسترداد",
    REFUND_LABELS[previous.refundPolicy],
    REFUND_LABELS[current.refundPolicy],
  );
  pushIf(
    "rounding",
    "سياسة التقريب",
    ROUNDING_LABELS[previous.rounding],
    ROUNDING_LABELS[current.rounding],
  );
  pushIf(
    "eligibleEvents",
    "الأحداث المؤهلة",
    [...previous.eligibleEvents].sort().join(", "),
    [...current.eligibleEvents].sort().join(", "),
  );
  pushIf(
    "excludedProducts",
    "المنتجات المستثناة",
    previous.excludedProductIds.join("، ") || "لا توجد",
    current.excludedProductIds.join("، ") || "لا توجد",
  );
  pushIf(
    "excludedCategories",
    "التصنيفات المستثناة",
    previous.excludedCategoryIds.join("، ") || "لا توجد",
    current.excludedCategoryIds.join("، ") || "لا توجد",
  );
  pushIf(
    "categoryRates",
    "النسب الخاصة",
    previous.categoryRates.map((r) => `${r.categoryId}:${r.basisPoints / 100}%`).join("، ") || "لا توجد",
    current.categoryRates.map((r) => `${r.categoryId}:${r.basisPoints / 100}%`).join("، ") || "لا توجد",
  );
  pushIf("paymentTerms", "شروط الدفع", previous.paymentTerms, current.paymentTerms);
  pushIf("cancellationPolicy", "شروط الإلغاء", previous.cancellationPolicy, current.cancellationPolicy);
  pushIf("termsText", "نص الاتفاقية الكامل", `(${previous.termsText.length} حرف)`, `(${current.termsText.length} حرف)`);
  pushIf("privacyPolicyVersion", "نسخة إشعار الخصوصية", previous.privacyPolicyVersion, current.privacyPolicyVersion);

  return diffs;
}
