-- PDF/OCR catalog intake (smart catalog): one row per uploaded price list and one row per merchant
-- review of it. Additive only — no existing table is altered, and no listing is created here.
-- * The PDF bytes are never stored: only the digest, the file's shape and the extraction that the
--   merchant is reviewing. Every value inside `extraction`/`draft` keeps its own provenance (page,
--   line, source text, confidence) so nothing in a draft is unattributed.
-- * `catalog_drafts.revision` is the concurrency token for review decisions.
CREATE TABLE "catalog_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"market_id" text NOT NULL,
	"file_name" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"page_count" integer NOT NULL,
	"source_kind" text NOT NULL,
	"engine" text NOT NULL,
	"extraction" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"market_id" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'IN_REVIEW' NOT NULL,
	"currency" text,
	"draft" jsonb NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_documents" ADD CONSTRAINT "catalog_documents_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_documents" ADD CONSTRAINT "catalog_documents_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_document_id_catalog_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "catalog_documents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "catalog_documents_owner_idx" ON "catalog_documents" USING btree ("owner_user_id","created_at" DESC);
--> statement-breakpoint
CREATE INDEX "catalog_drafts_owner_idx" ON "catalog_drafts" USING btree ("owner_user_id","created_at" DESC);
--> statement-breakpoint
CREATE INDEX "catalog_drafts_document_idx" ON "catalog_drafts" USING btree ("document_id");
--> statement-breakpoint
ALTER TABLE "catalog_documents" ADD CONSTRAINT "catalog_documents_pages_valid" CHECK ("page_count" >= 1 AND "page_count" <= 40);
--> statement-breakpoint
ALTER TABLE "catalog_documents" ADD CONSTRAINT "catalog_documents_size_valid" CHECK ("byte_size" > 0 AND "byte_size" <= 8388608);
--> statement-breakpoint
ALTER TABLE "catalog_documents" ADD CONSTRAINT "catalog_documents_source_valid" CHECK ("source_kind" IN ('PDF_TEXT', 'OCR', 'MIXED'));
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_revision_valid" CHECK ("revision" >= 1);
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_status_valid" CHECK ("status" IN ('IN_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'));
--> statement-breakpoint
ALTER TABLE "catalog_drafts" ADD CONSTRAINT "catalog_drafts_currency_valid" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');
