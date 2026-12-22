-- Search S3 (2026-12-22): a connected business may say that an offer is a deal: its regular price
-- (same currency, higher than the current price), an optional end time and a short label. Read from
-- the business's own catalog source like every other field; nothing is computed or charged here.
-- Additive only: one nullable column. Rollback: ALTER TABLE "connect_offers" DROP COLUMN "deal";
ALTER TABLE "connect_offers" ADD COLUMN "deal" jsonb;--> statement-breakpoint
ALTER TABLE "connect_offers" ADD CONSTRAINT "connect_offers_deal_object" CHECK ("deal" IS NULL OR jsonb_typeof("deal") = 'object');
