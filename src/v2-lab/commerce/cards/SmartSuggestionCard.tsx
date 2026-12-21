import { memo } from "react";
import { Plus, Sparkles } from "lucide-react";
import { GlassCard3D } from "../../cards/GlassCard3D.tsx";
import type { CatalogProduct, SmartSuggestion } from "../types.ts";

export interface SmartSuggestionCardProps {
  suggestion: SmartSuggestion;
  onAddToCart?: (product: CatalogProduct) => void;
}

/**
 * Compact Smart Suggestion Card (max 1 per chat reply).
 * Paid suggestions are clearly labelled "ممول".
 */
export const SmartSuggestionCard = memo(function SmartSuggestionCard({
  suggestion,
  onAddToCart,
}: SmartSuggestionCardProps) {
  const { product, paid, sponsoredLabelAr, reasonAr } = suggestion;

  return (
    <GlassCard3D
      tone={paid ? "GOLD" : "SUCCESS"}
      ariaLabel={`اقتراح مكمل: ${product.titleAr}`}
      testId="commerce-smart-suggestion"
    >
      <div className="p-3.5 flex items-center justify-between gap-3" style={{ color: "var(--v2-text-primary)" }}>
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1 text-[11px] font-semibold"
              style={{ color: paid ? "var(--v2-accent-gold)" : "var(--v2-tone-success-fg)" }}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {paid ? (sponsoredLabelAr ?? "ممول") : "اقتراح مكمّل"}
            </span>
          </div>
          <h4 className="text-[14px] font-semibold leading-relaxed truncate">{product.titleAr}</h4>
          <p className="text-[12px] leading-snug" style={{ color: "var(--v2-text-muted)" }}>
            {reasonAr} •{" "}
            <span className="tabular-nums font-semibold" style={{ color: "var(--v2-text-secondary)" }}>
              {product.price} {product.currency}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onAddToCart?.(product)}
          aria-label={`أضف ${product.titleAr} للسلة`}
          className="v2-glass-tap shrink-0 inline-flex min-h-[44px] items-center gap-1 rounded-xl px-3.5 text-[13px] font-semibold transition-transform active:scale-95"
          style={{
            background: "var(--v2-accent-primary)",
            color: "var(--v2-accent-primary-fg)",
          }}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          أضف للسلة
        </button>
      </div>
    </GlassCard3D>
  );
});
