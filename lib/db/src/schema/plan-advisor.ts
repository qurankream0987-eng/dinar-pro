import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Contextual Plan Advisor (0118): when a plan suggestion was last shown, and how long the owner
 * said «ليس الآن», per account or guest and trigger. Keys only: no message text, no plan price.
 * `subject_key` is the AI usage owner key (`user:<id>` or the hashed guest key).
 */
export const planAdvisorState = pgTable(
  "plan_advisor_state",
  {
    subjectKey: text("subject_key").notNull(),
    trigger: text("trigger").notNull(),
    lastShownOn: date("last_shown_on"),
    dismissedUntil: timestamp("dismissed_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "plan_advisor_state_pk", columns: [t.subjectKey, t.trigger] }),
    index("plan_advisor_state_updated_idx").on(t.updatedAt),
    check("plan_advisor_state_subject_shape", sql`char_length(${t.subjectKey}) BETWEEN 3 AND 200`),
    check("plan_advisor_state_trigger_shape", sql`${t.trigger} ~ '^[A-Z][A-Z_]{1,39}$'`),
  ],
);

/**
 * Plan advisor PR-4 (0119): text-free daily counts of suggestions per trigger, suggested plan and
 * event. No user, guest, conversation or message: counts only, so it needs no deletion on closure.
 */
export const planAdvisorDailyStats = pgTable(
  "plan_advisor_daily_stats",
  {
    day: date("day").notNull(),
    trigger: text("trigger").notNull(),
    target: text("target").notNull(),
    event: text("event").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (t) => [
    primaryKey({ name: "plan_advisor_daily_stats_pk", columns: [t.day, t.trigger, t.target, t.event] }),
    check("plan_advisor_daily_stats_trigger_shape", sql`${t.trigger} ~ '^[A-Z][A-Z_]{1,39}$'`),
    check("plan_advisor_daily_stats_target_shape", sql`${t.target} ~ '^[A-Z][A-Z_]{1,39}$'`),
    check("plan_advisor_daily_stats_event", sql`${t.event} IN ('SHOWN', 'DISMISSED', 'ACTION')`),
    check("plan_advisor_daily_stats_count", sql`${t.count} >= 0`),
  ],
);
