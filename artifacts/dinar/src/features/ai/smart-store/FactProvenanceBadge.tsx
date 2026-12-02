import React, { memo } from "react";
import { Building2, Globe, HelpCircle, ShieldCheck, Store, User } from "lucide-react";

export type CommerceSourceProvenance =
  | "NATIVE_STORE"
  | "INDIVIDUAL_SELLER"
  | "BUSINESS_SERVICE"
  | "CONNECT_PARTNER"
  | "STORE_SYSTEM"
  | "MERCHANT_POLICY"
  | "UNCONFIRMED";

export interface FactProvenanceBadgeProps {
  source: CommerceSourceProvenance;
  policyVersion?: number;
  verified?: boolean;
  dir?: "rtl" | "ltr";
}

const LABELS: Record<CommerceSourceProvenance, { ar: string; en: string }> = {
  NATIVE_STORE: { ar: "متجر ذكي في جاسم", en: "Native Jassim Store" },
  INDIVIDUAL_SELLER: { ar: "بائع فردي", en: "Individual Seller" },
  BUSINESS_SERVICE: { ar: "مزود خدمة / شركة", en: "Business Service" },
  CONNECT_PARTNER: { ar: "شريك Jassim Connect", en: "Jassim Connect Partner" },
  STORE_SYSTEM: { ar: "من نظام المتجر", en: "Store System" },
  MERCHANT_POLICY: { ar: "سياسة التاجر", en: "Merchant Policy" },
  UNCONFIRMED: { ar: "معلومة غير مؤكدة", en: "Unconfirmed" },
};

/**
 * SS05 — Transparent Source & Fact Provenance Badge.
 * Never labels unverified data as verified; preserves exact commercial source identity.
 */
export const FactProvenanceBadge = memo(function FactProvenanceBadge({
  source,
  policyVersion,
  verified = false,
  dir = "rtl",
}: FactProvenanceBadgeProps) {
  const isEn = dir === "ltr";
  const base = isEn ? LABELS[source].en : LABELS[source].ar;
  const label =
    source === "MERCHANT_POLICY" && policyVersion ? `${base} v${policyVersion}` : base;

  const icon =
    source === "INDIVIDUAL_SELLER" ? (
      <User size={12} aria-hidden="true" />
    ) : source === "CONNECT_PARTNER" || source === "STORE_SYSTEM" ? (
      <Globe size={12} aria-hidden="true" />
    ) : source === "BUSINESS_SERVICE" ? (
      <Building2 size={12} aria-hidden="true" />
    ) : source === "UNCONFIRMED" ? (
      <HelpCircle size={12} aria-hidden="true" />
    ) : (
      <Store size={12} aria-hidden="true" />
    );

  return (
    <span
      dir={dir}
      data-testid="fact-provenance-badge"
      data-provenance={source}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
        source === "UNCONFIRMED"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-border/70 bg-muted/40 text-foreground"
      }`}
    >
      {icon}
      <span>{label}</span>
      {verified && source !== "UNCONFIRMED" && (
        <ShieldCheck size={12} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      )}
    </span>
  );
});
