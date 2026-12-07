/**
 * P2.3 — recall a past deal from the unified conversation («وين وصلت صفقة السماعة؟»).
 *
 *   - Deterministic: the user's words name the deal; the server finds it among the actor's OWN
 *     deals in this market only (inquiry threads with their negotiation/order, and direct orders),
 *     open or closed. Nothing comes from the model, and nothing of another user is ever searched.
 *   - One match → that deal: the live deal card when an order exists, else the thread's status.
 *   - Several similar deals → a numbered choice; «الثانية» / «2» / a word of the title picks one.
 *     The choice is stored as a result set owned by the actor and re-checked on selection.
 *   - None → says so plainly and lists the most recent deals instead of guessing.
 *   - The deals live in the database, not in the conversation: recall works after a topic change,
 *     in a brand-new conversation and after signing out and in again.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, db, dealPaymentAgreements, dealTermsVersions, marketplaceInquiries, negotiations, offers, orders } from "@workspace/db";
import type { ToolResult } from "./tool-registry";
import { normalizeBuyerText } from "./buyer-turn";
import { composeInquiryPayload } from "./inquiry-turn";
import { dealPaymentsEnabled, dealTermsEnabled } from "../lib/deal-payments/flag";
import { dealCard, dealTermsCard } from "../lib/deal-payments/service";
import type { marketFor } from "../lib/markets";

type Turn = { tool: string; version: number; result: ToolResult };
type MarketRef = Awaited<ReturnType<typeof marketFor>>;

export type RecalledDeal = {
  kind: "INQUIRY" | "ORDER";
  id: string;
  orderId: string | null;
  title: string;
  role: "BUYER" | "SELLER";
  stage: string;
  open: boolean;
  lastActivity: Date;
};

// «وين وصلت / شو صار / ذكرني / كمّل …» + a deal word. A plain «وين طلبي» stays with the order turn.
const RECALL = /(?:^|\s)(?:وين\s+(?:وصلت|وصل|صارت|صار)|لوين\s+وصلت|شو\s+صار|ايش\s+صار|وش\s+صار|شنو\s+صار|ماذا\s+حدث|ما\s+اخبار|شو\s+اخبار|ايش\s+اخبار|شو\s+وضع|ما\s+وضع|وش\s+وضع|كيف\s+(?:ماشيه|صارت)|ذكرني|تذكر|رجعني|ارجع\s+(?:ل|الي|على|علي)|كمل|خلينا\s+نكمل|نكمل|تابع|افتح)(?:\s|$)/u;
const DEAL_WORD = /(?:^|\s)(?:ب|في|ل|و)?(?:ال)?(?:صفقه|صفقتي|صفقات|صفقاتي|اتفاق|اتفاقي|تفاوض|مفاوضه|محادثه|محادثتي)(?:\s|$)/u;
const SUBJECT_STOP = new Set(["مع", "عن", "على", "علي", "تبع", "تبعت", "تبعي", "حق", "حقت", "بتاع", "الي", "اللي", "التي", "الذي", "هاي", "هذي", "هذه", "هذا", "يا", "لي", "اليوم", "امس", "قبل", "كم", "يوم", "ايام", "اسبوع", "البائع", "المشتري", "جاسم"]);
const ORDINALS: Record<string, number> = { الاولي: 1, الاول: 1, اول: 1, الثانيه: 2, الثاني: 2, ثاني: 2, الثالثه: 3, الثالث: 3, ثالث: 3, الرابعه: 4, الرابع: 4, الخامسه: 5, الخامس: 5 };

const ORDER_STAGE: Record<string, string> = {
  CREATED: "طلب بانتظار قبول البائع",
  PAYMENT_PENDING: "طلب بانتظار الدفع",
  ACCEPTED: "طلب قبله البائع",
  IN_PROGRESS: "طلب قيد التنفيذ",
  SELLER_MARKED_DELIVERED: "البائع أعلن التسليم",
  BUYER_CONFIRMED: "المشتري أكد الاستلام",
  COMPLETED: "صفقة مكتملة",
  CANCELLED: "طلب ملغى",
  NOT_COMPLETED: "لم تتم الصفقة",
};
const NEGOTIATION_STAGE: Record<string, string> = { OPEN: "تفاوض مفتوح", COUNTERED: "عرض مقابل بانتظار الرد", ACCEPTED: "اتُّفق على السعر", REJECTED: "رُفض العرض", WITHDRAWN: "سُحب العرض", EXPIRED: "انتهت مهلة العرض" };
const INQUIRY_STAGE: Record<string, string> = { AWAITING_SELLER: "استفسار بانتظار رد البائع", AWAITING_BUYER: "استفسار بانتظار رد المشتري", CLOSED: "محادثة مغلقة", BLOCKED: "محادثة محظورة" };
const CLOSED_ORDER = new Set(["COMPLETED", "CANCELLED", "NOT_COMPLETED", "REJECTED", "EXPIRED"]);

const fold = (value: string) => normalizeBuyerText(value).split(" ").map((w) => w.replace(/^(?:وال|بال|فال|لل|ال)(?=\S{2,})/u, "")).filter(Boolean);

/** Words that name the deal, after the deal word: «صفقة السماعة مع أحمد» → ["سماعه"]. */
export function recallSubject(message: string): string[] {
  const text = normalizeBuyerText(message);
  const match = text.match(DEAL_WORD);
  const after = match ? text.slice((match.index ?? 0) + match[0].length) : "";
  const words: string[] = [];
  for (const raw of after.split(" ")) {
    if (raw === "مع") break; // «… مع أحمد»: a person is not part of the listing title.
    if (!raw || SUBJECT_STOP.has(raw) || /^[0-9a-f]{8}$/u.test(raw) || /^\d+$/u.test(raw)) continue;
    words.push(...fold(raw));
  }
  return words.filter((w) => w.length >= 2 && !SUBJECT_STOP.has(w));
}

