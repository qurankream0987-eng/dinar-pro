import { memo } from "react";
import { MapPin, ShoppingBag, Tag, User } from "lucide-react";
import { GlassCard3D } from "./GlassCard3D";

export type ProductCardSize = "COMPACT" | "MEDIUM" | "WIDE";
export type ProductCardState = "READY" | "LOADING" | "SUCCESS" | "ERROR" | "EMPTY" | "DISABLED" | (string & {});

/** Matches artifacts/dinar/src/features/ai/surface/SmartCards.tsx ProductCardProps exactly. */
export interface ProductCardProps {
  title: string;
  priceLabel?: string | null;
  available?: boolean;
  sellerName?: string | null;
  city?: string | null;
  imageUrl?: string | null;
  imageAlt?: string;
  attributes?: Array<{ label: string; value: string; ltr?: boolean }>;
  state?: ProductCardState;
  size?: ProductCardSize;
  dir?: "rtl" | "ltr" | "auto";
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  testId?: string;
}

const MAX_WIDTH: Record<ProductCardSize, string> = {
  COMPACT: "max-w-[320px]",
  MEDIUM: "max-w-[440px]",
  WIDE: "max-w-[560px]",
};

export const ProductCard = memo(function ProductCard({
  title,
  priceLabel,
  available = true,
  sellerName,
  city,
  imageUrl,
  imageAlt,
  attributes,
  state = "READY",
  size = "MEDIUM",
  dir = "rtl",
  actionLabel,
  onAction,
  busy = false,
  testId = "smart-product-card",
}: ProductCardProps) {
  const isLtr = dir === "ltr";
  const isLoading = state === "LOADING";
  const isDisabled = state === "DISABLED";
  const badgeLabel = available
    ? isLtr ? "Available" : "متوفر"
    : isLtr ? "Unavailable" : "غير متوفر";

  return (
    <GlassCard3D
      dir={dir}
      tone={available ? "NEUTRAL" : "WARNING"}
      ariaLabel={title}
      testId={testId}
      className={`w-full ${MAX_WIDTH[size]}`}
      dataAttributes={{ "data-state": state, "data-size": size }}
    >
      <div className="p-3.5 sm:p-4">
        {/* Header */}
        <header className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="grid size-10 shrink-0 place-items-center rounded-2xl border"
              style={{
                borderColor: "var(--v2-accent-gold-border)",
                background: "var(--v2-accent-gold-bg)",
                color: "var(--v2-accent-gold)",
              }}
              aria-hidden="true"
            >
              <Tag size={18} />
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold leading-snug" style={{ color: "var(--v2-text-primary)" }}>
                {title}
              </h3>
              {sellerName && (
                <p className="mt-0.5 flex items-center gap-1 truncate text-xs" style={{ color: "var(--v2-text-muted)" }}>
                  <User size={12} aria-hidden="true" />
                  <span className="truncate">{sellerName}</span>
                </p>
              )}
            </div>
          </div>

          <span
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold"
            style={
              available
                ? {
                    color: "var(--v2-tone-success-fg)",
                    background: "var(--v2-tone-success-bg)",
                    borderColor: "var(--v2-tone-success-border)",
                  }
                : {
                    color: "var(--v2-tone-warning-fg)",
                    background: "var(--v2-tone-warning-bg)",
                    borderColor: "var(--v2-tone-warning-border)",
                  }
            }
          >
            <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
            {badgeLabel}
          </span>
        </header>

        {/* Content */}
        {isLoading ? (
          <div className="mt-3.5 space-y-2.5" role="status" aria-live="polite">
            <div className="h-36 w-full animate-pulse rounded-2xl bg-slate-500/15" />
            <div className="h-4 w-2/3 animate-pulse rounded-lg bg-slate-500/15" />
            <div className="h-4 w-1/2 animate-pulse rounded-lg bg-slate-500/15" />
          </div>
        ) : (
          <div className="mt-3.5 space-y-3">
            {imageUrl && (
              <div className="overflow-hidden rounded-[var(--v2-radius-inner)] border" style={{ borderColor: "var(--v2-glass-border)" }}>
                <img
                  src={imageUrl}
                  alt={imageAlt ?? title}
                  loading="lazy"
                  className="aspect-[16/9] w-full object-cover transition-transform duration-500"
                />
              </div>
            )}

            {/* Price & City row */}
            <div className="v2-glass-inset flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div>
                <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
                  {isLtr ? "Price" : "السعر"}
                </p>
                {priceLabel ? (
                  <p className="text-base font-extrabold tabular-nums" style={{ color: "var(--v2-accent-gold)" }} dir="ltr">
                    {priceLabel}
                  </p>
                ) : (
                  <p className="text-xs font-medium" style={{ color: "var(--v2-text-muted)" }} data-testid={`${testId}-no-price`}>
                    {isLtr ? "Price confirmed by seller." : "السعر يُؤكد من البائع."}
                  </p>
                )}
              </div>
              {city && (
                <span className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium" style={{ borderColor: "var(--v2-glass-border)", color: "var(--v2-text-secondary)" }}>
                  <MapPin size={13} aria-hidden="true" />
                  <span>{city}</span>
                </span>
              )}
            </div>

            {/* Attributes grid */}
            {attributes && attributes.length > 0 && (
              <dl className="grid grid-cols-2 gap-2">
                {attributes.map((attr) => (
                  <div key={attr.label} className="v2-glass-inset px-3 py-2">
                    <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>{attr.label}</dt>
                    <dd className="mt-0.5 truncate text-xs font-semibold" style={{ color: "var(--v2-text-primary)" }} dir={attr.ltr ? "ltr" : "auto"}>
                      {attr.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}

        {/* Footer action (44px+ tap target) */}
        {actionLabel && onAction && (
          <footer className="mt-3.5">
            <button
              type="button"
              data-testid={`${testId}-action`}
              disabled={!available || busy || isDisabled}
              onClick={onAction}
              className="v2-glass-tap flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-bold shadow-sm transition-transform active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                background: "var(--v2-accent-primary)",
                color: "var(--v2-accent-primary-fg)",
              }}
            >
              <ShoppingBag size={16} aria-hidden="true" />
              <span>{busy ? (isLtr ? "Processing…" : "جارٍ التنفيذ…") : actionLabel}</span>
            </button>
          </footer>
        )}
      </div>
    </GlassCard3D>
  );
});
