/**
 * Wholesale network, step 5 (DINAR_COMBINED_ORDER, off by default): a shop's whole list bought from
 * several suppliers in one card. The plan only remembers what was asked for and which published
 * listings can supply it; every price, stock and payment way is read again each time the card opens.
 * It places nothing itself: each product is the ordinary direct order (POST /direct-orders), paid to
 * its own supplier, with no commission, so every rule of that order applies here unchanged.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, notInArray } from "drizzle-orm";
import { aiResultSets, conversations, db, orders, users } from "@workspace/db";
import { MAX_ORDER_QUANTITY } from "./market-pricing";
import { bulkCompare, supplierCompareOn } from "./bulk-compare";
import { directOrdersEnabled } from "./commerce-mode";
import { orderOfCard, orderableListing } from "./direct-orders";
import { savedPlace } from "./my-place";
import { savedOrderDetails } from "./order-preferences";
import { listingImages } from "./publication-requirements";
import { listingOptionsOf, offeredGroups } from "./product-options";
import { unitPriceAt, wholesaleOrdersOn } from "./wholesale-orders";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
export const combinedOrderOn = (env: NodeJS.ProcessEnv = process.env) =>
  env.DINAR_COMBINED_ORDER?.trim().toLowerCase() === "true" && directOrdersEnabled() && wholesaleOrdersOn(env) && supplierCompareOn(env);

export const MAX_SUPPLY_ITEMS = 12;
const MAX_CHOICES = 4;
const PLAN_LIFE_MS = 7 * 86_400_000;
/** `first`: the listing the buyer chose or bought before; `known`: one to weigh by price with the rest. `ref`: a line carried into a changed list keeps its own reference, so sending it from either card is one order. */
export type SupplyItem = { quantity: number; name: string; first?: string; known?: string; ref?: string; /** A line that did not change: its suppliers as found before, no new search. */ listingIds?: string[] };
export type PlannedItem = SupplyItem & { listingIds: string[] };

/** What one listing can do for this buyer at this quantity now, or null when one order cannot hold it. */
async function choiceOf(listingId: string, market: Market, buyerId: string) {
  const found = await orderableListing(listingId, market, buyerId);
  if (!found || found.offer.sellerId === buyerId) return null;
  // A product with options is chosen on its own card; a service or a digital item is not a supply.
  if (!["PICKUP", "DELIVERY"].includes(found.fulfilment) || (found.agreedQuantity === null && offeredGroups(listingOptionsOf(found.data)).length)) return null;
  const limits = [found.available, found.agreedQuantity, MAX_ORDER_QUANTITY, 1000].filter((limit): limit is number => limit !== null);
  return {
    listingId,
    title: String(found.data.title ?? ""),
    imageUrl: listingImages(found.data)[0] ?? null,
    sellerId: found.offer.sellerId,
    sellerName: found.seller.displayName,
    unitPriceMinor: found.unitPriceMinor,
    tiers: found.tiers,
    min: found.minQuantity,
    max: Math.min(...limits),
    stockStated: found.available !== null,
    fulfilment: found.fulfilment as "PICKUP" | "DELIVERY",
    place: [found.data.area, found.data.city].filter((part) => typeof part === "string" && part.trim()).join("، ") || null,
    payments: found.payments,
  };
}
type Choice = NonNullable<Awaited<ReturnType<typeof choiceOf>>>;
const supplies = (choice: Choice, quantity: number) => choice.min <= quantity && quantity <= choice.max;
const totalOf = (choice: Choice, quantity: number) => unitPriceAt(choice.unitPriceMinor, choice.tiers, quantity) * quantity;

const plain = (text: string) => text.replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "").toLowerCase();
/** «ماء» names «ماء شرب» and not «مزهرية»: a listing whose title says every asked word comes first. */
const names = (title: string, name: string) => plain(name).split(/\s+/).every((word) => ` ${plain(title)} `.includes(word.replace(/^ال/u, "")));

