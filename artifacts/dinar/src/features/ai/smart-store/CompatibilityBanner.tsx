import React, { memo } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle } from "lucide-react";

export type CompatibilityStatus = "COMPATIBLE" | "INCOMPATIBLE" | "NOT_VERIFIED";

export interface CompatibilityBannerProps {
  status: CompatibilityStatus;
  note?: string;
  dir?: "rtl" | "ltr";
}

/**
 * SS05 — Authoritative Compatibility Banner (Electronics, Furniture, Bundles).
 * Never claims compatibility from model guesswork; marks unverified rules explicitly.
 */
export const CompatibilityBanner = memo(function CompatibilityBanner({
  status,
  note,
  dir = "rtl",
}: CompatibilityBannerProps) {
  const isEn = dir === "ltr";
  const defaultCopy: Record<CompatibilityStatus, string> = {
    COMPATIBLE: isEn
      ? "Verified compatible based on catalog specifications."
      : "توافق متحقق منه وفق مواصفات الكتالوج.",
    INCOMPATIBLE: isEn
      ? "Incompatible selection — please replace the conflicting component."
      : "تعارض في التوافق — يرجى استبدال القطعة غير المتوافقة.",
    NOT_VERIFIED: isEn
      ? "Compatibility has not been verified from structured specs."
      : "لم يُتحقق من التوافق آلياً لعدم توفر قواعد مواصفات كاملة.",
  };

  const toneClass =
    status === "COMPATIBLE"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : status === "INCOMPATIBLE"
        ? "border-destructive/40 bg-destructive/10 text-destructive"
        : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";

  return (
    <div
      dir={dir}
      role={status === "INCOMPATIBLE" ? "alert" : "status"}
      data-testid="compatibility-banner"
      data-compatibility={status}
      className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${toneClass}`}
    >
      {status === "COMPATIBLE" ? (
        <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      ) : status === "INCOMPATIBLE" ? (
        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      ) : (
        <HelpCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      )}
      <span>{note ?? defaultCopy[status]}</span>
    </div>
  );
});
