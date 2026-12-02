import React, { memo, useMemo } from "react";
import { CheckCircle2, CircleDashed, Edit3, Sparkles } from "lucide-react";
import type { BusinessPayload } from "../business-types";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";
import { SmartStoreHeader } from "./SmartStoreHeader";
import {
  resolveDomainBlueprint,
  type StoreSector,
  type StoreThemePresetId,
} from "./domain-blueprints";

export interface StoreBuilderPreviewCardProps {
  /** Authoritative server business payload (D3-A). */
  business: BusinessPayload;
  /** Optional sector override when previewing before backend persistence. */
  sectorOverride?: StoreSector;
  /** Optional merchant-selected theme preview (presentation-only until CL-SS-03 persists theme). */
  themeOverride?: StoreThemePresetId;
  active?: boolean;
  dir?: "rtl" | "ltr";
  onSend?: (command: string) => void;
}

/**
 * SS01 — Conversational Store Builder Preview Card.
 *
 * - Adapts automatically to the merchant's sector (FOOD, FASHION, SERVICES, ELECTRONICS,
 *   FURNITURE, GROCERY, or GENERAL) via `resolveDomainBlueprint`.
 * - Highlights only missing essential fields (`business.missingField` + sector checklist).
 * - Never auto-publishes: requires explicit merchant confirmation via authorized actions.
 * - Strictly excludes any unapproved $50 fee or new subscription entitlement.
 */
export const StoreBuilderPreviewCard = memo(function StoreBuilderPreviewCard({
  business,
  sectorOverride,
  themeOverride,
  active = true,
  dir = "rtl",
  onSend,
}: StoreBuilderPreviewCardProps) {
  const isEn = dir === "ltr";
  const storeName =
    business.businessName?.trim() ||
    business.name?.trim() ||
    (isEn ? "New Smart Store Draft" : "مسودة متجر ذكي جديد");

  const blueprint = useMemo(
    () =>
      resolveDomainBlueprint(
        sectorOverride ??
          business.businessType ??
          business.businessTypeLabel ??
          business.description ??
          storeName,
      ),
    [sectorOverride, business.businessType, business.businessTypeLabel, business.description, storeName],
  );

  const isPublished =
    business.status === "ACTIVE" ||
    business.status === "PUBLISHED" ||
    business.publicationEligibility === "PUBLISHED";

  const allowed = new Set(business.allowedActions ?? []);
  const canConfirmPublish =
    active &&
    Boolean(onSend) &&
    !isPublished &&
    (allowed.has("PUBLISH") || allowed.has("CONFIRM") || Boolean(business.canPublish));

  const missingKey = business.missingField?.trim();
  const quickEdits = isEn ? blueprint.quickEditPromptsEn : blueprint.quickEditPromptsAr;
  const listingsCount = business.summary?.total ?? business.listings?.length ?? 0;
  const draftsCount = business.drafts?.length ?? 0;

  return (
    <StoreThemeScope sector={blueprint.sector} themeId={themeOverride} dir={dir}>
      <UnifiedCardShell
        label={storeName}
        size="WIDE"
        dir={dir}
        state={business.stale ? "DISABLED" : "READY"}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {isEn ? "Smart Store Builder" : "منشئ المتجر الذكي بالمحادثة"}
              </h3>
              <p className="text-xs text-muted-foreground">{isEn ? blueprint.labelEn : blueprint.labelAr}</p>
            </div>
            <span
              data-testid="store-builder-status-badge"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: isPublished ? "var(--store-accent)" : "var(--store-surface-tint)",
                color: isPublished ? "var(--store-accent-fg)" : "var(--foreground)",
                border: "1px solid var(--store-border-tint)",
              }}
            >
              {isPublished ? <CheckCircle2 size={12} aria-hidden="true" /> : <CircleDashed size={12} aria-hidden="true" />}
              {isPublished
                ? isEn
                  ? "Published"
                  : "منشور"
                : isEn
                  ? "Draft — Not Published Yet"
                  : "مسودة — غير منشور بعد"}
            </span>
          </div>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {isEn
                ? "Publishing requires explicit owner confirmation."
                : "النشر يتم فقط بعد تأكيد صاحب النشاط صراحةً."}
            </span>
            {canConfirmPublish && (
              <button
                type="button"
                data-testid="store-builder-confirm-publish"
                onClick={() => onSend?.(allowed.has("PUBLISH") ? "انشر المتجر" : "تأكيد")}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2"
                style={{
                  backgroundColor: "var(--store-accent)",
                  color: "var(--store-accent-fg)",
                }}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                {isEn ? "Confirm & Publish Store" : "تأكيد ونشر المتجر"}
              </button>
            )}
          </div>
        }
      >
        <div className="space-y-3" data-testid="store-builder-preview-card" data-sector={blueprint.sector}>
          <SmartStoreHeader
            storeName={storeName}
            sector={blueprint.sector}
            storeKind="BUSINESS"
            storeMode="SELL_INSIDE_JASSIM"
            verified={business.verificationStatus === "VERIFIED"}
            subtitle={business.description}
            dir={dir}
          />

          {/* Active Sector Traits (Services never show physical inventory/shipping) */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]" data-testid="store-builder-traits">
            <span className="font-semibold text-muted-foreground">
              {isEn ? "Enabled capabilities:" : "السمات المفعّلة للقطاع:"}
            </span>
            {blueprint.traits.map((trait) => (
              <span
                key={trait}
                className="rounded-lg border border-border/70 bg-muted/40 px-2 py-0.5 font-mono text-[11px]"
              >
                {trait}
              </span>
            ))}
          </div>

          {/* Progressive Missing Information Prompt */}
          {missingKey && (
            <div
              role="status"
              data-testid="store-builder-missing-field"
              className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs"
            >
              <span className="font-semibold">
                {isEn ? "Next detail needed: " : "المعلومة الناقصة التالية: "}
              </span>
              <span>{business.prompt ?? missingKey}</span>
            </div>
          )}

          {/* Sector-Specific Progressive Checklist */}
          <ul className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2" aria-label={isEn ? "Store setup fields" : "حقول تجهيز المتجر"}>
            {blueprint.builderFields.map((field) => {
              const isMissing = missingKey?.toLowerCase() === field.key.toLowerCase();
              return (
                <li
                  key={field.key}
                  className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                    isMissing ? "border-amber-500/50 bg-amber-500/10" : "border-border/60 bg-background/60"
                  }`}
                >
                  <div>
                    <div className="font-semibold text-foreground">
                      {isEn ? field.labelEn : field.labelAr}
                      {field.required && <span className="ms-1 text-amber-600">*</span>}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {isEn ? field.exampleEn : field.exampleAr}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Real Draft / Catalog Counts */}
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>
              {isEn ? "Published items:" : "العناصر المسجّلة:"}{" "}
              <strong className="text-foreground tabular-nums">{listingsCount}</strong>
            </span>
            <span>
              {isEn ? "Saved drafts:" : "المسودات المحفوظة:"}{" "}
              <strong className="text-foreground tabular-nums">{draftsCount}</strong>
            </span>
          </div>

          {/* Conversational Revision Shortcuts */}
          {active && onSend && (
            <div className="space-y-1.5 border-t border-border/60 pt-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                <Sparkles size={12} aria-hidden="true" />
                {isEn ? "Revise conversationally:" : "عدّل المسودة بالمحادثة:"}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {quickEdits.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    onClick={() => onSend(cmd)}
                    className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-border/70 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2"
                  >
                    <Edit3 size={12} aria-hidden="true" />
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </UnifiedCardShell>
    </StoreThemeScope>
  );
});
