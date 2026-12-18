-- Jassim Bird (2026-12-17): a cash prize must carry its amount and its currency. The check
-- "bird_campaigns_cash_value_valid" compared reward_value_minor > 0 and reward_currency ~ '^[A-Z]{3}$'
-- without null guards, and a CHECK that evaluates to NULL passes, so a CASH row with a NULL amount or
-- currency was accepted. Replaced by the same check with explicit IS NOT NULL guards (strictly
-- narrower only for rows the application never writes), added NOT VALID then validated. No row changes.
ALTER TABLE "bird_campaigns" DROP CONSTRAINT IF EXISTS "bird_campaigns_cash_value_valid";--> statement-breakpoint
ALTER TABLE "bird_campaigns" ADD CONSTRAINT "bird_campaigns_cash_value_valid" CHECK ("reward_kind" IS DISTINCT FROM 'CASH' OR ("reward_value_minor" IS NOT NULL AND "reward_currency" IS NOT NULL AND "reward_value_minor" > 0 AND "reward_currency" ~ '^[A-Z]{3}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_campaigns" VALIDATE CONSTRAINT "bird_campaigns_cash_value_valid";
