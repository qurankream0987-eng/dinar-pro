/**
 * Jassim Ads — record one click with its facts, then decide whether it qualifies.
 *
 * The decision is `invalid-traffic.ts` (pure). This module supplies the facts the rule needs and
 * writes the outcome, so a click is never billed or reported as qualified before the check runs.
 * The address and the agent are stored as salted hashes only: enough to count a flood, not enough to
 * identify a person.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { adClickEvents, db } from "@workspace/db";
import { evaluateAdClick, type AdClickFacts } from "./invalid-traffic.ts";
import { ivtPolicyFromEnv, IVT_POLICY_VERSION } from "./ivt-policy.ts";
import { summarizeClicks, type ClickSummary } from "./click-summary.ts";

/** A salted, one-way fingerprint. The same value gives the same fingerprint inside one deployment. */
export function clickSignalHash(value: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const salt = env.ADS_IVT_SALT?.trim() || env.SESSION_SECRET?.trim() || (env.NODE_ENV === "production" ? "" : "jassim-ads-local");
  if (!salt) return null;
  return createHmac("sha256", salt).update(trimmed).digest("hex");
}

const ANONYMOUS = "anonymous";
/** The viewer key used for counting: an opaque key, never a user id in clear text. */
export function clickViewerKey(viewerId: string | undefined): string {
  if (!viewerId) return ANONYMOUS;
  return createHash("sha256").update(`viewer:${viewerId}`).digest("hex").slice(0, 32);
}

const toFacts = (row: typeof adClickEvents.$inferSelect): AdClickFacts => ({
  clickId: row.id,
  campaignId: row.promotionId,
  visitorId: row.viewerKey === ANONYMOUS ? null : row.viewerKey,
  ipHash: row.ipHash,
  userAgentHash: row.userAgentHash,
  at: row.clickedAt,
  impressionAt: row.impressionAt,
});

/**
 * Records one click and returns the verdict. The verdict is computed against this promotion's own
 * recent clicks only, so a click on another ad is never evidence.
 */
export async function recordAdClick(input: {
  campaignId: string;
  promotionId: string;
  /** Exactly one subject: the listing ad, or the store card (2026-12-18). */
  listingId?: string | null;
  businessId?: string | null;
  marketId: string;
  viewerId?: string;
  ip?: string | null;
  userAgent?: string | null;
  impressionAt?: Date | null;
  now?: Date;
}): Promise<{ qualified: boolean; flags: string[] }> {
  const policy = ivtPolicyFromEnv();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ad-click:${input.promotionId}`}))`);
    // Read under the lock: a click that waited is later than the one it waited for, so it counts it.
    const now = input.now ?? new Date();
    const since = new Date(now.getTime() - policy.windowSeconds * 1000);
    const facts: AdClickFacts = {
      clickId: randomUUID(),
      campaignId: input.promotionId,
      // Visitors share no identity: they are not one person clicking many times. Their address and
      // agent still are judged.
      visitorId: input.viewerId ? clickViewerKey(input.viewerId) : null,
      ipHash: clickSignalHash(input.ip),
      userAgentHash: clickSignalHash(input.userAgent),
      at: now,
      impressionAt: input.impressionAt ?? null,
    };
    const history = await tx
      .select()
      .from(adClickEvents)
      .where(and(eq(adClickEvents.promotionId, input.promotionId), gte(adClickEvents.clickedAt, since)))
      .orderBy(desc(adClickEvents.clickedAt))
      .limit(500);
    const verdict = evaluateAdClick(facts, history.map(toFacts), policy);
    await tx.insert(adClickEvents).values({
      id: facts.clickId,
      campaignId: input.campaignId,
      promotionId: input.promotionId,
      listingId: input.listingId ?? null,
      businessId: input.businessId ?? null,
      marketId: input.marketId,
      viewerKey: facts.visitorId ?? ANONYMOUS,
      ipHash: facts.ipHash ?? null,
      userAgentHash: facts.userAgentHash ?? null,
      impressionAt: facts.impressionAt ?? null,
      clickedAt: now,
      qualified: !verdict.invalid,
      flags: verdict.flags,
      policyVersion: IVT_POLICY_VERSION,
    });
    return { qualified: !verdict.invalid, flags: verdict.flags };
  });
}

/**
 * Whether this same browser clicked this ad as a visitor within the last day. The page says which ad it was
 * after the visitor signs in; the recorded click is the evidence, so the page cannot invent one.
 */
export async function visitorClicked(promotionId: string, click: { ip?: string | null; userAgent?: string | null } | undefined, now = new Date()): Promise<boolean> {
  const [ipHash, userAgentHash] = [clickSignalHash(click?.ip), clickSignalHash(click?.userAgent)];
  if (!ipHash || !userAgentHash) return false;
  const [row] = await db
    .select({ id: adClickEvents.id })
    .from(adClickEvents)
    .where(and(eq(adClickEvents.promotionId, promotionId), eq(adClickEvents.viewerKey, ANONYMOUS), eq(adClickEvents.qualified, true), eq(adClickEvents.ipHash, ipHash), eq(adClickEvents.userAgentHash, userAgentHash), gte(adClickEvents.clickedAt, new Date(now.getTime() - 24 * 60 * 60 * 1000))))
    .limit(1);
  return Boolean(row);
}

/** The seller's own click totals for one campaign, from recorded rows only. */
export async function clickTotalsForCampaign(campaignId: string): Promise<ClickSummary> {
  const rows = await db
    .select({ campaignId: adClickEvents.campaignId, clickedAt: adClickEvents.clickedAt, qualified: adClickEvents.qualified, flags: adClickEvents.flags })
    .from(adClickEvents)
    .where(eq(adClickEvents.campaignId, campaignId))
    .orderBy(desc(adClickEvents.clickedAt))
    .limit(5000);
  return summarizeClicks(rows, campaignId);
}