/** The published listings that can supply each item at its quantity: the named product first, then the cheapest. */
export async function planSupply(input: { actorId: string; market: Market; conversationId: string; items: SupplyItem[] }) {
  const planned: PlannedItem[] = [];
  let tradersOnly = false;
  for (const item of input.items.slice(0, MAX_SUPPLY_ITEMS)) {
    if (item.listingIds) {
      planned.push({ ...item, listingIds: item.listingIds });
      continue;
    }
    const found = await bulkCompare({ market: input.market, viewerId: input.actorId, query: item.name, quantity: item.quantity });
    tradersOnly ||= found.tradersOnly;
    const ids = [...new Set([...[item.first, item.known].filter((id) => id !== undefined), ...found.ranked.map((quote) => quote.listingId)])];
    const choices = (await Promise.all(ids.map((id) => choiceOf(id, input.market, input.actorId)))).filter((choice): choice is Choice => Boolean(choice && supplies(choice, item.quantity)));
    const barcode = /^\d{8,14}$/.test(item.name);
    choices.sort((a, b) => Number(b.listingId === item.first) - Number(a.listingId === item.first) || (barcode ? 0 : Number(names(b.title, item.name)) - Number(names(a.title, item.name))) || totalOf(a, item.quantity) - totalOf(b, item.quantity));
    planned.push({ ...item, listingIds: choices.slice(0, MAX_CHOICES).map((choice) => choice.listingId) });
  }
  return storePlan(input, planned, tradersOnly);
}

async function storePlan(input: { market: Market; conversationId: string }, planned: PlannedItem[], tradersOnly: boolean) {
  const supplied = planned.filter((item) => item.listingIds.length);
  if (!supplied.length) return { id: null, planned, tradersOnly };
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId: input.conversationId, marketId: input.market.id, query: { kind: "SUPPLY_ORDER", items: planned }, resourceIds: [...new Set(supplied.flatMap((item) => item.listingIds))], expiresAt: new Date(Date.now() + PLAN_LIFE_MS) });
  return { id, planned, tradersOnly };
}

export const supplyRef = (planId: string, index: number) => `${planId}-${index}`;

/** The conversation's newest list still open for review, and whether its card is the last thing shown. */
export async function openSupplyPlan(input: { conversationId: string; market: Market; actorId: string }) {
  const sets = await db
    .select({ set: aiResultSets })
    .from(aiResultSets)
    .innerJoin(conversations, eq(conversations.id, aiResultSets.conversationId))
    .where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id), eq(conversations.ownerUserId, input.actorId)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(20);
  const index = sets.findIndex(({ set }) => (set.query as { kind?: string }).kind === "SUPPLY_ORDER");
  const set = sets[index]?.set;
  if (!set || (set.expiresAt && set.expiresAt.getTime() <= Date.now())) return null;
  const items = await Promise.all((set.query as unknown as { items: PlannedItem[] }).items.map(async (item, line) => {
    const ref = item.ref ?? supplyRef(set.id, line);
    return { ...item, ref, sent: Boolean(await orderOfCard(input.actorId, ref)) };
  }));
  return { id: set.id, latest: index === 0, items };
}

