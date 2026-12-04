/**
 * B3: the state of this user's open work, read from the rows that hold it, for the model's context.
 * It keeps an operation in view however long the conversation grows or wherever the topic went:
 *   - the listing draft the draft engine would still resume in this conversation (and its step),
 *   - a review in this conversation still awaiting the owner's confirmation (same lapse rule as
 *     confirming it),
 *   - the user's accepted price agreements not yet ordered.
 * Read-only, owner-scoped, bounded at the source; it grants nothing and proves no action.
 */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { aiResultSets, conversations, db, negotiations, offers } from "@workspace/db";
import { pendingActionLapsed } from "./action-foundation";
import { resumableDraftPayload } from "./listing-draft";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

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
  return Object.keys(state).length ? state : undefined;
}
