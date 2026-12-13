-- Jassim Ads (owner decision 2026-12-13): the viewer chooses, per placement, what is shown.
-- One row per viewer and placement; an absent row means shown. Hiding a placement changes no
-- campaign, no budget and no other viewer. Additive only: one new table, no existing row changes.
CREATE TABLE IF NOT EXISTS "ad_placement_preferences" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "placement" text NOT NULL,
  "visible" boolean DEFAULT true NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ad_placement_preferences_pkey" PRIMARY KEY ("user_id", "placement"),
  CONSTRAINT "ad_placement_preferences_placement_length" CHECK (char_length("placement") BETWEEN 1 AND 40)
);
