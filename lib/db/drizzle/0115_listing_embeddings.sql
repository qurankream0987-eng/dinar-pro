-- Step 3 (2026-12-20): semantic search. One stored embedding per listing, used only to reorder what
-- the lexical search already admitted. Plain double precision[] (no extension): the stage compares
-- at most 200 lexical candidates per search, and this migration cannot fail on a database without
-- pgvector. Additive only: one new table; no existing row or table changes.
-- Rollback: DROP TABLE "listing_embeddings".
CREATE TABLE "listing_embeddings" (
	"listing_id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"embedding" double precision[] NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_embeddings_dimensions_valid" CHECK ("listing_embeddings"."dimensions" BETWEEN 16 AND 4096),
	CONSTRAINT "listing_embeddings_vector_valid" CHECK (cardinality("listing_embeddings"."embedding") = "listing_embeddings"."dimensions"),
	CONSTRAINT "listing_embeddings_source_hash_valid" CHECK (char_length("listing_embeddings"."source_hash") = 64)
);
--> statement-breakpoint
ALTER TABLE "listing_embeddings" ADD CONSTRAINT "listing_embeddings_listing_id_offers_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_embeddings_market_idx" ON "listing_embeddings" USING btree ("market_id");
