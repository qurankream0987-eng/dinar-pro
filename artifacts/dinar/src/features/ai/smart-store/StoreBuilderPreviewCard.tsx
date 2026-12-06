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
  const publishActionCommand = allowed.has("PUBLISH")
    ? "انشر المتجر"
    : allowed.has("ACTIVATE") || allowed.has("CONFIRM")
      ? "أكد"
      : null;
  const canConfirmPublish =
    active &&
    Boolean(onSend) &&
    !isPublished &&
    publishActionCommand !== null;

  const missingKey = business.missingField?.trim();
  const quickEdits = isEn ? blueprint.quickEditPromptsEn : blueprint.quickEditPromptsAr;
  const totalCount = business.summary?.total ?? business.listings?.length ?? 0;
  const publishedCount = business.summary?.published;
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
            {canConfirmPublish && publishActionCommand && (
              <button
                type="button"
                data-testid="store-builder-confirm-publish"
                onClick={() => onSend?.(publishActionCommand)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2"
                style={{
                  backgroundColor: "var(--store-accent)",
                  color: "var(--store-accent-fg)",
                }}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                {allowed.has("ACTIVATE") && !allowed.has("PUBLISH")
                  ? isEn
                    ? "Activate Business"
                    : "تشغيل النشاط"
                  : isEn
                    ? "Confirm & Publish Store"
                    : "تأكيد ونشر المتجر"}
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

          {/* Progressive Missing Information Prompt (server-sourced only) */}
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

          {/* Server-Provided Review Details (never client-invented checklists) */}
          {business.reviewLines && business.reviewLines.length > 0 && (
            <ul
              className="space-y-1.5 rounded-xl border border-border/60 bg-background/60 p-3 text-xs"
              data-testid="store-builder-server-review-lines"
              aria-label={isEn ? "Business details from server" : "تفاصيل النشاط من الخادم"}
            >
              {business.reviewLines.map((line, index) => (
                <li key={index} className="text-foreground">
                  {line}
                </li>
              ))}
            </ul>
          )}

          {/* Real Server Draft / Catalog Counts */}
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>
              {isEn ? "Total items:" : "إجمالي العناصر:"}{" "}
              <strong className="text-foreground tabular-nums">{totalCount}</strong>
            </span>
            {publishedCount !== undefined && (
              <span>
                {isEn ? "Published items:" : "العناصر المنشورة:"}{" "}
                <strong className="text-foreground tabular-nums">{publishedCount}</strong>
              </span>
            )}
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
