import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { connectPartners, driverProfiles, markets, users } from "./index";

/** A delivery price for an area in the market's currency («2.5»); area "*" is every other area (2027-01-01, no migration). */
export type PartnerPrice = { area: string; amount: string };
export type PartnerPolicies = { cancellation?: string; liability?: string; hours?: string; prices?: PartnerPrice[] };
/**
 * 0141 (2026-12-31, Jassim Partner Network): the registry facts of one partner. The partner's level is not
 * stored here: it is read from evidence (connect bindings, tools, catalog, driver review) every time.
 */
export const partnerRegistryEntries = pgTable(
  "partner_registry_entries",
  {
    id: text("id").primaryKey(),
    marketId: text("market_id").notNull().references(() => markets.id),
    partnerId: text("partner_id").references(() => connectPartners.id),
    driverProfileId: text("driver_profile_id").references(() => driverProfiles.id),
    displayName: text("display_name"),
    officialUrl: text("official_url"),
    serviceKinds: jsonb("service_kinds").$type<string[]>().default([]).notNull(),
    orderTypes: jsonb("order_types").$type<string[]>().default([]).notNull(),
    areas: jsonb("areas").$type<string[]>().default([]).notNull(),
    policies: jsonb("policies").$type<PartnerPolicies>().default({}).notNull(),
    listingStatus: text("listing_status").default("ACTIVE").notNull(),
    rideStatus: text("ride_status").default("NOT_DECLARED").notNull(),
    rideLicenceRef: text("ride_licence_ref"),
    rideInsuranceRef: text("ride_insurance_ref"),
    rideReviewedBy: text("ride_reviewed_by").references(() => users.id),
    rideReviewedAt: timestamp("ride_reviewed_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    revision: integer("revision").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("partner_registry_partner_unique").on(t.partnerId).where(sql`${t.partnerId} IS NOT NULL`),
    uniqueIndex("partner_registry_driver_unique").on(t.driverProfileId).where(sql`${t.driverProfileId} IS NOT NULL`),
    index("partner_registry_market_idx").on(t.marketId, t.listingStatus),
    check("partner_registry_one_subject", sql`num_nonnulls(${t.partnerId}, ${t.driverProfileId}) <= 1`),
    check("partner_registry_listed_valid", sql`${t.partnerId} IS NOT NULL OR ${t.driverProfileId} IS NOT NULL OR (${t.displayName} IS NOT NULL AND ${t.officialUrl} IS NOT NULL)`),
    check("partner_registry_url_valid", sql`${t.officialUrl} IS NULL OR (${t.officialUrl} LIKE 'https://%' AND char_length(${t.officialUrl}) <= 300)`),
    check("partner_registry_name_valid", sql`${t.displayName} IS NULL OR char_length(${t.displayName}) BETWEEN 1 AND 80`),
    check("partner_registry_lists_valid", sql`jsonb_typeof(${t.serviceKinds}) = 'array' AND jsonb_array_length(${t.serviceKinds}) <= 10 AND jsonb_typeof(${t.orderTypes}) = 'array' AND jsonb_array_length(${t.orderTypes}) <= 12 AND jsonb_typeof(${t.areas}) = 'array' AND jsonb_array_length(${t.areas}) <= 20 AND jsonb_typeof(${t.policies}) = 'object'`),
    check("partner_registry_listing_status_valid", sql`${t.listingStatus} IN ('ACTIVE','HIDDEN')`),
    check("partner_registry_ride_status_valid", sql`${t.rideStatus} IN ('NOT_DECLARED','PENDING','VERIFIED','REJECTED','SUSPENDED')`),
    check("partner_registry_ride_verified_valid", sql`${t.rideStatus} <> 'VERIFIED' OR (${t.rideLicenceRef} IS NOT NULL AND ${t.rideInsuranceRef} IS NOT NULL AND ${t.rideReviewedBy} IS NOT NULL AND ${t.rideReviewedAt} IS NOT NULL)`),
    check("partner_registry_revision_positive", sql`${t.revision} >= 1`),
  ],
);
