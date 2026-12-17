-- Jassim Bird (2026-12-17): a cash reward must carry its amount and its currency, as its campaign
-- must (0106). bird_rewards had no such check, so a CASH reward row with a NULL or non-positive
-- amount, or no currency, was accepted. The application copies both from a campaign that already
-- passes "bird_campaigns_cash_value_valid", so no existing row is expected to fail. Added NOT VALID,
-- then validated. No row changes.
ALTER TABLE "bird_rewards" ADD CONSTRAINT "bird_rewards_cash_value_valid" CHECK ("kind" IS DISTINCT FROM 'CASH' OR ("value_minor" IS NOT NULL AND "currency" IS NOT NULL AND "value_minor" > 0 AND "currency" ~ '^[A-Z]{3}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_rewards" VALIDATE CONSTRAINT "bird_rewards_cash_value_valid";
