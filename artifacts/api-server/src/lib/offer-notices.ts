/**
 * Price offers waiting for a person: the notice when one arrives or is answered, and the count shown
 * above the conversation. Amounts and names stay out of the notice (notify-catalog.ts).
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, notificationLog } from "@workspace/db";
import { getDefaultPushTransport } from "./push";
import { logger, serializeSafeError } from "./logger";
import type { marketFor } from "./markets";
import { effectiveStatus, negotiationView, negotiationsFor } from "./negotiations";
import { notify } from "./notify";

type Market = Awaited<ReturnType<typeof marketFor>>;
type OfferEvent = "deal.offer_new" | "deal.offer_answered";

/** Runs after the step is stored and never fails it. Each step is its own notice: an answer minutes after an offer still arrives. */
export function notifyOfferParty(event: OfferEvent, recipientId: string): void {
  void (async () => {
    await notify(event, [recipientId], { inquiryId: randomUUID() }, { transport: await getDefaultPushTransport() });
  })().catch((error) => logger.warn({ event: "offer_notice_failed", ...serializeSafeError(error) }, "offer notice failed"));
}

/** The person has the offers in front of them, so their notices are read. */
export async function readOfferNotices(userId: string): Promise<void> {
  await db
    .update(notificationLog)
    .set({ readAt: new Date() })
    .where(and(eq(notificationLog.userId, userId), isNull(notificationLog.readAt), inArray(notificationLog.event, ["deal.offer_new", "deal.offer_answered"])));
}

/** Offers this person must answer now: a buyer's offer on their listing, or a seller's counter to theirs. */
export async function offersAwaiting(actorId: string, market: Market) {
  const rows = [...(await negotiationsFor(actorId, "SELLER", market, ["OPEN"])), ...(await negotiationsFor(actorId, "BUYER", market, ["COUNTERED"]))];
  const views = await Promise.all(rows.map((row) => negotiationView(row, actorId)));
  return views.filter((view): view is NonNullable<typeof view> => Boolean(view?.yourTurn));
}

/** Answers this person got in the last day that no order has used yet, newest first: accepted or refused by the other side. */
export async function offersAnswered(actorId: string, market: Market) {
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const answers = async (role: "BUYER" | "SELLER") =>
    (await negotiationsFor(actorId, role, market, ["ACCEPTED", "REJECTED"])).filter(
      (row) => row.lastActor !== role && !row.orderId && row.updatedAt.getTime() > since,
    );
  const rows = [...(await answers("BUYER")), ...(await answers("SELLER"))]
    // An agreement still to be used comes before a refusal.
    .sort((a, b) => Number(effectiveStatus(b) === "ACCEPTED") - Number(effectiveStatus(a) === "ACCEPTED") || b.updatedAt.getTime() - a.updatedAt.getTime());
  const views = await Promise.all(rows.map((row) => negotiationView(row, actorId)));
  return views.filter((view): view is NonNullable<typeof view> => Boolean(view));
}
