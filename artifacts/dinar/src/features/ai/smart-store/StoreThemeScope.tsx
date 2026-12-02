import React, { memo, type CSSProperties, type ReactNode } from "react";
import {
  resolveDomainBlueprint,
  resolveStoreTheme,
  type StoreSector,
  type StoreThemePresetId,
} from "./domain-blueprints";

export interface StoreThemeScopeProps {
  /** Store sector or vertical (e.g. FOOD, FASHION, SERVICES, ELECTRONICS). */
  sector?: StoreSector | string | null;
  /** Optional merchant-chosen theme preset; falls back to sector-appropriate WCAG AA theme. */
  themeId?: StoreThemePresetId | null;
  dir?: "rtl" | "ltr";
  className?: string;
  children: ReactNode;
}

/**
 * SS02 — Adaptive Store Identity Scope.
 *
 * Applies scoped CSS custom properties (`--store-accent`, `--store-accent-fg`,
 * `--store-surface-tint`, `--store-border-tint`) per store card so every sector
 * and merchant keeps its own visual identity without breaking JassimAI's design
 * system or WCAG 2.2 AA contrast. Never leaks styles outside the card subtree.
 */
export const StoreThemeScope = memo(function StoreThemeScope({
  sector,
  themeId,
  dir = "rtl",
  className,
  children,
}: StoreThemeScopeProps) {
  const blueprint = resolveDomainBlueprint(sector);
  const tokens = resolveStoreTheme(blueprint.sector, themeId);

  const scopeStyle = {
    "--store-accent": tokens.accentHex,
    "--store-accent-fg": tokens.accentForegroundHex,
    "--store-surface-tint": tokens.surfaceTint,
    "--store-border-tint": tokens.borderTint,
  } as CSSProperties;

  return (
    <div
      dir={dir}
      style={scopeStyle}
      data-testid="store-theme-scope"
      data-store-sector={blueprint.sector}
      data-store-theme={tokens.id}
      className={className ? `ds-store-theme-scope ${className}` : "ds-store-theme-scope"}
    >
      {children}
    </div>
  );
});
