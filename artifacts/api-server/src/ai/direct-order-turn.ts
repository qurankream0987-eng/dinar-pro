/**
 * «شراء» in the conversation (DINAR_DIRECT_ORDERS): opens the one order card for the listing named or
 * in focus. The words never place an order; only the card's own confirmation does. A listing that
 * cannot be ordered directly (no definite price, a service, out of stock) opens the seller's contact.
 */
import { randomUUID } from "node:crypto";
import { aiResultSets, db } from "@workspace/db";
import { directOrdersEnabled } from "../lib/commerce-mode";
import { orderableListing } from "../lib/direct-orders";
import type { marketFor } from "../lib/markets";
import { sellerContactTurn, type Turn } from "./contact-first-turns";
import { resolveReference } from "./action-foundation";
import { normalizeSearch } from "./search-context";

type Market = Awaited<ReturnType<typeof marketFor>>;
const BUY = /^(?:جاسم\s+)?(?:(?:اريد|بدي|ابي|ابغي|حاب|ودي)\s+)?(?:اشتري|اشتريه|اشتريها|شراء|اطلب|اطلبه|اطلبها)(?:\s+(?:لي\s+)?(?:هذا|هذه|هاي|هاد|العرض|المنتج|الاول|الثاني|الثالث|الرابع|الخامس|رقم|\d+).{0,30})?$/u;

const say = (prompt: string, surface: "CLARIFY" | "AUTH" = "CLARIFY"): Turn => ({ tool: "directOrder", version: 1, result: { kind: "SURFACE", surface, query: {}, listings: [], prompt } });

export async function directOrderTurn(input: { conversationId: string; market: Market; actorId: string; listingId: string }): Promise<Turn> {
  const found = await orderableListing(input.listingId, input.market);
  if (!found || found.offer.sellerId === input.actorId) return sellerContactTurn(input);
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId: input.conversationId, marketId: input.market.id, query: { kind: "DIRECT_ORDER", listingId: input.listingId }, resourceIds: [input.listingId], expiresAt: new Date(Date.now() + 86_400_000) });
  return {
    tool: "directOrder",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CHECKOUT",
      resultSetId: id,
      resourceId: input.listingId,
      resourceIds: [input.listingId],
      query: { kind: "DIRECT_ORDER", listingId: input.listingId },
      listings: [],
      prompt: `راجع طلبك لـ«${String(found.data.title ?? "")}» ثم أكّده من البطاقة. تدفع للبائع مباشرة، ولا يستلم جاسم أي مبلغ.`,
    },
  };
}

export async function directOrderRequestTurn(input: { conversationId: string; market: Market; actorId?: string; message: string }): Promise<Turn | null> {
  if (!directOrdersEnabled() || !BUY.test(normalizeSearch(input.message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim())) return null;
  const reference = input.actorId ? await resolveReference({ conversationId: input.conversationId, marketId: input.market.id, actorId: input.actorId, message: input.message }) : undefined;
  if (!input.actorId) return say("سجّل الدخول لتطلب المنتج؛ يصل الطلب إلى البائع باسمك.", "AUTH");
  // Nothing named and nothing in focus («أريد أشتري»): an ordinary shopping sentence, not an order.
  return reference ? directOrderTurn({ ...input, actorId: input.actorId, listingId: reference.resourceId }) : null;
}
