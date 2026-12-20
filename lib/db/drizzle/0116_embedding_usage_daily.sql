-- Semantic search follow-up (2026-12-20): a durable daily record of embeddings usage, so the cost of
-- semantic search stays visible in operational reports and the daily caps survive restarts. One row
-- per UTC day, endpoint and model; counts only, never any text or key. Additive only: one new table.
-- Rollback: DROP TABLE "embedding_usage_daily".
CREATE TABLE "embedding_usage_daily" (
	"day" date NOT NULL,
	"endpoint" text NOT NULL,
	"model" text NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"texts" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"estimated_cost_micros" bigint,
	"limited_calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedding_usage_daily_pk" PRIMARY KEY("day","endpoint","model"),
	CONSTRAINT "embedding_usage_daily_counts_valid" CHECK ("embedding_usage_daily"."calls" >= 0 AND "embedding_usage_daily"."texts" >= 0 AND "embedding_usage_daily"."input_tokens" >= 0 AND "embedding_usage_daily"."limited_calls" >= 0 AND ("embedding_usage_daily"."estimated_cost_micros" IS NULL OR "embedding_usage_daily"."estimated_cost_micros" >= 0))
);
