/**
 * Order continuity.
 *
 * A checkout URL, a redirect, or a provider's "created" response is not a confirmed order. Only a
 * provider response or signed webhook that carries an order identifier may set `confirmed`.
 */
import { randomUUID } from "node:crypto";
import { ConnectError } from "../core/errors";
import type { CheckoutSession, Money, OrderEvent, OrderRecord, OrderState } from "./types";

const ORDER_RANK: Record<OrderState, number> = {
  CHECKOUT_CREATED: 0,
  ORDER_SUBMITTED: 1,
  ORDER_CONFIRMED: 2,
  PROCESSING: 3,
  SHIPPED: 4,
  OUT_FOR_DELIVERY: 5,
  DELIVERED: 6,
  CANCELLED: 7,
  RETURNED: 8,
};

/** Cancellation/return can follow any live state; nothing can leave a terminal state. */
const TERMINAL: ReadonlySet<OrderState> = new Set(["CANCELLED", "RETURNED"]);

export function canAdvance(from: OrderState, to: OrderState): boolean {
  if (from === to) return false;
  if (TERMINAL.has(from)) return false;
  if (to === "CANCELLED" || to === "RETURNED") return from !== "DELIVERED" || to === "RETURNED";
  return ORDER_RANK[to] === ORDER_RANK[from] + 1;
}

export function mapProviderState(raw: unknown): OrderState | null {
  const value = typeof raw === "string" ? raw.toLowerCase().replace(/[\s-]+/g, "_") : "";
  const map: Record<string, OrderState> = {
    created: "CHECKOUT_CREATED",
    pending: "ORDER_SUBMITTED",
    submitted: "ORDER_SUBMITTED",
    confirmed: "ORDER_CONFIRMED",
    processing: "PROCESSING",
    in_progress: "PROCESSING",
    fulfilled: "PROCESSING",
    shipped: "SHIPPED",
    out_for_delivery: "OUT_FOR_DELIVERY",
    delivered: "DELIVERED",
    completed: "DELIVERED",
    cancelled: "CANCELLED",
    canceled: "CANCELLED",
    returned: "RETURNED",
    refunded: "RETURNED",
  };
  return map[value] ?? null;
}

export interface ProviderOrderFact {
  providerOrderId: string;
  state?: unknown;
  total?: Money | null;
  placedAt?: string | null;
  trackingUrl?: string | null;
}

export function recordFromCheckout(
  session: CheckoutSession,
  fact: ProviderOrderFact,
  options: { verified: boolean; source?: "PROVIDER" | "MERCHANT" | "SYSTEM"; now?: string },
): OrderRecord {
  if (!fact.providerOrderId || !/^[A-Za-z0-9_.:-]{1,120}$/.test(fact.providerOrderId)) {
    throw new ConnectError("INVALID_REQUEST", "لا يمكن تسجيل طلب بلا معرّف من المزوّد");
  }
  const now = options.now ?? new Date().toISOString();
  const mapped = mapProviderState(fact.state ?? "submitted") ?? "ORDER_SUBMITTED";
  const verifiedState = options.verified ? mapped : "ORDER_SUBMITTED";
  return {
    id: randomUUID(),
    tenantId: session.tenantId,
    userId: session.userId,
    merchantId: session.merchantId,
    checkoutSessionId: session.id,
    providerOrderId: fact.providerOrderId,
    confirmed: options.verified && (verifiedState === "ORDER_CONFIRMED" || ORDER_RANK[verifiedState] > ORDER_RANK.ORDER_CONFIRMED),
    state: verifiedState,
    total: session.totals.total ?? fact.total ?? null,
    currency: session.currency,
    placedAt: fact.placedAt ?? now,
    updatedAt: now,
    trackingUrl: fact.trackingUrl ?? null,
    events: [{ at: now, state: verifiedState, source: options.source ?? "PROVIDER", ...(options.verified ? {} : { note: "غير مؤكَّد من المزوّد" }) }],
  };
}

export function advance(order: OrderRecord, to: OrderState, event: Omit<OrderEvent, "state">): OrderRecord {
  if (!canAdvance(order.state, to)) {
    throw new ConnectError("INVALID_REQUEST", `انتقال غير مسموح: ${order.state} → ${to}`);
  }
  return {
    ...order,
    state: to,
    confirmed: order.confirmed || to === "ORDER_CONFIRMED",
    updatedAt: event.at,
    events: [...order.events, { ...event, state: to }],
  };
}

/** A provider cancellation is honored only with its own identifier; otherwise it stays a request. */
export function cancellationVerified(raw: { cancelled?: unknown; status?: unknown; id?: unknown }): boolean {
  return raw.cancelled === true && typeof raw.id === "string" && raw.id.length > 0;
}
