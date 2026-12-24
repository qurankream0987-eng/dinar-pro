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
  /** What the server took: until the first words reached the screen, and until the reply was complete. */
  replies: { timed: number; firstP50Ms: number; firstP95Ms: number; totalP50Ms: number; totalP95Ms: number; slowest: { tool: string; count: number; p95Ms: number }[] };
  search: { runs: number; empty: number };
  /** Chats at or past LONG_CHAT_TURNS messages, and how many of their messages failed. */
  longChats: { chats: number; turns: number; failed: number };
  ai: { byPurpose: { purpose: string; calls: number; costMicros: number }[]; calls: number; failedCalls: number; costMicros: number; currency: string | null; unpricedCalls: number };
};

/** A turn still pending after this long was cut off (restart, crash) and nobody answered it. */
const STUCK_MINUTES = 10;
const LONG_CHAT_TURNS = 20;

export async function collectOpsMetrics(from: Date, to: Date): Promise<OpsMetrics> {
  const start = from.toISOString();
  const end = to.toISOString();
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    with w as (select ${start}::timestamptz as a, ${end}::timestamptz as b),
    t as (
      select m.conversation_id, m.metadata->>'turnStatus' as status, m.metadata->'timing'->>'tool' as tool,
        (m.metadata->'timing'->>'firstMs')::float8 as first_ms, (m.metadata->'timing'->>'totalMs')::float8 as total_ms, m.metadata ? 'stoppedByUser' as stopped, m.created_at
      from messages m, w where m.actor = 'USER' and m.created_at >= w.a and m.created_at < w.b and m.metadata ? 'turnStatus'
    ),
    o as (select o.status, o.created_at, o.updated_at from orders o, w where o.updated_at >= w.a and o.created_at < w.b),
    c as (
      select e.action from connect_audit_events e, w where e.created_at >= w.a and e.created_at < w.b
        and e.action in ('CONNECT_TOOL_WRITE_EXECUTED','CONNECT_TOOL_WRITE_FAILED','CATALOG_SYNC_COMPLETED','CATALOG_SYNC_FAILED')
    ),
    -- One search is one reply; stores found through Connect count as results.
    s as (
      select r.message_id, max(jsonb_array_length(r.resource_ids)) + count(*) filter (where r.query->>'kind' = 'CONNECT') as found
      from ai_result_sets r, w where r.created_at >= w.a and r.created_at < w.b and r.message_id is not null
      group by r.message_id having bool_or(r.query ? 'search')
    ),
    long as (
      select t.conversation_id, count(*) as turns, count(*) filter (where t.status = 'failed' and not t.stopped) as failed
      from t where (select count(*) from messages m where m.conversation_id = t.conversation_id and m.actor = 'USER') >= ${LONG_CHAT_TURNS}
      group by t.conversation_id
    ),
    n as (select l.outcome from notification_log l, w where l.created_at >= w.a and l.created_at < w.b),
    k as (select x.purpose, x.call_outcome, x.cost_status, x.budget_charged_micros, x.currency_code from ai_cost_events x, w where x.created_at >= w.a and x.created_at < w.b)
    select
      (select count(total_ms) from t) as timed,
      (select percentile_cont(0.5) within group (order by first_ms) from t) as first_p50,
      (select percentile_cont(0.95) within group (order by first_ms) from t) as first_p95,
      (select percentile_cont(0.5) within group (order by total_ms) from t) as total_p50,
      (select percentile_cont(0.95) within group (order by total_ms) from t) as total_p95,
      (select json_agg(z) from (select tool, count(*)::int as count, round(percentile_cont(0.95) within group (order by total_ms))::int as "p95Ms" from t where tool is not null group by tool order by 3 desc, 1 limit 5) z) as slowest,
      (select json_agg(z) from (select purpose, count(*)::int as calls, sum(budget_charged_micros)::float8 as "costMicros" from k group by purpose order by 3 desc, 1) z) as by_purpose,
      (select count(*) from s) as searches,
      (select count(*) from s where found = 0) as searches_empty,
      (select count(*) from long) as long_chats,
      (select coalesce(sum(turns), 0) from long) as long_turns,
      (select coalesce(sum(failed), 0) from long) as long_failed,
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
    replies: {
      timed: n("timed"),
      firstP50Ms: Math.round(n("first_p50")),
      firstP95Ms: Math.round(n("first_p95")),
      totalP50Ms: Math.round(n("total_p50")),
      totalP95Ms: Math.round(n("total_p95")),
      slowest: (row.slowest as OpsMetrics["replies"]["slowest"] | null) ?? [],
    },
    search: { runs: n("searches"), empty: n("searches_empty") },
    longChats: { chats: n("long_chats"), turns: n("long_turns"), failed: n("long_failed") },
    ai: { byPurpose: (row.by_purpose as OpsMetrics["ai"]["byPurpose"] | null) ?? [], calls: n("ai_calls"), failedCalls: n("ai_failed"), costMicros: n("ai_micros"), currency: (row.ai_currency as string | null) ?? null, unpricedCalls: n("ai_unpriced") },
  };
}
