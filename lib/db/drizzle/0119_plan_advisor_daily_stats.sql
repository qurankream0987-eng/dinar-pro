-- Contextual Plan Advisor PR-4 (2026-12-21): text-free daily counters of plan suggestions per trigger,
-- suggested plan and event (SHOWN, DISMISSED, ACTION). No user, guest, conversation or message text:
-- only counts. Additive only: one new table. Rollback: DROP TABLE "plan_advisor_daily_stats".
CREATE TABLE "plan_advisor_daily_stats" (
	"day" date NOT NULL,
	"trigger" text NOT NULL,
	"target" text NOT NULL,
	"event" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "plan_advisor_daily_stats_pk" PRIMARY KEY("day","trigger","target","event"),
	CONSTRAINT "plan_advisor_daily_stats_trigger_shape" CHECK ("plan_advisor_daily_stats"."trigger" ~ '^[A-Z][A-Z_]{1,39}$'),
	CONSTRAINT "plan_advisor_daily_stats_target_shape" CHECK ("plan_advisor_daily_stats"."target" ~ '^[A-Z][A-Z_]{1,39}$'),
	CONSTRAINT "plan_advisor_daily_stats_event" CHECK ("plan_advisor_daily_stats"."event" IN ('SHOWN', 'DISMISSED', 'ACTION')),
	CONSTRAINT "plan_advisor_daily_stats_count" CHECK ("plan_advisor_daily_stats"."count" >= 0)
);
