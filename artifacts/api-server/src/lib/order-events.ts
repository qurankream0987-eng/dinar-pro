/**
 * The one place an order's change becomes a notification. Callers announce AFTER their transaction
 * commits, so nobody is told of a change that was rolled back. Fire and forget: a failure here is
 * logged and never reaches the order. Off (and without a single query) unless push is on and
 * `DINAR_PUSH_ORDERS=true` or direct orders are open (a seller must hear about a new order).
 */
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectPartners, db, orders } from "@workspace/db";
import { directOrdersEnabled } from "./commerce-mode";
import { logger, serializeSafeError } from "./logger";
import { notifyCarrierEvent, notifyConnectEvent, notifyOrderStatus, type UnifiedOrderStatus } from "./order-notify";
import type { NotifyDeps } from "./notify";
import { pushEnabled } from "./push";

export const orderNotificationsOn = (env: NodeJS.ProcessEnv = process.env) => pushEnabled(env) && (env.DINAR_PUSH_ORDERS === "true" || directOrdersEnabled(env));

const STATUS_EVENT: Record<string, UnifiedOrderStatus | undefined> = {
  CREATED: "created",
  ACCEPTED: "accepted",
  SELLER_MARKED_DELIVERED: "awaiting_receipt",
  COMPLETED: "delivered",
  CANCELLED: "cancelled",
  DISPUTED: "disputed",
};

/** Tests wait for this; the server never does. */
const pending = new Set<Promise<unknown>>();
export const orderAnnouncementsSettled = async () => {
  while (pending.size) await Promise.all([...pending]);
};

function background(work: () => Promise<unknown>) {
  const task = work()
    .catch((error) => logger.warn({ event: "dinar_order_announcement_failed", ...serializeSafeError(error) }, "Order notification not sent"))
    .finally(() => pending.delete(task));
  pending.add(task);
}

/** `actorId` made the change and is not told about it; leave it out for the system or an admin. */
export function announceOrder(orderId: string, to: UnifiedOrderStatus, actorId?: string | null, deps?: NotifyDeps): void {
  if (!orderNotificationsOn(deps?.env)) return;
  background(async () => {
    const [order] = await db.select({ buyerId: orders.buyerId, sellerId: orders.sellerId }).from(orders).where(eq(orders.id, orderId));
    if (!order) return;
    const others = (id: string | null) => (id && id !== actorId ? id : null);
    await notifyOrderStatus(
      { id: orderId, customerId: others(order.buyerId), sellerId: others(order.sellerId), businessOwnerId: others(order.sellerId), actorId },
      null,
      to,
      deps,
    );
  });
}

/** Announces the order's new status when it differs from the one before the change. */
export function announceOrderChange(before: string, after: { id: string; status: string }, actorId?: string | null, deps?: NotifyDeps): void {
  const event = before === after.status ? undefined : STATUS_EVENT[after.status];
  if (event) announceOrder(after.id, event, actorId, deps);
}

/** A request sent to a business that has no account answers through its link: tell the customer. */
const REQUEST_EVENT: Record<string, UnifiedOrderStatus | undefined> = {
  ACCEPTED: "accepted",
  DECLINED: "rejected",
  OUT_FOR_DELIVERY: "picked_up",
  DELIVERED: "delivered",
};
export function announceConnectRequest(request: { id: string; requesterId: string | null }, status: string, deps?: NotifyDeps): void {
  const event = REQUEST_EVENT[status];
  if (!event || !request.requesterId || !orderNotificationsOn(deps?.env)) return;
  background(() => notifyOrderStatus({ id: request.id, customerId: request.requesterId, isManualNoAccount: true }, null, event, deps));
}

/** A delivery request reaches whoever carries it: the driver, or the owner of the company's account. */
export function announceCarrierAsked(orderId: string, to: { userId: string } | { partnerId: string }, deps?: NotifyDeps): void {
  if (!orderNotificationsOn(deps?.env)) return;
  background(async () => {
    const [owner] = "userId" in to
      ? [{ id: to.userId }]
      : await db.select({ id: businessProfiles.ownerUserId }).from(connectPartners).innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId)).where(eq(connectPartners.id, to.partnerId));
    if (owner?.id) await notifyCarrierEvent("delivery.requested", owner.id, orderId, deps);
  });
}

/** The driver's answer, to the party who asked. */
export function announceCarrierAnswer(orderId: string, requesterId: string, answer: "ACCEPTED" | "DECLINED", deps?: NotifyDeps): void {
  if (!orderNotificationsOn(deps?.env)) return;
  background(() => notifyCarrierEvent(answer === "ACCEPTED" ? "delivery.assigned" : "delivery.declined", requesterId, orderId, deps));
}

/** The driver's price, to the party who asked; and that party's yes, back to the driver. */
export function announceFare(orderId: string, recipientId: string, event: "delivery.fare_offered" | "delivery.fare_accepted" | "delivery.problem" | "delivery.at_pickup" | "delivery.arriving" | "delivery.ready", deps?: NotifyDeps): void {
  if (!orderNotificationsOn(deps?.env)) return;
  background(() => notifyCarrierEvent(event, recipientId, orderId, deps));
}

/** The store's authorization could not be renewed: its owner has to connect the account again. */
export function announceConnectLinkLost(integrationId: string, deps?: NotifyDeps): void {
  if (!orderNotificationsOn(deps?.env)) return;
  background(async () => {
    const [owner] = await db
      .select({ id: businessProfiles.ownerUserId })
      .from(connectIntegrations)
      .innerJoin(connectPartners, eq(connectPartners.id, connectIntegrations.partnerId))
      .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
      .where(eq(connectIntegrations.id, integrationId));
    if (owner?.id) await notifyConnectEvent("connect.credential_expired", owner.id, { integrationId }, deps);
  });
}
