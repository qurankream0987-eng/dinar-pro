-- Connected stores' photos (2026-12-28): the address of the product's own photo, as the store's source
-- gives it. Jassim's server reads it when a card shows it; the page never loads it from the store.
-- Additive only: one nullable column. Rollback: ALTER TABLE "connect_offers" DROP COLUMN "image_url";
ALTER TABLE "connect_offers" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "connect_offers" ADD CONSTRAINT "connect_offers_image_url_https" CHECK ("image_url" IS NULL OR ("image_url" LIKE 'https://%' AND length("image_url") <= 1000));
