import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { orders, users } from "./index";

export type DeliveryPlace = { city: string; area: string; details?: string | null; phone?: string | null };
/** 0135: a delivery asked for inside a direct order; the written address and phone are cleared when the order ends. */
export const orderDeliveries = pgTable(
  "order_deliveries",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id").notNull().references(() => orders.id),
    marketId: text("market_id").notNull(),
    kind: text("kind").notNull(),
    driverId: text("driver_id").references(() => users.id),
    partnerId: text("partner_id"),
    integrationId: text("integration_id"),
    manualRequestId: text("manual_request_id"),
    /** The company's own reference numbers from its answer, used only to ask it for the status. */
    receipt: jsonb("receipt").$type<Record<string, string | number>>().default({}).notNull(),
    carrierName: text("carrier_name").notNull(),
    requestedBy: text("requested_by").notNull().references(() => users.id),
    payer: text("payer").notNull(),
    feeNote: text("fee_note"),
    /** 0143: the independent driver's price for this order, in the order's minor units, and whether the asker accepted it. */
    fareMinor: integer("fare_minor"),
    fareState: text("fare_state"),
    status: text("status").default("REQUESTED").notNull(),
    pickup: jsonb("pickup").$type<DeliveryPlace>().notNull(),
    dropoff: jsonb("dropoff").$type<DeliveryPlace>().notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("order_deliveries_one_open_per_order").on(t.orderId).where(sql`${t.status} IN ('REQUESTED','ACCEPTED','ON_THE_WAY')`),
    index("order_deliveries_order_idx").on(t.orderId, t.createdAt),
    index("order_deliveries_driver_idx").on(t.driverId, t.status),
    index("order_deliveries_request_idx").on(t.manualRequestId),
    check("order_deliveries_kind_valid", sql`(${t.kind} IN ('DRIVER','OWN') AND ${t.driverId} IS NOT NULL) OR (${t.kind} IN ('LINK','SYSTEM') AND ${t.partnerId} IS NOT NULL)`),
    check("order_deliveries_payer_valid", sql`${t.payer} IN ('BUYER','SELLER')`),
    check("order_deliveries_fare_valid", sql`(${t.fareState} IS NULL AND ${t.fareMinor} IS NULL) OR (${t.fareState} IN ('PROPOSED','ACCEPTED') AND ${t.fareMinor} > 0 AND ${t.fareMinor} <= 100000000 AND ${t.kind} = 'DRIVER')`),
    check("order_deliveries_status_valid", sql`${t.status} IN ('REQUESTED','ACCEPTED','ON_THE_WAY','DELIVERED','DECLINED','EXPIRED','CANCELLED')`),
  ],
);
