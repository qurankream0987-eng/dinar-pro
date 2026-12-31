-- Learned search rewrites (2026-12-31, low-cost search phase 1): what the model once restated for an empty
-- search, kept per market so the next deploy or replica does not ask the model again. Read and written only
-- with DINAR_SEARCH_REWRITES_DB=true. Additive only: one new table. Rollback: DROP TABLE "search_rewrites";
CREATE TABLE "search_rewrites" (
	"market_id" text NOT NULL,
	"message_key" text NOT NULL,
	"rewrite" text NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_rewrites_pk" PRIMARY KEY("market_id","message_key"),
	CONSTRAINT "search_rewrites_lengths_valid" CHECK (char_length("search_rewrites"."message_key") BETWEEN 1 AND 200 AND char_length("search_rewrites"."rewrite") BETWEEN 1 AND 160 AND "search_rewrites"."hits" >= 0)
);
--> statement-breakpoint
CREATE INDEX "search_rewrites_updated_idx" ON "search_rewrites" USING btree ("updated_at");
