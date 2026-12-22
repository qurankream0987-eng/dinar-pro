import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./index";

/** Push device tokens (0089, G-15). One owner per token; invalid tokens are deleted, never retried. */
export const pushTokens = pgTable(
  "push_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    platform: text("platform").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("push_tokens_token_unique").on(t.token),
    index("push_tokens_user_idx").on(t.userId, t.lastSeenAt),
    check("push_tokens_platform_valid", sql`${t.platform} IN ('WEB', 'ANDROID', 'IOS')`),
    check("push_tokens_token_shape", sql`char_length(${t.token}) BETWEEN 20 AND 4096 AND ${t.token} !~ '\\s'`),
  ],
);

/** Per-category push opt-out (0089). A missing row means the category is enabled. */
export const pushPreferences = pgTable(
  "push_preferences",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "push_preferences_pk", columns: [t.userId, t.category] }),
    check("push_preferences_category_valid", sql`${t.category} IN ('ACCOUNT', 'TRUST', 'SUPPORT', 'BUYER_INTEREST', 'LISTINGS', 'BILLING', 'DEALS')`),
  ],
);

/** Per-user notification preferences and optional quiet hours (0123, PR N-3). Quiet hours OFF by default. */
export const notificationSettings = pgTable(
  "notification_settings",
  {
    userId: text("user_id").primaryKey().notNull().references(() => users.id, { onDelete: "cascade" }),
    dealsEnabled: boolean("deals_enabled").default(true).notNull(),
    ordersEnabled: boolean("orders_enabled").default(true).notNull(),
    adsEnabled: boolean("ads_enabled").default(true).notNull(),
    billingEnabled: boolean("billing_enabled").default(true).notNull(),
    adminEnabled: boolean("admin_enabled").default(true).notNull(),
    adDailyStatsEnabled: boolean("ad_daily_stats_enabled").default(false).notNull(),
    quietHoursEnabled: boolean("quiet_hours_enabled").default(false).notNull(),
    quietHoursStart: integer("quiet_hours_start").default(1380).notNull(),
    quietHoursEnd: integer("quiet_hours_end").default(480).notNull(),
    timezone: text("timezone").default("Asia/Amman").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("notification_settings_quiet_start_check", sql`${t.quietHoursStart} >= 0 AND ${t.quietHoursStart} < 1440`),
    check("notification_settings_quiet_end_check", sql`${t.quietHoursEnd} >= 0 AND ${t.quietHoursEnd} < 1440`),
  ],
);

/** Privacy-safe notification log (0123, PR N-3). Never stores message text, phone, email, amount, or token. */
export const notificationLog = pgTable(
  "notification_log",
  {
    id: text("id").primaryKey().notNull(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    category: text("category").notNull(),
    channel: text("channel").notNull(),
    outcome: text("outcome").notNull(),
    entityId: text("entity_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("notification_log_user_unread_idx").on(t.userId, t.readAt, t.createdAt),
    index("notification_log_dedupe_idx").on(t.userId, t.event, t.entityId, t.createdAt),
  ],
);
