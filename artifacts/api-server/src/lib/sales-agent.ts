/**
 * «جاسم روح بِع لي» — the seller side of the paid service (owner decision 2026-12-26, DINAR_SALES_AGENT,
 * off by default). While a product's DEMAND campaign serves and its seller confirmed their limits,
 * Jassim answers price offers for that seller at once, answers buyers' questions from what the seller
 * wrote, and accepts orders. The seller reads all of it in one card.
 *
 * Every decision here is arithmetic on the seller's saved limits; no model takes part, so nothing a
 * buyer writes can move a limit. Offers go through the ordinary negotiation authority
 * (lib/negotiations.ts) with its locks, versions and stock checks, and the buyer is told that Jassim
 * answered for the seller. The lowest price never leaves the server except to its owner.
 */
import { randomUUID } from "node:crypto";
import { and, count, eq, gte, inArray, like } from "drizzle-orm";
import { db, listingPromotions, listingSalesRules, negotiations, offers, salesAgentEvents, type SALES_AGENT_EVENTS } from "@workspace/db";
import { logger } from "./logger";
import { decideNegotiation, effectiveStatus, type Negotiation } from "./negotiations";
import { isServingCampaign } from "./promotions";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
export type SalesRules = typeof listingSalesRules.$inferSelect;
type EventKind = (typeof SALES_AGENT_EVENTS)[number];

/** Answers to buyers' questions included in one campaign (owner decision 2026-12-26). */
export const QUESTION_LIMIT = 200;

export const salesAgentEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_SALES_AGENT?.trim().toLowerCase() === "true";

/** The paid campaign that serves each listing now. */
export async function servingSalesCampaigns(listingIds: string[], now = new Date()) {
  if (!salesAgentEnabled() || !listingIds.length) return new Map<string, typeof listingPromotions.$inferSelect>();
  const rows = await db.select().from(listingPromotions).where(and(inArray(listingPromotions.listingId, listingIds), eq(listingPromotions.placementSnapshot, "DEMAND"), eq(listingPromotions.status, "ACTIVE")));
  return new Map(rows.filter((row) => isServingCampaign(row, now)).map((row) => [row.listingId, row]));
}

/** The limits Jassim may act on for this listing now: paid, confirmed by its owner and switched on. */
export async function activeSalesRules(listingId: string, now = new Date()): Promise<{ rules: SalesRules; since: Date } | null> {
  const campaign = (await servingSalesCampaigns([listingId], now)).get(listingId);
  if (!campaign) return null;
  const [rules] = await db.select().from(listingSalesRules).where(eq(listingSalesRules.listingId, listingId));
  return rules?.active && rules.sellerId === campaign.sellerId ? { rules, since: campaign.startsAt } : null;
}

export async function recordSalesEvent(listingId: string, kind: EventKind, ref: string, note?: string) {
  await db.insert(salesAgentEvents).values({ id: randomUUID(), listingId, kind, ref, note: note ?? null }).onConflictDoNothing();
}

export async function questionsLeft(listingId: string, since: Date): Promise<number> {
  const [row] = await db.select({ n: count() }).from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, listingId), eq(salesAgentEvents.kind, "QUESTION_ANSWERED"), gte(salesAgentEvents.createdAt, since)));
  return Math.max(0, QUESTION_LIMIT - (row?.n ?? 0));
}

type Limits = Pick<SalesRules, "floorMinor" | "bulkQuantity" | "bulkDiscountBps">;
/** The unit price the seller published for this quantity: their bulk discount applies from its quantity on. */
export function unitPriceFor(limits: Omit<Limits, "floorMinor">, listedMinor: number, quantity: number): number {
  if (!limits.bulkQuantity || !limits.bulkDiscountBps || quantity < limits.bulkQuantity) return listedMinor;
  return Math.ceil((listedMinor * (10_000 - limits.bulkDiscountBps)) / 10_000);
}

export type SellerReply = { decision: "ACCEPT" } | { decision: "COUNTER"; amountMinor: number; final: boolean };

/**
 * One answer to one offer. At or above the seller's lowest price: accepted. Below it, the asking price
 * comes down in two steps and then stays at the lowest price. `round` counts Jassim's earlier counters
 * in this negotiation. The amount never passes below the limit whatever the offer or the round.
 */
