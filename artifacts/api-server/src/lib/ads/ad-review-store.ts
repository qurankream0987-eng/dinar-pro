/**
 * Jassim Ads — the review record, stored per promoted listing.
 *
 * The state machine is `moderation.ts` (pure). This module only reads and writes its record, so the
 * same rules decide the outcome in a test and in the database. A missing row means "no review was
 * required when this campaign was prepared": the serving rule leaves it alone.
 */
import { and, inArray, eq } from "drizzle-orm";
import { adCreativeReviews, db } from "@workspace/db";
import {
  applyAdReviewEvent,
  emptyAdReview,
  type AdReviewEvent,
  type AdReviewRecord,
  type AdReviewState,
} from "./moderation.ts";
import { reviewGatesServing } from "./review-gate.ts";

const toRecord = (row: typeof adCreativeReviews.$inferSelect): AdReviewRecord => ({
  campaignId: row.listingId,
  state: row.state as AdReviewState,
  seq: row.seq,
  submittedBy: row.submittedBy,
  creative: (row.creative ?? null) as AdReviewRecord["creative"],
  decisions: (row.decisions ?? []) as AdReviewRecord["decisions"],
});

/** Saves the record the gate produced. One row per listing: a new submission replaces the old. */
export async function recordCreativeSubmission(input: {
  listingId: string;
  advertiserId: string;
  review: AdReviewRecord;
}): Promise<void> {
  await db
    .insert(adCreativeReviews)
    .values({
      listingId: input.listingId,
      state: input.review.state,
      seq: input.review.seq,
      submittedBy: input.advertiserId,
      creative: input.review.creative,
      decisions: input.review.decisions,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: adCreativeReviews.listingId,
      set: {
        state: input.review.state,
        seq: input.review.seq,
        submittedBy: input.advertiserId,
        creative: input.review.creative,
        decisions: input.review.decisions,
        updatedAt: new Date(),
      },
    });
}

export async function loadCreativeReview(listingId: string): Promise<AdReviewRecord | null> {
  const [row] = await db.select().from(adCreativeReviews).where(eq(adCreativeReviews.listingId, listingId));
  return row ? toRecord(row) : null;
}

export async function listCreativeReviews(input: { state?: AdReviewState } = {}) {
  const rows = input.state
    ? await db.select().from(adCreativeReviews).where(eq(adCreativeReviews.state, input.state))
    : await db.select().from(adCreativeReviews);
  return rows.map((row) => ({
    listingId: row.listingId,
    state: row.state,
    seq: row.seq,
    submittedBy: row.submittedBy,
    creative: row.creative,
    decisions: row.decisions,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/**
 * Applies one reviewer decision to the stored record and saves it. A refused decision returns the
 * reason and writes nothing, so a rejected approval cannot leave a campaign looking approved.
 */
export async function decideCreativeReview(input: {
  listingId: string;
  event: AdReviewEvent;
}): Promise<{ ok: true; state: AdReviewState } | { ok: false; code: string; message: string }> {
  const current = (await loadCreativeReview(input.listingId)) ?? emptyAdReview(input.listingId);
  const outcome = applyAdReviewEvent(current, input.event);
  if (outcome.status === "REJECTED") return { ok: false, code: outcome.code, message: outcome.message };
  const [updated] = await db
    .update(adCreativeReviews)
    .set({
      state: outcome.review.state,
      seq: outcome.review.seq,
      decisions: outcome.review.decisions,
      updatedAt: new Date(),
    })
    .where(and(eq(adCreativeReviews.listingId, input.listingId), eq(adCreativeReviews.seq, current.seq)))
    .returning({ listingId: adCreativeReviews.listingId });
  if (!updated)
    return { ok: false, code: "REVIEW_CONFLICT", message: "تغيّرت حالة المراجعة بالتزامن؛ أعد تحميل الطلب." };
  return { ok: true, state: outcome.review.state };
}

/**
 * Which of these listings a stored review stops from being served. One query for the whole list;
 * a listing with no row is never in the result.
 */
export async function listingsStoppedByReview(listingIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(listingIds)].filter(Boolean);
  if (!ids.length) return new Set();
  const rows = await db
    .select({ listingId: adCreativeReviews.listingId, state: adCreativeReviews.state })
    .from(adCreativeReviews)
    .where(inArray(adCreativeReviews.listingId, ids));
  const blocked = new Set<string>();
  for (const row of rows) if (reviewGatesServing(row).block) blocked.add(row.listingId);
  return blocked;
}
