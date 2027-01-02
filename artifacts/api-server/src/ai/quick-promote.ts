/**
 * «روّج منتجي» with one ready proposal (owner request 2026-12-28, DINAR_QUICK_PROMOTE, off by default):
 * Jassim picks the product, the package and the period; the seller presses «روّج» or «غيّر».
 * «روّج» only opens the payment form. Prices, eligibility and payment stay with the commerce turn.
 */
import { and, desc, eq } from "drizzle-orm";
import { aiResultSets, db } from "@workspace/db";
import type { marketFor } from "../lib/markets";
import { promotableListings } from "../lib/promotions";
import { adsCampaignConversationTurn, type AdsTurnOutcome } from "./task-session/ads-campaign-service";
import { normalizeSearch } from "./search-context";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Input = { conversationId: string; message: string; market: Market; actorId: string };

export const quickPromoteEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_QUICK_PROMOTE === "true";

/**
 * The seller named no product: the newest one that can be promoted and has no promotion yet.
 * Null leaves the ordinary list of their products.
 */
async function chosenListing(campaign: AdsTurnOutcome, input: Input) {
  if (!campaign.unnamedSubject) return null;
  const ids = new Set(campaign.turn.result.resourceIds);
  return (await promotableListings(input.actorId, input.market)).find((item) => ids.has(item.id) && !item.hasLivePromotion) ?? null;
}

/**
 * The ready offer in place of a list or of a spot nobody asked for: its price and its payment.
 * A placement the seller named, a store, or a price question keeps its own answer.
 */
export async function readyOffer(campaign: AdsTurnOutcome, input: Input) {
  const { readyPromotionTurn } = await import("./commerce-turn");
  const { card } = campaign;
  if (!card) {
    const chosen = quickPromoteEnabled() ? await chosenListing(campaign, input) : null;
    return chosen ? readyPromotionTurn({ actorId: input.actorId, market: input.market, listingId: chosen.id, chosen: true }) : null;
  }
  if (!card.subject.id || card.campaignType === "STORE" || (card.slot.key && !campaign.slotSuggested)) return null;
  return readyPromotionTurn({ actorId: input.actorId, market: input.market, listingId: card.subject.id });
}

/** «روّج», «غيّر» and «منتج آخر» on the open proposal, before any other reading of these short words. */
export async function executeQuickPromoteTurn(input: Input) {
  if (!quickPromoteEnabled()) return null;
  const words = normalizeSearch(input.message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  const start = /^(?:روج|روجه|روجها|يلا روج|نعم روج)$/u.test(words);
  const other = /^(?:غير (?:ال)?منتج|منتج (?:اخر|ثاني|غيره))$/u.test(words);
  if (!start && !other && !/^(?:غير|غيره|غيرها)$/u.test(words)) return null;
  const [latest] = await db.select({ query: aiResultSets.query }).from(aiResultSets).where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id))).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; ownerId?: string; listingId?: string; status?: string; action?: { type?: string } } | undefined;
  if (query?.kind !== "COMMERCE" || query.ownerId !== input.actorId || !query.listingId || (query.status ?? "PENDING") !== "PENDING") return null;
  // «منتج آخر» is also said from the list of periods and types that «غيّر» opened.
  if (!other && query.action?.type !== "PURCHASE") return null;
  if (other) return (await adsCampaignConversationTurn({ ...input, message: "روّج منتجي", forced: { kind: "OPEN", campaignType: "PRODUCT" } }))?.turn ?? null;
  return (await import("./commerce-turn")).executeCommerceTurn({ ...input, message: start ? "نعم" : "اعرض خيارات الترويج" });
}
