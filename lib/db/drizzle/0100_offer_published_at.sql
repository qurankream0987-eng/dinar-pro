-- Jassim Ads (2026-12-16): a seller names a product by when they published it («المنتج الذي نشرته
-- قبل يومين»), so the listing needs its own publication time. created_at is when the row was
-- written, which for a listing saved as a draft is not when it went public.
-- Additive only: one nullable column, one trigger that fills it the first time a listing is
-- PUBLISHED, and one partial index. No existing row is rewritten: a listing published before this
-- migration keeps NULL, and readers fall back to created_at for it.
ALTER TABLE "offers" ADD COLUMN IF NOT EXISTS "published_at" timestamp with time zone;--> statement-breakpoint
CREATE OR REPLACE FUNCTION offers_stamp_published_at() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'PUBLISHED' AND NEW.published_at IS NULL THEN
    NEW.published_at := now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS offers_stamp_published_at ON "offers";--> statement-breakpoint
CREATE TRIGGER offers_stamp_published_at BEFORE INSERT OR UPDATE OF "status" ON "offers" FOR EACH ROW EXECUTE FUNCTION offers_stamp_published_at();--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offers_seller_published_idx" ON "offers" USING btree ("seller_id","published_at") WHERE "published_at" IS NOT NULL;
