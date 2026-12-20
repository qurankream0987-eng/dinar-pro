/**
 * Cost PR-2 — the owner's AI cost dashboard (read-only). Every figure is aggregated from
 * `ai_cost_events` (one row per provider call, written by the spend ledger) joined to the usage
 * reservation that call served (tier, resource, outcome). It never reads conversation text,
 * prompts or replies, and it identifies a heavy user only by a one-way masked key.
 *
 *   cost        = final_cost_micros when reconciled, otherwise estimated_cost_micros (0 if unpriced)
 *   per message = cost of TEXT_REQUEST calls / their usage reservations
 *   per success = cost of a feature / reservations of it that settled SUCCESS (a task the server
 *                 completed); failed, timed-out and abandoned calls stay in the cost, so this is
 *                 the real price of one useful result
 *   cache ratio = cached input tokens / input tokens
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export type CostDashboardWindow = { from: Date; to: Date; currencyCode: string };

const usd = (micros: unknown) => Math.round(Number(micros ?? 0)) / 1_000_000;
const ratio = (part: unknown, whole: unknown) => (Number(whole) > 0 ? Math.round((Number(part) / Number(whole)) * 1000) / 1000 : null);
const per = (micros: unknown, count: unknown) => (Number(count) > 0 ? Math.round(Number(micros) / Number(count)) / 1_000_000 : null);
/** One-way label for a heavy user or visitor: enough to follow over time, never the account id. */
export const maskOwnerKey = (ownerKey: string) => `owner-${createHash("sha256").update(`ai-cost-dashboard:${ownerKey}`).digest("hex").slice(0, 10)}`;

const COST = sql.raw("coalesce(e.final_cost_micros, e.estimated_cost_micros, 0)");

