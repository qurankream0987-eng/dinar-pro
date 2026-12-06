import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { markets, users } from "./index";

/**
 * One uploaded catalog document (PDF). The bytes are never stored: only the digest, the file's
 * shape, and the extraction the merchant is reviewing. Every value in `extraction` keeps its own
 * provenance (page, line, source text, confidence), so nothing in a draft is unattributed.
 */
export const catalogDocuments = pgTable(
  "catalog_documents",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    marketId: text("market_id").notNull().references(() => markets.id),
    fileName: text("file_name").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    pageCount: integer("page_count").notNull(),
    /** PDF_TEXT (embedded text), OCR (scanned pages), or MIXED. */
    sourceKind: text("source_kind").notNull(),
    engine: text("engine").notNull(),
    extraction: jsonb("extraction").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("catalog_documents_owner_idx").on(t.ownerUserId, t.createdAt),
    check("catalog_documents_pages_valid", sql`${t.pageCount} >= 1 AND ${t.pageCount} <= 40`),
    check("catalog_documents_size_valid", sql`${t.byteSize} > 0 AND ${t.byteSize} <= 8388608`),
    check("catalog_documents_source_valid", sql`${t.sourceKind} IN ('PDF_TEXT', 'OCR', 'MIXED')`),
  ],
);

/**
 * The merchant's review of one document. `revision` is the concurrency token: a review decision is
 * accepted only at the revision the merchant was shown, so two tabs cannot silently overwrite each
 * other's approvals.
 */
export const catalogDrafts = pgTable(
  "catalog_drafts",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => catalogDocuments.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    marketId: text("market_id").notNull().references(() => markets.id),
    revision: integer("revision").default(1).notNull(),
    status: text("status").default("IN_REVIEW").notNull(),
    currency: text("currency"),
    draft: jsonb("draft").$type<Record<string, unknown>>().notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("catalog_drafts_owner_idx").on(t.ownerUserId, t.createdAt),
    index("catalog_drafts_document_idx").on(t.documentId),
    check("catalog_drafts_revision_valid", sql`${t.revision} >= 1`),
    check("catalog_drafts_status_valid", sql`${t.status} IN ('IN_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED')`),
    check("catalog_drafts_currency_valid", sql`${t.currency} IS NULL OR ${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);
