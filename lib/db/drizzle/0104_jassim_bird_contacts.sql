-- Jassim Bird reward contact (2026-12-16): a physical-prize winner may share a phone number with
-- that campaign's advertiser, to arrange collection or delivery. Opt-in per reward; only the
-- campaign's own merchant reads it; the number is erased on withdrawal, redemption or expiry
-- (the row keeps only when it was shared and why it was erased).
-- Also widens the business delegation capability list with the two Jassim Bird employee
-- capabilities («business.bird.redeem», «business.bird.stats»): the check constraint is replaced
-- by a strictly wider one (every row valid before stays valid), added NOT VALID then validated.
-- No row changes.
CREATE TABLE IF NOT EXISTS "bird_reward_contacts" (
  "reward_id" text PRIMARY KEY REFERENCES "bird_rewards"("id"),
  "bird_campaign_id" text NOT NULL REFERENCES "bird_campaigns"("id"),
  "seller_id" text NOT NULL REFERENCES "users"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "phone" text,
  "consent_version" integer NOT NULL,
  "shared_at" timestamp with time zone NOT NULL,
  "erased_at" timestamp with time zone,
  "erase_reason" text,
  CONSTRAINT "bird_reward_contacts_erased_valid" CHECK (("phone" IS NULL) = ("erased_at" IS NOT NULL AND "erase_reason" IS NOT NULL)),
  CONSTRAINT "bird_reward_contacts_reason_valid" CHECK ("erase_reason" IS NULL OR "erase_reason" IN ('WITHDRAWN', 'REDEEMED', 'EXPIRED'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bird_reward_contacts_seller_idx" ON "bird_reward_contacts" ("seller_id", "bird_campaign_id", "shared_at");--> statement-breakpoint
ALTER TABLE "business_delegations" DROP CONSTRAINT IF EXISTS "business_delegations_capabilities_valid";--> statement-breakpoint
ALTER TABLE "business_delegations" ADD CONSTRAINT "business_delegations_capabilities_valid" CHECK (jsonb_typeof("business_delegations"."capabilities") = 'array' AND jsonb_array_length("business_delegations"."capabilities") BETWEEN 1 AND 10 AND "business_delegations"."capabilities" <@ '["business.catalog.read","business.catalog.draft","business.catalog.draft.price","business.inventory.read","business.orders.read","business.inquiries.reply","business.messages.send","business.negotiations.escalate","business.bird.redeem","business.bird.stats"]'::jsonb) NOT VALID;--> statement-breakpoint
ALTER TABLE "business_delegations" VALIDATE CONSTRAINT "business_delegations_capabilities_valid";
