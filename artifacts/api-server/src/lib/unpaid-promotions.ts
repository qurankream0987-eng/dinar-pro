/**
 * Promotions whose payment page was opened and never paid: found again, paid on the same page, or
 * cancelled. Nothing was charged for them, and only the provider's signed event starts one.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, listingPromotions, promotionCampaigns } from "@workspace/db";
import type { marketFor } from "./markets";
import { notBirdCampaign } from "./ads/bird-exclusion";
import { cancelUnpaidCampaign, campaignResults, unpaidCampaignCheckout } from "./promotion-campaigns";
import { startPromotionCheckout } from "./promotion-payments";
import { changePromotion, promotionViews } from "./promotions";

type Market = Awaited<ReturnType<typeof marketFor>>;
type PromotionRow = typeof listingPromotions.$inferSelect;
export type UnpaidPromotion = { kind: "PROMOTION" | "CAMPAIGN"; id: string; title: string; what: string; amountLabel: string; createdAt: Date };

/** The seller's promotions bought one by one (not part of a multi-placement campaign), newest first. */
export async function singlePromotions(actorId: string, market: Market) {
  const rows: PromotionRow[] = await db
    .select()
    .from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.marketId, market.id), isNull(listingPromotions.campaignId)))
    .orderBy(desc(listingPromotions.createdAt))
    .limit(24);
  return promotionViews(rows, market);
}

/** Newest first; only this seller's, only in this market. */
export async function unpaidPromotions(actorId: string, market: Market): Promise<UnpaidPromotion[]> {
  const singles: PromotionRow[] = await db
    .select()
    .from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.marketId, market.id), isNull(listingPromotions.campaignId), eq(listingPromotions.status, "PENDING_PAYMENT"), eq(listingPromotions.paymentSource, "PROVIDER_DIRECT")))
    .limit(10);
  const campaigns = await db
    .select({ id: promotionCampaigns.id, createdAt: promotionCampaigns.createdAt })
    .from(promotionCampaigns)
    .where(and(eq(promotionCampaigns.sellerId, actorId), eq(promotionCampaigns.marketId, market.id), eq(promotionCampaigns.status, "PENDING_PAYMENT"), notBirdCampaign()))
    .limit(10);
  const views = await promotionViews(singles, market);
  const results = campaigns.length ? (await campaignResults(actorId, market)).filter((item) => campaigns.some((row) => row.id === item.campaignId)) : [];
  return [
    ...views.map((view) => ({ kind: "PROMOTION" as const, id: view.id, title: view.listingTitle, what: `${view.productTypeLabel} ${view.durationDays} ${view.durationDays <= 10 && view.durationDays > 2 ? "أيام" : "يومًا"}`, amountLabel: view.priceLabel, createdAt: new Date(view.createdAt) })),
    ...results.map((item) => ({ kind: "CAMPAIGN" as const, id: item.campaignId, title: item.subjectTitle, what: item.placements.map((placement) => placement.where).join(" + "), amountLabel: item.totalLabel, createdAt: campaigns.find((row) => row.id === item.campaignId)!.createdAt })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** The same payment page again, at the price the seller already reviewed. */
export async function resumeUnpaid(actorId: string, market: Market, item: UnpaidPromotion) {
  if (item.kind === "CAMPAIGN") return unpaidCampaignCheckout(actorId, market, item.id);
  const [row] = await db.select().from(listingPromotions).where(and(eq(listingPromotions.id, item.id), eq(listingPromotions.sellerId, actorId)));
  if (!row?.idempotencyKey || !row.productId) throw Object.assign(new Error("الحملة غير موجودة"), { status: 404 });
  const started = await startPromotionCheckout({ actorId, market, productId: row.productId, listingId: row.listingId, idempotencyKey: row.idempotencyKey });
  return { url: started.checkoutUrl, amountLabel: started.amountLabel, note: started.note, providerName: started.providerName };
}

export async function cancelUnpaid(actorId: string, market: Market, item: UnpaidPromotion): Promise<void> {
  if (item.kind === "CAMPAIGN") return cancelUnpaidCampaign(actorId, item.id);
  await changePromotion({ actorId, market, promotionId: item.id, action: "CANCEL" });
}

/** The unpaid purchase that holds this listing's place, so asking for it again continues it. */
export async function unpaidOnListing(actorId: string, market: Market, listingId: string, placement: string): Promise<UnpaidPromotion | undefined> {
  const [row] = await db
    .select({ id: listingPromotions.id, campaignId: listingPromotions.campaignId })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.listingId, listingId), eq(listingPromotions.sellerId, actorId), eq(listingPromotions.placementSnapshot, placement), inArray(listingPromotions.status, ["PENDING_PAYMENT"])))
    .limit(1);
  return row && (await unpaidPromotions(actorId, market)).find((item) => item.id === (row.campaignId ?? row.id));
}
