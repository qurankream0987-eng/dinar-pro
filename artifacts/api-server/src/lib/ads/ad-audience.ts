/**
 * Who may be shown an ad, decided once for every serving path (welcome, display placements,
 * search and recommendation slots):
 *   - a paid subscriber in the market sees no ads at all;
 *   - the viewer's own switch for a placement is honoured;
 *   - a campaign already shown to this viewer `cap` times in the last 24 hours is not shown again.
 * Every check reads only; nothing here records or charges anything.
 */
import { and, count, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { db, listingPromotions, promotionAttributions } from "@workspace/db";
import { actorKey } from "../commercial-policy";
import { hasAdFreePlan } from "../business";
import { placementAllowedForViewer } from "../ad-preferences-store";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_FREQUENCY_CAP = 6;

/** Impressions of one campaign per viewer per 24 hours; ADS_FREQUENCY_CAP overrides (1..100). */
export function frequencyCapFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.ADS_FREQUENCY_CAP);
  return Number.isInteger(raw) && raw >= 1 && raw <= 100 ? raw : DEFAULT_FREQUENCY_CAP;
}

export type AdAudienceVerdict = { allowed: true } | { allowed: false; reason: "SUBSCRIBER" | "HIDDEN" };

/** The viewer-level gate: subscribers first (they asked to pay for no ads), then the viewer's own switch. */
export async function adAudienceFor(viewerId: string | undefined, marketId: string, placement: string): Promise<AdAudienceVerdict> {
  if (await hasAdFreePlan(viewerId, marketId)) return { allowed: false, reason: "SUBSCRIBER" };
  if (!(await placementAllowedForViewer(viewerId, placement))) return { allowed: false, reason: "HIDDEN" };
  return { allowed: true };
}

/** The campaigns this viewer has already seen `cap` times in the last 24 hours. */
export async function frequencyCappedPromotions(viewerId: string | undefined, promotionIds: string[], now: Date = new Date(), cap: number = frequencyCapFromEnv()): Promise<Set<string>> {
  const ids = [...new Set(promotionIds)];
  if (!viewerId || !ids.length) return new Set();
  const rows = await db
    .select({ promotionId: promotionAttributions.promotionId, n: count() })
    .from(promotionAttributions)
    .where(and(
      eq(promotionAttributions.viewerKey, actorKey(viewerId)),
      eq(promotionAttributions.eventType, "IMPRESSION"),
      inArray(promotionAttributions.promotionId, ids),
      gt(promotionAttributions.createdAt, new Date(now.getTime() - DAY_MS)),
    ))
    .groupBy(promotionAttributions.promotionId);
  return new Set(rows.filter((row) => Number(row.n) >= cap).map((row) => row.promotionId));
}

/**
 * The same cap as a condition on the campaign query itself, so capped campaigns never take the
 * places of uncapped ones before a limit is applied. Each candidate campaign counts its own
 * impressions for this viewer through the (promotion_id, event_type) index. No viewer: no cap.
 */
export function notFrequencyCapped(viewerId: string | undefined, now: Date = new Date(), cap: number = frequencyCapFromEnv()): SQL | undefined {
  if (!viewerId) return undefined;
  const since = new Date(now.getTime() - DAY_MS);
  return sql`(SELECT count(*) FROM ${promotionAttributions}
    WHERE ${promotionAttributions.promotionId} = ${listingPromotions.id}
      AND ${promotionAttributions.eventType} = 'IMPRESSION'
      AND ${promotionAttributions.viewerKey} = ${actorKey(viewerId)}
      AND ${promotionAttributions.createdAt} > ${since}) < ${cap}`;
}
