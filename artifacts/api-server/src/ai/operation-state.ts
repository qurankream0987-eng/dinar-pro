/**
 * B3: the state of this user's open work, read from the rows that hold it, for the model's context.
 * It keeps an operation in view however long the conversation grows or wherever the topic went:
 *   - the listing draft the draft engine would still resume in this conversation (and its step),
 *   - a review in this conversation still awaiting the owner's confirmation (same lapse rule as
 *     confirming it),
 *   - the user's accepted price agreements not yet ordered,
 *   - P1: the user's open buyer–seller deals (shared threads not closed or blocked), newest first,
 *     with the listing title, the user's role and the stage each one is at, so «وين وصلت صفقة
 *     الهاتف» finds its deal after any change of topic. No contact detail or other party's name.
 * Read-only, owner-scoped, bounded at the source; it grants nothing and proves no action.
 */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { aiResultSets, conversations, db, marketplaceInquiries, negotiations, offers, orders } from "@workspace/db";
import { pendingActionLapsed } from "./action-foundation";
import { resumableDraftPayload } from "./listing-draft";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

/** Stays within MAX_OPERATION_STATE_CHARS (model-turn.ts), which drops the whole state when exceeded. */
export const OPERATION_STATE_BUDGET_CHARS = 700;
const OPEN_DEAL_LIMIT = 3;

/** The stage of a deal in words, from the most advanced record: order, then negotiation, then thread. */
export function dealStage(row: { inquiryStatus: string; negotiationStatus: string | null; orderStatus: string | null }): string {
  if (row.orderStatus) return `طلب: ${row.orderStatus}`;
  if (row.negotiationStatus) return `تفاوض: ${row.negotiationStatus}`;
  return row.inquiryStatus === "AWAITING_SELLER" ? "استفسار بانتظار البائع" : row.inquiryStatus === "AWAITING_BUYER" ? "استفسار بانتظار المشتري" : `استفسار: ${row.inquiryStatus}`;
}

const short = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : undefined);

export async function operationStateFor(input: { conversationId: string; actorId: string; market: Market }): Promise<Record<string, unknown> | undefined> {
  // Owner-scoped by itself, whatever the caller checked: another user's conversation yields nothing.
  const [owned] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.ownerUserId, input.actorId)))
    .limit(1);
  const [draft, pending, agreements] = await Promise.all([
    owned ? resumableDraftPayload(input.conversationId).catch(() => undefined) : undefined,
    db
      .select({ id: aiResultSets.id, conversationId: aiResultSets.conversationId, expiresAt: aiResultSets.expiresAt, query: aiResultSets.query })
      .from(aiResultSets)
      .where(and(
        eq(aiResultSets.conversationId, owned ? input.conversationId : "-"),
        sql`${aiResultSets.query} ->> 'kind' = 'ACTION'`,
        sql`${aiResultSets.query} ->> 'status' = 'PENDING'`,
        sql`${aiResultSets.query} ->> 'ownerId' = ${input.actorId}`,
      ))
      .orderBy(desc(aiResultSets.createdAt))
      .limit(1),
    db
      .select({ title: sql<string>`${offers.data} ->> 'title'`, agreed: negotiations.agreedAmountMinor, quantity: negotiations.quantity, currency: negotiations.currencyCode, scale: negotiations.minorUnitScale })
      .from(negotiations)
      .innerJoin(offers, eq(offers.id, negotiations.listingId))
      .where(and(
        eq(negotiations.marketId, input.market.id),
        or(eq(negotiations.buyerId, input.actorId), eq(negotiations.sellerId, input.actorId)),
        eq(negotiations.status, "ACCEPTED"),
        isNull(negotiations.orderId),
        gt(negotiations.expiresAt, new Date()),
      ))
      .orderBy(desc(negotiations.updatedAt))
      .limit(3),
  ]);
  const deals = await db
    .select({
      title: sql<string>`${offers.data} ->> 'title'`,
      buyerId: marketplaceInquiries.buyerId,
      inquiryStatus: marketplaceInquiries.status,
      negotiationStatus: negotiations.status,
      orderStatus: orders.status,
      lastMessageAt: marketplaceInquiries.lastMessageAt,
    })
    .from(marketplaceInquiries)
    .innerJoin(offers, eq(offers.id, marketplaceInquiries.listingId))
    .leftJoin(negotiations, eq(negotiations.id, marketplaceInquiries.negotiationId))
    .leftJoin(orders, eq(orders.id, marketplaceInquiries.orderId))
    .where(and(
      eq(marketplaceInquiries.marketId, input.market.id),
      or(eq(marketplaceInquiries.buyerId, input.actorId), eq(marketplaceInquiries.sellerId, input.actorId)),
      sql`${marketplaceInquiries.status} NOT IN ('CLOSED', 'BLOCKED')`,
    ))
    .orderBy(desc(marketplaceInquiries.lastMessageAt))
    .limit(OPEN_DEAL_LIMIT)
    .catch(() => []);
  const state: Record<string, unknown> = {};
  const draftFacts = draft?.draft as { title?: unknown } | undefined;
  if (draftFacts)
    state.openListingDraft = { title: short(draftFacts.title, 80) ?? "بلا عنوان بعد", step: short(draft?.draftStep, 40) ?? "title" };
  const review = pending[0];
  if (review && !(await pendingActionLapsed(review)))
    state.pendingReview = { action: short((review.query as { action?: unknown }).action, 40), awaiting: "تأكيد المستخدم" };
  const agreed = agreements
    .filter((row) => typeof row.agreed === "number")
    .map((row) => ({
      title: short(row.title, 80) ?? "إعلان",
      agreedPrice: `${(row.agreed! / 10 ** row.scale).toFixed(row.scale)} ${row.currency}`,
      quantity: row.quantity,
    }));
  if (agreed.length) state.acceptedAgreements = agreed;
  const open = deals.map((row) => ({
    title: short(row.title, 50) ?? "إعلان",
    role: row.buyerId === input.actorId ? "BUYER" : "SELLER",
    stage: dealStage(row),
    lastActivity: row.lastMessageAt.toISOString().slice(0, 10),
  }));
  // Newest first; an older deal gives way before the state outgrows the model's budget.
  while (open.length) {
    state.openDeals = open;
    if (JSON.stringify(state).length <= OPERATION_STATE_BUDGET_CHARS) break;
    open.pop();
    if (!open.length) delete state.openDeals;
  }
  return Object.keys(state).length ? state : undefined;
}
