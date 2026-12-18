-- Jassim Bird (2026-12-17): unlimited prizes are allowed only for EVERYONE_WINS campaigns giving a
-- coupon or a digital prize. The check "bird_campaigns_unlimited_valid" tested reward_kind IN
-- ('COUPON', 'DIGITAL') without a null guard, and a CHECK that evaluates to NULL passes, so an
-- unlimited row with no prize kind was accepted. The application already refuses such a campaign
-- (UNLIMITED_INVALID), so no existing row is expected to fail. Replaced by the same check with an
-- explicit IS NOT NULL guard, added NOT VALID then validated. No row changes.
ALTER TABLE "bird_campaigns" DROP CONSTRAINT IF EXISTS "bird_campaigns_unlimited_valid";--> statement-breakpoint
ALTER TABLE "bird_campaigns" ADD CONSTRAINT "bird_campaigns_unlimited_valid" CHECK (NOT "unlimited" OR ("mechanic" = 'EVERYONE_WINS' AND "reward_kind" IS NOT NULL AND "reward_kind" IN ('COUPON', 'DIGITAL') AND "inventory_total" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_campaigns" VALIDATE CONSTRAINT "bird_campaigns_unlimited_valid";
