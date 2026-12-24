-- Voice savings (2026-12-24, owner approval «ابنِ 1 إلى 5»): what each account used of the paid extras
-- (call seconds, voice messages, read-aloud characters, web searches), one row per account, UTC day
-- and kind, so a day's and a month's allowance hold across restarts and replicas. Numbers only.
-- Additive only. Rollback: DROP TABLE "account_media_usage_daily";
CREATE TABLE "account_media_usage_daily" (
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"units" integer DEFAULT 0 NOT NULL,
	"estimated_cost_micros" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_media_usage_daily_pk" PRIMARY KEY("user_id","day","kind"),
	CONSTRAINT "account_media_usage_daily_kind_valid" CHECK ("kind" IN ('CALL_SECONDS','VOICE_MESSAGES','READ_ALOUD_CHARS','WEB_SEARCHES')),
	CONSTRAINT "account_media_usage_daily_counts_valid" CHECK ("units" >= 0 AND "estimated_cost_micros" >= 0)
);--> statement-breakpoint
ALTER TABLE "account_media_usage_daily" ADD CONSTRAINT "account_media_usage_daily_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_media_usage_daily_day_idx" ON "account_media_usage_daily" USING btree ("day");
