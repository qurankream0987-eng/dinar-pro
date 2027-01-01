import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { driverProfiles, markets, users } from "./index";
import type { DeliveryPlace } from "./order-deliveries";

/** 0147: a passenger's trip asked of one verified passenger driver (Jassim Ride inside Connect). */
export const rideRequests = pgTable(
  "ride_requests",
  {
    id: text("id").primaryKey(),
    marketId: text("market_id").notNull().references(() => markets.id),
    passengerId: text("passenger_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    driverProfileId: text("driver_profile_id").notNull().references(() => driverProfiles.id, { onDelete: "cascade" }),
    pickup: jsonb("pickup").$type<DeliveryPlace>().notNull(),
    dropoff: jsonb("dropoff").$type<DeliveryPlace>().notNull(),
    seats: smallint("seats").default(1).notNull(),
    status: text("status").default("REQUESTED").notNull(),
    fareMinor: integer("fare_minor"),
    fareState: text("fare_state"),
    currencyCode: text("currency_code").notNull(),
    minorUnitScale: smallint("minor_unit_scale").notNull(),
    answerBy: timestamp("answer_by", { withTimezone: true }).notNull(),
    marks: jsonb("marks").$type<Record<string, string>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("ride_requests_status_valid", sql`${t.status} IN ('REQUESTED','ACCEPTED','ARRIVED','STARTED','COMPLETED','DECLINED','EXPIRED','CANCELLED')`),
    check("ride_requests_fare_valid", sql`(${t.fareMinor} IS NULL AND ${t.fareState} IS NULL) OR (${t.fareMinor} > 0 AND ${t.fareState} IN ('PROPOSED','ACCEPTED'))`),
    check("ride_requests_seats_valid", sql`${t.seats} BETWEEN 1 AND 8`),
    index("ride_requests_passenger_idx").on(t.passengerId, t.createdAt),
    index("ride_requests_driver_idx").on(t.driverProfileId, t.status),
  ],
);
export type RideRequest = typeof rideRequests.$inferSelect;
