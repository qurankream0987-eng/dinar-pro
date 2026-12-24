/**
 * Daily caps on paid providers that a restart or a second replica cannot reset. The count is one row
 * per day in embedding_usage_daily, under its own endpoint name: numbers only, never any text.
 */
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db, embeddingUsageDaily } from "@workspace/db";

export const WEB_SEARCH_USAGE = "WEB_SEARCH";
export const SPEECH_USAGE = "SPEECH";
export const LIVE_CALL_USAGE = "LIVE_CALL";
/** Endpoint names in embedding_usage_daily that are not embeddings. */
export const ALLOWANCE_USAGE = [WEB_SEARCH_USAGE, SPEECH_USAGE, LIVE_CALL_USAGE] as const;

/** Takes `amount` from today's allowance (a negative amount returns part of what was taken that day); false when it does not fit. Throws when it cannot be read. */
export type DailyAllowance = (usage: string, provider: string, amount: number, limit: number, day?: string) => Promise<boolean>;

/** One atomic statement, so parallel requests and several replicas can never pass the cap together. */
export const databaseAllowance: DailyAllowance = async (usage, provider, amount, limit, day = new Date().toISOString().slice(0, 10)) => {
  if (amount > limit) return false;
  if (amount < 0) {
    const back = await db.update(embeddingUsageDaily).set({ calls: sql`greatest(0, ${embeddingUsageDaily.calls} + ${amount})`, updatedAt: new Date() })
      .where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.endpoint, usage), eq(embeddingUsageDaily.model, provider))).returning({ calls: embeddingUsageDaily.calls });
    return back.length > 0;
  }
  const taken = await db.insert(embeddingUsageDaily).values({ day, endpoint: usage, model: provider, calls: amount }).onConflictDoUpdate({
    target: [embeddingUsageDaily.day, embeddingUsageDaily.endpoint, embeddingUsageDaily.model],
    set: { calls: sql`${embeddingUsageDaily.calls} + ${amount}`, updatedAt: new Date() },
    setWhere: lte(embeddingUsageDaily.calls, limit - amount),
  }).returning({ calls: embeddingUsageDaily.calls });
  if (taken.length) return true;
  await db.update(embeddingUsageDaily).set({ limitedCalls: sql`${embeddingUsageDaily.limitedCalls} + 1` })
    .where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.endpoint, usage), eq(embeddingUsageDaily.model, provider)));
  return false;
};

/** Units counted this UTC month for one usage and provider. */
export async function monthUsed(usage: string, provider: string, day = new Date().toISOString().slice(0, 10)): Promise<number> {
  const [row] = await db.select({ used: sql<number>`coalesce(sum(${embeddingUsageDaily.calls}), 0)::float8` }).from(embeddingUsageDaily)
    .where(and(eq(embeddingUsageDaily.endpoint, usage), eq(embeddingUsageDaily.model, provider), gte(embeddingUsageDaily.day, `${day.slice(0, 7)}-01`), lte(embeddingUsageDaily.day, day)));
  return row?.used ?? 0;
}
