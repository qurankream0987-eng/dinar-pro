-- Deal thread batch (2026-12-20): push alerts for deal conversations get their own opt-out category,
-- DEALS. Widens the push_preferences category check only; no row changes. A missing row still means
-- the category is enabled.
-- Rollback: DELETE FROM "push_preferences" WHERE "category" = 'DEALS'; then restore the 0089 check.
ALTER TABLE "push_preferences" DROP CONSTRAINT "push_preferences_category_valid";--> statement-breakpoint
ALTER TABLE "push_preferences" ADD CONSTRAINT "push_preferences_category_valid" CHECK ("category" IN ('ACCOUNT', 'TRUST', 'SUPPORT', 'BUYER_INTEREST', 'LISTINGS', 'BILLING', 'DEALS'));
