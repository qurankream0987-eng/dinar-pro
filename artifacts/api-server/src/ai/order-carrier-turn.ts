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
/** «بدي توصيل لهذا الطلب», «وصلولي طلبي»: the same request without naming who carries it. */
const DELIVER = /(?:^|\s)(?:بدي|اريد|ابي|ابغي|احتاج|محتاج|اطلب|ممكن)\s+(?:خدمه\s+)?توصيل(?=\s|$)|(?:^|\s)(?:وصلي|وصللي|وصلولي|وصلوا لي)(?=\s|$)/u;
/** «توصيل من عمان إلى الزرقاء» is a trip of its own, not an order's. */
const TRIP = /(?:^|\s)من\s+\S+(?:\s+\S+)?\s+(?:الي|ل)(?=\s|\S)/u;
const MINE = /(?:^|\s)(?:طلبي|لطلبي|للطلب|هالطلب|لهالطلب|طلبيتي|الطلب|الطلبيه|مشترياتي|اللي (?:اشتريته|اشتريتها|طلبته|طلبتها)|يوصلها|يوصله|يجيبها|يجيبه)(?=\s|$)/u;
const words = (text: string) => contextText(text).split(" ").map((word) => word.replace(/^(?:ال|لل)(?=\S{3})/u, "")).filter((word) => word.length > 2);

export async function orderCarrierTurn(input: { market: Awaited<ReturnType<typeof marketFor>>; actorId: string; message: string }): Promise<Turn | null> {
  if (!directOrdersEnabled()) return null;
  const text = contextText(input.message);
  if (!CARRY.test(text) && !(DELIVER.test(text) && !TRIP.test(text))) return null;
  const rows = await db.select().from(orders)
    .where(and(eq(orders.buyerId, input.actorId), eq(orders.marketId, input.market.id), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS"])))
    .orderBy(desc(orders.createdAt)).limit(10);
  const said = new Set(words(text));
  const titleOf = (order: (typeof rows)[number]) => String((order.data as { listingTitle?: unknown }).listingTitle ?? "").replace(/\s*×\s*\d+$/u, "");
  const named = rows.filter((row) => words(titleOf(row)).some((word) => said.has(word)));
  const open: typeof rows = [];
  for (const row of named.length ? named : MINE.test(text) ? rows : [])
    if ((await carrierView({ actorId: input.actorId, order: row, market: input.market }))?.canRequest) open.push(row);
  const [order] = open;
  if (!order) return null;
  // «لهذا الطلب» with two of them waiting: which one is asked, never guessed.
  if (!named.length && open.length > 1)
    return {
      tool: "openSurface",
      version: 1,
      result: {
        kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), listings: [], query: {},
        prompt: "أي طلب تريد توصيله؟",
        advice: { kind: "CLARIFICATION_REQUIRED", scope: "CONVERSATION", options: open.slice(0, 4).map((row) => ({ label: titleOf(row), message: `بدي توصيل لطلبي ${titleOf(row)}` })) },
      },
    };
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
