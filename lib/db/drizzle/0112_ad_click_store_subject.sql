-- Jassim Ads (2026-12-18): a click on a store card is recorded in the same click table as a click on
-- a listing ad, so it gets the same invalid-traffic verdict before it is counted. A click row now has
-- exactly one subject: a listing (as before) or a store. Existing rows all hold a listing, so they
-- meet the new check unchanged. No row changes.
-- Rollback: DELETE FROM "ad_click_events" WHERE "business_id" IS NOT NULL; then drop the check and
-- the column, and SET NOT NULL on "listing_id" again.
ALTER TABLE "ad_click_events" ALTER COLUMN "listing_id" DROP NOT NULL;
ALTER TABLE "ad_click_events" ADD COLUMN IF NOT EXISTS "business_id" text REFERENCES "business_profiles"("id");
ALTER TABLE "ad_click_events" ADD CONSTRAINT "ad_click_events_one_subject" CHECK (("listing_id" IS NULL) <> ("business_id" IS NULL));
