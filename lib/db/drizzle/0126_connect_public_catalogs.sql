-- Connect public preview (2026-12-23, owner decision «الأول الآن»): «اربط متجري <رابط>» reads the
-- store's public product page once and keeps a bounded snapshot. The owner sees it in the chat at
-- once; buyers see it only after an admin's quick look at the site (LISTED), and only as unverified
-- cards whose purchase button opens the store's own domain. No order, payment, CliQ or COD here.
-- A changed snapshot goes back to review. Additive only. Rollback: DROP TABLE "connect_public_catalogs";
CREATE TABLE "connect_public_catalogs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"market_id" text NOT NULL,
	"hostname" text NOT NULL,
	"page_url" text NOT NULL,
	"status" text NOT NULL,
	"items" jsonb NOT NULL,
	"item_count" integer NOT NULL,
	"snapshot_digest" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connect_public_catalogs_owner_host_unique" UNIQUE("owner_user_id","market_id","hostname"),
	CONSTRAINT "connect_public_catalogs_status_valid" CHECK ("status" IN ('PENDING_REVIEW','LISTED','REJECTED','HIDDEN')),
	CONSTRAINT "connect_public_catalogs_items_array" CHECK (jsonb_typeof("items") = 'array' AND "item_count" = jsonb_array_length("items") AND "item_count" BETWEEN 0 AND 100),
	CONSTRAINT "connect_public_catalogs_digest_valid" CHECK ("snapshot_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connect_public_catalogs_reviewed_independently" CHECK ("status" = 'PENDING_REVIEW' OR ("reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "reviewed_by" <> "owner_user_id"))
);--> statement-breakpoint
ALTER TABLE "connect_public_catalogs" ADD CONSTRAINT "connect_public_catalogs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_public_catalogs" ADD CONSTRAINT "connect_public_catalogs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_public_catalogs" ADD CONSTRAINT "connect_public_catalogs_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connect_public_catalogs_market_status_idx" ON "connect_public_catalogs" USING btree ("market_id","status");
