/**
 * Voice savings (DINAR_VOICE_SAVINGS=true; off by default): what each account may use of the paid
 * extras in a day and in a month, by plan, and an estimate of what it cost.
 *
 * The numbers below are proposals the owner has not approved. DINAR_MEDIA_QUOTAS replaces any of
 * them without a release, e.g. {"FREE":{"callMinutes":3},"BUSINESS_GO":{"webSearches":80}}.
 * Days and months are UTC. Everything is counted before it is bought, and what was not used is returned.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { accountMediaUsageDaily, db } from "@workspace/db";
import type { AiPlanTier } from "./ai-usage-policy";
import { aiPlanFor } from "./business";
import { logger } from "./logger";

export type MediaKind = "CALL_SECONDS" | "VOICE_MESSAGES" | "READ_ALOUD_CHARS" | "WEB_SEARCHES";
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
function microsPerUnit(kind: MediaKind, env: Env): number {
  if (kind === "CALL_SECONDS") return rate(env.DINAR_LIVE_COST_MICROS_PER_MINUTE, 25_000) / 60;
  if (kind === "READ_ALOUD_CHARS") return rate(env.DINAR_SPEECH_COST_MICROS_PER_1K_CHARS, 40_000) / 1000;
  if (kind === "WEB_SEARCHES") return rate(env.DINAR_WEB_SEARCH_COST_MICROS, 8_000);
  return 0;
}

const dayOf = (now: Date) => now.toISOString().slice(0, 10);

/** Takes up to `want` units, at least `min`, in one step; the units granted, 0 when `min` does not fit. */
export async function takeMedia(input: { userId: string; kind: MediaKind; want: number; min?: number; limits: { month: number; day: number }; now?: Date }, env: Env = process.env): Promise<number> {
  const { userId, kind, want, limits } = input;
  const day = dayOf(input.now ?? new Date());
  return db.transaction(async (tx) => {
    // Two calls or tabs of one account wait for each other, so together they cannot pass the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`media:${userId}:${kind}`}, 0))`);
    const rows = await tx.select({ day: accountMediaUsageDaily.day, units: accountMediaUsageDaily.units }).from(accountMediaUsageDaily)
      .where(and(eq(accountMediaUsageDaily.userId, userId), eq(accountMediaUsageDaily.kind, kind), gte(accountMediaUsageDaily.day, `${day.slice(0, 7)}-01`)));
    const month = rows.reduce((sum, row) => sum + row.units, 0);
    const today = rows.find((row) => row.day === day)?.units ?? 0;
    const granted = Math.min(want, limits.month - month, limits.day - today);
    if (granted <= 0 || granted < (input.min ?? want)) return 0;
    const cost = Math.round(granted * microsPerUnit(kind, env));
    await tx.insert(accountMediaUsageDaily).values({ userId, day, kind, units: granted, estimatedCostMicros: cost }).onConflictDoUpdate({
      target: [accountMediaUsageDaily.userId, accountMediaUsageDaily.day, accountMediaUsageDaily.kind],
      set: { units: sql`${accountMediaUsageDaily.units} + ${granted}`, estimatedCostMicros: sql`${accountMediaUsageDaily.estimatedCostMicros} + ${cost}`, updatedAt: new Date() },
    });
    return granted;
  });
}

/** Gives back units that were taken on `day` and not used. */
export async function returnMedia(userId: string, kind: MediaKind, units: number, day = dayOf(new Date()), env: Env = process.env): Promise<void> {
  if (units <= 0) return;
  await db.update(accountMediaUsageDaily).set({
    units: sql`greatest(0, ${accountMediaUsageDaily.units} - ${units})`,
    estimatedCostMicros: sql`greatest(0, ${accountMediaUsageDaily.estimatedCostMicros} - ${Math.round(units * microsPerUnit(kind, env))})`,
    updatedAt: new Date(),
  }).where(and(eq(accountMediaUsageDaily.userId, userId), eq(accountMediaUsageDaily.day, day), eq(accountMediaUsageDaily.kind, kind)));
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

/** Whether any of this month's (and today's) allowance is left; reads only. */
export async function mediaLeft(userId: string, kind: MediaKind, limits: { month: number; day: number }, now = new Date()): Promise<number> {
  const day = dayOf(now);
  const rows = await db.select({ day: accountMediaUsageDaily.day, units: accountMediaUsageDaily.units }).from(accountMediaUsageDaily)
    .where(and(eq(accountMediaUsageDaily.userId, userId), eq(accountMediaUsageDaily.kind, kind), gte(accountMediaUsageDaily.day, `${day.slice(0, 7)}-01`)));
  return Math.max(0, Math.min(limits.month - rows.reduce((sum, row) => sum + row.units, 0), limits.day - (rows.find((row) => row.day === day)?.units ?? 0)));
}

/** Operators: this month's use and estimated cost, the costliest accounts first. Ids and numbers only. */
export async function mediaUsageReport(now = new Date(), limit = 50) {
  const from = `${dayOf(now).slice(0, 7)}-01`;
  const cost = sql<number>`sum(${accountMediaUsageDaily.estimatedCostMicros})::float8`;
  const of = (kind: MediaKind) => sql<number>`coalesce(sum(${accountMediaUsageDaily.units}) filter (where ${accountMediaUsageDaily.kind} = ${kind}), 0)::float8`;
  const accounts = await db.select({
    userId: accountMediaUsageDaily.userId, callSeconds: of("CALL_SECONDS"), voiceMessages: of("VOICE_MESSAGES"), readAloudChars: of("READ_ALOUD_CHARS"), webSearches: of("WEB_SEARCHES"), estimatedCostMicros: cost,
  }).from(accountMediaUsageDaily).where(gte(accountMediaUsageDaily.day, from)).groupBy(accountMediaUsageDaily.userId).orderBy(desc(cost)).limit(limit);
  const [total] = await db.select({ estimatedCostMicros: sql<number>`coalesce(${cost}, 0)::float8` }).from(accountMediaUsageDaily).where(gte(accountMediaUsageDaily.day, from));
  return { from, estimatedCostMicros: total?.estimatedCostMicros ?? 0, accounts };
}
