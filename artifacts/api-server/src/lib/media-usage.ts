/**
 * Voice savings (DINAR_VOICE_SAVINGS=true; off by default): what each account may use of the paid
 * extras in a day and in a month, by plan, and an estimate of what it cost.
 *
 * The owner approved the numbers below (2026-12-24). DINAR_MEDIA_QUOTAS replaces any of
 * them without a release, e.g. {"FREE":{"callMinutes":3},"BUSINESS_GO":{"webSearches":80}}.
 * Days and months are UTC. Everything is counted before it is bought, and what was not used is returned.
 */
import { and, asc, desc, eq, gt, gte, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { accountExtraGrants, accountMediaUsageDaily, db } from "@workspace/db";
import type { AiPlanTier } from "./ai-usage-policy";
import { aiPlanFor } from "./business";
import { logger } from "./logger";

export type MediaKind = "CALL_SECONDS" | "VOICE_MESSAGES" | "READ_ALOUD_CHARS" | "WEB_SEARCHES";
/** Published listings are counted in the same table and by the same rules (lib/paid-extras.ts). */
export type CountedKind = MediaKind | "LISTINGS";
type Env = NodeJS.ProcessEnv;

export const voiceSavingsEnabled = (env: Env = process.env) => env.DINAR_VOICE_SAVINGS?.trim().toLowerCase() === "true";

const count = z.number().int().min(0).max(1_000_000);
const Quota = z.object({ callMinutes: count, callMinutesPerDay: count, voiceMessages: count, readings: count, webSearches: count }).strict();
export type MediaQuota = z.infer<typeof Quota>;
const DEFAULT_QUOTAS: Record<AiPlanTier, MediaQuota> = {
  GUEST: { callMinutes: 0, callMinutesPerDay: 0, voiceMessages: 0, readings: 0, webSearches: 0 },
  FREE: { callMinutes: 5, callMinutesPerDay: 2, voiceMessages: 30, readings: 0, webSearches: 10 },
  BUSINESS_GO: { callMinutes: 40, callMinutesPerDay: 10, voiceMessages: 120, readings: 20, webSearches: 50 },
  BUSINESS_PRO: { callMinutes: 120, callMinutesPerDay: 20, voiceMessages: 400, readings: 60, webSearches: 150 },
};
const Overrides = z.partialRecord(z.enum(["GUEST", "FREE", "BUSINESS_GO", "BUSINESS_PRO"]), Quota.partial());

export function mediaQuota(tier: AiPlanTier, env: Env = process.env): MediaQuota {
  const raw = env.DINAR_MEDIA_QUOTAS?.trim();
  if (!raw) return DEFAULT_QUOTAS[tier];
  try {
    return { ...DEFAULT_QUOTAS[tier], ...Overrides.parse(JSON.parse(raw))[tier] };
  } catch {
    logger.warn({ event: "media_quotas_invalid" }, "DINAR_MEDIA_QUOTAS is not usable; the default quotas apply");
    return DEFAULT_QUOTAS[tier];
  }
}

/** One reading is one ordinary spoken answer; it is counted by its characters, which is how it is sold. */
export const READING_CHARS = 420;

/** The most of `kind` an account of this plan may use in a month, and in a day when that is less. */
export function mediaLimits(quota: MediaQuota, kind: MediaKind): { month: number; day: number } {
  if (kind === "CALL_SECONDS") return { month: quota.callMinutes * 60, day: quota.callMinutesPerDay * 60 };
  const month = kind === "VOICE_MESSAGES" ? quota.voiceMessages : kind === "WEB_SEARCHES" ? quota.webSearches : quota.readings * READING_CHARS;
  return { month, day: month };
}

const rate = (value: string | undefined, fallback: number) => {
  const parsed = Number(value?.trim() || NaN);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 10_000_000 ? parsed : fallback;
};
/** Estimated millionths of a dollar for one unit. Hearing, speech and LiveKit for a call; its text turns are in the AI ledger, as voice messages are. */
function microsPerUnit(kind: CountedKind, env: Env): number {
  if (kind === "CALL_SECONDS") return rate(env.DINAR_LIVE_COST_MICROS_PER_MINUTE, 25_000) / 60;
  if (kind === "READ_ALOUD_CHARS") return rate(env.DINAR_SPEECH_COST_MICROS_PER_1K_CHARS, 40_000) / 1000;
  if (kind === "WEB_SEARCHES") return rate(env.DINAR_WEB_SEARCH_COST_MICROS, 8_000);
  return 0;
}

const dayOf = (now: Date) => now.toISOString().slice(0, 10);

const lock = (tx: any, userId: string, kind: CountedKind) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`media:${userId}:${kind}`}, 0))`);
const monthRows = (tx: any, userId: string, kind: CountedKind, day: string): Promise<{ day: string; units: number; extraUnits: number }[]> =>
  tx.select({ day: accountMediaUsageDaily.day, units: accountMediaUsageDaily.units, extraUnits: accountMediaUsageDaily.extraUnits }).from(accountMediaUsageDaily)
    .where(and(eq(accountMediaUsageDaily.userId, userId), eq(accountMediaUsageDaily.kind, kind), gte(accountMediaUsageDaily.day, `${day.slice(0, 7)}-01`)));
/** What the plan itself still covers: units paid for with an extra never use it up. */
function leftOfPlan(rows: { day: string; units: number; extraUnits: number }[], day: string, limits: { month: number; day: number }) {
  const today = rows.find((row) => row.day === day);
  return Math.max(0, Math.min(limits.month - rows.reduce((sum, row) => sum + row.units - row.extraUnits, 0), limits.day - (today ? today.units - today.extraUnits : 0)));
}
const openGrants = (userId: string, kind: CountedKind, now: Date) => and(eq(accountExtraGrants.userId, userId), eq(accountExtraGrants.kind, kind), gt(accountExtraGrants.validUntil, now), lt(accountExtraGrants.used, accountExtraGrants.units));

/**
 * Takes up to `want` units, at least `min`, in one step; the units granted, 0 when `min` does not fit.
 * The plan is used first, then what the account bought, the soonest to expire first.
 */
export async function takeMedia(input: { userId: string; kind: CountedKind; want: number; min?: number; limits: { month: number; day: number }; now?: Date; executor?: any }, env: Env = process.env): Promise<number> {
  const { userId, kind, want, limits } = input;
  const now = input.now ?? new Date();
  const day = dayOf(now);
  return (input.executor ?? db).transaction(async (tx: any) => {
    // Two calls or tabs of one account wait for each other, so together they cannot pass the limit.
    await lock(tx, userId, kind);
    const planned = Math.min(want, leftOfPlan(await monthRows(tx, userId, kind, day), day, limits));
    const grants: (typeof accountExtraGrants.$inferSelect)[] = planned < want ? await tx.select().from(accountExtraGrants).where(openGrants(userId, kind, now)).orderBy(asc(accountExtraGrants.validUntil)).for("update") : [];
    const extra = Math.min(want - planned, grants.reduce((sum, grant) => sum + grant.units - grant.used, 0));
    const granted = planned + extra;
    if (granted <= 0 || granted < (input.min ?? want)) return 0;
    let rest = extra;
    for (const grant of grants) {
      const part = Math.min(rest, grant.units - grant.used);
      if (!part) break;
      rest -= part;
      await tx.update(accountExtraGrants).set({ used: grant.used + part }).where(and(eq(accountExtraGrants.purchaseId, grant.purchaseId), eq(accountExtraGrants.kind, kind)));
    }
    const cost = Math.round(granted * microsPerUnit(kind, env));
    await tx.insert(accountMediaUsageDaily).values({ userId, day, kind, units: granted, extraUnits: extra, estimatedCostMicros: cost }).onConflictDoUpdate({
      target: [accountMediaUsageDaily.userId, accountMediaUsageDaily.day, accountMediaUsageDaily.kind],
      set: { units: sql`${accountMediaUsageDaily.units} + ${granted}`, extraUnits: sql`${accountMediaUsageDaily.extraUnits} + ${extra}`, estimatedCostMicros: sql`${accountMediaUsageDaily.estimatedCostMicros} + ${cost}`, updatedAt: new Date() },
    });
    return granted;
  });
}

/** Gives back units that were taken on `day` and not used: what was bought first, then the plan's own. */
export async function returnMedia(userId: string, kind: CountedKind, units: number, day = dayOf(new Date()), env: Env = process.env, executor: any = db): Promise<void> {
  if (units <= 0) return;
  await executor.transaction(async (tx: any) => {
    await lock(tx, userId, kind);
    const here = and(eq(accountMediaUsageDaily.userId, userId), eq(accountMediaUsageDaily.day, day), eq(accountMediaUsageDaily.kind, kind));
    const [row] = await tx.select().from(accountMediaUsageDaily).where(here);
    if (!row) return;
    const back = Math.min(units, row.units);
    let extra = Math.min(back, row.extraUnits);
    await tx.update(accountMediaUsageDaily).set({
      units: row.units - back,
      extraUnits: row.extraUnits - extra,
      estimatedCostMicros: sql`greatest(0, ${accountMediaUsageDaily.estimatedCostMicros} - ${Math.round(units * microsPerUnit(kind, env))})`,
      updatedAt: new Date(),
    }).where(here);
    if (!extra) return;
    const grants: (typeof accountExtraGrants.$inferSelect)[] = await tx.select().from(accountExtraGrants)
      .where(and(eq(accountExtraGrants.userId, userId), eq(accountExtraGrants.kind, kind), gt(accountExtraGrants.used, 0))).orderBy(desc(accountExtraGrants.validUntil)).for("update");
    for (const grant of grants) {
      const part = Math.min(extra, grant.used);
      if (!part) break;
      extra -= part;
      await tx.update(accountExtraGrants).set({ used: grant.used - part }).where(and(eq(accountExtraGrants.purchaseId, grant.purchaseId), eq(accountExtraGrants.kind, kind)));
    }
  });
}

/** The limits of the account's own plan, read from its live subscription. */
export async function accountMediaLimits(userId: string, market: { id: string }, kind: MediaKind, env: Env = process.env) {
  return mediaLimits(mediaQuota((await aiPlanFor(userId, market)).tier, env), kind);
}

/**
 * Buys one thing for an account: counted first, returned when `buy` reports it was not used or
 * throws. `undefined` means the account's allowance does not cover it. With the switch off it only buys.
 */
export async function withinMediaQuota<T>(input: { userId: string; market: { id: string }; kind: MediaKind; units: number }, buy: () => Promise<{ used: boolean; value: T }>): Promise<{ value: T } | undefined> {
  if (!voiceSavingsEnabled()) return { value: (await buy()).value };
  const limits = await accountMediaLimits(input.userId, input.market, input.kind);
  const day = dayOf(new Date());
  if (!(await takeMedia({ userId: input.userId, kind: input.kind, want: input.units, limits }))) return undefined;
  const giveBack = () => returnMedia(input.userId, input.kind, input.units, day).catch(() => undefined);
  try {
    const result = await buy();
    if (!result.used) await giveBack();
    return { value: result.value };
  } catch (error) {
    await giveBack();
    throw error;
  }
}

/** What is left of this month's (and today's) allowance, with what was bought; reads only. */
export async function mediaLeft(userId: string, kind: CountedKind, limits: { month: number; day: number }, now = new Date()): Promise<number> {
  const day = dayOf(now);
  const [extra] = await db.select({ left: sql<number>`coalesce(sum(${accountExtraGrants.units} - ${accountExtraGrants.used}), 0)::int` }).from(accountExtraGrants).where(openGrants(userId, kind, now));
  return leftOfPlan(await monthRows(db, userId, kind, day), day, limits) + (extra?.left ?? 0);
}

/** Operators: this month's use and estimated cost, the costliest accounts first. Ids and numbers only. */
export async function mediaUsageReport(now = new Date(), limit = 50) {
  const from = `${dayOf(now).slice(0, 7)}-01`;
  const cost = sql<number>`sum(${accountMediaUsageDaily.estimatedCostMicros})::float8`;
  const of = (kind: MediaKind) => sql<number>`coalesce(sum(${accountMediaUsageDaily.units}) filter (where ${accountMediaUsageDaily.kind} = ${kind}), 0)::float8`;
  const accounts = await db.select({
    userId: accountMediaUsageDaily.userId, callSeconds: of("CALL_SECONDS"), voiceMessages: of("VOICE_MESSAGES"), readAloudChars: of("READ_ALOUD_CHARS"), webSearches: of("WEB_SEARCHES"), estimatedCostMicros: cost,
  }).from(accountMediaUsageDaily).where(and(gte(accountMediaUsageDaily.day, from), ne(accountMediaUsageDaily.kind, "LISTINGS"))).groupBy(accountMediaUsageDaily.userId).orderBy(desc(cost)).limit(limit);
  const [total] = await db.select({ estimatedCostMicros: sql<number>`coalesce(${cost}, 0)::float8` }).from(accountMediaUsageDaily).where(gte(accountMediaUsageDaily.day, from));
  return { from, estimatedCostMicros: total?.estimatedCostMicros ?? 0, accounts };
}
