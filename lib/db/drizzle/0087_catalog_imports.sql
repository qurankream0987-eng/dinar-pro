-- PDF-to-Product-Catalog: one merchant's PDF import under review in the conversation.
-- Additive only: a new table, nothing existing changes. Products are never stored here as listings:
-- approved items become ordinary DRAFT rows in "offers" (options via offers.data.options, 1B).
-- "items" holds the extracted, merchant-editable candidates with their source (page + original text).
CREATE TABLE IF NOT EXISTS "catalog_imports" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_user_id" text NOT NULL REFERENCES "users"("id"),
  "market_id" text NOT NULL REFERENCES "markets"("id"),
  "conversation_id" text REFERENCES "conversations"("id") ON DELETE SET NULL,
  "source_object_path" text NOT NULL,
  "source_sha256" text NOT NULL,
  "file_name" text NOT NULL,
  "byte_size" integer NOT NULL,
  "page_count" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'REVIEW',
  "revision" integer NOT NULL DEFAULT 0,
  "currency_code" text,
  "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "notes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "catalog_imports_status_valid" CHECK ("status" IN ('REVIEW', 'SAVED', 'DISCARDED')),
  CONSTRAINT "catalog_imports_shape_valid" CHECK (
    "source_sha256" ~ '^[0-9a-f]{64}$'
    AND char_length("file_name") BETWEEN 1 AND 255
    AND "byte_size" BETWEEN 1 AND 10485760
    AND "page_count" BETWEEN 1 AND 40
    AND "revision" >= 0
    AND ("currency_code" IS NULL OR "currency_code" ~ '^[A-Z]{3}$')
    AND jsonb_typeof("items") = 'array'
    AND jsonb_array_length("items") <= 500
    AND jsonb_typeof("notes") = 'array'
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "catalog_imports_owner_created_idx" ON "catalog_imports" USING btree ("owner_user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "catalog_imports_one_open_per_file" ON "catalog_imports" USING btree ("owner_user_id","source_sha256") WHERE "status" = 'REVIEW';
