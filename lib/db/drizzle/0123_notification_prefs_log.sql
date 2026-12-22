-- Notifications PR N-3 (2026-12-22): per-user notification category preferences,
-- optional quiet hours (OFF by default, suggested 23:00-08:00 market tz), and a
-- privacy-safe notification log (no message text, phone, email, amount, or device token).
-- Rollback: DROP TABLE IF EXISTS "notification_log"; DROP TABLE IF EXISTS "notification_settings";
CREATE TABLE IF NOT EXISTS "notification_settings" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "deals_enabled" boolean NOT NULL DEFAULT true,
  "orders_enabled" boolean NOT NULL DEFAULT true,
  "ads_enabled" boolean NOT NULL DEFAULT true,
  "billing_enabled" boolean NOT NULL DEFAULT true,
  "admin_enabled" boolean NOT NULL DEFAULT true,
  "ad_daily_stats_enabled" boolean NOT NULL DEFAULT false,
  "quiet_hours_enabled" boolean NOT NULL DEFAULT false,
  "quiet_hours_start" integer NOT NULL DEFAULT 1380 CHECK ("quiet_hours_start" >= 0 AND "quiet_hours_start" < 1440),
  "quiet_hours_end" integer NOT NULL DEFAULT 480 CHECK ("quiet_hours_end" >= 0 AND "quiet_hours_end" < 1440),
  "timezone" text NOT NULL DEFAULT 'Asia/Amman',
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notification_log" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "event" text NOT NULL,
  "category" text NOT NULL CHECK ("category" IN ('deals', 'orders', 'ads', 'billing', 'admin')),
  "channel" text NOT NULL CHECK ("channel" IN ('P', 'B', 'C')),
  "outcome" text NOT NULL CHECK ("outcome" IN ('sent', 'muted', 'deduped', 'throttled', 'deferred', 'disabled', 'forbidden', 'no_devices', 'not_configured', 'failed')),
  "entity_id" text,
  "read_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_log_user_unread_idx" ON "notification_log" ("user_id", "read_at", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_log_dedupe_idx" ON "notification_log" ("user_id", "event", "entity_id", "created_at" DESC);
