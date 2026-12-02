import React, { memo } from "react";
import { ArrowUpLeft, MapPin, Star } from "lucide-react";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";
import { FactProvenanceBadge, type CommerceSourceProvenance } from "./FactProvenanceBadge";
import { CompatibilityBanner, type CompatibilityStatus } from "./CompatibilityBanner";
import type { StoreSector } from "./domain-blueprints";

export interface UnifiedCommerceOffering {
  id: string;
  title: string;
  providerName: string;
  sector: StoreSector;
  provenance: CommerceSourceProvenance;
  verified?: boolean;
  /** Server-verified price label (never fabricated). */
  priceLabel: string;
  available: boolean;
  locationLabel?: string;
  /** Verified rating only when supplied by the source; omit otherwise. */
  rating?: { value: number; count: number };
  compatibility?: { status: CompatibilityStatus; note?: string };
  actionLabel: string;
}

export interface UnifiedCommerceCardProps {
  offering: UnifiedCommerceOffering;
  dir?: "rtl" | "ltr";
  onAction?: (offeringId: string) => void;
}

/**
 * SS05 — Neutral Unified Commerce Discovery Card.
 *
 * Presents native stores, individual sellers, service providers, and Jassim Connect
 * partners with equal visual standing and explicit source provenance — zero paid bias.
 */
export const UnifiedCommerceCard = memo(function UnifiedCommerceCard({
  offering,
  dir = "rtl",
  onAction,
}: UnifiedCommerceCardProps) {
  const isEn = dir === "ltr";

  return (
    <StoreThemeScope sector={offering.sector} dir={dir}>
      <UnifiedCardShell
        label={offering.title}
        size="COMPACT"
        dir={dir}
        state={offering.available ? "READY" : "DISABLED"}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FactProvenanceBadge
              source={offering.provenance}
              verified={offering.verified}
              dir={dir}
            />
            {offering.locationLabel && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <MapPin size={11} aria-hidden="true" />
                {offering.locationLabel}
              </span>
            )}
          </div>
        }
        footer={
          <div className="flex items-center justify-between gap-2">
            <div className="font-extrabold tabular-nums text-foreground" data-testid="unified-offering-price">
              <bdi>{offering.priceLabel}</bdi>
            </div>
            <button
              type="button"
              disabled={!offering.available || !onAction}
              data-testid={`unified-action-${offering.id}`}
              onClick={() => onAction?.(offering.id)}
              className="inline-flex min-h-11 items-center gap-1 rounded-xl px-3.5 py-1.5 text-xs font-bold disabled:opacity-50"
              style={{
                backgroundColor: "var(--store-accent)",
                color: "var(--store-accent-fg)",
              }}
            >
              <span>{offering.actionLabel}</span>
              <ArrowUpLeft size={13} aria-hidden="true" />
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-xs" data-testid={`unified-commerce-card-${offering.id}`}>
          <div>
            <h4 className="text-sm font-bold text-foreground">{offering.title}</h4>
            <p className="text-muted-foreground">{offering.providerName}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={
                offering.available
                  ? "font-semibold text-emerald-600 dark:text-emerald-400"
                  : "font-semibold text-destructive"
              }
            >
              {offering.available
                ? isEn
                  ? "Available"
                  : "متوفر"
                : isEn
                  ? "Unavailable"
                  : "غير متوفر حالياً"}
            </span>
            {offering.rating && (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Star size={11} className="fill-amber-400 text-amber-400" aria-hidden="true" />
                <bdi dir="ltr">
                  {offering.rating.value.toFixed(1)} ({offering.rating.count})
                </bdi>
              </span>
            )}
          </div>

          {offering.compatibility && (
            <CompatibilityBanner
              status={offering.compatibility.status}
              note={offering.compatibility.note}
              dir={dir}
            />
          )}
        </div>
      </UnifiedCardShell>
    </StoreThemeScope>
  );
});
