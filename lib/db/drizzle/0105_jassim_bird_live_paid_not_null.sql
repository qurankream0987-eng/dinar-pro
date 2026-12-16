-- Jassim Bird (2026-12-16): a live paid campaign must carry its end time and price. The check
-- "bird_campaigns_live_paid" compared ends_at > starts_at and price_minor > 0 without null guards,
-- and a CHECK that evaluates to NULL passes, so a live row with a NULL end or price was accepted.
-- Replaced by the same check with explicit IS NOT NULL guards (strictly narrower only for rows the
-- application never writes), added NOT VALID then validated. No row changes.
ALTER TABLE "bird_campaigns" DROP CONSTRAINT IF EXISTS "bird_campaigns_live_paid";--> statement-breakpoint
ALTER TABLE "bird_campaigns" ADD CONSTRAINT "bird_campaigns_live_paid" CHECK ("status" IN ('DRAFT', 'CANCELLED') OR ("campaign_id" IS NOT NULL AND "starts_at" IS NOT NULL AND "ends_at" IS NOT NULL AND "ends_at" > "starts_at" AND "price_minor" IS NOT NULL AND "price_minor" > 0 AND "reward_kind" IS NOT NULL AND ("unlimited" OR "inventory_total" IS NOT NULL))) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_campaigns" VALIDATE CONSTRAINT "bird_campaigns_live_paid";
