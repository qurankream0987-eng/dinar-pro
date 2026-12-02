import React, { memo } from "react";
import { RefreshCw, ShieldAlert, Shirt } from "lucide-react";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";
import { SizeGuideSheet, type SizeGuideRow } from "./SizeGuideSheet";

export interface OutfitPieceItem {
  slotId: string;
  slotLabel: string;
  productId: string;
  title: string;
  priceLabel: string;
  colorLabel?: string;
  selectedSize?: string;
  availableSizes: readonly { size: string; available: boolean }[];
  inStock: boolean;
}

export interface OutfitComposerSectionProps {
  cardId: string;
  revision: number;
  storeName: string;
  outfitTitle: string;
  pieces: readonly OutfitPieceItem[];
  /** Server-verified outfit total label (never calculated in browser). */
  serverTotalLabel?: string;
  /** Optional user-stated budget label for transparent comparison. */
  budgetLabel?: string;
  withinBudget?: boolean;
  /** Honest virtual try-on guard (must be false unless real supported capability exists). */
  tryOnAvailable?: false;
  tryOnReason?: string;
  sizeGuide?: { columns: readonly string[]; rows: readonly SizeGuideRow[] };
  dir?: "rtl" | "ltr";
  onSwapPiece?: (slotId: string) => void;
  onSelectSize?: (slotId: string, size: string) => void;
  onAddOutfitToCart?: () => void;
}

/**
 * SS04 — Fashion Outfit Composer Section.
 *
 * - Composes multi-piece outfits from real catalog items.
 * - Swapping a single piece (e.g. jacket) preserves all other pieces & sizes.
 * - Never fabricates stock, sizes, or virtual try-on availability.
 */
export const OutfitComposerSection = memo(function OutfitComposerSection({
  cardId,
  revision,
  storeName,
  outfitTitle,
  pieces,
  serverTotalLabel,
  budgetLabel,
  withinBudget,
  tryOnReason,
  sizeGuide,
  dir = "rtl",
  onSwapPiece,
  onSelectSize,
  onAddOutfitToCart,
}: OutfitComposerSectionProps) {
  const isEn = dir === "ltr";
  const allInStock = pieces.length > 0 && pieces.every((p) => p.inStock);

  return (
    <StoreThemeScope sector="FASHION" dir={dir}>
      <UnifiedCardShell
        label={outfitTitle}
        size="WIDE"
        dir={dir}
        state={allInStock ? "READY" : "ERROR"}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">{outfitTitle}</h3>
              <p className="text-xs text-muted-foreground">{storeName}</p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-[11px] font-semibold">
              <Shirt size={12} aria-hidden="true" />
              {budgetLabel
                ? withinBudget === false
                  ? isEn
                    ? `Over ${budgetLabel}`
                    : `تجاوز ${budgetLabel}`
                  : isEn
                    ? `Within ${budgetLabel}`
                    : `ضمن ${budgetLabel}`
                : `rev #${revision}`}
            </span>
          </div>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] text-muted-foreground">
                {isEn ? "Server-verified outfit total" : "إجمالي الطقم المعتمد من الخادم"}
              </div>
              {serverTotalLabel && (
                <div className="text-base font-extrabold tabular-nums" data-testid="outfit-server-total">
                  <bdi>{serverTotalLabel}</bdi>
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={!allInStock || !onAddOutfitToCart}
              data-testid="outfit-add-cart-btn"
              onClick={() => onAddOutfitToCart?.()}
              className="inline-flex min-h-11 items-center rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
              style={{
                backgroundColor: "var(--store-accent)",
                color: "var(--store-accent-fg)",
              }}
            >
              {isEn ? "Add Outfit to Cart" : "إضافة الطقم للسلة"}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs" data-testid="outfit-composer-section">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {pieces.map((piece) => (
              <div
                key={piece.slotId}
                data-testid={`outfit-slot-${piece.slotId}`}
                className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-background p-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{piece.slotLabel}</span>
                    <span className="font-mono">{piece.productId}</span>
                  </div>
                  <div className="font-bold text-foreground">{piece.title}</div>
                  <div className="text-muted-foreground">
                    {piece.colorLabel && <span>{piece.colorLabel} • </span>}
                    <strong className="tabular-nums text-foreground">
                      <bdi>{piece.priceLabel}</bdi>
                    </strong>
                  </div>
                  {!piece.inStock && (
                    <span className="inline-block rounded bg-destructive/15 px-2 py-0.5 text-[11px] font-semibold text-destructive">
                      {isEn ? "Out of stock" : "نفد من المخزون"}
                    </span>
                  )}
                  <div className="flex flex-wrap gap-1 pt-1">
                    {piece.availableSizes.map((sz) => {
                      const active = piece.selectedSize === sz.size;
                      return (
                        <button
                          key={sz.size}
                          type="button"
                          disabled={!sz.available || !onSelectSize}
                          aria-pressed={active}
                          onClick={() => onSelectSize?.(piece.slotId, sz.size)}
                          className={`min-h-9 min-w-9 rounded-lg border px-2 text-[11px] font-semibold ${
                            !sz.available ? "opacity-45 line-through" : ""
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: "var(--store-accent)",
                                  color: "var(--store-accent-fg)",
                                  borderColor: "var(--store-accent)",
                                }
                              : undefined
                          }
                        >
                          {sz.size}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {onSwapPiece && (
                  <button
                    type="button"
                    data-testid={`outfit-swap-${piece.slotId}`}
                    onClick={() => onSwapPiece(piece.slotId)}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/30 px-2.5 py-1.5 text-xs font-semibold hover:bg-muted/60"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    {isEn ? "Swap this piece only" : "استبدال هذه القطعة فقط"}
                  </button>
                )}
              </div>
            ))}
          </div>

          {sizeGuide && <SizeGuideSheet columns={sizeGuide.columns} rows={sizeGuide.rows} dir={dir} />}

          {/* Honest Virtual Try-On Guard */}
          <div
            role="note"
            data-testid="outfit-tryon-guard"
            className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground"
          >
            <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              {tryOnReason ??
                (isEn
                  ? "Virtual try-on is not enabled for this store; product photos represent real catalog items."
                  : "التجربة الافتراضية غير مفعّلة لهذا المتجر حالياً؛ الصور تمثل المنتجات الحقيقية في الكتالوج.")}
            </span>
          </div>
        </div>
      </UnifiedCardShell>
    </StoreThemeScope>
  );
});
