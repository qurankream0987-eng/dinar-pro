import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { orders } from "./index";
import { orderDeliveries } from "./order-deliveries";

/** 0142: Jassim's one delivery standard — what each carrier said about a delivery, append-only, no personal data. */
export const deliveryEvents = pgTable(
  "delivery_events",
  {
    id: text("id").primaryKey(),
    deliveryId: text("delivery_id").notNull().references(() => orderDeliveries.id),
    orderId: text("order_id").notNull().references(() => orders.id),
    marketId: text("market_id").notNull(),
    status: text("status").notNull(),
    source: text("source").notNull(),
    /** The provider's own event id, or the status itself: the same word twice is recorded once. */
    dedupeKey: text("dedupe_key").notNull(),
    /** The carrier's own status word as it sent it, shown as its words, never acted on. */
    providerStatus: text("provider_status"),
    reason: text("reason"),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("delivery_events_dedupe_unique").on(t.deliveryId, t.dedupeKey),
    index("delivery_events_order_idx").on(t.orderId, t.observedAt),
    check("delivery_events_status_valid", sql`${t.status} IN ('REQUESTED','ACCEPTED','PICKED_UP','IN_TRANSIT','DELIVERED','DECLINED','EXPIRED','CANCELLED','FAILED')`),
    check("delivery_events_source_valid", sql`${t.source} IN ('REQUEST','CARRIER_API','CARRIER_WEBHOOK','CARRIER_LINK','DRIVER','BUYER_CODE','PARTY','SYSTEM')`),
    check("delivery_events_reason_valid", sql`${t.reason} IS NULL OR (${t.status} = 'FAILED' AND ${t.reason} IN ('BUYER_UNAVAILABLE','ADDRESS_UNREACHABLE','ITEM_ISSUE','CARRIER_UNABLE','OTHER'))`),
    check("delivery_events_text_lengths", sql`char_length(${t.dedupeKey}) BETWEEN 1 AND 160 AND (${t.providerStatus} IS NULL OR char_length(${t.providerStatus}) <= 80)`),
  ],
);
