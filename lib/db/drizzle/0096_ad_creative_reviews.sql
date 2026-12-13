-- Jassim Ads (owner decision 2026-12-13): a prepared campaign waits for a reviewer.
-- One review per promoted listing, keyed by the listing the ad shows. A row appears when the
-- advertiser prepares a campaign; until a reviewer approves it the ad is not served. A listing with
-- no row (a campaign prepared before this rule, or the legacy paid plans) keeps serving as before.
-- Additive only: one new table; no existing row changes and no campaign is cancelled.
CREATE TABLE IF NOT EXISTS "ad_creative_reviews" (
  "listing_id" text PRIMARY KEY REFERENCES "offers"("id"),
  "state" text DEFAULT 'SUBMITTED' NOT NULL,
  "seq" integer DEFAULT 0 NOT NULL,
  "submitted_by" text REFERENCES "users"("id"),
  "creative" jsonb,
  "decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ad_creative_reviews_state_valid" CHECK ("state" IN ('SUBMITTED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED')),
  CONSTRAINT "ad_creative_reviews_seq_valid" CHECK ("seq" >= 0)
);