export async function aiCostDashboard(window: CostDashboardWindow) {
  const scope = sql`e.created_at >= ${window.from} and e.created_at < ${window.to} and e.currency_code = ${window.currencyCode}`;
  const rows = async <T>(query: ReturnType<typeof sql>) => (await db.execute(query)).rows as T[];

  const [totals] = await rows<Record<string, unknown>>(sql`
    select count(*)::int as calls,
           coalesce(sum(${COST}), 0)::bigint as micros,
           coalesce(sum(e.input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(e.cached_input_tokens), 0)::bigint as cached_tokens,
           coalesce(sum(e.output_tokens), 0)::bigint as output_tokens,
           count(distinct e.usage_reservation_id)::int as reservations,
           count(distinct e.owner_key)::int as owners,
           count(*) filter (where e.cost_status = 'UNPRICED')::int as unpriced_calls
    from ai_cost_events e where ${scope}`);

  const byTier = await rows<Record<string, unknown>>(sql`
    select coalesce(r.plan_tier, 'UNATTRIBUTED') as tier,
           count(*)::int as calls,
           coalesce(sum(${COST}), 0)::bigint as micros,
           count(distinct e.owner_key)::int as owners,
           count(distinct e.usage_reservation_id) filter (where r.resource = 'TEXT_REQUEST')::int as messages,
           coalesce(sum(${COST}) filter (where r.resource = 'TEXT_REQUEST'), 0)::bigint as message_micros
    from ai_cost_events e left join ai_usage_reservations r on r.id = e.usage_reservation_id
    where ${scope} group by 1 order by micros desc`);

  const byFeature = await rows<Record<string, unknown>>(sql`
    select e.purpose as feature,
           count(*)::int as calls,
           coalesce(sum(${COST}), 0)::bigint as micros,
           count(distinct e.usage_reservation_id) filter (where r.outcome = 'SUCCESS')::int as successes
    from ai_cost_events e left join ai_usage_reservations r on r.id = e.usage_reservation_id
    where ${scope} group by 1 order by micros desc`);

  const byModel = await rows<Record<string, unknown>>(sql`
    select e.provider, e.model,
           count(*)::int as calls,
           coalesce(sum(${COST}), 0)::bigint as micros,
           coalesce(sum(e.input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(e.cached_input_tokens), 0)::bigint as cached_tokens,
           count(*) filter (where e.call_kind <> 'PRIMARY')::int as non_primary_calls
    from ai_cost_events e where ${scope} group by 1, 2 order by micros desc limit 50`);

  const failures = await rows<Record<string, unknown>>(sql`
    select e.call_outcome as outcome, count(*)::int as calls, coalesce(sum(${COST}), 0)::bigint as micros
    from ai_cost_events e where ${scope} and e.call_outcome <> 'SUCCESS' group by 1 order by micros desc`);

  const topOwners = await rows<Record<string, unknown>>(sql`
    select e.owner_key, count(*)::int as calls, coalesce(sum(${COST}), 0)::bigint as micros
    from ai_cost_events e where ${scope} group by 1 order by micros desc limit 20`);

  const totalMicros = Number(totals?.micros ?? 0);
  const failedMicros = failures.reduce((sum, row) => sum + Number(row.micros), 0);
  return {
    window: { from: window.from.toISOString(), to: window.to.toISOString(), currencyCode: window.currencyCode },
    totals: {
      calls: Number(totals?.calls ?? 0),
      cost: usd(totalMicros),
      users: Number(totals?.owners ?? 0),
      costPerUser: per(totalMicros, totals?.owners),
      requests: Number(totals?.reservations ?? 0),
      costPerRequest: per(totalMicros, totals?.reservations),
      inputTokens: Number(totals?.input_tokens ?? 0),
      cachedInputTokens: Number(totals?.cached_tokens ?? 0),
      outputTokens: Number(totals?.output_tokens ?? 0),
      cacheHitRatio: ratio(totals?.cached_tokens, totals?.input_tokens),
      unpricedCalls: Number(totals?.unpriced_calls ?? 0),
    },
    byTier: byTier.map((row) => ({
      tier: String(row.tier),
      calls: Number(row.calls),
      cost: usd(row.micros),
      users: Number(row.owners),
      costPerUser: per(row.micros, row.owners),
      messages: Number(row.messages),
      costPerMessage: per(row.message_micros, row.messages),
    })),
    byFeature: byFeature.map((row) => ({
      feature: String(row.feature),
      calls: Number(row.calls),
      cost: usd(row.micros),
      share: ratio(row.micros, totalMicros),
      successfulTasks: Number(row.successes),
      costPerSuccessfulTask: per(row.micros, row.successes),
    })),
    byModel: byModel.map((row) => ({
      provider: String(row.provider),
      model: String(row.model),
      calls: Number(row.calls),
      cost: usd(row.micros),
      cacheHitRatio: ratio(row.cached_tokens, row.input_tokens),
      fallbackOrCorrectionCalls: Number(row.non_primary_calls),
    })),
    failures: {
      cost: usd(failedMicros),
      share: ratio(failedMicros, totalMicros),
      byOutcome: failures.map((row) => ({ outcome: String(row.outcome), calls: Number(row.calls), cost: usd(row.micros) })),
    },
    topUsers: topOwners.map((row) => ({ owner: maskOwnerKey(String(row.owner_key)), calls: Number(row.calls), cost: usd(row.micros) })),
  };
}

/** Default window: the current UTC month. `from`/`to` (ISO) narrow it; at most 92 days. */
export function costDashboardWindow(query: { from?: unknown; to?: unknown; currency?: unknown }, now = new Date()): CostDashboardWindow {
  const parse = (value: unknown) => (typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? new Date(value) : undefined);
  const to = parse(query.to) ?? now;
  const from = parse(query.from) ?? new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
  if (!(from < to) || to.getTime() - from.getTime() > 92 * 86_400_000)
    throw Object.assign(new Error("النافذة الزمنية غير صالحة (من قبل إلى، وبحد أقصى 92 يومًا)."), { status: 400, code: "INVALID_WINDOW", expose: true });
  const currencyCode = typeof query.currency === "string" && /^[A-Z]{3}$/.test(query.currency) ? query.currency : "USD";
  return { from, to, currencyCode };
}
