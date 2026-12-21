/**
 * Commerce v2 cart checkout (owner decision 21/12, behind DINAR_COMMERCE_V2): the buyer's existing
 * cart opens ONE deal thread per seller, cash on handover outside Jassim. It extends the cart and
 * the deal thread; it creates no order, no reservation and no payment, and it sends no price: the
 * seller and buyer agree the figures in the thread through the existing agreement card.
 *
 * Every figure, title and seller comes from server rows (getMarketplaceCart); the client only says
 * «open my deals». A repeated press is idempotent per seller and cart content.
 */
import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import { cartDealsEnabled } from "./commerce-mode";
import { deliveryConversation, inquiryBodyProblem, submitInquiryMessage } from "./inquiries";
import { getMarketplaceCart, replaceMarketplaceCart } from "./marketplace-cart";
import type { marketFor } from "./markets";
type ResolvedMarket = Awaited<ReturnType<typeof marketFor>>;

export const CART_DEALS_PAYMENT_LABEL = "الدفع عند الاستلام";
export const CART_DEALS_HINT = "حين تجهز سلتك قل «أكمل الطلب» لفتح محادثة صفقة مع كل بائع، والدفع عند الاستلام خارج جاسم.";
export const CART_DEALS_EMPTY = "سلتك فارغة الآن. قل «أضف هذا للسلة» أو اضغط زر السلة في أي منتج.";
/** At most this many sellers per press; the rest stay in the cart (the inquiry rate limit is 12/hour). */
export const MAX_DEAL_SELLERS = 5;

const REQUEST = /^(?:(?:انا\s+)?(?:ابي|اريد|بدي|ابغي)\s+)?(?:اكمل|كمل|اتمم|تمم|اتمام|ارسل|نفذ)\s+(?:الطلب|طلب السله|السله|الشراء|طلبي)(?:\s+(?:الان|الحين))?$/u;

/** «أكمل الطلب» / «إتمام الطلب» / «أرسل السلة» (text already normalized by the buyer turn). */
export function isCartDealsRequest(normalized: string): boolean {
  return REQUEST.test(normalized.trim());
}

type CartLine = Awaited<ReturnType<typeof getMarketplaceCart>>[number];

export type CartDeal = { sellerId: string; sellerName: string; inquiryId: string; items: number; duplicate: boolean };
export type CartDealsOutcome =
  | { status: "DISABLED" }
  | { status: "EMPTY" }
  | { status: "OPENED"; deals: CartDeal[]; failed: { sellerName: string; reason: string }[]; deferredSellers: number };

function sellerBody(lines: CartLine[]): { body: string; quoted: string } {
  const quoted = String(lines[0]!.title ?? "").trim();
  const item = (line: CartLine) => `«${String(line.title ?? "").trim()}» × ${line.quantity}`;
  const full = `مرحبًا، أرغب بشراء هذه المنتجات من سلتي في جاسم: ${lines.map(item).join("، ")}. ${CART_DEALS_PAYMENT_LABEL}. هل هي متاحة؟ نتفق هنا على السعر والتسليم.`;
  if (!inquiryBodyProblem(full, quoted) && full.length <= 1000) return { body: full, quoted };
  // A title that looks like contact data (long digit runs) is left out; the thread still names the first.
  const rest = lines.length - 1;
  return {
    body: `مرحبًا، أرغب بشراء ${item(lines[0]!)}${rest ? ` و${rest} منتجات أخرى من سلتي في جاسم` : ""}. ${CART_DEALS_PAYMENT_LABEL}. هل هي متاحة؟ نتفق هنا على السعر والتسليم.`,
    quoted,
  };
}

const actionIdFor = (actorId: string, sellerId: string, lines: CartLine[]) =>
  `cart-${createHash("sha256")
    .update(JSON.stringify([actorId, sellerId, lines.map((line) => `${line.lineKey}:${line.quantity}`).sort()]))
    .digest("hex")
    .slice(0, 32)}`;

export async function openCartDeals(input: { actorId: string; market: ResolvedMarket; conversationId?: string | null }): Promise<CartDealsOutcome> {
  if (!cartDealsEnabled()) return { status: "DISABLED" };
  const lines = await getMarketplaceCart(input.actorId, input.market);
  if (!lines.length) return { status: "EMPTY" };
  const bySeller = new Map<string, CartLine[]>();
  for (const line of lines) bySeller.set(String(line.sellerId), [...(bySeller.get(String(line.sellerId)) ?? []), line]);
  const sellers = [...bySeller.entries()];
  const now = sellers.slice(0, MAX_DEAL_SELLERS);
  // The origin conversation is the buyer's own (ownership checked), else their inquiry inbox.
  const originConversationId = await deliveryConversation(db as never, input.actorId, input.market.id, input.conversationId ?? null);
  const deals: CartDeal[] = [];
  const failed: { sellerName: string; reason: string }[] = [];
  const done = new Set<string>();
  for (const [sellerId, group] of now) {
    const sellerName = String(group[0]!.sellerName ?? "البائع");
    try {
      const { body } = sellerBody(group);
      const sent = await submitInquiryMessage({
        actionId: actionIdFor(input.actorId, sellerId, group),
        actorId: input.actorId,
        market: input.market,
        target: { kind: "LISTING", listingId: String(group[0]!.listingId) },
        body,
        provenance: "DINAR_DRAFT_APPROVED",
        originConversationId,
      });
      deals.push({ sellerId, sellerName, inquiryId: sent.inquiryId, items: group.length, duplicate: sent.duplicate });
      done.add(sellerId);
    } catch (error) {
      const status = (error as { status?: number }).status;
      // Only a refusal the buyer can read is shown; anything else is a server fault and rethrown.
      if (!status || status >= 500) throw error;
      failed.push({ sellerName, reason: (error as Error).message });
    }
  }
  if (done.size) {
    const remaining = lines
      .filter((line) => !done.has(String(line.sellerId)))
      .map((line) => ({ listingId: String(line.listingId), quantity: line.quantity, selection: line.selection ?? [] }));
    await replaceMarketplaceCart(input.actorId, input.market.id, remaining as never);
  }
  return { status: "OPENED", deals, failed, deferredSellers: Math.max(0, sellers.length - now.length) };
}

export function cartDealsTurnText(outcome: CartDealsOutcome): string {
  if (outcome.status === "DISABLED") return "إتمام السلة غير متاح في هذا الإصدار. تواصل مع البائع مباشرة.";
  if (outcome.status === "EMPTY") return CART_DEALS_EMPTY;
  const parts: string[] = [];
  if (outcome.deals.length)
    parts.push(
      `فتحت ${outcome.deals.length === 1 ? "محادثة صفقة" : `${outcome.deals.length} محادثات صفقة`} مع ${outcome.deals.map((deal) => deal.sellerName).join("، ")}. ${CART_DEALS_PAYMENT_LABEL}: تتفقان داخل المحادثة على السعر والتسليم، ولم يُنشأ طلب ولم يُدفع أي شيء.`,
    );
  for (const miss of outcome.failed) parts.push(`لم أرسل إلى ${miss.sellerName}: ${miss.reason}`);
  if (outcome.deferredSellers) parts.push(`بقيت منتجات ${outcome.deferredSellers} بائعين في السلة؛ قل «أكمل الطلب» مرة أخرى لاحقًا.`);
  return parts.join(" ");
}
