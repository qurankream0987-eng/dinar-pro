import { memo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, EyeOff, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { getUiCopy } from "@/lib/ui-copy";
import { SurfaceCard, SurfaceHeader, SurfaceNotice } from "./primitives";
import type { SURFACE_ICONS } from "@workspace/api-zod/surface-composition";

export type UnifiedCardSize = "COMPACT" | "MEDIUM" | "WIDE";
export type UnifiedCardTone = "NEUTRAL" | "INFO" | "SUCCESS" | "WARNING" | "DANGER" | "GOLD";
export type UnifiedCardState = "READY" | "LOADING" | "SUCCESS" | "ERROR" | "EMPTY" | "DISABLED" | (string & {});

type IconName = (typeof SURFACE_ICONS)[number];

export interface UnifiedCardHeaderProps {
  title: string;
  subtitle?: string;
  badge?: { label: string; tone?: UnifiedCardTone };
  source?: string;
  icon?: IconName;
}

export interface UnifiedCardShellProps {
  /** Accessible label for the card region. */
  label: string;
  size?: UnifiedCardSize;
  tone?: UnifiedCardTone;
  state?: UnifiedCardState;
  status?: string;
  dir?: "rtl" | "ltr" | "auto";
  testId?: string;
  className?: string;
  /** Server envelope metadata preserved for inspection and tests. */
  card?: { schemaVersion?: number; surfaceId?: string; lifecycle?: string };
  /** Structured header (delegates to SurfaceHeader) or custom ReactNode header. */
  header?: ReactNode;
  headerProps?: UnifiedCardHeaderProps;
  /** Optional compact summary rendered above expandable details. */
  summary?: ReactNode;
  /** Optional expandable details section with an accessible toggle button. */
  details?: ReactNode;
  defaultExpanded?: boolean;
  expandLabel?: string;
  collapseDetailsLabel?: string;
  /** Main card content area. */
  children?: ReactNode;
  /** Optional footer slot (e.g., primary/secondary actions or disclosure). */
  footer?: ReactNode;
  /** Optional custom message shown in LOADING / EMPTY / ERROR / SUCCESS / DISABLED states. */
  stateMessage?: string;
  /** Optional hide/restore continuity controls (presentation-only; never mutates server state). */
  continuity?: {
    cardKey: string;
    collapsed: boolean;
    statusLabel?: string;
    hideLabel?: string;
    restoreLabel?: string;
    onToggleCollapse: (collapsed: boolean) => void;
  };
}

const DEFAULT_STATE_MESSAGE: Record<string, { ar: string; en: string; tone: "INFO" | "SUCCESS" | "WARNING" | "DANGER" }> = {
  LOADING: { ar: "جاري تحميل بيانات البطاقة...", en: "Loading card data...", tone: "INFO" },
  SUCCESS: { ar: "تم تحديث البطاقة بنجاح.", en: "Card updated successfully.", tone: "SUCCESS" },
  ERROR: { ar: "تعذر تحميل بيانات هذه البطاقة حالياً.", en: "Unable to load this card right now.", tone: "DANGER" },
  EMPTY: { ar: "لا توجد بيانات متاحة للعرض حالياً.", en: "No data available to display.", tone: "INFO" },
  DISABLED: { ar: "الإجراءات في هذه البطاقة غير متاحة حالياً.", en: "Actions on this card are currently unavailable.", tone: "WARNING" },
};

/**
 * G1 Unified Card Shell — reusable presentation frame built on top of `SurfaceCard` and
 * `ComposedSurface` tokens. Supports Header/Content/Footer, COMPACT/MEDIUM/WIDE sizing,
 * Loading/Success/Error/Empty/Disabled states, Summary/Details toggle, RTL/LTR direction,
 * and presentation-only hide/restore continuity without altering server contracts.
 */
export const UnifiedCardShell = memo(function UnifiedCardShell({
  label,
  size = "MEDIUM",
  tone,
  state = "READY",
  status,
  dir = "rtl",
  testId = "unified-card-shell",
  className,
  card,
  header,
  headerProps,
  summary,
  details,
  defaultExpanded = false,
  expandLabel,
  collapseDetailsLabel,
  children,
  footer,
  stateMessage,
  continuity,
}: UnifiedCardShellProps) {
  const [detailsOpen, setDetailsOpen] = useState(defaultExpanded);
  const copy = getUiCopy(dir);
  const isLtr = dir === "ltr";
  const isLoading = state === "LOADING";
  const isDisabled = state === "DISABLED";
  const isEmpty = state === "EMPTY";
  const isError = state === "ERROR";

  const resolvedTone: UnifiedCardTone =
    tone ?? (isError ? "DANGER" : state === "SUCCESS" ? "SUCCESS" : isDisabled ? "WARNING" : "NEUTRAL");

  const defaultNotice = DEFAULT_STATE_MESSAGE[state];
  const resolvedNoticeText = stateMessage ?? (defaultNotice ? (isLtr ? defaultNotice.en : defaultNotice.ar) : undefined);

  if (continuity?.collapsed) {
    const restoreText = continuity.restoreLabel ?? copy.actions.restoreCard;
    return (
      <div
        className="ds-size"
        data-size={size}
        dir={dir}
        data-testid="card-continuity-collapsed"
        data-card-key={continuity.cardKey}
        data-card-state={state}
      >
        <div className="ds-card-collapsed-pill" role="region" aria-label={label}>
          <div className="ds-card-collapsed-meta">
            <span className="ds-card-collapsed-title">{headerProps?.title ?? label}</span>
            {continuity.statusLabel && (
              <span className="ds-badge" data-tone={resolvedTone} data-testid="card-continuity-status">
                {continuity.statusLabel}
              </span>
            )}
          </div>
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="card-continuity-restore"
            aria-label={`${restoreText}: ${headerProps?.title ?? label}`}
            onClick={() => continuity.onToggleCollapse(false)}
          >
            <RotateCcw size={15} aria-hidden />
            <span>{restoreText}</span>
          </button>
        </div>
      </div>
    );
  }

  const toggleShowText = expandLabel ?? copy.actions.showDetails;
  const toggleHideText = collapseDetailsLabel ?? copy.actions.hideDetails;
  const hideCardText = continuity?.hideLabel ?? copy.actions.hideCard;

  return (
    <div className="ds-size" data-size={size} dir={dir}>
      <SurfaceCard
        label={label}
        tone={resolvedTone}
        state={state}
        status={status}
        dir={dir}
        testId={testId}
        card={card}
        className={cn(
          "ds-card-shell",
          isLoading && "ds-card-loading",
          isDisabled && "ds-card-disabled",
          className,
        )}
      >
        {(header || headerProps || continuity) && (
          <div className="ds-card-shell-top" data-testid="unified-card-header">
            <div className="min-w-0 flex-1">
              {header ??
                (headerProps ? (
                  <SurfaceHeader
                    title={headerProps.title}
                    subtitle={headerProps.subtitle}
                    source={headerProps.source}
                    icon={headerProps.icon}
                    badge={
                      headerProps.badge
                        ? { label: headerProps.badge.label, tone: headerProps.badge.tone ?? "NEUTRAL" }
                        : undefined
                    }
                  />
                ) : null)}
            </div>
            {continuity && (
              <button
                type="button"
                className="ds-card-hide-btn"
                data-testid="card-continuity-hide"
                aria-label={`${hideCardText}: ${headerProps?.title ?? label}`}
                title={hideCardText}
                onClick={() => continuity.onToggleCollapse(true)}
              >
                <EyeOff size={15} aria-hidden />
                <span className="sr-only">{hideCardText}</span>
              </button>
            )}
          </div>
        )}

        <div
          className="ds-card-body"
          data-testid="unified-card-content"
          aria-busy={isLoading || undefined}
          aria-disabled={isDisabled || undefined}
        >
          {isLoading ? (
            <div className="ds-card-skeleton" role="status" aria-live="polite" data-testid="unified-card-loading">
              <div className="ds-card-skeleton-bar" style={{ width: "68%" }} />
              <div className="ds-card-skeleton-bar" style={{ width: "92%" }} />
              <div className="ds-card-skeleton-bar" style={{ width: "48%" }} />
              {resolvedNoticeText && <p className="ds-text ds-muted">{resolvedNoticeText}</p>}
            </div>
          ) : isEmpty ? (
            <div data-testid="unified-card-empty">
              {children ?? (resolvedNoticeText ? <SurfaceNotice tone="INFO" text={resolvedNoticeText} /> : null)}
            </div>
          ) : isError ? (
            <div data-testid="unified-card-error">
              {resolvedNoticeText && <SurfaceNotice tone="DANGER" text={resolvedNoticeText} />}
              {children}
            </div>
          ) : (
            <>
              {summary && (
                <div className="ds-card-summary" data-testid="unified-card-summary">
                  {summary}
                </div>
              )}
              {children}
              {details && (
                <div className="ds-card-details-wrap">
                  <button
                    type="button"
                    className="ds-card-details-toggle"
                    data-testid="unified-card-details-toggle"
                    aria-expanded={detailsOpen}
                    disabled={isDisabled}
                    onClick={() => setDetailsOpen((open) => !open)}
                  >
                    <span>{detailsOpen ? toggleHideText : toggleShowText}</span>
                    {detailsOpen ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
                  </button>
                  {detailsOpen && (
                    <div className="ds-card-details" data-testid="unified-card-details">
                      {details}
                    </div>
                  )}
                </div>
              )}
              {(state === "SUCCESS" || isDisabled) && resolvedNoticeText && (
                <SurfaceNotice tone={defaultNotice?.tone ?? "INFO"} text={resolvedNoticeText} />
              )}
            </>
          )}
        </div>

        {footer && (
          <footer
            className="ds-card-footer"
            data-testid="unified-card-footer"
            aria-disabled={isDisabled || undefined}
          >
            {footer}
          </footer>
        )}
      </SurfaceCard>
    </div>
  );
});
