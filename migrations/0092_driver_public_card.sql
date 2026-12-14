-- H7: the independent driver's own public card (contact-first). Additive only: three nullable
-- columns the driver writes about themself; nothing is computed, assigned or tracked by Jassim.
-- * service_areas: up to five coarse areas the driver serves (never coordinates).
-- * working_hours_note / bio: the driver's own words, bounded.
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "service_areas" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "working_hours_note" text;
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "bio" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_service_areas_bounded" CHECK (jsonb_typeof("service_areas") = 'array' AND jsonb_array_length("service_areas") <= 5);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_card_text_length" CHECK (("working_hours_note" IS NULL OR char_length("working_hours_note") BETWEEN 1 AND 120) AND ("bio" IS NULL OR char_length("bio") BETWEEN 1 AND 280));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
