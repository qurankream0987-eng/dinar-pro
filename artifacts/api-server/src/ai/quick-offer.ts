/**
 * DINAR_QUICK_OFFER=true: a temporary offer that Jassim fills and the seller only checks. What was said is
 * kept between messages, a length that was not said is suggested (7 days), and the length or the price is
 * changed on the open review itself («المدة 3 أيام», a tap on the card). Every number is the seller's own;
 * the ordinary review card still decides, and nothing changes before it is confirmed.
 */
import { and, desc, eq } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, db, messages } from "@workspace/db";
import { OFFER_QUESTIONS, canonicalOfferQuestion, durationsSaid, newAmountSaid, offerAnswer, oldPriceSaid } from "./canonical-offer";
import type { ReadCommand } from "./command-reader";
import { applyListingPreviewAction, otherListingPrice, reviewTemporaryOffer, storedOfferTerms } from "./seller-management";
import type { ToolResult } from "./tool-registry";

export const quickOfferEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_QUICK_OFFER?.trim().toLowerCase() === "true";

const DAY = 86_400_000;
export const SUGGESTED_OFFER_MS = 7 * DAY;

type Context = { conversationId: string; market: Parameters<typeof reviewTemporaryOffer>[0]["market"]; actorId: string };
type Turn = { tool: string; version: number; result: ToolResult };
/** What the seller has said so far of an offer that is still missing something. */
export type OfferDraft = { listingId?: string; price?: string; percent?: number; durationMs?: number; oldPrice?: number };

function ask(actorId: string, missing: "AMOUNT" | "LISTING", offer: OfferDraft): Turn {
  return { tool: "dinarConversationTurn", version: 1, result: {
    kind: "SURFACE", surface: "ADVICE", query: { kind: "CONVERSATION", ownerId: actorId }, listings: [], prompt: OFFER_QUESTIONS[missing],
    advice: { kind: "CLARIFICATION_REQUIRED", scope: "CONVERSATION", missing, offer },
  } };
}

/** The offer Jassim's last reply asked about, if that is what it asked. */
export async function askedOffer(conversationId: string): Promise<OfferDraft | undefined> {
  const [last] = await db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "ASSISTANT"))).orderBy(desc(messages.createdAt)).limit(1);
  if (!last) return undefined;
  const blocks = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.messageId, last.id));
  for (const { payload } of blocks) {
    const offer = (payload as { advice?: { offer?: OfferDraft } } | null)?.advice?.offer;
    if (offer && typeof offer === "object") return offer;
  }
  return undefined;
}

async function complete(context: Context, draft: OfferDraft): Promise<Turn> {
  if (draft.price === undefined && draft.percent === undefined) return ask(context.actorId, "AMOUNT", draft);
  if (!draft.listingId) return ask(context.actorId, "LISTING", draft);
  // «بدل 25 صار 20» on a listing priced 45: the discount is counted from the listing, and the seller is told.
  const actual = draft.oldPrice === undefined ? undefined : await otherListingPrice(context, draft.listingId, draft.oldPrice);
  const suggested = draft.durationMs === undefined;
  const notes = [
    ...(actual ? [`ذكرت السعر القديم ${draft.oldPrice}، وسعر إعلانك الآن ${actual}؛ حُسب الخصم من سعر الإعلان.`] : []),
    ...(suggested ? ["اقترحت لك مدة 7 أيام، ويمكنك تغييرها."] : []),
  ];
  return reviewTemporaryOffer(context, draft.listingId, {
    ...(draft.price !== undefined ? { price: draft.price } : { percent: draft.percent! }),
    durationMs: draft.durationMs ?? SUGGESTED_OFFER_MS,
  }, notes.join(" "));
}

/** «سبع أيام», «20» or «المدة 3 أيام» after Jassim's question or on the open review: read by the server, with no model. */
export async function answerOffer(context: Context, message: string): Promise<Turn | null> {
  const answer = offerAnswer(message);
  if (!answer) return null;
  const [latest] = await db.select().from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, context.conversationId), eq(aiResultSets.marketId, context.market.id)))
    .orderBy(desc(aiResultSets.createdAt)).limit(1);
  const open = latest && (!latest.expiresAt || latest.expiresAt.getTime() > Date.now()) ? storedOfferTerms(latest.query, context.actorId) : undefined;
  if (open) {
    const { listingId, ...terms } = open;
    const next = answer.price !== undefined || answer.percent !== undefined
      ? { ...(answer.price !== undefined ? { price: answer.price } : { percent: answer.percent! }), durationMs: answer.durationMs ?? terms.durationMs }
      : { ...terms, durationMs: answer.durationMs! };
    const review = await reviewTemporaryOffer(context, listingId, next, "");
    // A refused change («40 يومًا») leaves the open review as it was.
    if (review.result.managementPreview) await applyListingPreviewAction({ previewId: latest!.id, ownerId: context.actorId, market: context.market, action: "CANCEL" });
    return review;
  }
  const asked = await askedOffer(context.conversationId);
  return asked ? complete(context, { ...asked, ...answer }) : null;
}

/** An offer the model read in any wording (command-reader.ts), with only the numbers the seller said. */
export async function readOffer(context: Context, read: ReadCommand, message: string, sellerWords: readonly string[], listingId: string | undefined): Promise<Turn> {
  const asked = await askedOffer(context.conversationId);
  const isSaid = (canonical: string) => canonicalOfferQuestion(canonical, sellerWords)?.ask !== "AMOUNT";
  const oldPrice = oldPriceSaid(message) ?? asked?.oldPrice;
  // A light model names the command well and drops numbers: a plainly said one is read here first.
  const plain = newAmountSaid(message);
  const amount: OfferDraft = plain.price !== undefined || plain.percent !== undefined ? plain : read.newPrice && isSaid(`عرض بـ${read.newPrice}`)
    ? { price: String(read.newPrice) }
    : read.percent && isSaid(`خصم ${read.percent}%`)
      ? { percent: read.percent }
      : asked?.price !== undefined ? { price: asked.price } : asked?.percent !== undefined ? { percent: asked.percent } : {};
  // The length is read from this message by the server; the model's only settles which of several was meant.
  const lengths = durationsSaid([message]);
  const durationMs = lengths.length === 1 ? lengths[0] : read.days && lengths.includes(read.days * DAY) ? read.days * DAY : asked?.durationMs;
  const listing = listingId ?? asked?.listingId;
  return complete(context, {
    ...amount,
    ...(listing ? { listingId: listing } : {}),
    ...(durationMs ? { durationMs } : {}),
    ...(oldPrice !== undefined ? { oldPrice } : {}),
  });
}
