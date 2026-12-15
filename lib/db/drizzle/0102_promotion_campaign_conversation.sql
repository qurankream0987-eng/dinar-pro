-- Jassim Ads: a campaign remembers the conversation it was authorised in (2026-12-16).
-- Additive: one nullable column and one partial index. No existing row is rewritten; campaigns
-- bought outside a conversation keep NULL.
ALTER TABLE "promotion_campaigns" ADD COLUMN IF NOT EXISTS "conversation_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "promotion_campaigns_conversation_idx" ON "promotion_campaigns" ("conversation_id", "created_at") WHERE "conversation_id" IS NOT NULL;