export function titleMatches(title: string, subject: string[]): boolean {
  if (!subject.length) return true;
  const words = fold(title);
  return subject.every((s) => words.some((w) => w === s || (s.length >= 3 && (w.startsWith(s) || s.startsWith(w) && w.length >= 3))));
}

/** The actor's own deals in this market, newest first. Never another user's. */
export async function actorDeals(actorId: string, marketId: string): Promise<RecalledDeal[]> {
  const threads = await db
    .select({
      id: marketplaceInquiries.id,
      title: sql<string>`coalesce(${offers.data} ->> 'title', '')`,
      buyerId: marketplaceInquiries.buyerId,
      status: marketplaceInquiries.status,
      negotiationStatus: negotiations.status,
      orderId: marketplaceInquiries.orderId,
      orderStatus: orders.status,
      lastMessageAt: marketplaceInquiries.lastMessageAt,
    })
    .from(marketplaceInquiries)
    .innerJoin(offers, eq(offers.id, marketplaceInquiries.listingId))
    .leftJoin(negotiations, eq(negotiations.id, marketplaceInquiries.negotiationId))
    .leftJoin(orders, eq(orders.id, marketplaceInquiries.orderId))
    .where(and(eq(marketplaceInquiries.marketId, marketId), or(eq(marketplaceInquiries.buyerId, actorId), eq(marketplaceInquiries.sellerId, actorId))))
    .orderBy(desc(marketplaceInquiries.lastMessageAt))
    .limit(50);
  const direct = await db
    .select({ id: orders.id, data: orders.data, status: orders.status, buyerId: orders.buyerId, updatedAt: orders.updatedAt })
    .from(orders)
    .where(and(eq(orders.marketId, marketId), or(eq(orders.buyerId, actorId), eq(orders.sellerId, actorId))))
    .orderBy(desc(orders.updatedAt))
    .limit(50);
  const viaThread = new Set(threads.map((t) => t.orderId).filter(Boolean));
  const deals: RecalledDeal[] = [
    ...threads.map((t) => ({
      kind: "INQUIRY" as const,
      id: t.id,
      orderId: t.orderId,
      title: t.title,
      role: (t.buyerId === actorId ? "BUYER" : "SELLER") as "BUYER" | "SELLER",
      stage: t.orderStatus ? ORDER_STAGE[t.orderStatus] ?? t.orderStatus : t.negotiationStatus ? NEGOTIATION_STAGE[t.negotiationStatus] ?? t.negotiationStatus : INQUIRY_STAGE[t.status] ?? t.status,
      open: t.orderStatus ? !CLOSED_ORDER.has(t.orderStatus) : !["CLOSED", "BLOCKED"].includes(t.status),
      lastActivity: t.lastMessageAt,
    })),
    ...direct
      .filter((o) => !viaThread.has(o.id))
      .map((o) => {
        const data = (o.data ?? {}) as { listingTitle?: unknown; items?: { listingTitle?: unknown }[] };
        const title = String(data.listingTitle ?? (Array.isArray(data.items) ? data.items[0]?.listingTitle : "") ?? "");
        return { kind: "ORDER" as const, id: o.id, orderId: o.id, title, role: (o.buyerId === actorId ? "BUYER" : "SELLER") as "BUYER" | "SELLER", stage: ORDER_STAGE[o.status] ?? o.status, open: !CLOSED_ORDER.has(o.status), lastActivity: o.updatedAt };
      }),
  ];
  return deals.sort((a, b) => Number(b.open) - Number(a.open) || b.lastActivity.getTime() - a.lastActivity.getTime());
}

