/**
 * «بدي حدا يوصل الطاولة لبيتي بالجبيهة» after buying the table: the pickup is known from the order and
 * the destination from the sentence, so the order's own card opens where a company or driver is chosen.
 * Only the buyer's own accepted order in this market; nothing is requested before they press send.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, orders } from "@workspace/db";
import { directOrdersEnabled } from "../lib/commerce-mode";
import { carrierView } from "../lib/order-delivery";
import type { marketFor } from "../lib/markets";
import { contextText } from "./context-intent";
import { areaIn } from "./places";
import type { Turn } from "./contact-first-turns";

const CARRY = /(?:^|\s)(?:حدا|حد|احد|واحد|سائق|سواق|مندوب|شركه|شركه توصيل|مين|من)\s+(?:توصيل\s+)?(?:(?:ممكن|يقدر|ي?قدر)\s+)?(?:يوصل|يوصلي|يوصللي|يوصلها|يوصله|يجيب|يجيبها|يجيبه|يجيبلي|توصل|توصلي)(?=\s|$)/u;
const MINE = /(?:^|\s)(?:طلبي|طلبيتي|الطلب|الطلبيه|مشترياتي|اللي (?:اشتريته|اشتريتها|طلبته|طلبتها)|يوصلها|يوصله|يجيبها|يجيبه)(?=\s|$)/u;
const words = (text: string) => contextText(text).split(" ").map((word) => word.replace(/^ال(?=\S{3})/u, "")).filter((word) => word.length > 2);

export async function orderCarrierTurn(input: { market: Awaited<ReturnType<typeof marketFor>>; actorId: string; message: string }): Promise<Turn | null> {
  if (!directOrdersEnabled()) return null;
  const text = contextText(input.message);
  if (!CARRY.test(text)) return null;
  const rows = await db.select().from(orders)
    .where(and(eq(orders.buyerId, input.actorId), eq(orders.marketId, input.market.id), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS"])))
    .orderBy(desc(orders.createdAt)).limit(10);
  const said = new Set(words(text));
  const titleOf = (order: (typeof rows)[number]) => String((order.data as { listingTitle?: unknown }).listingTitle ?? "").replace(/\s*×\s*\d+$/u, "");
  const named = rows.filter((row) => words(titleOf(row)).some((word) => said.has(word)));
  let order: (typeof rows)[number] | undefined;
  for (const row of named.length ? named : MINE.test(text) ? rows : [])
    if ((await carrierView({ actorId: input.actorId, order: row, market: input.market }))?.canRequest) { order = row; break; }
  if (!order) return null;
  const to = areaIn(input.market.id, input.message);
  return {
    tool: "openSurface",
    version: 1,
    result: {
      kind: "SURFACE", surface: "ORDER_STATUS", resultSetId: randomUUID(), resourceIds: [order.id], resourceId: order.id, listings: [],
      query: { kind: "ORDERS", ownerId: input.actorId, purpose: "STATUS", orderId: order.id, ...(to ? { deliverTo: to } : {}) },
      prompt: `هذا طلبك «${titleOf(order)}»، ومكان استلامه من البائع مسجل فيه${to ? `، ووضعت الوجهة: ${[to.city, to.area].filter(Boolean).join("، ")}` : ""}. اختر من يوصله من البطاقة؛ لا يُرسل شيء قبل ضغطك.`,
    },
  };
}
