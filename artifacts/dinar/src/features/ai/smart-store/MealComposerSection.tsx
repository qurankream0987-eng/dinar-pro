import React, { memo } from "react";
import { AlertTriangle, Check, Minus, Plus, UtensilsCrossed } from "lucide-react";
import {
  type CompositionSlot,
  type CompositionState,
} from "./composition-reducer";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";

export interface MealComposerSectionProps {
  storeName: string;
  mealTitle: string;
  slots: readonly CompositionSlot[];
  state: CompositionState;
  /** Server-formatted authoritative total (never computed in browser). */
  serverTotalLabel?: string;
  /** Honest disclosure when live backend contract CL-SS-01/02/04 is pending. */
  isFixturePreview?: boolean;
  busy?: boolean;
  dir?: "rtl" | "ltr";
  onSelectSlot?: (slotId: string, optionId: string) => void;
  onToggleModifier?: (slotId: string, optionId: string) => void;
  onChangeQuantity?: (quantity: number) => void;
  onConfirmMeal?: () => void;
}

/**
 * SS03 — Restaurant Meal Composer Section.
 *
 * Supports manual and natural-language partial meal composition (e.g. Lamb Mandi + Pepsi ->
 * swap Lamb to Chicken while preserving rice, portion, Pepsi, salad, and quantity).
 * Displays server-only quote totals and explicit unavailable-item notices.
 */
export const MealComposerSection = memo(function MealComposerSection({
  storeName,
  mealTitle,
  slots,
  state,
  serverTotalLabel,
  isFixturePreview = false,
  busy = false,
  dir = "rtl",
  onSelectSlot,
  onToggleModifier,
  onChangeQuantity,
  onConfirmMeal,
}: MealComposerSectionProps) {
  const isEn = dir === "ltr";

  const selectedLabels = slots.flatMap((slot) => {
    const ids = state.selectedBySlot[slot.slotId] ?? [];
    return slot.options.filter((o) => ids.includes(o.id)).map((o) => o.label);
  });

  const missingRequired = slots.filter(
    (slot) => slot.required && (state.selectedBySlot[slot.slotId]?.length ?? 0) === 0,
  );

  return (
    <StoreThemeScope sector="FOOD" dir={dir}>
      <UnifiedCardShell
        label={mealTitle}
        size="WIDE"
        dir={dir}
        state={busy ? "LOADING" : state.lastError ? "ERROR" : "READY"}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">{mealTitle}</h3>
              <p className="text-xs text-muted-foreground">{storeName}</p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-[11px] font-mono">
              <UtensilsCrossed size={12} aria-hidden="true" />
              rev #{state.revision}
            </span>
          </div>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] text-muted-foreground">
                {serverTotalLabel
                  ? isEn
                    ? "Server-verified total"
                    : "الإجمالي المعتمد من الخادم"
                  : isEn
                    ? "Final price is confirmed by the server"
                    : "السعر النهائي يُحتسب ويُؤكَّد من الخادم"}
              </div>
              {serverTotalLabel && (
                <div className="text-base font-extrabold tabular-nums" data-testid="meal-server-total">
                  <bdi>{serverTotalLabel}</bdi>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy || state.quantity <= 1}
                aria-label={isEn ? "Decrease quantity" : "إنقاص الكمية"}
                onClick={() => onChangeQuantity?.(state.quantity - 1)}
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-background disabled:opacity-50"
              >
                <Minus size={15} aria-hidden="true" />
              </button>
              <span className="min-w-6 text-center text-sm font-bold tabular-nums" data-testid="meal-quantity">
                {state.quantity}
              </span>
              <button
                type="button"
                disabled={busy}
                aria-label={isEn ? "Increase quantity" : "زيادة الكمية"}
                onClick={() => onChangeQuantity?.(state.quantity + 1)}
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-background disabled:opacity-50"
              >
                <Plus size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={busy || missingRequired.length > 0 || !onConfirmMeal}
                data-testid="meal-confirm-btn"
                onClick={() => onConfirmMeal?.()}
                className="inline-flex min-h-11 items-center rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
                style={{
                  backgroundColor: "var(--store-accent)",
                  color: "var(--store-accent-fg)",
                }}
              >
                {isEn ? "Add Meal to Cart" : "إضافة الوجبة للسلة"}
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 text-xs" data-testid="meal-composer-section">
          {isFixturePreview && (
            <p
              role="note"
              data-testid="meal-fixture-notice"
              className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px]"
            >
              {isEn
                ? "Preview contract mode — awaiting CL-SS-01/02/04 live server persistence."
                : "وضع معاينة العقد — بانتظار ربط عقود الخادم الحية CL-SS-01/02/04."}
            </p>
          )}

          {state.lastError && (
            <div
              role="alert"
              data-testid="meal-composer-error"
              className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-foreground"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
              <span>{state.lastError}</span>
            </div>
          )}

          {/* Active Composition Summary */}
          <div className="rounded-xl border border-border/60 bg-muted/25 p-2.5" data-testid="meal-selection-summary">
            <div className="mb-1.5 font-semibold text-muted-foreground">
              {isEn ? "Current meal configuration:" : "تكوين الوجبة الحالي:"}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selectedLabels.map((lbl, idx) => (
                <span
                  key={`${lbl}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold"
                  style={{
                    backgroundColor: "var(--store-surface-tint)",
                    border: "1px solid var(--store-border-tint)",
                  }}
                >
                  <Check size={12} aria-hidden="true" />
                  {lbl}
                </span>
              ))}
            </div>
          </div>

          {/* Slot Selectors */}
          <div className="space-y-3">
            {slots.map((slot) => {
              const chosen = new Set(state.selectedBySlot[slot.slotId] ?? []);
              return (
                <fieldset key={slot.slotId} className="space-y-1.5 border-0 p-0">
                  <legend className="text-xs font-bold text-foreground">
                    {slot.label}
                    {slot.required && <span className="ms-1 text-amber-600">*</span>}
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {slot.options.map((opt) => {
                      const isSelected = chosen.has(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy || !opt.available}
                          aria-pressed={isSelected}
                          data-testid={`meal-opt-${slot.slotId}-${opt.id}`}
                          onClick={() =>
                            slot.multi
                              ? onToggleModifier?.(slot.slotId, opt.id)
                              : onSelectSlot?.(slot.slotId, opt.id)
                          }
                          className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 ${
                            !opt.available ? "opacity-50 line-through" : ""
                          }`}
                          style={
                            isSelected
                              ? {
                                  backgroundColor: "var(--store-accent)",
                                  color: "var(--store-accent-fg)",
                                  borderColor: "var(--store-accent)",
                                }
                              : undefined
                          }
                        >
                          <span>{opt.label}</span>
                          {opt.priceLabel && (
                            <span className="opacity-85">
                              <bdi dir="ltr">{opt.priceLabel}</bdi>
                            </span>
                          )}
                          {!opt.available && (
                            <span className="text-[10px]">
                              ({isEn ? "Unavailable" : "غير متاح"})
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </div>
      </UnifiedCardShell>
    </StoreThemeScope>
  );
});
