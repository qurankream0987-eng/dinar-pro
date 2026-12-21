import { memo } from "react";
import { Check, MessageSquare, PackageCheck, X } from "lucide-react";
import { GlassCard3D } from "../../cards/GlassCard3D.tsx";
import { getSellerOrderStatusLabelAr } from "../seller-orders.ts";
import type { SellerOrderAction, SellerOrdersSummary, SellerOrderStatus } from "../types.ts";

export interface SellerOrdersCardProps {
  summary: SellerOrdersSummary;
  onAction?: (orderId: string, action: SellerOrderAction) => void;
  formatTime?: (epochMs: number) => string;
}

const STATUS_META: Record<SellerOrderStatus, { bg: string; fg: string; border: string }> = {
  NEW: {
    bg: "var(--v2-tone-info-bg)",
    fg: "var(--v2-tone-info-fg)",
    border: "var(--v2-tone-info-border)",
  },
  AWAITING_REPLY: {
    bg: "var(--v2-tone-warning-bg)",
    fg: "var(--v2-tone-warning-fg)",
    border: "var(--v2-tone-warning-border)",
  },
  AGREED: {
    bg: "var(--v2-tone-success-bg)",
    fg: "var(--v2-tone-success-fg)",
    border: "var(--v2-tone-success-border)",
  },
  CLOSED: {
    bg: "var(--v2-glass-bg-inset)",
    fg: "var(--v2-text-muted)",
    border: "var(--v2-glass-border)",
  },
};

const defaultFormatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString("ar-KW", { hour: "2-digit", minute: "2-digit" });

/**
 * Unified Seller Orders Summary Card inside chat.
 * Triggered by: "جاسم ما الطلبات التي وصلتني؟"
 */
export const SellerOrdersCard = memo(function SellerOrdersCard({
  summary,
  onAction,
  formatTime = defaultFormatTime,
}: SellerOrdersCardProps) {
  return (
    <GlassCard3D tone="NEUTRAL" ariaLabel="الطلبات الواردة" testId="commerce-seller-orders">
      <div className="p-4 space-y-3" style={{ color: "var(--v2-text-primary)" }}>
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--v2-accent-gold-bg)", color: "var(--v2-accent-gold)" }}
            >
              <PackageCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-[15px] font-semibold leading-relaxed">الطلبات التي وصلتك</h3>
              <p className="text-[12px]" style={{ color: "var(--v2-text-muted)" }}>
                إجمالي {summary.total} طلب
                {summary.appliedFilter.todayOnly ? " • اليوم فقط" : ""}
              </p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="group" aria-label="ملخص الحالات">
          {(["NEW", "AWAITING_REPLY", "AGREED", "CLOSED"] as SellerOrderStatus[]).map((status) => (
            <div
              key={status}
              className="rounded-xl border px-2.5 py-2 text-center"
              style={{
                background: STATUS_META[status].bg,
                color: STATUS_META[status].fg,
                borderColor: STATUS_META[status].border,
              }}
            >
              <div className="text-[16px] font-bold tabular-nums">{summary.counts[status]}</div>
              <div className="text-[11px] font-medium leading-relaxed">
                {getSellerOrderStatusLabelAr(status)}
              </div>
            </div>
          ))}
        </div>

        {summary.orders.length === 0 ? (
          <div
            className="v2-glass-inset rounded-2xl p-4 text-center text-[14px]"
            style={{ color: "var(--v2-text-secondary)" }}
          >
            لا توجد طلبات مطابقة حالياً. جرّب: «الطلبات الجديدة» أو «طلبات اليوم فقط».
          </div>
        ) : (
          <ul className="space-y-2.5">
            {summary.orders.map((order) => {
              const meta = STATUS_META[order.status];
              const isClosed = order.status === "CLOSED";
              return (
                <li key={order.orderId} className="v2-glass-inset rounded-2xl p-3 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold leading-relaxed truncate">
                        {order.productTitle}
                      </p>
                      <p className="text-[12px] leading-snug" style={{ color: "var(--v2-text-muted)" }}>
                        {order.buyerName} • {formatTime(order.createdAt)} •{" "}
                        <span className="tabular-nums">
                          {order.amount} {order.currency}
                        </span>
                      </p>
                    </div>
                    <span
                      className="shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
                      style={{ background: meta.bg, color: meta.fg, borderColor: meta.border }}
                    >
                      {getSellerOrderStatusLabelAr(order.status)}
                    </span>
                  </div>

                  {!isClosed && (
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => onAction?.(order.orderId, "REPLY")}
                        className="v2-glass-tap inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border text-[13px] font-semibold transition-transform active:scale-95"
                        style={{
                          borderColor: "var(--v2-glass-border-strong)",
                          background: "var(--v2-glass-bg-elevated)",
                        }}
                      >
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        رد
                      </button>
                      <button
                        type="button"
                        onClick={() => onAction?.(order.orderId, "CONFIRM")}
                        className="v2-glass-tap inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border text-[13px] font-semibold transition-transform active:scale-95"
                        style={{
                          borderColor: "var(--v2-tone-success-border)",
                          background: "var(--v2-tone-success-bg)",
                          color: "var(--v2-tone-success-fg)",
                        }}
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        تأكيد
                      </button>
                      <button
                        type="button"
                        onClick={() => onAction?.(order.orderId, "DECLINE")}
                        className="v2-glass-tap inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border text-[13px] font-semibold transition-transform active:scale-95"
                        style={{
                          borderColor: "var(--v2-tone-danger-border)",
                          background: "var(--v2-tone-danger-bg)",
                          color: "var(--v2-tone-danger-fg)",
                        }}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        رفض
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </GlassCard3D>
  );
});
