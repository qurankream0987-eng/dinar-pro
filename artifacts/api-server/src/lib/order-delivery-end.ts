/** A finished order keeps who carried it, never where to or on which number. Called from the order's own ending. */
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { connectManualRequests, orderDeliveries } from "@workspace/db";

export const OPEN_DELIVERY = ["REQUESTED", "ACCEPTED", "ON_THE_WAY"];

/** Closes the company's link with the delivery, so an old link cannot answer for it. */
export async function closeDeliveryLink(tx: any, requestId: string | null, status: "DELIVERED" | "CANCELLED", now: Date) {
  if (!requestId) return;
  await tx
    .update(connectManualRequests)
    .set({ status, closedAt: now, updatedAt: now, latitude: null, longitude: null, locationAt: null })
    .where(and(eq(connectManualRequests.id, requestId), isNull(connectManualRequests.closedAt)));
}

/**
 * Telling a company's own system that its delivery is off (DINAR_CARRIER_CANCEL_SYNC, off by default). The
 * mark is written with the cancellation itself, among the company's references: DUE → ASKED → TOLD or FAILED.
 */
export const CANCEL_MARK = "jassimCancellationNotice";
export const carrierCancelSyncOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_CARRIER_CANCEL_SYNC?.trim().toLowerCase() === "true";
export const markCancelled = () => ({
  receipt: sql`case when ${orderDeliveries.kind} = 'SYSTEM' and ${orderDeliveries.receipt} <> '{}'::jsonb then ${orderDeliveries.receipt} || ${JSON.stringify({ [CANCEL_MARK]: "DUE" })}::jsonb else ${orderDeliveries.receipt} end`,
});

export async function endOrderDeliveries(tx: any, orderId: string, terminal: "COMPLETED" | "CANCELLED", now: Date) {
  const status = terminal === "COMPLETED" ? "DELIVERED" : "CANCELLED";
  const open = await tx
    .update(orderDeliveries)
    .set({ status, updatedAt: now, ...(status === "CANCELLED" && carrierCancelSyncOn() ? markCancelled() : {}) })
    .where(and(eq(orderDeliveries.orderId, orderId), inArray(orderDeliveries.status, OPEN_DELIVERY)))
    .returning({ requestId: orderDeliveries.manualRequestId });
  for (const { requestId } of open) await closeDeliveryLink(tx, requestId, status, now);
  await tx
    .update(orderDeliveries)
    .set({ pickup: sql`${orderDeliveries.pickup} - 'details' - 'phone'`, dropoff: sql`${orderDeliveries.dropoff} - 'details' - 'phone'` })
    .where(and(eq(orderDeliveries.orderId, orderId), isNotNull(orderDeliveries.dropoff)));
}