const ROLE_AR = { BUYER: "أنت المشتري", SELLER: "أنت البائع" } as const;
const day = (d: Date) => d.toISOString().slice(0, 10);
const refOf = (deal: RecalledDeal) => (deal.orderId ? ` · مرجع ${deal.orderId.replace(/-/g, "").slice(0, 8).toUpperCase()}` : "");
const lineOf = (deal: RecalledDeal, i?: number) => `${i !== undefined ? `${i + 1}. ` : ""}«${deal.title || "إعلان"}» — ${ROLE_AR[deal.role]} · ${deal.stage} · آخر نشاط ${day(deal.lastActivity)}${refOf(deal)}`;

function clarify(prompt: string, extra: Partial<ToolResult> = {}): Turn {
  return { tool: "dealRecall", version: 1, result: { kind: "SURFACE", surface: "CLARIFY", query: {}, listings: [], prompt, ...extra } as ToolResult };
}

/** Open one deal: the live deal card when there is an order; else the thread's own status card. */
async function openDeal(deal: RecalledDeal, actorId: string, market: MarketRef): Promise<Turn> {
  const summary = `صفقة «${deal.title || "إعلان"}»: ${ROLE_AR[deal.role]}. المرحلة الآن: ${deal.stage}. آخر نشاط: ${day(deal.lastActivity)}.`;
  // Read-only: the deal card is shown only when a payment agreement already exists for the order
  // (building the card would otherwise create one). Otherwise the order's own view.
  const [agreement] = deal.orderId && dealPaymentsEnabled()
    ? await db.select({ id: dealPaymentAgreements.id }).from(dealPaymentAgreements).where(eq(dealPaymentAgreements.orderId, deal.orderId)).limit(1)
    : [];
  if (deal.orderId && agreement) {
    const card = await dealCard({ actorId, orderId: deal.orderId, market });
    const next = card.terms?.current?.status === "PROPOSED" && card.terms.actions.includes("APPROVE_TERMS") ? " الاتفاق النهائي بانتظار موافقتك." : "";
    return {
      tool: "dealRecall",
      version: 1,
      result: { kind: "SURFACE", surface: "DEAL_CARD" as never, resourceId: deal.orderId, resourceIds: [deal.orderId], query: {}, listings: [], dealCard: card, prompt: `${summary} حالة الدفع: ${card.statusLabel}.${next}` } as ToolResult,
    };
  }
  // G-11: with payments off, an order whose parties already prepared terms opens as the terms record
  // (read-only: the terms-only card never creates a payment agreement).
  if (deal.orderId && !dealPaymentsEnabled() && dealTermsEnabled()) {
    const [version] = await db.select({ id: dealTermsVersions.id }).from(dealTermsVersions).where(eq(dealTermsVersions.orderId, deal.orderId)).limit(1);
    if (version) {
      const card = await dealTermsCard({ actorId, orderId: deal.orderId, market });
      const next = card.terms?.current?.status === "PROPOSED" && card.terms.current.awaiting?.includes(card.viewerRole) ? " الاتفاق بانتظار موافقتك." : "";
      return {
        tool: "dealRecall",
        version: 1,
        result: { kind: "SURFACE", surface: "DEAL_CARD" as never, resourceId: deal.orderId, resourceIds: [deal.orderId], query: {}, listings: [], dealCard: card, prompt: `${summary} سجل الاتفاق: ${card.statusLabel}.${next}` } as ToolResult,
      };
    }
  }
  if (deal.orderId) return { tool: "dealRecall", version: 1, result: { kind: "SURFACE", surface: "ORDER", resourceId: deal.orderId, resourceIds: [deal.orderId], query: {}, listings: [], prompt: summary } as ToolResult };
  const inquiry = await composeInquiryPayload({ view: "STATUS", inquiryId: deal.id }, actorId, market);
  return {
    tool: "inquiry",
    version: 1,
    result: { kind: "SURFACE", surface: "INQUIRY_STATUS" as never, resultSetId: randomUUID(), resourceIds: [deal.id], query: { kind: "INQUIRY", ownerId: actorId, view: "STATUS", inquiryId: deal.id }, listings: [], inquiry, prompt: summary } as ToolResult,
  };
}

