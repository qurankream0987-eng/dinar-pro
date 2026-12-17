-- Jassim Bird (2026-12-17): an attempt that names a reward names one of its own campaign and its own
-- player. bird_attempts.reward_id already must exist (0109); this composite key also ties it to the
-- attempt's bird_campaign_id and user_id. A NULL reward_id (every outcome but WON) is not checked.
-- One unique index backs the key; it covers the primary key, so it adds no new rule.
-- The key is added NOT VALID, then validated. No row changes.
CREATE UNIQUE INDEX IF NOT EXISTS "bird_rewards_owner_key_unique" ON "bird_rewards" ("id", "bird_campaign_id", "user_id");--> statement-breakpoint
ALTER TABLE "bird_attempts" ADD CONSTRAINT "bird_attempts_reward_owner_fk" FOREIGN KEY ("reward_id", "bird_campaign_id", "user_id") REFERENCES "bird_rewards"("id", "bird_campaign_id", "user_id") NOT VALID;--> statement-breakpoint
ALTER TABLE "bird_attempts" VALIDATE CONSTRAINT "bird_attempts_reward_owner_fk";
