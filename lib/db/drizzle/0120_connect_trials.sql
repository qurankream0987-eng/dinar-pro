-- Jassim Connect three-day trial (owner decision 2026-12-22): one row per account, written once when
-- the account first asks Jassim for Connect. ends_at is fixed at started_at + 3 days. Access is
-- computed at use from this row and the live subscription; no state is written on a binding.
-- Additive only: one new table. Rollback: DROP TABLE "connect_trials".
CREATE TABLE "connect_trials" (
	"user_id" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"ended_notified_at" timestamp with time zone,
	CONSTRAINT "connect_trials_user_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
	CONSTRAINT "connect_trials_three_days" CHECK ("connect_trials"."ends_at" = "connect_trials"."started_at" + interval '3 days')
);
