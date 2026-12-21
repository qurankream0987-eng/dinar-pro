import React, { memo, useMemo } from "react";
import { CheckCircle2, CircleDashed, Edit3, Sparkles } from "lucide-react";
import type { BusinessPayload } from "../business-types";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";
import { SmartStoreHeader } from "./SmartStoreHeader";
import {
  resolveDomainBlueprint,
  STORE_THEME_PRESETS,
  type StoreSector,
  type StoreThemePresetId,
} from "./domain-blueprints";

const presetOf = (value: unknown): StoreThemePresetId | undefined =>
  typeof value === "string" && value in STORE_THEME_PRESETS ? (value as StoreThemePresetId) : undefined;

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
 * - Never auto-publishes and offers no publish control of its own: publishing goes only through
 *   the server-listed actions of the composed surface rendered beside it.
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

  // Operating status as stored by the server (DRAFT, ACTIVE, SUSPENDED, CLOSED); anything else shows no badge.
  const STATUS_LABELS: Record<string, { ar: string; en: string; active: boolean }> = {
    DRAFT: { ar: "مسودة — غير منشور بعد", en: "Draft — Not Published Yet", active: false },
    ACTIVE: { ar: "نشط", en: "Active", active: true },
    SUSPENDED: { ar: "موقوف", en: "Suspended", active: false },
    CLOSED: { ar: "مغلق", en: "Closed", active: false },
  };
  const statusInfo = business.status ? STATUS_LABELS[business.status] : undefined;
  const isActive = statusInfo?.active === true;
  const isDraft = business.status === "DRAFT";

  const missingKey = business.missingField?.trim();
  const quickEdits = isEn ? blueprint.quickEditPromptsEn : blueprint.quickEditPromptsAr;
  const listingsCount = business.summary?.total ?? business.listings?.length ?? 0;
  // Only when the server sent the drafts list for this view; never a default zero.
  const draftsCount = Array.isArray(business.drafts) ? business.drafts.length : undefined;

  return (
    <StoreThemeScope sector={blueprint.sector} themeId={themeOverride ?? presetOf(business.themeId)} dir={dir}>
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
            {statusInfo && (
              <span
                data-testid="store-builder-status-badge"
                data-status={business.status}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: isActive ? "var(--store-accent)" : "var(--store-surface-tint)",
                  color: isActive ? "var(--store-accent-fg)" : "var(--foreground)",
                  border: "1px solid var(--store-border-tint)",
                }}
              >
                {isActive ? <CheckCircle2 size={12} aria-hidden="true" /> : <CircleDashed size={12} aria-hidden="true" />}
                {isEn ? statusInfo.en : statusInfo.ar}
              </span>
            )}
          </div>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {isEn
                ? "Publishing requires explicit owner confirmation."
                : "النشر يتم فقط بعد تأكيد صاحب النشاط صراحةً."}
            </span>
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

          {/* Real Draft / Catalog Counts */}
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>
              {isEn ? "Items:" : "العناصر المسجّلة:"}{" "}
              <strong className="text-foreground tabular-nums">{listingsCount}</strong>
            </span>
            {typeof business.summary?.published === "number" && (
              <span>
                {isEn ? "Published:" : "المنشور منها:"}{" "}
                <strong className="text-foreground tabular-nums">{business.summary.published}</strong>
              </span>
            )}
            {draftsCount !== undefined && (
              <span>
                {isEn ? "Saved drafts:" : "المسودات المحفوظة:"}{" "}
                <strong className="text-foreground tabular-nums">{draftsCount}</strong>
              </span>
            )}
          </div>

          {/* Store theme by speech: the server lists the presets; a choice is sent as words. */}
          {business.themeOptions && business.themeOptions.length > 0 && (
            <div className="space-y-1.5" data-testid="store-theme-options" role="group" aria-label={isEn ? "Store colours" : "ألوان المتجر"}>
              <div className="flex flex-wrap gap-1.5">
                {business.themeOptions.map((option) => {
                  const preset = presetOf(option.id);
                  if (!preset) return null;
                  const current = presetOf(business.themeId) === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      data-testid="store-theme-option"
                      data-theme={preset}
                      aria-pressed={current}
                      disabled={!active || !onSend}
                      onClick={() => onSend?.(`ألوان متجري: ${option.label}`)}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border/70 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 disabled:opacity-60 aria-pressed:border-foreground"
                    >
                      <span aria-hidden="true" className="h-4 w-4 rounded-full border border-border" style={{ backgroundColor: STORE_THEME_PRESETS[preset].accentHex }} />
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Conversational Revision Shortcuts */}
          {active && onSend && (
            <div className="space-y-1.5 border-t border-border/60 pt-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                <Sparkles size={12} aria-hidden="true" />
                {isEn ? "Revise conversationally:" : isDraft ? "عدّل المسودة بالمحادثة:" : "عدّل بالمحادثة:"}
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
