/**
 * The buyer's own open direct order of one product. While it is open, the same product sent again is
 * that order and not a second one, unless the buyer says they want one more, or agreed a new price.
 */
import { and, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { db, messages, orders, type negotiations } from "@workspace/db";
import { randomUUID } from "node:crypto";
import { acceptedAgreementsByListing } from "./negotiations";
import { applyTerminalOrderAccounting } from "./order-terminal-accounting";

type Order = typeof orders.$inferSelect;

export async function openDirectOrder(buyerId: string, listingId: string, tx: any = db): Promise<Order | null> {
  const [order]: Order[] = await tx
    .select()
    .from(orders)
    .where(and(
      eq(orders.buyerId, buyerId), sql`${orders.data} ? 'direct'`, sql`${orders.data} ->> 'listingId' = ${listingId}`,
      or(and(eq(orders.status, "CREATED"), gt(orders.reservationExpiresAt, new Date())), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"])),
    ))
    .orderBy(desc(orders.createdAt))
    .limit(1);
  // An agreed price is used once, by its own order.
  return order && !(await acceptedAgreementsByListing(buyerId, order.marketId, [listingId], tx)).has(listingId) ? order : null;
}

export const REPRICED = "اتفقتما على سعر أقل، فأُلغي هذا الطلب لأنه بالسعر السابق.";

/**
 * Both agreed a lower price while the buyer's order still waits at the earlier one. An order's price
 * never changes, so that order ends, its stock returns, and its card lets the buyer send it at the
 * agreed price. Runs inside the acceptance; an order the seller already accepted is left as it is.
 */
export async function closeDearerOrders(tx: any, row: typeof negotiations.$inferSelect, agreedMinor: number, now: Date): Promise<string[]> {
  const waiting: Order[] = await tx
    .select()
    .from(orders)
    .where(and(
      eq(orders.buyerId, row.buyerId), eq(orders.sellerId, row.sellerId), eq(orders.status, "CREATED"), gt(orders.unitPriceMinor, agreedMinor), lte(orders.quantity, row.quantity),
      sql`${orders.data} ? 'direct'`, sql`${orders.data} ->> 'listingId' = ${row.listingId}`,
    ))
    .for("update");
  const closed: string[] = [];
  for (const order of waiting) {
    const data = order.data as Record<string, any>;
    // An agreed price covers the product without its priced options.
    if (data.items?.[0]?.options?.length) continue;
    const next = { ...data, issue: REPRICED, direct: { ...data.direct, repriced: true } };
    await applyTerminalOrderAccounting(tx, { ...order, data: next } as Order, "CANCELLED", now);
    await tx.update(orders).set({ status: "CANCELLED", data: next, updatedAt: now }).where(eq(orders.id, order.id));
    await tx.insert(messages).values({ id: randomUUID(), conversationId: order.id, body: REPRICED });
    closed.push(order.id);
  }
  return closed;
}
