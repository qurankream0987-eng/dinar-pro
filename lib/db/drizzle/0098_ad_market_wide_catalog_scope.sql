-- Jassim Ads (owner decision 2026-12-15): the approved catalog sells Sponsored Search, the
-- Contextual Sponsored Card and «Jasim Go Sell for Me» as market-wide products with one approved
-- price cell each. They do not belong to one marketplace category. Migration 0094 required a
-- category for these three placements, so the approved catalog seed could not insert them
-- (PostgreSQL error 23514).
-- This migration widens promotion_products_category_scope so those three placements may be
-- market-wide (category_id NULL), like HERO, SIDEBAR, TOP_BAR, FEATURED and the four shelf types.
-- Every other placement keeps its rule: NONE has no category; SEARCH_AND_CHAT, VIP and REFRESH
-- still require one.
-- Structure only: no row is rewritten and no price is inserted.
ALTER TABLE "promotion_products" DROP CONSTRAINT "promotion_products_category_scope";--> statement-breakpoint
ALTER TABLE "promotion_products" ADD CONSTRAINT "promotion_products_category_scope" CHECK (("promotion_products"."placement" NOT IN ('SEARCH_AND_CHAT', 'VIP', 'REFRESH') OR "promotion_products"."category_id" IS NOT NULL) AND (("promotion_products"."placement" = 'NONE' AND "promotion_products"."category_id" IS NULL) OR "promotion_products"."placement" IN ('HERO', 'SIDEBAR', 'TOP_BAR', 'FEATURED', 'PRODUCT_BOOST', 'STORE_BOOST', 'FEATURED_STORE', 'CATEGORY_SPONSORSHIP', 'SEASONAL', 'SPONSORED_SEARCH', 'SPONSORED_RECOMMENDATION', 'DEMAND') OR ("promotion_products"."placement" NOT IN ('NONE', 'HERO', 'SIDEBAR', 'TOP_BAR', 'FEATURED', 'PRODUCT_BOOST', 'STORE_BOOST', 'FEATURED_STORE', 'CATEGORY_SPONSORSHIP', 'SEASONAL', 'SPONSORED_SEARCH', 'SPONSORED_RECOMMENDATION', 'DEMAND') AND "promotion_products"."category_id" IS NOT NULL)));
