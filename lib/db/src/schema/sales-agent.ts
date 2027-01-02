import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { offers, users } from "./index";

/** 0136: a seller's own limits for one product; the lowest price is never shown to a buyer. */
export const listingSalesRules = pgTable(
  "listing_sales_rules",
  {
    listingId: text("listing_id").primaryKey().references(() => offers.id, { onDelete: "cascade" }),
    sellerId: text("seller_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    active: boolean("active").default(true).notNull(),
    floorMinor: integer("floor_minor"),
    bulkQuantity: integer("bulk_quantity"),
    bulkDiscountBps: integer("bulk_discount_bps"),
    deliveryNote: text("delivery_note"),
    notes: text("notes"),
    acceptOrders: boolean("accept_orders").default(true).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("listing_sales_rules_floor_valid", sql`${t.floorMinor} IS NULL OR ${t.floorMinor} > 0`),
    check("listing_sales_rules_bulk_valid", sql`(${t.bulkQuantity} IS NULL) = (${t.bulkDiscountBps} IS NULL) AND (${t.bulkQuantity} IS NULL OR (${t.bulkQuantity} >= 2 AND ${t.bulkDiscountBps} BETWEEN 1 AND 9000))`),
  ],
);

export const SALES_AGENT_EVENTS = ["MATCH_SHOWN", "QUESTION_ANSWERED", "QUESTION_OPEN", "OFFER_ACCEPTED", "OFFER_COUNTERED", "ORDER_ACCEPTED"] as const;
/** 0136: what the service did for a product. `ref` is a record id, never a person or a message. */
export const salesAgentEvents = pgTable(
  "sales_agent_events",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id").notNull().references(() => offers.id, { onDelete: "cascade" }),
    kind: text("kind").$type<(typeof SALES_AGENT_EVENTS)[number]>().notNull(),
    ref: text("ref").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("sales_agent_events_once").on(t.listingId, t.kind, t.ref),
    index("sales_agent_events_ref_idx").on(t.ref),
    check("sales_agent_events_kind_valid", sql`${t.kind} IN ('MATCH_SHOWN','QUESTION_ANSWERED','QUESTION_OPEN','OFFER_ACCEPTED','OFFER_COUNTERED','ORDER_ACCEPTED')`),
  ],
);
