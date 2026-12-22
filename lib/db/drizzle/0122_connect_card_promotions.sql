-- Jassim Connect card ads (PR-4b, owner decision 2026-12-22, option A): a business promotes one of
-- its external Connect cards through the existing ads engine. The card stays a connect_offers row
-- (price and payment stay with the business); nothing becomes an internal listing. A campaign of
-- this subject is a store campaign of the business that names the card: its placements are ordinary
-- store_promotions rows (same payment, start, refund, dispute, serving and analytics), each carrying
-- the card it shows. Two additive nullable columns and one widened CHECK; no row is rewritten.
ALTER TABLE "promotion_campaigns" ADD COLUMN "connect_offer_id" text REFERENCES "connect_offers"("id");--> statement-breakpoint
ALTER TABLE "store_promotions" ADD COLUMN "connect_offer_id" text REFERENCES "connect_offers"("id");--> statement-breakpoint
ALTER TABLE "promotion_campaigns" DROP CONSTRAINT "promotion_campaigns_subject_valid";--> statement-breakpoint
ALTER TABLE "promotion_campaigns" ADD CONSTRAINT "promotion_campaigns_subject_valid" CHECK (("subject_kind" = 'LISTING' AND "listing_id" IS NOT NULL AND "business_id" IS NULL AND "connect_offer_id" IS NULL) OR ("subject_kind" = 'STORE' AND "business_id" IS NOT NULL AND "listing_id" IS NULL AND "connect_offer_id" IS NULL) OR ("subject_kind" = 'CONNECT_CARD' AND "business_id" IS NOT NULL AND "listing_id" IS NULL AND "connect_offer_id" IS NOT NULL));--> statement-breakpoint
CREATE INDEX "store_promotions_connect_offer_idx" ON "store_promotions" ("connect_offer_id") WHERE "connect_offer_id" IS NOT NULL;