export function sellerReply(input: { limits: Limits; listedMinor: number | null; offerMinor: number | null; quantity: number; round: number; scale: number }): SellerReply | null {
  // Without a published price there is nothing to come down from: the seller answers.
  if (!input.listedMinor) return null;
  const start = unitPriceFor(input.limits, input.listedMinor, input.quantity);
  const floor = Math.min(start, input.limits.floorMinor ?? start);
  if (input.offerMinor !== null && input.offerMinor >= floor) return { decision: "ACCEPT" };
  const share = [0.5, 0.25][input.round] ?? 0;
  const step = Math.max(1, 10 ** input.scale / 4);
  const asked = share ? Math.ceil((floor + (start - floor) * share) / step) * step : floor;
  const amountMinor = Math.max(floor, Math.min(start, asked));
  return { decision: "COUNTER", amountMinor, final: amountMinor === floor };
}

const money = (minor: number, scale: number) => String(Number((minor / 10 ** scale).toFixed(scale)));

function replyNote(reply: SellerReply, row: Negotiation, rules: SalesRules, listedMinor: number) {
  const price = (minor: number) => `${money(minor, row.minorUnitScale)} ${row.currencyCode}`;
  if (reply.decision === "ACCEPT") return `قبِل جاسم عرضك نيابةً عن البائع: ${price(row.offerAmountMinor!)} للقطعة. اطلبه الآن بهذا السعر.`;
  const bulk = rules.bulkQuantity && rules.bulkDiscountBps && row.quantity < rules.bulkQuantity
    ? ` وإذا أخذت ${rules.bulkQuantity} قطع أو أكثر فسعر القطعة ${price(unitPriceFor(rules, listedMinor, rules.bulkQuantity))}.`
    : "";
  if (reply.amountMinor >= listedMinor) return `ردّ جاسم نيابةً عن البائع: السعر المعلن ${price(listedMinor)} ثابت.${bulk}`;
  return `ردّ جاسم نيابةً عن البائع: ${reply.final ? "آخر سعر" : "أستطيع أن أنزل لك إلى"} ${price(reply.amountMinor)} للقطعة.${bulk}`;
}

/**
 * Called after a buyer's offer was stored. A refusal here (stock changed, the seller is in another
 * market, a newer version) leaves the offer waiting for the seller, exactly as without the service.
 */
export async function answerForSeller(negotiationId: string, market: Market): Promise<SellerReply["decision"] | null> {
  if (!salesAgentEnabled()) return null;
  try {
    const [row] = await db.select().from(negotiations).where(eq(negotiations.id, negotiationId));
    if (!row || effectiveStatus(row) !== "OPEN" || row.lastActor !== "BUYER") return null;
    const active = await activeSalesRules(row.listingId);
    if (!active || active.rules.sellerId !== row.sellerId) return null;
    const [listing] = await db.select({ price: offers.unitPriceMinor }).from(offers).where(eq(offers.id, row.listingId));
    const [rounds] = await db.select({ n: count() }).from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, row.listingId), eq(salesAgentEvents.kind, "OFFER_COUNTERED"), like(salesAgentEvents.ref, `${row.id}:%`)));
    const reply = sellerReply({ limits: active.rules, listedMinor: listing?.price ?? null, offerMinor: row.offerAmountMinor, quantity: row.quantity, round: rounds?.n ?? 0, scale: row.minorUnitScale });
    if (!reply) return null;
    const decided = await decideNegotiation({
      actorId: row.sellerId, negotiationId: row.id, market, expectedVersion: row.version,
      ...(reply.decision === "ACCEPT" ? { decision: "ACCEPT" as const } : { decision: "COUNTER" as const, amountMinor: reply.amountMinor }),
    });
    await recordSalesEvent(row.listingId, reply.decision === "ACCEPT" ? "OFFER_ACCEPTED" : "OFFER_COUNTERED", `${row.id}:${decided.version}`, replyNote(reply, row, active.rules, listing!.price!));
    return reply.decision;
  } catch (error) {
    logger.warn({ event: "sales_agent_reply_failed", status: (error as { status?: unknown })?.status }, "sales agent left the offer to the seller");
    return null;
  }
}

/** What Jassim said for the seller at this exact step, shown on both parties' cards. */
export async function salesNoteFor(row: Pick<Negotiation, "id" | "listingId" | "version">): Promise<string | null> {
  if (!salesAgentEnabled()) return null;
  const [event] = await db.select({ note: salesAgentEvents.note }).from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, row.listingId), eq(salesAgentEvents.ref, `${row.id}:${row.version}`)));
  return event?.note ?? null;
}

/** Whether an order for this product needs no answer from its seller. */
export async function salesAgentAcceptsOrders(listingId: string): Promise<boolean> {
  return (await activeSalesRules(listingId))?.rules.acceptOrders === true;
}
