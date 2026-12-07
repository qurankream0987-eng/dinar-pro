-- G-15 push notifications (flag DINAR_PUSH, OFF by default). Additive only; 0086–0088 untouched.
--   1. push_tokens: one row per (user, device token). A token belongs to exactly one user; registering
--      it again under another account moves it (the old owner can no longer receive that device's pushes).
--      Tokens the transport reports invalid are pruned (deleted), never retried.
--   2. push_preferences: per-user, per-category opt-out. No row means the category is enabled.
CREATE TABLE IF NOT EXISTS "push_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token" text NOT NULL,
  "platform" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "push_tokens_platform_valid" CHECK ("platform" IN ('WEB', 'ANDROID', 'IOS')),
  CONSTRAINT "push_tokens_token_shape" CHECK (char_length("token") BETWEEN 20 AND 4096 AND "token" !~ '\s')
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_tokens_token_unique" ON "push_tokens" USING btree ("token");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_tokens_user_idx" ON "push_tokens" USING btree ("user_id","last_seen_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "push_preferences" (
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "category" text NOT NULL,
  "enabled" boolean NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "push_preferences_pk" PRIMARY KEY ("user_id","category"),
  CONSTRAINT "push_preferences_category_valid" CHECK ("category" IN ('ACCOUNT', 'TRUST', 'SUPPORT', 'BUYER_INTEREST', 'LISTINGS', 'BILLING'))
);
