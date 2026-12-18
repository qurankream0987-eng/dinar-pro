-- Jassim Bird (2026-12-17): the database now holds the rows of a round to what the application
-- already writes, so a faulty write path or a manual change cannot record a contradiction.
--  1. bird_attempts: a WRONG outcome is exactly an incorrect answer, and a WON outcome is exactly an
--     attempt that names its reward (SOLD_OUT and the other outcomes name none).
--  2. bird_attempts.reward_id must be an existing reward (the reward row is written first, in the
--     same transaction).
--  3. bird_rewards: the winner's cash confirmation time is set when, and only when, the state is
--     USER_CONFIRMED (NONE and MERCHANT_MARKED_PAID have none; PROVIDER_VERIFIED is left free).
--  4. bird_rewards: the reward's merchant is its campaign's merchant (composite key to bird_campaigns).
--  5. bird_reward_contacts: a shared contact names the reward's own campaign, merchant and winner
--     (composite key to bird_rewards).
-- Two unique indexes back the composite keys; both cover a primary key, so they add no new rule.
-- Every constraint is added NOT VALID, then validated. No row changes.
ALTER TABLE "bird_attempts" ADD CONSTRAINT "bird_attempts_result_valid" CHECK (("outcome" = 'WRONG') = (NOT "correct") AND ("outcome" = 'WON') = ("reward_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_attempts" VALIDATE CONSTRAINT "bird_attempts_result_valid";--> statement-breakpoint
ALTER TABLE "bird_attempts" ADD CONSTRAINT "bird_attempts_reward_fk" FOREIGN KEY ("reward_id") REFERENCES "bird_rewards"("id") NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_attempts" VALIDATE CONSTRAINT "bird_attempts_reward_fk";--> statement-breakpoint
ALTER TABLE "bird_rewards" ADD CONSTRAINT "bird_rewards_cash_confirmed_valid" CHECK ("cash_state" = 'PROVIDER_VERIFIED' OR ("cash_state" = 'USER_CONFIRMED') = ("cash_user_confirmed_at" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_rewards" VALIDATE CONSTRAINT "bird_rewards_cash_confirmed_valid";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_campaigns_id_seller_unique" ON "bird_campaigns" ("id", "seller_id");--> statement-breakpoint
ALTER TABLE "bird_rewards" ADD CONSTRAINT "bird_rewards_campaign_seller_fk" FOREIGN KEY ("bird_campaign_id", "seller_id") REFERENCES "bird_campaigns"("id", "seller_id") NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_rewards" VALIDATE CONSTRAINT "bird_rewards_campaign_seller_fk";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_rewards_contact_key_unique" ON "bird_rewards" ("id", "bird_campaign_id", "seller_id", "user_id");--> statement-breakpoint
ALTER TABLE "bird_reward_contacts" ADD CONSTRAINT "bird_reward_contacts_reward_fk" FOREIGN KEY ("reward_id", "bird_campaign_id", "seller_id", "user_id") REFERENCES "bird_rewards"("id", "bird_campaign_id", "seller_id", "user_id") NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_reward_contacts" VALIDATE CONSTRAINT "bird_reward_contacts_reward_fk";
