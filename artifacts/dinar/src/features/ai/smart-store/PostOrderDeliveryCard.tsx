import React, { memo } from "react";
import { CheckCircle2, Clock, MapPin, Package, ShieldCheck, Store, Truck, User } from "lucide-react";
import type { DeliveryOrderView } from "../delivery-types";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";

export type TrackingHealthState = "LIVE" | "STALE" | "STOPPED" | "UNAVAILABLE";

export interface PostOrderDeliveryCardProps {
  /** Authoritative server delivery view from `delivery-turn.ts` / `lib/delivery.ts`. */
  order: DeliveryOrderView;
  /** Optional authoritative live tracking state from `useGetOrderTracking`. */
  trackingState?: TrackingHealthState;
  /** Optional server-verified tracking status copy (never fabricated). */
  trackingNote?: string;
  /** Optional explicit flag when the order is a pure service appointment (hides courier shipping). */
  isServiceAppointment?: boolean;
  dir?: "rtl" | "ltr";
  onSelectMethod?: (method: string) => void;
}

function methodIcon(method: string) {
  if (method === "PICKUP") return <Store size={14} aria-hidden="true" />;
  if (method === "COURIER") return <Truck size={14} aria-hidden="true" />;
  return <User size={14} aria-hidden="true" />;
}

function trackingLabel(state: TrackingHealthState, isEn: boolean): string {
  switch (state) {
    case "LIVE":
      return isEn ? "Live courier tracking" : "تتبع مباشر للمندوب";
    case "STALE":
      return isEn ? "Last known location (stale)" : "آخر موقع معروف (قديم)";
    case "STOPPED":
      return isEn ? "Tracking stopped (order completed)" : "توقف التتبع بعد اكتمال الطلب";
    case "UNAVAILABLE":
      return isEn ? "Live tracking unavailable" : "التتبع المباشر غير متاح حالياً";
  }
}

/**
 * SS07 — Post-Order Delivery & Tracking Card.
 *
 * - Renders ONLY authoritative `DeliveryOrderView` options (`PICKUP`, `SELLER_DELIVERY`, `COURIER`).
 * - Never fabricates delivery providers, available drivers, fees, routes, or ETAs.
 * - Keeps service appointments distinct from physical courier shipping.
 * - Multi-provider / Connect courier quote comparison remains gated on backend contract `CL-SS-06`.
 */
export const PostOrderDeliveryCard = memo(function PostOrderDeliveryCard({
  order,
  trackingState,
  trackingNote,
  isServiceAppointment = false,
  dir = "rtl",
  onSelectMethod,
}: PostOrderDeliveryCardProps) {
  const isEn = dir === "ltr";
  const visibleOptions = isServiceAppointment
    ? order.options.filter((opt) => opt.method !== "COURIER")
    : order.options;

  return (
    <UnifiedCardShell
      label={isEn ? `Delivery for Order #${order.orderRef}` : `توصيل الطلب #${order.orderRef}`}
      size="MEDIUM"
      dir={dir}
      state={order.fulfillment?.failureLabel ? "ERROR" : "READY"}
      header={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-foreground">
              {isEn ? `Delivery for Order #${order.orderRef}` : `توصيل الطلب #${order.orderRef}`}
            </h3>
            <p className="text-xs text-muted-foreground">{order.listingTitle}</p>
          </div>
          <span
            data-testid="post-order-status-badge"
            className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2.5 py-0.5 text-[11px] font-semibold"
          >
            <Package size={12} aria-hidden="true" />
            {order.fulfillment?.statusLabel ?? order.orderStatus}
          </span>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck size={13} aria-hidden="true" />
            {isEn
              ? "Location is shared once only after your explicit tap."
              : "لا يُشارك موقعك إلا لمرة واحدة بعد تأكيدك الصريح."}
          </span>
          {!order.fee.implemented && order.fee.note && (
            <span data-testid="post-order-fee-note">{order.fee.note}</span>
          )}
        </div>
      }
    >
      <div className="space-y-3 text-xs" data-testid="post-order-delivery-card">
        {/* Authoritative Fulfillment Status */}
        {order.fulfillment && (
          <div className="rounded-xl border border-border/70 bg-muted/30 px-3 py-2">
            <div className="flex items-center justify-between gap-2 font-semibold text-foreground">
              <span className="inline-flex items-center gap-1.5">
                {methodIcon(order.fulfillment.method)}
                {order.fulfillment.methodLabel}
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={13} aria-hidden="true" />
                {order.fulfillment.statusLabel}
              </span>
            </div>
            {order.fulfillment.failureLabel && (
              <p role="alert" className="mt-1 text-destructive">
                {order.fulfillment.failureLabel}
              </p>
            )}
          </div>
        )}

        {/* Authoritative Delivery Options (never fabricated) */}
        {visibleOptions.length > 0 && (
          <div className="space-y-1.5" data-testid="post-order-delivery-options">
            <div className="font-semibold text-foreground">
              {isServiceAppointment
                ? isEn
                  ? "Service fulfillment options:"
                  : "خيارات تنفيذ الخدمة المتاحة:"
                : isEn
                  ? "Verified delivery options:"
                  : "خيارات التوصيل المتاحة فعلياً:"}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {visibleOptions.map((opt) => {
                const interactive = opt.available && order.canSelectMethod && Boolean(onSelectMethod);
                return (
                  <button
                    key={opt.method}
                    type="button"
                    disabled={!interactive}
                    data-testid={`delivery-option-${opt.method}`}
                    onClick={() => interactive && onSelectMethod?.(opt.method)}
                    className={`flex min-h-11 flex-col items-start justify-center rounded-xl border px-3 py-2 text-start transition focus-visible:outline-none focus-visible:ring-2 ${
                      opt.available
                        ? "border-border bg-background hover:bg-muted/40"
                        : "border-border/50 bg-muted/20 opacity-65"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      {methodIcon(opt.method)}
                      {opt.label}
                    </span>
                    {!opt.available && opt.reason && (
                      <span className="mt-0.5 text-[11px] text-muted-foreground">{opt.reason}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Explicit Tracking State (LIVE / STALE / STOPPED / UNAVAILABLE) */}
        {trackingState && (
          <div
            role="status"
            data-testid="post-order-tracking-state"
            data-tracking-state={trackingState}
            className="flex items-start gap-2 rounded-xl border border-border/70 bg-background px-3 py-2"
          >
            <Clock size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div>
              <div className="font-semibold text-foreground">{trackingLabel(trackingState, isEn)}</div>
              {trackingNote && <p className="mt-0.5 text-muted-foreground">{trackingNote}</p>}
            </div>
          </div>
        )}

        {/* Coarse Destination Summary (No Raw Coordinates Exposed) */}
        {(order.destination || order.serviceLocation) && (
          <div className="flex items-center gap-1.5 text-muted-foreground" data-testid="post-order-location-summary">
            <MapPin size={13} aria-hidden="true" />
            <span>
              {order.serviceLocation
                ? `${order.serviceLocation.city}${order.serviceLocation.area ? `، ${order.serviceLocation.area}` : ""}`
                : `${order.destination!.city}${order.destination!.area ? `، ${order.destination!.area}` : ""}`}
            </span>
          </div>
        )}
      </div>
    </UnifiedCardShell>
  );
});
