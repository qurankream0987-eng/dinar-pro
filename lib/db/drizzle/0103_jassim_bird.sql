-- Jassim Bird («جاسم الطائر», 2026-12-16): a Jassim Ads campaign format.
-- The paid campaign stays the canonical "promotion_campaigns" row (sandbox wallet, same lifecycle);
-- these tables hold only what a Bird campaign adds: versioned challenge rules, the reward and its
-- inventory, per-user exposures (the 3-hour automatic-display cooldown), attempts, issued rewards
-- (QR token and short code stored only as hashes) and idempotent events.
-- Additive only: six new tables. No existing table, row or constraint changes.
CREATE TABLE IF NOT EXISTS "bird_campaigns" (
  "id" text PRIMARY KEY,
  "seller_id" text NOT NULL REFERENCES "users"("id"),
  "market_id" text NOT NULL REFERENCES "markets"("id"),
  "listing_id" text NOT NULL REFERENCES "offers"("id"),
  "campaign_id" text REFERENCES "promotion_campaigns"("id"),
  "conversation_id" text,
  "status" text DEFAULT 'DRAFT' NOT NULL,
  "mechanic" text DEFAULT 'SINGLE_QUESTION' NOT NULL,
  "rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "rules_version" integer DEFAULT 1 NOT NULL,
  "reward_kind" text,
  "reward_label" text,
  "reward_value_minor" integer,
  "reward_currency" text,
  "inventory_total" integer,
  "unlimited" boolean DEFAULT false NOT NULL,
  "issued_count" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 1 NOT NULL,
  "duration_minutes" integer DEFAULT 4320 NOT NULL,
  "price_minor" integer,
  "price_currency" text,
  "pricing_version" integer,
  "price_breakdown" jsonb,
  "starts_at" timestamp with time zone,
  "ends_at" timestamp with time zone,
  "paused_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bird_campaigns_status_valid" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'PAUSED', 'EXHAUSTED', 'ENDED', 'CANCELLED')),
  CONSTRAINT "bird_campaigns_mechanic_valid" CHECK ("mechanic" IN ('SINGLE_QUESTION', 'FIRST_N', 'MULTI_QUESTION', 'MULTI_STAGE', 'EVERYONE_WINS', 'KEYWORD', 'PRODUCT_DISCOVERY')),
  CONSTRAINT "bird_campaigns_reward_kind_valid" CHECK ("reward_kind" IS NULL OR "reward_kind" IN ('COUPON', 'PHYSICAL', 'CASH', 'DIGITAL')),
  CONSTRAINT "bird_campaigns_cash_value_valid" CHECK ("reward_kind" IS DISTINCT FROM 'CASH' OR ("reward_value_minor" > 0 AND "reward_currency" ~ '^[A-Z]{3}$')),
  CONSTRAINT "bird_campaigns_inventory_valid" CHECK ("inventory_total" IS NULL OR "inventory_total" BETWEEN 1 AND 100000),
  CONSTRAINT "bird_campaigns_issued_valid" CHECK ("issued_count" >= 0 AND ("unlimited" OR "inventory_total" IS NULL OR "issued_count" <= "inventory_total")),
  CONSTRAINT "bird_campaigns_unlimited_valid" CHECK (NOT "unlimited" OR ("mechanic" = 'EVERYONE_WINS' AND "reward_kind" IN ('COUPON', 'DIGITAL') AND "inventory_total" IS NULL)),
  CONSTRAINT "bird_campaigns_attempts_valid" CHECK ("max_attempts" BETWEEN 1 AND 5),
  CONSTRAINT "bird_campaigns_duration_valid" CHECK ("duration_minutes" BETWEEN 60 AND 43200),
  CONSTRAINT "bird_campaigns_rules_version_valid" CHECK ("rules_version" >= 1),
  CONSTRAINT "bird_campaigns_live_paid" CHECK ("status" IN ('DRAFT', 'CANCELLED') OR ("campaign_id" IS NOT NULL AND "starts_at" IS NOT NULL AND "ends_at" > "starts_at" AND "price_minor" > 0 AND "reward_kind" IS NOT NULL AND ("unlimited" OR "inventory_total" IS NOT NULL)))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_campaigns_campaign_unique" ON "bird_campaigns" ("campaign_id") WHERE "campaign_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_campaigns_serving_idx" ON "bird_campaigns" ("market_id", "status", "ends_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_campaigns_seller_idx" ON "bird_campaigns" ("seller_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_campaigns_conversation_idx" ON "bird_campaigns" ("conversation_id", "updated_at") WHERE "conversation_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bird_exposures" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "bird_campaign_id" text NOT NULL REFERENCES "bird_campaigns"("id"),
  "mode" text NOT NULL,
  "shown_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  "end_reason" text,
  "rules_version" integer NOT NULL,
  CONSTRAINT "bird_exposures_mode_valid" CHECK ("mode" IN ('AUTO', 'MANUAL')),
  CONSTRAINT "bird_exposures_window_valid" CHECK ("expires_at" > "shown_at"),
  CONSTRAINT "bird_exposures_end_valid" CHECK (("ended_at" IS NULL) = ("end_reason" IS NULL)),
  CONSTRAINT "bird_exposures_end_reason_valid" CHECK ("end_reason" IS NULL OR "end_reason" IN ('WRONG_ANSWER', 'WON', 'DISMISSED', 'EXPIRED', 'STAGE_COMPLETE', 'SOLD_OUT', 'NO_ATTEMPTS', 'CAMPAIGN_ENDED'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_exposures_one_open_auto" ON "bird_exposures" ("user_id") WHERE "ended_at" IS NULL AND "mode" = 'AUTO';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_exposures_user_idx" ON "bird_exposures" ("user_id", "mode", "ended_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_exposures_campaign_idx" ON "bird_exposures" ("bird_campaign_id", "shown_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bird_participations" (
  "bird_campaign_id" text NOT NULL REFERENCES "bird_campaigns"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "attempts_used" integer DEFAULT 0 NOT NULL,
  "stage" integer DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'PLAYING' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bird_participations_bird_campaign_id_user_id_pk" PRIMARY KEY ("bird_campaign_id", "user_id"),
  CONSTRAINT "bird_participations_status_valid" CHECK ("status" IN ('PLAYING', 'WON', 'OUT_OF_ATTEMPTS', 'SOLD_OUT')),
  CONSTRAINT "bird_participations_counts_valid" CHECK ("attempts_used" >= 0 AND "stage" >= 0)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bird_attempts" (
  "id" text PRIMARY KEY,
  "bird_campaign_id" text NOT NULL REFERENCES "bird_campaigns"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "exposure_id" text NOT NULL REFERENCES "bird_exposures"("id"),
  "stage" integer NOT NULL,
  "answer_text" text NOT NULL,
  "correct" boolean NOT NULL,
  "outcome" text NOT NULL,
  "rules_version" integer NOT NULL,
  "idempotency_key" text NOT NULL,
  "reward_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bird_attempts_answer_valid" CHECK (char_length("answer_text") <= 200),
  CONSTRAINT "bird_attempts_outcome_valid" CHECK ("outcome" IN ('WRONG', 'NEXT_QUESTION', 'STAGE_COMPLETE', 'WON', 'SOLD_OUT'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_attempts_idempotency_unique" ON "bird_attempts" ("user_id", "idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_attempts_campaign_idx" ON "bird_attempts" ("bird_campaign_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bird_rewards" (
  "id" text PRIMARY KEY,
  "bird_campaign_id" text NOT NULL REFERENCES "bird_campaigns"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "seller_id" text NOT NULL REFERENCES "users"("id"),
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "value_minor" integer,
  "currency" text,
  "status" text DEFAULT 'ISSUED' NOT NULL,
  "token_hash" text NOT NULL,
  "code_hash" text NOT NULL,
  "issued_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "redeemed_at" timestamp with time zone,
  "redeemed_by" text REFERENCES "users"("id"),
  "cash_state" text DEFAULT 'NONE' NOT NULL,
  "cash_user_confirmed_at" timestamp with time zone,
  CONSTRAINT "bird_rewards_kind_valid" CHECK ("kind" IN ('COUPON', 'PHYSICAL', 'CASH', 'DIGITAL')),
  CONSTRAINT "bird_rewards_status_valid" CHECK ("status" IN ('RESERVED', 'ISSUED', 'REDEEMED', 'EXPIRED', 'CANCELLED')),
  CONSTRAINT "bird_rewards_redeemed_valid" CHECK (("status" = 'REDEEMED') = ("redeemed_at" IS NOT NULL AND "redeemed_by" IS NOT NULL)),
  CONSTRAINT "bird_rewards_cash_state_valid" CHECK ("cash_state" IN ('NONE', 'MERCHANT_MARKED_PAID', 'USER_CONFIRMED', 'PROVIDER_VERIFIED')),
  CONSTRAINT "bird_rewards_cash_only" CHECK ("kind" = 'CASH' OR "cash_state" = 'NONE')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_rewards_token_unique" ON "bird_rewards" ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_rewards_code_unique" ON "bird_rewards" ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_rewards_winner_unique" ON "bird_rewards" ("bird_campaign_id", "user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_rewards_user_idx" ON "bird_rewards" ("user_id", "issued_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bird_events" (
  "id" text PRIMARY KEY,
  "bird_campaign_id" text REFERENCES "bird_campaigns"("id"),
  "event_type" text NOT NULL,
  "viewer_key" text,
  "actor_id" text REFERENCES "users"("id"),
  "dedup_key" text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "traffic_class" text DEFAULT 'TEST' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bird_events_traffic_valid" CHECK ("traffic_class" IN ('LIVE', 'TEST'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bird_events_dedup_unique" ON "bird_events" ("dedup_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_events_campaign_type_idx" ON "bird_events" ("bird_campaign_id", "event_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_events_actor_idx" ON "bird_events" ("actor_id", "event_type", "created_at");
