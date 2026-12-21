-- Contextual Plan Advisor (2026-12-21): when a plan suggestion was last shown and how long the owner
-- dismissed it, per account or guest and trigger. Keys and dates only; no message text. Additive only:
-- one new table. Rollback: DROP TABLE "plan_advisor_state".
CREATE TABLE "plan_advisor_state" (
	"subject_key" text NOT NULL,
	"trigger" text NOT NULL,
	"last_shown_on" date,
	"dismissed_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_advisor_state_pk" PRIMARY KEY("subject_key","trigger"),
	CONSTRAINT "plan_advisor_state_subject_shape" CHECK (char_length("plan_advisor_state"."subject_key") BETWEEN 3 AND 200),
	CONSTRAINT "plan_advisor_state_trigger_shape" CHECK ("plan_advisor_state"."trigger" ~ '^[A-Z][A-Z_]{1,39}$')
);
--> statement-breakpoint
CREATE INDEX "plan_advisor_state_updated_idx" ON "plan_advisor_state" USING btree ("updated_at");
