import { memo } from "react";
import { Minus, Plus, ShoppingBag, Trash2 } from "lucide-react";
import { GlassCard3D } from "../../cards/GlassCard3D.tsx";
import { getCartTotals, groupCartBySeller } from "../cart.ts";
import type { CartState } from "../types.ts";

export interface LiveCartCardProps {
  cart: CartState;
  onUpdateQuantity?: (productId: string, quantity: number) => void;
  onRemove?: (productId: string) => void;
  onCheckout?: () => void;
  isLoading?: boolean;
}

/**
 * Compact live multi-seller cart card inside Jassim's unified chat.
 * Groups items by seller and opens one Cash-on-Delivery deal thread per seller on checkout.
 */
export const LiveCartCard = memo(function LiveCartCard({
  cart,
  onUpdateQuantity,
  onRemove,
  onCheckout,
  isLoading = false,
}: LiveCartCardProps) {
  const groups = groupCartBySeller(cart);
  const totals = getCartTotals(cart);

  if (isLoading) {
    return (
      <GlassCard3D tone="NEUTRAL" ariaLabel="جاري تحميل السلة">
        <div className="p-4 space-y-3 animate-pulse">
          <div className="h-5 w-32 rounded-full bg-slate-300/60 dark:bg-slate-600/50" />
          <div className="h-14 w-full rounded-2xl bg-slate-200/70 dark:bg-slate-700/50" />
          <div className="h-11 w-full rounded-full bg-slate-300/60 dark:bg-slate-600/50" />
        </div>
      </GlassCard3D>
    );
  }

  return (
    <GlassCard3D tone="INFO" ariaLabel="سلة المشتريات" testId="commerce-live-cart">
      <div className="p-4 space-y-3" style={{ color: "var(--v2-text-primary)" }}>
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--v2-tone-info-bg)", color: "var(--v2-tone-info-fg)" }}
            >
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold leading-relaxed truncate">سلة المشتريات</h3>
              <p className="text-[12px] leading-snug" style={{ color: "var(--v2-text-muted)" }}>
                {totals.totalItems} منتج • {totals.sellerCount} بائع
                {cart.userTier === "GUEST" ? " • محفوظة 24 ساعة" : " • محفوظة بحسابك"}
              </p>
            </div>
          </div>
        </header>

        {groups.length === 0 ? (
          <div
            className="v2-glass-inset rounded-2xl p-4 text-center text-[14px] leading-relaxed"
            style={{ color: "var(--v2-text-secondary)" }}
          >
            سلتك فارغة الآن. قل: «أضف هذا للسلة» أو اضغط زر السلة في أي منتج.
          </div>
        ) : (
          <div className="space-y-3">
            {groups.map((group) => (
              <section
                key={group.sellerId}
                className="v2-glass-inset rounded-2xl p-3 space-y-2.5"
                aria-label={`مجموعة البائع ${group.sellerName}`}
              >
                <div className="flex items-center justify-between text-[13px] font-semibold">
                  <span className="truncate">{group.sellerName}</span>
                  <span className="tabular-nums shrink-0" style={{ color: "var(--v2-text-secondary)" }}>
                    {group.subtotal} {group.currency}
                  </span>
                </div>

                <ul className="space-y-2">
                  {group.items.map((item) => (
                    <li key={item.productId} className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-medium leading-relaxed truncate">{item.title}</p>
                        <p className="text-[12px] tabular-nums" style={{ color: "var(--v2-text-muted)" }}>
                          {item.unitPrice} {item.currency}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity?.(item.productId, item.quantity - 1)}
                          aria-label={`إنقاص كمية ${item.title}`}
                          className="v2-glass-tap inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-transform active:scale-95"
                          style={{ borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-elevated)" }}
                        >
                          <Minus className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <span className="w-6 text-center text-[14px] font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity?.(item.productId, item.quantity + 1)}
                          aria-label={`زيادة كمية ${item.title}`}
                          className="v2-glass-tap inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-transform active:scale-95"
                          style={{ borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-elevated)" }}
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemove?.(item.productId)}
                          aria-label={`إزالة ${item.title} من السلة`}
                          className="v2-glass-tap inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-transform active:scale-95"
                          style={{
                            borderColor: "var(--v2-tone-danger-border)",
                            color: "var(--v2-tone-danger-fg)",
                            background: "var(--v2-tone-danger-bg)",
                          }}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            <button
              type="button"
              onClick={onCheckout}
              className="v2-glass-tap w-full min-h-[44px] rounded-2xl px-4 py-2.5 text-[14px] font-semibold transition-transform active:scale-[0.98]"
              style={{
                background: "var(--v2-accent-primary)",
                color: "var(--v2-accent-primary-fg)",
              }}
            >
              إتمام الطلب • الدفع عند الاستلام ({totals.sellerCount}{" "}
              {totals.sellerCount === 1 ? "صفقة" : "صفقات"})
            </button>
          </div>
        )}
      </div>
    </GlassCard3D>
  );
});
