/**
 * Single notification entry point for unified order statuses and Connect events (PR N-4).
 *
 * Designed so Connect / order routes call `notifyOrderStatus(order, from, to)` without
 * duplicating template or policy logic. Everything flows through central `notify()`:
 * - Gated by DINAR_PUSH + DINAR_CONNECT_ENABLED (+ DINAR_PUSH_ORDERS per catalog spec).
 * - Manual businesses without a Jassim account never receive Push (their manual link is their channel).
 * - Zero listing names, prices, phone numbers, emails, or addresses in any payload.
 * - Never throws.
 */
import { notify, type NotifyDeps, type RecipientNotifyResult } from "./notify";
import { getDefaultPushTransport } from "./push";

export type UnifiedOrderStatus =
  | "created"
  | "payment_pending"
  | "accepted"
  | "rejected"
  | "payment_failed"
  | "paid"
  | "assigned"
  | "picked_up"
  | "delayed"
  | "arriving"
  | "delivered"
  | "failed"
  | "returned"
  | "cancelled"
  | "refunded"
  | "awaiting_receipt"
  | "disputed";

export type OrderNotifyTarget = {
  id: string;
  customerId?: string | null;
  sellerId?: string | null;
  /** Signed-in business owner account id. Omitted/null for manual businesses without an account. */
  businessOwnerId?: string | null;
  /** Actor who caused the transition (excluded from `order.cancelled` so only the other party is notified). */
  actorId?: string | null;
  /** Explicitly true when the business is linked manually with no Jassim account. */
  isManualNoAccount?: boolean;
};

export type ConnectNotifyEvent =
  | "connect.tool_needs_approval"
  | "connect.credential_expired"
  | "connect.webhook_failing"
  | "connect.trial_ended"
  | "connect.manual_link_expiring";

function businessRecipient(order: OrderNotifyTarget): string[] {
  if (order.isManualNoAccount || !order.businessOwnerId) return [];
  return [order.businessOwnerId];
}

function present(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0))];
}

async function resolveDeps(deps?: NotifyDeps): Promise<NotifyDeps> {
  if (deps?.transport !== undefined) return deps;
  const transport = await getDefaultPushTransport();
  return { ...deps, transport };
}

/**
 * Fires the appropriate notification(s) when a unified order transitions from `from` to `to`.
 * No-op when `from === to`. Never throws.
 */
export async function notifyOrderStatus(
  order: OrderNotifyTarget,
  from: UnifiedOrderStatus | null,
  to: UnifiedOrderStatus,
  deps?: NotifyDeps,
): Promise<RecipientNotifyResult[]> {
  if (from === to) return [];
  const resolved = await resolveDeps(deps);
  const orderId = order.id;

  switch (to) {
    case "created":
      return notify("order.created", businessRecipient(order), { orderId }, resolved);
    case "accepted":
      return notify("order.accepted", present([order.customerId]), { orderId }, resolved);
    case "rejected":
      return notify("order.rejected", present([order.customerId]), { orderId }, resolved);
    case "payment_failed":
      return notify("order.payment_failed", present([order.customerId]), { orderId }, resolved);
    case "paid":
      return notify("order.paid", businessRecipient(order), { orderId }, resolved);
    case "assigned":
      return notify("delivery.assigned", present([order.customerId, order.sellerId]), { orderId }, resolved);
    case "picked_up": {
      const results: RecipientNotifyResult[] = [];
      if (order.customerId) {
        results.push(...(await notify("delivery.picked_up", [order.customerId], { orderId, recipientRole: "buyer" }, resolved)));
      }
      if (order.sellerId && order.sellerId !== order.customerId) {
        results.push(...(await notify("delivery.picked_up", [order.sellerId], { orderId, recipientRole: "seller" }, resolved)));
      }
      return results;
    }
    case "delayed":
      return notify("delivery.delayed", present([order.customerId]), { orderId }, resolved);
    case "arriving":
      return notify("delivery.arriving", present([order.customerId]), { orderId }, resolved);
    case "delivered":
      return notify(
        "delivery.delivered",
        present([order.customerId, order.sellerId, ...businessRecipient(order)]),
        { orderId },
        resolved,
      );
    case "failed":
      return notify("delivery.failed", present([order.customerId, order.sellerId]), { orderId }, resolved);
    case "returned":
      return notify(
        "delivery.returned",
        present([order.sellerId, ...businessRecipient(order)]),
        { orderId },
        resolved,
      );
    case "cancelled": {
      const parties = present([order.customerId, order.sellerId, ...businessRecipient(order)])
        .filter((id) => !order.actorId || id !== order.actorId);
      return notify("order.cancelled", parties, { orderId }, resolved);
    }
    case "refunded":
      return notify("order.refunded", present([order.customerId]), { orderId }, resolved);
    case "awaiting_receipt":
      return notify("order.awaiting_receipt", present([order.customerId]), { orderId }, resolved);
    case "disputed":
      return notify("order.disputed", present([order.customerId, order.sellerId, ...businessRecipient(order)]), { orderId }, resolved);
    default:
      return [];
  }
}

/** One delivery event for one person: the carrier who is asked, or the party who asked. Never throws. */
export async function notifyCarrierEvent(event: "delivery.requested" | "delivery.assigned" | "delivery.declined" | "delivery.fare_offered" | "delivery.fare_accepted" | "delivery.problem" | "delivery.at_pickup" | "delivery.arriving" | "delivery.ready", recipientId: string, orderId: string, deps?: NotifyDeps): Promise<RecipientNotifyResult[]> {
  return notify(event, [recipientId], { orderId }, await resolveDeps(deps));
}

/** Triggers a Connect lifecycle notification for a business owner. Never throws. */
export async function notifyConnectEvent(
  event: ConnectNotifyEvent,
  businessOwnerId: string,
  ids: { integrationId?: string; orderId?: string },
  deps?: NotifyDeps,
): Promise<RecipientNotifyResult[]> {
  const resolved = await resolveDeps(deps);
  return notify(event, present([businessOwnerId]), ids, resolved);
}