/** The same products and counts as the buyer's own earlier orders: one day's list, or each product last bought. */
export async function pastSupply(input: { actorId: string; market: Market; lastWeek: boolean }): Promise<{ items: SupplyItem[]; day: Date | null }> {
  const rows = await db
    .select({ quantity: orders.quantity, data: orders.data, at: orders.createdAt })
    .from(orders)
    .where(and(eq(orders.buyerId, input.actorId), eq(orders.marketId, input.market.id), notInArray(orders.status, ["CANCELLED", "EXPIRED"]), gte(orders.createdAt, new Date(Date.now() - 90 * 86_400_000))))
    .orderBy(desc(orders.createdAt))
    .limit(200);
  const age = (at: Date) => (Date.now() - at.getTime()) / 86_400_000;
  // «الأسبوع الماضي»: what was bought 4 to 14 days ago; nothing then, the last day anything was bought.
  const week = rows.filter((row) => age(row.at) >= 4 && age(row.at) <= 14);
  const day = rows[0]?.at ?? null;
  const from = !input.lastWeek ? rows : week.length ? week : rows.filter((row) => day!.getTime() - row.at.getTime() < 86_400_000);
  const items = new Map<string, SupplyItem>();
  for (const row of from) {
    const data = row.data as { listingId?: string; offerId?: string; listingTitle?: string };
    const name = String(data.listingTitle ?? "").replace(/\s*×\s*\d+$/u, "").trim();
    if (name && !items.has(name)) items.set(name, { name: name.slice(0, 80), quantity: row.quantity, ...(data.listingId ?? data.offerId ? { first: (data.listingId ?? data.offerId)! } : {}) });
  }
  return { items: [...items.values()], day: input.lastWeek && !week.length ? day : null };
}

/** The card: what was sent, what can be sent now at today's price, and what nobody can supply. */
export async function supplyOrderView(input: { actorId: string; planId: string; market: Market }) {
  const [row] = await db
    .select({ set: aiResultSets })
    .from(aiResultSets)
    .innerJoin(conversations, eq(conversations.id, aiResultSets.conversationId))
    .where(and(eq(aiResultSets.id, input.planId), eq(aiResultSets.marketId, input.market.id), eq(conversations.ownerUserId, input.actorId)));
  const query = row?.set.query as { kind?: string; items?: PlannedItem[] } | undefined;
  if (query?.kind !== "SUPPLY_ORDER" || !query.items) throw Object.assign(new Error("الطلبية غير موجودة"), { status: 404, code: "SUPPLY_NOT_FOUND", expose: true });
  const expired = Boolean(row!.set.expiresAt && row!.set.expiresAt.getTime() <= Date.now());
  const sent = await Promise.all(query.items.map((item, index) => orderOfCard(input.actorId, item.ref ?? supplyRef(input.planId, index))));
  const placed = sent.filter((id): id is string => Boolean(id));
  const rows = placed.length ? await db.select().from(orders).where(and(inArray(orders.id, placed), eq(orders.buyerId, input.actorId))) : [];
  const orderById = new Map(rows.map((order) => [order.id, order]));
  const lines = await Promise.all(query.items.map(async (item, index) => {
    const line = { ref: item.ref ?? supplyRef(input.planId, index), name: item.name, quantity: item.quantity };
    const order = sent[index] ? orderById.get(sent[index]!) : undefined;
    if (order) return { ...line, quantity: order.quantity, state: "SENT" as const, order: { id: order.id, status: order.status, title: String((order.data as { listingTitle?: unknown }).listingTitle ?? ""), sellerName: String((order.data as { sellerName?: unknown }).sellerName ?? ""), totalMinor: order.subtotalMinor } };
    const choices = expired ? [] : (await Promise.all(item.listingIds.map((id) => choiceOf(id, input.market, input.actorId)))).filter((choice): choice is Choice => Boolean(choice));
    return choices.length ? { ...line, state: "READY" as const, choices } : { ...line, state: "NONE" as const, told: !item.listingIds.length };
  }));
  const [me] = await db.select({ phone: users.normalizedPhone }).from(users).where(eq(users.id, input.actorId));
  const saved = await savedOrderDetails(input.actorId);
  const place = saved?.city ? { city: saved.city, area: saved.area ?? "", details: saved.details ?? "" } : await savedPlace(input.actorId).then((found) => (found ? { city: found.city, area: found.area, details: "" } : null));
  return { kind: "SUPPLY_ORDER" as const, currency: input.market.currencyCode, expired, lines, phone: saved?.phone ?? me?.phone ?? null, place, method: saved?.method ?? null };
}
