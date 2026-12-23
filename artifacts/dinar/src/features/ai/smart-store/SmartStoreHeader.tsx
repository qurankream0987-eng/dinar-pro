import { resolveAssetUrl } from "@/asset-url";
import React, { memo } from "react";
import { CheckCircle2, Globe, Store, User } from "lucide-react";
import { resolveDomainBlueprint, type StoreSector } from "./domain-blueprints";

export interface SmartStoreHeaderProps {
  storeName: string;
  sector?: StoreSector | string | null;
  storeKind?: "INDIVIDUAL" | "BUSINESS";
  storeMode?: "SELL_INSIDE_JASSIM" | "BUY_ON_MERCHANT_WEBSITE" | "MERCHANT_SYSTEM";
  logoUrl?: string;
  verified?: boolean;
  subtitle?: string;
  dir?: "rtl" | "ltr";
}

function modeLabel(mode: SmartStoreHeaderProps["storeMode"], isEn: boolean): string | null {
  if (mode === "MERCHANT_SYSTEM") return isEn ? "Connected Store" : "متجر متصل";
  if (mode === "BUY_ON_MERCHANT_WEBSITE") return isEn ? "Merchant Website" : "موقع التاجر";
  if (mode === "SELL_INSIDE_JASSIM") return isEn ? "Inside JassimAI" : "داخل JassimAI";
  return null;
}

/**
 * SS02 — Adaptive SmartStoreHeader.
 *
 * Displays store branding (logo or crisp monogram), sector label, seller kind
 * (business vs individual), verified status (only when server-verified), and
 * source mode using scoped `--store-*` theme tokens.
 */
export const SmartStoreHeader = memo(function SmartStoreHeader({
  storeName,
  sector,
  storeKind = "BUSINESS",
  storeMode = "SELL_INSIDE_JASSIM",
  logoUrl,
  verified = false,
  subtitle,
  dir = "rtl",
}: SmartStoreHeaderProps) {
  const isEn = dir === "ltr";
  const blueprint = resolveDomainBlueprint(sector);
  const sectorLabel = isEn ? blueprint.labelEn : blueprint.labelAr;
  const modeText = modeLabel(storeMode, isEn);
  const initial = (storeName.trim()[0] ?? "J").toUpperCase();

  return (
    <div
      className="ds-store-header flex flex-wrap items-center justify-between gap-2.5 rounded-xl px-3 py-2.5"
      style={{
        backgroundColor: "var(--store-surface-tint)",
        border: "1px solid var(--store-border-tint)",
      }}
      data-testid="smart-store-header"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {logoUrl ? (
          <img
            src={resolveAssetUrl(logoUrl)}
            alt={storeName}
            loading="lazy"
            className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border/60"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-bold"
            style={{
              backgroundColor: "var(--store-accent)",
              color: "var(--store-accent-fg)",
            }}
          >
            {initial}
          </span>
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-bold text-foreground">{storeName}</span>
            {verified && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: "var(--store-accent)",
                  color: "var(--store-accent-fg)",
                }}
                data-testid="smart-store-verified-badge"
              >
                <CheckCircle2 size={12} aria-hidden="true" />
                {isEn ? "Verified" : "موثّق"}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1" data-testid="smart-store-sector-label">
              {storeKind === "INDIVIDUAL" ? (
                <User size={12} aria-hidden="true" />
              ) : (
                <Store size={12} aria-hidden="true" />
              )}
              {sectorLabel}
            </span>
            {subtitle && <span className="truncate">• {subtitle}</span>}
          </div>
        </div>
      </div>

      {modeText && (
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-background/80 px-2.5 py-1 text-[11px] font-medium text-foreground"
          data-testid="smart-store-mode-badge"
        >
          {storeMode === "MERCHANT_SYSTEM" || storeMode === "BUY_ON_MERCHANT_WEBSITE" ? (
            <Globe size={12} aria-hidden="true" />
          ) : (
            <Store size={12} aria-hidden="true" />
          )}
          {modeText}
        </span>
      )}
    </div>
  );
});
