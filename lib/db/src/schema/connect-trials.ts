import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./index";

/**
 * Jassim Connect three-day trial (0120): one row per account, written once when the account first
 * asks Jassim for Connect. Access is computed at use from this row and the live subscription.
 */
export const connectTrials = pgTable(
  "connect_trials",
  {
    userId: text("user_id").primaryKey(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    endedNotifiedAt: timestamp("ended_notified_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: "connect_trials_user_fk", columns: [t.userId], foreignColumns: [users.id] }).onDelete("cascade"),
    check("connect_trials_three_days", sql`${t.endsAt} = ${t.startedAt} + interval '3 days'`),
  ],
);
