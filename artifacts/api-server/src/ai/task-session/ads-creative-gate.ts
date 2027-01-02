/**
 * The creative gate on the conversational campaign path (H3).
 *
 * Before a campaign is prepared, the listing it promotes is turned into an ad creative and run
 * through `validateAdCreative` (via the moderation SUBMIT event). A creative that fails is refused
 * with the advertiser-readable issues and nothing is prepared. A creative that passes enters the
 * review queue as SUBMITTED: it may not serve until a reviewer (never the advertiser) approves it.
 */
import { and, eq } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import { SLOT_CATALOG_PLACEMENT, type AdSlot } from "../../lib/ads/conversational-campaign.ts";
import { applyAdReviewEvent, emptyAdReview, mayServe, type AdReviewRecord } from "../../lib/ads/moderation.ts";
import type { CreativeIssue } from "../../lib/ads/creative-validation.ts";
import { jassimaiPublicUrl } from "../../lib/resend-email.ts";
import { autoReviewOn, wordsAreClean } from "../../lib/auto-review.ts";
import { listingImage } from "../../lib/welcome-ads.ts";

/** The public origin ads link to: the configured one, else the product's canonical domain. */
export function adsPublicOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return (jassimaiPublicUrl(env) ?? "https://jassimai.com").replace(/\/+$/, "");
}

const absolute = (origin: string, path: string | null): string | undefined => {
  if (!path) return undefined;
  if (/^https?:\/\//i.test(path)) return path;
  return `${origin}${path.startsWith("/") ? "" : "/"}${path}`;
};

export type CreativeGateResult =
  | { ok: true; review: AdReviewRecord; servable: boolean }
  | { ok: false; issues: CreativeIssue[]; message: string };

/** Pure: builds the creative from listing facts and submits it to review. */
export function gateListingCreative(input: {
  campaignId: string;
  advertiserId: string;
  slot: AdSlot | null;
  listing: { id: string; data: Record<string, unknown> };
  origin: string;
}): CreativeGateResult {
  const placement = (input.slot && SLOT_CATALOG_PLACEMENT[input.slot]) || "SEARCH_AND_CHAT";
  const data = input.listing.data as { title?: unknown; imageUrl?: unknown; imageUrls?: unknown };
  const outcome = applyAdReviewEvent(emptyAdReview(input.campaignId), {
    type: "SUBMIT",
    actorId: input.advertiserId,
    actorRole: "ADVERTISER",
    creative: {
      title: typeof data.title === "string" ? data.title : "",
      destinationUrl: `${input.origin}/listings/${encodeURIComponent(input.listing.id)}`,
      imageUrl: absolute(input.origin, listingImage(data)),
      placement,
    },
  });
  if (outcome.status === "REJECTED") {
    const issues = outcome.issues ?? [];
    const detail = issues.map((issue) => issue.message).join(" ");
    return { ok: false, issues, message: `${outcome.message}${detail ? ` ${detail}` : ""}` };
  }
  return { ok: true, review: outcome.review, servable: mayServe(outcome.review) };
}

/** Loads the advertiser's own listing and gates it. Null when the listing is not theirs. */
export async function gateCampaignCreative(input: {
  campaignId: string;
  advertiserId: string;
  marketId: string;
  listingId: string;
  slot: AdSlot | null;
}): Promise<CreativeGateResult | null> {
  const [listing] = await db
    .select({ id: offers.id, data: offers.data })
    .from(offers)
    .where(and(eq(offers.id, input.listingId), eq(offers.sellerId, input.advertiserId), eq(offers.marketId, input.marketId)));
  if (!listing) return null;
  return gateListingCreative({
    campaignId: input.campaignId,
    advertiserId: input.advertiserId,
    slot: input.slot,
    listing: { id: listing.id, data: (listing.data ?? {}) as Record<string, unknown> },
    origin: adsPublicOrigin(),
  });
}

/** DINAR_AUTO_REVIEW: a creative whose listing passes the word filter is approved at once; otherwise it waits. */
export async function approveCleanCreative(marketId: string, listingId: string, review: AdReviewRecord): Promise<AdReviewRecord> {
  if (!autoReviewOn()) return review;
  const [listing] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
  const data = (listing?.data ?? {}) as { title?: unknown; description?: unknown };
  const words = [data.title, data.description, review.creative?.title, review.creative?.body].filter((part) => typeof part === "string").join(" ");
  if (!words || !(await wordsAreClean(marketId, words))) return review;
  let current = review;
  for (const type of ["START_REVIEW", "APPROVE"] as const) {
    const outcome = applyAdReviewEvent(current, { type, actorId: "jassim-auto-review", actorRole: "REVIEWER" });
    if (outcome.status === "REJECTED") return review;
    current = outcome.review;
  }
  return current;
}
