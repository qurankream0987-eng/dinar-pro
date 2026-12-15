-- Jassim Ads (owner decision 2026-12-13): a click has its own recorded facts.
-- One row per recorded click on a listing ad: which campaign and placement, an opaque viewer key,
-- a salted hash of the address and the user agent, when the impression was, and whether the click
-- was qualified. Nothing here identifies a person and nothing here charges money.
-- Additive only: one new table, no existing row changes.
CREATE TABLE IF NOT EXISTS "ad_click_events" (
  "id" text PRIMARY KEY,
  "campaign_id" text NOT NULL,
  "promotion_id" text NOT NULL,
  "listing_id" text NOT NULL REFERENCES "offers"("id"),
  "market_id" text NOT NULL REFERENCES "markets"("id"),
  "viewer_key" text NOT NULL,
  "ip_hash" text,
  "user_agent_hash" text,
  "impression_at" timestamp with time zone,
  "clicked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "qualified" boolean DEFAULT true NOT NULL,
  "flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "policy_version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "ad_click_events_campaign_idx" ON "ad_click_events" ("campaign_id", "clicked_at");
CREATE INDEX IF NOT EXISTS "ad_click_events_promotion_idx" ON "ad_click_events" ("promotion_id", "clicked_at");
CREATE INDEX IF NOT EXISTS "ad_click_events_viewer_idx" ON "ad_click_events" ("viewer_key", "clicked_at");
