import { sql } from "drizzle-orm";
import { check, doublePrecision, foreignKey, index, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { conversations, users } from "./index";
import { connectIntegrations, connectPartners } from "./connect";

/**
 * Jassim Connect manual link (0121): one row per request sent to a business with no system. The
 * business answers through a signed short-lived link (stored as SHA-256, sealed for the owner).
 */
export const connectManualRequests = pgTable(
  "connect_manual_requests",
  {
    id: text("id").primaryKey(),
    integrationId: text("integration_id").notNull(),
    partnerId: text("partner_id").notNull(),
    requesterId: text("requester_id"),
    conversationId: text("conversation_id"),
    purpose: text("purpose").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    status: text("status").default("SENT").notNull(),
    linkSha256: text("link_sha256").notNull(),
    linkCiphertext: text("link_ciphertext").notNull(),
    linkExpiresAt: timestamp("link_expires_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    locationAt: timestamp("location_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique("connect_manual_requests_link_unique").on(t.linkSha256),
    foreignKey({ name: "connect_manual_requests_integration_fk", columns: [t.integrationId], foreignColumns: [connectIntegrations.id] }),
    foreignKey({ name: "connect_manual_requests_partner_fk", columns: [t.partnerId], foreignColumns: [connectPartners.id] }),
    foreignKey({ name: "connect_manual_requests_requester_fk", columns: [t.requesterId], foreignColumns: [users.id] }).onDelete("set null"),
    foreignKey({ name: "connect_manual_requests_conversation_fk", columns: [t.conversationId], foreignColumns: [conversations.id] }).onDelete("set null"),
    check("connect_manual_requests_valid", sql`purpose IN ('REQUEST','VERIFICATION') AND status IN ('SENT','ACCEPTED','DECLINED','PREPARING','READY','OUT_FOR_DELIVERY','DELIVERED','CANCELLED') AND link_sha256 ~ '^[0-9a-f]{64}$' AND (status NOT IN ('DECLINED','DELIVERED','CANCELLED') OR closed_at IS NOT NULL) AND (purpose = 'VERIFICATION' OR status IN ('DECLINED','DELIVERED','CANCELLED') OR closed_at IS NULL)`),
    check("connect_manual_requests_location_valid", sql`(latitude IS NULL) = (longitude IS NULL) AND (latitude IS NULL) = (location_at IS NULL) AND (latitude IS NULL OR (status = 'OUT_FOR_DELIVERY' AND closed_at IS NULL)) AND (latitude IS NULL OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))`),
    index("connect_manual_requests_partner_idx").on(t.partnerId, t.createdAt),
    index("connect_manual_requests_requester_idx").on(t.requesterId, t.createdAt),
  ],
);
