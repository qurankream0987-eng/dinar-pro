import { sql } from "drizzle-orm";
import { check, date, index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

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
