-- Voice profiles (2026-12-24, DINAR_VOICE_PROFILES): the voice an account chose, and whether it may adapt
-- to the user's dialect. The dialect itself is never stored. Additive.
-- Rollback: DROP TABLE "account_voice_preferences";
CREATE TABLE "account_voice_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"voice" text NOT NULL,
	"auto_adapt" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_voice_preferences_voice_valid" CHECK ("voice" ~ '^[A-Z0-9_]{2,20}$')
);--> statement-breakpoint
ALTER TABLE "account_voice_preferences" ADD CONSTRAINT "account_voice_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
