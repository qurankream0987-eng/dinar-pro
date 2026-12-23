/**
 * Numbers about how Jassim is doing, computed by the database from rows the product already
 * writes. Counts, times and money only: no message text, name, phone or id leaves this file.
 */
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export type OpsMetrics = {
  from: string;
  to: string;
  chats: number;
  turns: { total: number; failed: number; uncertain: number; stuck: number };
  orders: { created: number; completed: number; cancelled: number; disputed: number };
  connect: { toolsDone: number; toolsFailed: number; syncsDone: number; syncsFailed: number };
  notifications: { sent: number; failed: number };
  emailsFailed: number;
  ai: { calls: number; failedCalls: number; costMicros: number; currency: string | null; unpricedCalls: number };
};

/** A turn still pending after this long was cut off (restart, crash) and nobody answered it. */
const STUCK_MINUTES = 10;

export async function collectOpsMetrics(from: Date, to: Date): Promise<OpsMetrics> {
  const start = from.toISOString();
  const end = to.toISOString();
  const { rows } = await db.execute<Record<string, string | null>>(sql`
    with w as (select ${start}::timestamptz as a, ${end}::timestamptz as b),
    t as (
      select m.conversation_id, m.metadata->>'turnStatus' as status, m.metadata ? 'stoppedByUser' as stopped, m.created_at
      from messages m, w where m.actor = 'USER' and m.created_at >= w.a and m.created_at < w.b and m.metadata ? 'turnStatus'
    ),
    o as (select o.status, o.created_at, o.updated_at from orders o, w where o.updated_at >= w.a and o.created_at < w.b),
    c as (
      select e.action from connect_audit_events e, w where e.created_at >= w.a and e.created_at < w.b
        and e.action in ('CONNECT_TOOL_WRITE_EXECUTED','CONNECT_TOOL_WRITE_FAILED','CATALOG_SYNC_COMPLETED','CATALOG_SYNC_FAILED')
    ),
    n as (select l.outcome from notification_log l, w where l.created_at >= w.a and l.created_at < w.b),
    k as (select x.call_outcome, x.cost_status, x.budget_charged_micros, x.currency_code from ai_cost_events x, w where x.created_at >= w.a and x.created_at < w.b)
    select
      (select count(distinct conversation_id) from t) as chats,
      (select count(*) from t) as turns,
      (select count(*) from t where status = 'failed' and not stopped) as failed,
      (select count(*) from t where status = 'uncertain') as uncertain,
      (select count(*) from t where status = 'pending' and created_at < now() - make_interval(mins => ${STUCK_MINUTES})) as stuck,
      (select count(*) from o, w where o.created_at >= w.a) as orders_created,
      (select count(*) from o, w where status = 'COMPLETED' and o.updated_at < w.b) as orders_completed,
      (select count(*) from o, w where status = 'CANCELLED' and o.updated_at < w.b) as orders_cancelled,
      (select count(*) from o, w where status = 'DISPUTED' and o.updated_at < w.b) as orders_disputed,
      (select count(*) from c where action = 'CONNECT_TOOL_WRITE_EXECUTED') as tools_done,
      (select count(*) from c where action = 'CONNECT_TOOL_WRITE_FAILED') as tools_failed,
      (select count(*) from c where action = 'CATALOG_SYNC_COMPLETED') as syncs_done,
      (select count(*) from c where action = 'CATALOG_SYNC_FAILED') as syncs_failed,
      (select count(*) from n where outcome = 'sent') as notes_sent,
      (select count(*) from n where outcome = 'failed') as notes_failed,
      (select count(*) from notification_email_jobs j, w where j.status = 'FAILED' and j.created_at >= w.a and j.created_at < w.b) as emails_failed,
      (select count(*) from k) as ai_calls,
      (select count(*) from k where call_outcome <> 'SUCCESS') as ai_failed,
      (select coalesce(sum(budget_charged_micros), 0) from k) as ai_micros,
      (select max(currency_code) from k) as ai_currency,
      (select count(*) from k where cost_status = 'UNPRICED') as ai_unpriced`);
  const row = rows[0]!;
  const n = (key: string) => Number(row[key] ?? 0);
  return {
    from: start,
    to: end,
    chats: n("chats"),
    turns: { total: n("turns"), failed: n("failed"), uncertain: n("uncertain"), stuck: n("stuck") },
    orders: { created: n("orders_created"), completed: n("orders_completed"), cancelled: n("orders_cancelled"), disputed: n("orders_disputed") },
    connect: { toolsDone: n("tools_done"), toolsFailed: n("tools_failed"), syncsDone: n("syncs_done"), syncsFailed: n("syncs_failed") },
    notifications: { sent: n("notes_sent"), failed: n("notes_failed") },
    emailsFailed: n("emails_failed"),
    ai: { calls: n("ai_calls"), failedCalls: n("ai_failed"), costMicros: n("ai_micros"), currency: row.ai_currency ?? null, unpricedCalls: n("ai_unpriced") },
  };
}