function choice(deals: RecalledDeal[], actorId: string, prompt: string): Turn {
  const shown = deals.slice(0, 5);
  return clarify([prompt, ...shown.map((d, i) => lineOf(d, i)), "اكتب رقم الصفقة أو كلمة من اسمها."].join("\n"), {
    resultSetId: randomUUID(),
    resourceIds: shown.map((d) => d.id),
    query: { kind: "DEAL_RECALL", ownerId: actorId, options: shown.map((d) => ({ kind: d.kind, id: d.id })) },
  });
}

/** A pending numbered choice shown last in this conversation, owned by this actor. */
async function pendingChoice(conversationId: string, marketId: string, actorId: string) {
  const [block] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  const setId = (block?.payload as { resultSetId?: unknown } | undefined)?.resultSetId;
  if (typeof setId !== "string") return undefined;
  const [set] = await db.select().from(aiResultSets).where(and(eq(aiResultSets.id, setId), eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, marketId))).limit(1);
  const query = set?.query as { kind?: unknown; ownerId?: unknown; options?: { kind: string; id: string }[] } | undefined;
  if (!set || query?.kind !== "DEAL_RECALL" || query.ownerId !== actorId || !Array.isArray(query.options)) return undefined;
  if (set.expiresAt && set.expiresAt.getTime() <= Date.now()) return undefined;
  return query.options;
}

export async function executeDealRecallTurn(input: { conversationId: string; message: string; market: MarketRef; actorId?: string }): Promise<Turn | null> {
  const text = normalizeBuyerText(input.message);
  const asksRecall = RECALL.test(text) && DEAL_WORD.test(text);
  if (!input.actorId) return asksRecall ? clarify("سجّل الدخول لأعرض صفقاتك؛ لا أعرض صفقات أي حساب دون تسجيل دخول صاحبه.") : null;
  const actorId = input.actorId;

  if (!asksRecall) {
    // A pick from the numbered list shown just before: «2», «الثانية», or a word of the title.
    if (text.split(" ").length > 4) return null;
    const options = await pendingChoice(input.conversationId, input.market.id, actorId);
    if (!options) return null;
    const deals = await actorDeals(actorId, input.market.id);
    const offered = options.map((o) => deals.find((d) => d.kind === o.kind && d.id === o.id)).filter((d): d is RecalledDeal => Boolean(d));
    const number = Number(text.match(/^(?:(?:رقم|ال)\s*)?(\d)$/u)?.[1] ?? ORDINALS[text.replace(/^(?:الصفقه|صفقه)\s+/u, "")] ?? NaN);
    const picked = Number.isFinite(number) ? offered[number - 1] : (() => {
      const words = fold(text);
      const hits = offered.filter((d) => titleMatches(d.title, words));
      return hits.length === 1 ? hits[0] : undefined;
    })();
    if (!picked) return null;
    return openDeal(picked, actorId, input.market);
  }

  const deals = await actorDeals(actorId, input.market.id);
  if (!deals.length) return clarify("لا توجد لديك صفقات أو محادثات بيع وشراء في هذا السوق بعد.");
  const subject = recallSubject(input.message);
  if (!subject.length) {
    const open = deals.filter((d) => d.open);
    if (open.length === 1) return openDeal(open[0]!, actorId, input.market);
    return choice(open.length ? open : deals, actorId, open.length ? `لديك ${open.length} صفقات مفتوحة. أيها تقصد؟` : "لا توجد صفقة مفتوحة الآن. هذه آخر صفقاتك:");
  }
  const matches = deals.filter((d) => titleMatches(d.title, subject));
  if (matches.length === 1) return openDeal(matches[0]!, actorId, input.market);
  if (matches.length > 1) return choice(matches, actorId, `وجدت ${matches.length} صفقات تشبه «${subject.join(" ")}». أيها تقصد؟`);
  return choice(deals, actorId, `لم أجد صفقة باسم «${subject.join(" ")}» بين صفقاتك. هذه آخر صفقاتك:`);
}
