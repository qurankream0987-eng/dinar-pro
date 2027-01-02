/**
 * «شراء» in the conversation (DINAR_DIRECT_ORDERS): opens the one order card for the listing named or
 * in focus. The words never place an order; only the card's own confirmation does. A listing that
 * cannot be ordered directly (no definite price, a service, out of stock) opens the seller's contact.
 */
import { randomUUID } from "node:crypto";
import { aiResultSets, db } from "@workspace/db";
import { directOrdersEnabled } from "../lib/commerce-mode";
import { openDirectOrder } from "../lib/open-direct-order";
import { orderableListing } from "../lib/direct-orders";
import { setAutoAccept } from "../lib/order-preferences";
import type { marketFor } from "../lib/markets";
import { sellerContactTurn, type Turn } from "./contact-first-turns";
import { resolveReference } from "./action-foundation";
import { PRESS_TO_SEND, cardAnswer, openOrderCard, quantitySaid, quickBuyEnabled, withoutQuantity } from "./quick-buy";
import { normalizeSearch } from "./search-context";

type Market = Awaited<ReturnType<typeof marketFor>>;
const BUY = /^(?:جاسم\s+)?(?:(?:اريد|بدي|ابي|ابغي|حاب|ودي)\s+(?:ان\s+)?)?(?:اشتري|اشتريه|اشتريها|شراء|اطلب|اطلبه|اطلبها|احجز|احجزه|احجزها)(?:\s+(?:لي\s+)?(?:هذا|هذه|هاي|هاد|العرض|المنتج|العرض|الاعلان|عرض|اعلان|الاول|الثاني|الثالث|الرابع|الخامس|رقم|\d+).{0,30})?$/u;

/** «اشتري العرض 3», «اطلب الإعلان رقم 3», «اشتري هذا»: a purchase of something already shown, never a new search. */
export const buysShownItem = (message: string) => BUY.test(normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim());

const AUTO = /^(?:جاسم\s+)?(شغل|فعل|اوقف|وقف|عطل|الغ|الغي)\s+(?:ال)?قبول\s+(?:ال)?(?:تلقائي|طلبات تلقائيا)(?:\s+لل?طلبات(?:ي)?)?$/u;
const say = (prompt: string, surface: "CLARIFY" | "AUTH" = "CLARIFY"): Turn => ({ tool: "directOrder", version: 1, result: { kind: "SURFACE", surface, query: {}, listings: [], prompt } });

export async function directOrderTurn(input: { conversationId: string; market: Market; actorId: string; listingId: string; quantity?: number }): Promise<Turn> {
  const found = await orderableListing(input.listingId, input.market, input.actorId);
  if (!found || found.offer.sellerId === input.actorId) return sellerContactTurn(input);
  // The card shows the order already open for this product, so the words say that and not «press send».
  const already = quickBuyEnabled() ? await openDirectOrder(input.actorId, input.listingId) : null;
  const id = randomUUID();
  const query = { kind: "DIRECT_ORDER", listingId: input.listingId, ...(input.quantity ? { quantity: input.quantity } : {}) };
  await db.insert(aiResultSets).values({ id, conversationId: input.conversationId, marketId: input.market.id, query, resourceIds: [input.listingId], expiresAt: new Date(Date.now() + 86_400_000) });
  return {
    tool: "directOrder",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CHECKOUT",
      resultSetId: id,
      resourceId: input.listingId,
      resourceIds: [input.listingId],
      query,
      listings: [],
      prompt: already
        ? `لديك طلب مفتوح لـ«${String(found.data.title ?? "")}»، وهذه حالته الآن. إن أردت طلبًا آخر منه فاضغط «أريد طلبًا آخر من هذا المنتج».`
        : quickBuyEnabled()
        ? `جهّزت طلبك لـ«${String(found.data.title ?? "")}». راجعه واضغط «أرسل الطلب إلى البائع». لا تدفع الآن؛ تدفع للبائع مباشرة بعد قبوله.`
        : `هذه بطاقة طلبك لـ«${String(found.data.title ?? "")}»: تؤكده منها وتتابع فيها حالته حتى يكتمل. تدفع للبائع مباشرة، ولا يستلم جاسم أي مبلغ.`,
    },
  };
}

export async function directOrderRequestTurn(input: { conversationId: string; market: Market; actorId?: string; message: string }): Promise<Turn | null> {
  if (!directOrdersEnabled()) return null;
  const words = normalizeSearch(input.message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  const auto = AUTO.exec(words);
  if (auto) {
    if (!input.actorId) return say("سجّل الدخول لتضبط قبول طلباتك.", "AUTH");
    const on = auto[1] === "شغل" || auto[1] === "فعل";
    await setAutoAccept(input.actorId, on);
    return say(on ? "فعّلت القبول التلقائي: أي طلب جديد على إعلاناتك يُقبل فورًا ما دامت الكمية متوفرة. لإيقافه قل «أوقف القبول التلقائي»." : "أوقفت القبول التلقائي؛ سأنتظر قبولك لكل طلب جديد.");
  }
  const quick = quickBuyEnabled();
  // «اشتري حبتين من الأول»: the pieces are read apart from which offer is meant.
  const quantity = quick ? quantitySaid(input.message) : undefined;
  const message = quantity ? withoutQuantity(input.message) : input.message;
  const buys = BUY.test(quantity ? message : words);
  if (quick && input.actorId && !buys) {
    const answer = cardAnswer(input.message);
    const listingId = answer && (await openOrderCard(input.conversationId));
    if (!answer || !listingId) return null;
    if (answer.kind === "QUANTITY") return directOrderTurn({ ...input, actorId: input.actorId, listingId, quantity: answer.quantity });
    if (answer.kind === "YES" && (await openDirectOrder(input.actorId, listingId))) return say("طلبك لهذا المنتج مرسل من قبل، وحالته في البطاقة أعلاه. لطلب آخر منه اضغط «أريد طلبًا آخر من هذا المنتج».");
    return say(answer.kind === "YES" ? PRESS_TO_SEND : "حسنًا، لم أرسل أي طلب.");
  }
  if (!buys) return null;
  const reference = input.actorId ? await resolveReference({ conversationId: input.conversationId, marketId: input.market.id, actorId: input.actorId, message }) : undefined;
  if (!input.actorId) return say("سجّل الدخول لتطلب المنتج؛ يصل الطلب إلى البائع باسمك.", "AUTH");
  // Nothing named and nothing in focus («أريد أشتري»): an ordinary shopping sentence, not an order.
  return reference ? directOrderTurn({ ...input, actorId: input.actorId, listingId: reference.resourceId, quantity }) : null;
}
