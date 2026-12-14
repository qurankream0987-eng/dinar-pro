-- Jassim Ads (owner decision 2026-12-11): the strip above the conversation is a sellable placement.
-- * promotion_products gains an explicit TOP_BAR placement with its own product type (TOP_BAR_AD),
--   per-duration prices in the existing catalog (3/7/14/30 days), market-wide like HERO/SIDEBAR.
-- * listing_promotions and store_promotions keep their own delivery rows and gain the placement.
-- Additive only: every replacement widens a check, no column is dropped and no row is rewritten.
-- This migration changes structure only; it inserts no price. The approved amounts are catalog rows
-- that an operator (or the dev seed script) adds for a market.
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_placement_valid";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_placement_valid" CHECK ("promotion_products"."placement" IN ('SEARCH_AND_CHAT', 'FEATURED', 'VIP', 'REFRESH', 'SPONSORED_SEARCH', 'SPONSORED_RECOMMENDATION', 'DEMAND', 'HERO', 'SIDEBAR', 'TOP_BAR', 'NONE'));--> statement-breakpoint
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_type_valid";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_type_valid" CHECK ("promotion_products"."product_type" IN ('STANDARD_PROMOTION', 'FEATURED_LISTING', 'VIP_LISTING', 'REFRESH_LISTING', 'SPONSORED_SEARCH', 'SPONSORED_RECOMMENDATION', 'DEMAND_CAPTURE', 'PROMOTION_BUNDLE', 'EXTRA_LISTING_QUOTA', 'DINAR_BUSINESS', 'SPONSORED_SURFACE', 'HERO_BANNER', 'SIDEBAR_AD', 'TOP_BAR_AD'));--> statement-breakpoint
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_type_placement";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_type_placement" CHECK (("promotion_products"."product_type", "promotion_products"."placement") IN (('STANDARD_PROMOTION', 'SEARCH_AND_CHAT'), ('FEATURED_LISTING', 'FEATURED'), ('VIP_LISTING', 'VIP'), ('REFRESH_LISTING', 'REFRESH'), ('SPONSORED_SEARCH', 'SPONSORED_SEARCH'), ('SPONSORED_RECOMMENDATION', 'SPONSORED_RECOMMENDATION'), ('DEMAND_CAPTURE', 'DEMAND'), ('PROMOTION_BUNDLE', 'NONE'), ('EXTRA_LISTING_QUOTA', 'NONE'), ('DINAR_BUSINESS', 'NONE'), ('SPONSORED_SURFACE', 'NONE'), ('HERO_BANNER', 'HERO'), ('SIDEBAR_AD', 'SIDEBAR'), ('TOP_BAR_AD', 'TOP_BAR')));--> statement-breakpoint
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_category_scope";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_category_scope" CHECK (("promotion_products"."placement" = 'NONE' AND "promotion_products"."category_id" IS NULL) OR "promotion_products"."placement" IN ('HERO', 'SIDEBAR', 'TOP_BAR') OR ("promotion_products"."placement" NOT IN ('NONE', 'HERO', 'SIDEBAR', 'TOP_BAR') AND "promotion_products"."category_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_subject_kinds_valid";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_subject_kinds_valid" CHECK (jsonb_typeof("promotion_products"."subject_kinds") = 'array' AND jsonb_array_length("promotion_products"."subject_kinds") >= 1 AND "promotion_products"."subject_kinds" <@ '["LISTING", "STORE"]'::jsonb AND (NOT ("promotion_products"."subject_kinds" ? 'STORE') OR "promotion_products"."placement" IN ('HERO', 'SIDEBAR', 'TOP_BAR')));--> statement-breakpoint
ALTER TABLE "listing_promotions" DROP CONSTRAINT "listing_promotions_placement_valid";--> statement-breakpoint
ALTER TABLE "listing_promotions" ADD CONSTRAINT "listing_promotions_placement_valid" CHECK ("listing_promotions"."placement_snapshot" IN ('SEARCH_AND_CHAT', 'FEATURED', 'VIP', 'REFRESH', 'SPONSORED_SEARCH', 'SPONSORED_RECOMMENDATION', 'DEMAND', 'HERO', 'SIDEBAR', 'TOP_BAR'));--> statement-breakpoint
ALTER TABLE "store_promotions" DROP CONSTRAINT "store_promotions_placement_valid";--> statement-breakpoint
ALTER TABLE "store_promotions" ADD CONSTRAINT "store_promotions_placement_valid" CHECK ("store_promotions"."placement_snapshot" IN ('HERO', 'SIDEBAR', 'TOP_BAR'));
