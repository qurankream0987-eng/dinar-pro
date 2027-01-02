/**
 * The delivery standard's log (0142 delivery_events), written beside order_deliveries when
 * DINAR_DELIVERY_STANDARD=true. Each entry says what happened, who said it (the carrier's system, its
 * webhook, its link, the driver, the buyer's code, the party who asked, or Jassim) and when. It holds no
 * address, phone or money: only the status, the carrier's own word for it, and a failure reason.
 *
 * Writing never blocks or undoes the order's own step: it runs after that step committed, and a failure is
 * logged. The same word from the same source twice is recorded once (dedupe on the provider's event id, or
 * on the status).
 */
import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { db, deliveryEvents } from "@workspace/db";
import { logger } from "./logger";
import { deliveryStandardOn, isDeliveryStatus, type DeliveryEventView, type DeliverySource, type DeliveryStatus, type FailureReason } from "./delivery-standard";

type DeliveryRef = { id: string; orderId: string; marketId: string };
type Executor = Pick<typeof db, "insert">;

export type NoteInput = {
  status: DeliveryStatus;
  source: DeliverySource;
  /** The provider's own event id, when it sent one: the dedupe key. */
  providerEventId?: string | null;
  providerStatus?: string | null;
  reason?: FailureReason | null;
  at?: Date;
};

/** Records one entry; true when it is new. Throws only on a database error the caller asked to see. */
export async function recordDeliveryEvent(executor: Executor, delivery: DeliveryRef, input: NoteInput): Promise<boolean> {
  const dedupeKey = (input.providerEventId ? `event:${input.providerEventId}` : `status:${input.status}`).slice(0, 160);
  const inserted = await executor
    .insert(deliveryEvents)
    .values({
      id: randomUUID(),
      deliveryId: delivery.id,
      orderId: delivery.orderId,
      marketId: delivery.marketId,
      status: input.status,
      source: input.source,
      dedupeKey,
      providerStatus: input.providerStatus ? String(input.providerStatus).slice(0, 80) : null,
      reason: input.status === "FAILED" ? (input.reason ?? "OTHER") : null,
      observedAt: input.at ?? new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: deliveryEvents.id });
  return inserted.length > 0;
}

/** After the order's own step committed: records it when the standard is on, and never throws. */
export async function noteDelivery(delivery: DeliveryRef | null | undefined, input: NoteInput): Promise<void> {
  if (!delivery || !deliveryStandardOn()) return;
  try {
    await recordDeliveryEvent(db, delivery, input);
  } catch (error) {
    logger.warn({ event: "delivery_event_not_recorded", deliveryId: delivery.id, status: input.status, code: (error as { code?: string }).code }, "the delivery standard's log missed one entry");
  }
}

/** The log of one or more deliveries, oldest first, as the standard. */
export async function deliveryTimelines(deliveryIds: readonly string[]): Promise<Map<string, DeliveryEventView[]>> {
  const out = new Map<string, DeliveryEventView[]>();
  if (!deliveryIds.length || !deliveryStandardOn()) return out;
  const rows = await db.select().from(deliveryEvents).where(deliveryIds.length === 1 ? eq(deliveryEvents.deliveryId, deliveryIds[0]!) : inArray(deliveryEvents.deliveryId, [...deliveryIds])).orderBy(asc(deliveryEvents.observedAt), asc(deliveryEvents.createdAt));
  for (const row of rows) {
    if (!isDeliveryStatus(row.status)) continue;
    const list = out.get(row.deliveryId) ?? [];
    list.push({ status: row.status, source: row.source as DeliverySource, at: row.observedAt.toISOString(), providerStatus: row.providerStatus, reason: (row.reason as FailureReason | null) ?? null });
    out.set(row.deliveryId, list);
  }
  return out;
}
