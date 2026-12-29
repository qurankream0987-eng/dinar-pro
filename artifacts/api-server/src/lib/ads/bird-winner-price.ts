/**
 * The winner's price (DINAR_BIRD_WINNER_PRICE): a Jassim Bird prize that lets each winner buy the
 * advertised product once, at the price its seller set. It is the existing private agreed price and
 * no second price engine: the winning transaction writes one accepted agreement for one piece, for
 * that winner only, under the reward's own id. The public price never changes, and checkout resolves
 * and consumes the agreement as any other. Stored as a COUPON reward that carries an amount.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { birdRewards, negotiationEvents, negotiations, offers } from "@workspace/db";
import { priceRepresentationOf } from "@workspace/api-zod/listing-pricing";
import { directOrdersEnabled } from "../commerce-mode";
import { formatMoneyLabel } from "./bird-fx";

type Offer = Pick<typeof offers.$inferSelect, "unitPriceMinor" | "pricingMode" | "data" | "inventoryMode" | "availableQuantity" | "reservedQuantity">;

/** The purchase is an order sent to the seller, so without direct orders there is no such prize. */
export function winnerPriceEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_BIRD_WINNER_PRICE?.trim().toLowerCase() === "true" && directOrdersEnabled(env);
}

/** The winner's price a campaign or a reward carries, or null when its prize is anything else. */
export function winnerPriceOf(row: { kind: string | null; valueMinor: number | null; currency: string | null }): { minor: number; label: string } | null {
  return row.kind === "COUPON" && row.valueMinor && row.currency ? { minor: row.valueMinor, label: formatMoneyLabel(row.valueMinor, row.currency) } : null;
}

export const WINNER_PRICE_KIND_LABEL = "سعر خاص للفائز";

/** Why this price cannot be this product's prize, or null when it can. */
export function winnerPriceProblem(offer: Offer | undefined, minor: number, currency: string, winners: number | null): string | null {
  const listed = offer?.unitPriceMinor ?? null;
  const representation = offer ? priceRepresentationOf({ pricingMode: offer.pricingMode, unitPriceMinor: offer.unitPriceMinor, data: offer.data }) : null;
  const fulfilment = String((offer?.data as Record<string, unknown> | undefined)?.fulfilmentType ?? "");
  if (!offer || listed === null || (representation !== "FIXED" && representation !== "NEGOTIABLE") || !["PICKUP", "DELIVERY", "SERVICE", "DIGITAL"].includes(fulfilment))
    return "السعر الخاص للفائز متاح لمنتج له سعر محدد ويُطلب من جاسم مباشرة.";
  if (!Number.isSafeInteger(minor) || minor < 1) return "اكتب سعر الفائز، مثل «الجائزة: المنتج بدينار». وللمجاني اكتب «الجائزة: المنتج نفسه مجانًا».";
  if (minor >= listed) return `سعر الفائز يجب أن يكون أقل من سعر المنتج الآن (${formatMoneyLabel(listed, currency)}).`;
  const available = offer.inventoryMode === "LIMITED" ? Math.max(0, (offer.availableQuantity ?? 0) - offer.reservedQuantity) : null;
  if (winners !== null && available !== null && winners > available) return `عدد الفائزين (${winners}) أكبر من الكمية المتوفرة (${available}). قلّل الفائزين أو زد الكمية.`;
  return null;
}

/** Inside the winning transaction: the winner's own agreement, valid as long as the reward. */
export async function grantWinnerPrice(
  tx: any,
  input: { rewardId: string; listingId: string; marketId: string; sellerId: string; buyerId: string; minor: number; currency: string; minorUnitScale: number; expiresAt: Date; now: Date },
) {
  const [offer] = await tx.select({ listed: offers.unitPriceMinor }).from(offers).where(eq(offers.id, input.listingId));
  // The seller may have lowered the public price since: a winner never pays more than anyone else.
  const agreed = Math.min(input.minor, offer?.listed ?? input.minor);
  await tx.insert(negotiations).values({
    id: input.rewardId,
    listingId: input.listingId,
    marketId: input.marketId,
    sellerId: input.sellerId,
    buyerId: input.buyerId,
    status: "ACCEPTED",
    currencyCode: input.currency,
    minorUnitScale: input.minorUnitScale,
    listedPriceMinor: offer?.listed ?? null,
    agreedAmountMinor: agreed,
    quantity: 1,
    lastActor: "SELLER",
    expiresAt: input.expiresAt,
    createdAt: input.now,
    updatedAt: input.now,
  });
  await tx.insert(negotiationEvents).values({
    id: randomUUID(),
    negotiationId: input.rewardId,
    version: 1,
    actorId: input.sellerId,
    actorRole: "SELLER",
    eventType: "ACCEPT",
    amountMinor: agreed,
    currencyCode: input.currency,
    status: "ACCEPTED",
    expiresAt: input.expiresAt,
  });
}

/** The order that used the winner's price also uses the reward up (same transaction). */
export async function useWinnerPrice(tx: any, agreementId: string, now = new Date()) {
  await tx
    .update(birdRewards)
    .set({ status: "REDEEMED", redeemedAt: now, redeemedBy: sql`${birdRewards.sellerId}` })
    .where(and(eq(birdRewards.id, agreementId), eq(birdRewards.status, "ISSUED")));
}

/** The seller handed the prize over in the shop, by its code: the price cannot be used again in an order. */
export async function closeWinnerPrice(tx: any, rewardId: string, now: Date) {
  await tx
    .update(negotiations)
    .set({ status: "WITHDRAWN", agreedAmountMinor: null, updatedAt: now })
    .where(and(eq(negotiations.id, rewardId), eq(negotiations.status, "ACCEPTED"), isNull(negotiations.orderId)));
}

/** An order at the winner's price ended without a sale: the winner still has their prize until it expires. */
export async function returnWinnerPrice(tx: any, orderId: string, now: Date) {
  const back = await tx
    .update(negotiations)
    .set({ orderId: null, updatedAt: now })
    .where(and(eq(negotiations.orderId, orderId), eq(negotiations.status, "ACCEPTED"), gt(negotiations.expiresAt, now), sql`EXISTS (SELECT 1 FROM bird_rewards r WHERE r.id = ${negotiations.id})`))
    .returning({ id: negotiations.id });
  if (back.length)
    await tx
      .update(birdRewards)
      .set({ status: "ISSUED", redeemedAt: null, redeemedBy: null })
      .where(and(inArray(birdRewards.id, back.map((row: { id: string }) => row.id)), eq(birdRewards.status, "REDEEMED")));
}
