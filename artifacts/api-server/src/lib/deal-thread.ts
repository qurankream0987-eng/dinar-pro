/**
 * Deal thread (owner decision 2026-12-20): the buyer–seller inquiry thread becomes a temporary deal
 * conversation inside Jassim, behind DINAR_DEAL_THREAD. It extends the G2 inquiry authority; there
 * is no second messaging engine and no new table.
 *
 *   - Temporary: a thread closes after 14 days without a message, or when its listing is no longer
 *     published. Closing is recorded as INQUIRY_CLOSED with a reason; the thread stays readable.
 *   - Jassim helps without speaking for anyone: a summary rebuilt from server rows (no model call),
 *     the current price offer from the negotiation authority, and suggested messages. A suggestion
 *     is only sent after its author confirms the review, and is labelled «صاغها جاسم ووافقت عليها».
 *   - Suggestions never contradict the record: «still available» is never offered when the listing's
 *     recorded quantity is zero. No suggestion carries a number, a link or a price.
 *   - Numbers stay private: the inquiry contact screen still applies to every message.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, notInArray } from "drizzle-orm";
import { db, marketplaceInquiries, marketplaceInquiryEvents, messages, negotiations, offers } from "@workspace/db";
import { formatMinorAmount } from "./commercial-policy";
import { AGREEMENT_CONFIRMATION_TEXT, AGREEMENT_NOTE, agreementLabels, parseAgreementTerms } from "./deal-agreement";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type InquiryRow = typeof marketplaceInquiries.$inferSelect;
type Role = "BUYER" | "SELLER";

export const DEAL_THREAD_IDLE_DAYS = 14;
const DAY_MS = 86_400_000;
const IDLE_MS = DEAL_THREAD_IDLE_DAYS * DAY_MS;

export function dealThreadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_DEAL_THREAD === "true";
}

export type DealCloseReason = "IDLE_EXPIRED" | "LISTING_ENDED" | "PARTY_CLOSED" | "PARTY_BLOCKED" | "AGREED";
export const DEAL_CLOSE_LABELS: Record<DealCloseReason, string> = {
  IDLE_EXPIRED: `أُغلقت محادثة الصفقة تلقائيًا بعد ${DEAL_THREAD_IDLE_DAYS} يومًا بلا رسائل. يمكن بدء محادثة جديدة من الإعلان.`,
  LISTING_ENDED: "أُغلقت محادثة الصفقة لأن الإعلان لم يعد منشورًا.",
  PARTY_CLOSED: "أغلق أحد الطرفين محادثة الصفقة.",
  PARTY_BLOCKED: "أوقف أحد الطرفين المراسلة.",
  AGREED: "اتفق الطرفان وأُغلقت محادثة الصفقة. الدفع والتسليم بينكما مباشرة خارج جاسم.",
};
export const DEAL_THREAD_EXPIRED_MESSAGE = DEAL_CLOSE_LABELS.IDLE_EXPIRED;

const OPEN_STATUSES = ["AWAITING_SELLER", "AWAITING_BUYER"];
const isOpen = (row: InquiryRow) => OPEN_STATUSES.includes(row.status);

/** Why an open thread should close now, from server rows only; undefined while it is live. */
export async function dealThreadDue(row: InquiryRow, now = new Date(), tx: Tx | typeof db = db): Promise<DealCloseReason | undefined> {
  if (!dealThreadEnabled() || !isOpen(row)) return undefined;
  if (now.getTime() - row.lastMessageAt.getTime() >= IDLE_MS) return "IDLE_EXPIRED";
  const [listing] = await tx.select({ status: offers.status }).from(offers).where(eq(offers.id, row.listingId));
  if (!listing || listing.status !== "PUBLISHED") return "LISTING_ENDED";
  return undefined;
}

/** Closes one thread for `reason` if it is still open. Returns the stored row, closed or not. */
export async function closeDealThread(row: InquiryRow, reason: DealCloseReason, now = new Date(), tx: Tx | typeof db = db): Promise<InquiryRow> {
  const [closed] = await tx
    .update(marketplaceInquiries)
    .set({ status: "CLOSED", updatedAt: now })
    .where(and(eq(marketplaceInquiries.id, row.id), inArray(marketplaceInquiries.status, OPEN_STATUSES)))
    .returning();
  if (!closed) return (await tx.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, row.id)))[0] ?? row;
  await tx.insert(marketplaceInquiryEvents).values({ id: randomUUID(), inquiryId: row.id, eventType: "INQUIRY_CLOSED", actorRole: "SYSTEM", actorId: null, detail: { reason }, createdAt: now });
  return closed;
}

/** Lazy expiry on read or write: an open thread that is due is closed before it is used. */
export async function settleDealThread(row: InquiryRow, now = new Date(), tx: Tx | typeof db = db): Promise<InquiryRow> {
  const reason = await dealThreadDue(row, now, tx);
  return reason ? closeDealThread(row, reason, now, tx) : row;
}

/** Background sweep: idle threads first (cheap), then threads whose listing left publication. */
export async function sweepDealThreads(now = new Date(), limit = 200): Promise<number> {
  if (!dealThreadEnabled()) return 0;
  const idle = await db
    .select()
    .from(marketplaceInquiries)
    .where(and(inArray(marketplaceInquiries.status, OPEN_STATUSES), lt(marketplaceInquiries.lastMessageAt, new Date(now.getTime() - IDLE_MS))))
    .limit(limit);
  const ended = await db
    .select({ inquiry: marketplaceInquiries })
    .from(marketplaceInquiries)
    .innerJoin(offers, eq(offers.id, marketplaceInquiries.listingId))
    .where(and(inArray(marketplaceInquiries.status, OPEN_STATUSES), notInArray(offers.status, ["PUBLISHED"])))
    .limit(limit);
  let closed = 0;
  for (const row of idle) if ((await closeDealThread(row, "IDLE_EXPIRED", now)).status === "CLOSED") closed += 1;
  for (const { inquiry } of ended) if (isOpen(inquiry) && (await closeDealThread(inquiry, "LISTING_ENDED", now)).status === "CLOSED") closed += 1;
  return closed;
}

// ─── Suggestions (PR-2) ──────────────────────────────────────────────────────

export type DealTopic = "AVAILABILITY" | "PHOTOS" | "PICKUP" | "DELIVERY";
/** The buyer's quick asks. Fixed wording: no number, no link, no price. */
export const DEAL_QUICK_ASKS: Record<DealTopic, string> = {
  AVAILABILITY: "هل ما زال المنتج متوفرًا؟",
  PHOTOS: "هل يمكن إضافة صور أكثر للمنتج في الإعلان؟",
  PICKUP: "في أي منطقة يكون الاستلام تقريبًا؟",
  DELIVERY: "هل يتوفر توصيل؟",
};
const TOPIC_PATTERNS: Record<DealTopic, RegExp> = {
  AVAILABILITY: /متوفر|متاح|موجود|باقي|لسه|لازال|ما\s*زال|available/iu,
  PHOTOS: /صور|صوره|صورة|تصوير|فيديو|photo/iu,
  PICKUP: /استلام|منطقه|منطقة|مكان|وين|أين|اين|موقع/iu,
  DELIVERY: /توصيل|يوصل|توصل|شحن|delivery/iu,
};
export function dealTopics(text: string): DealTopic[] {
  return (Object.keys(TOPIC_PATTERNS) as DealTopic[]).filter((topic) => TOPIC_PATTERNS[topic].test(text));
}

type SellerReply = { topic: DealTopic | "GENERAL"; text: string; requiresStock?: boolean; contradictsStock?: boolean };
const SELLER_REPLIES: SellerReply[] = [
  { topic: "AVAILABILITY", text: "نعم، ما زال متوفرًا.", requiresStock: true },
  { topic: "AVAILABILITY", text: "للأسف لم يعد متوفرًا حاليًا." },
  { topic: "PHOTOS", text: "سأضيف صورًا أكثر إلى الإعلان قريبًا." },
  { topic: "PICKUP", text: "الاستلام من منطقتي المذكورة في الإعلان، ونحدد المكان بالضبط بعد الاتفاق." },
  { topic: "DELIVERY", text: "نعم، يتوفر توصيل ونتفق على تفاصيله." },
  { topic: "DELIVERY", text: "الاستلام فقط، لا يتوفر توصيل حاليًا." },
  { topic: "GENERAL", text: "شكرًا لاهتمامك، سأرد بالتفاصيل قريبًا." },
];

export type DealSuggestion = { text: string; topic: DealTopic | "GENERAL"; role: Role };

type ThreadMessage = { senderId: string | null; body: string; createdAt: Date; metadata?: Record<string, unknown> };

/** What Jassim may suggest to this party now. Only these exact texts are sent as Jassim drafts. */
/** Spoken commands Jassim offers as buttons; they are commands, never sent as message text. */
export const DEAL_AGREEMENT_COMMANDS = { CONFIRM: "أؤكد الاتفاق", PICKUP: "جهّز اتفاق استلام", DELIVERY: "جهّز اتفاق توصيل" } as const;
export type DealCommandSuggestion = { text: string; kind: "AGREEMENT_CONFIRM" | "AGREEMENT_PROPOSE" };

export function dealSuggestions(input: { role: Role; open: boolean; awaitingMe: boolean; thread: ThreadMessage[]; actorId: string; availableQuantity: number | null }): DealSuggestion[] {
  if (!input.open) return [];
  if (input.role === "BUYER") {
    const asked = new Set(input.thread.filter((row) => row.senderId === input.actorId).flatMap((row) => dealTopics(row.body)));
    return (Object.keys(DEAL_QUICK_ASKS) as DealTopic[])
      .filter((topic) => !asked.has(topic))
      .map((topic) => ({ text: DEAL_QUICK_ASKS[topic], topic, role: "BUYER" as const }));
  }
  if (!input.awaitingMe) return [];
  const lastIncoming = [...input.thread].reverse().find((row) => row.senderId !== input.actorId);
  const topics = lastIncoming ? dealTopics(lastIncoming.body) : [];
  const outOfStock = input.availableQuantity === 0;
  const picked = SELLER_REPLIES.filter((reply) => (reply.topic === "GENERAL" || topics.includes(reply.topic)) && !(reply.requiresStock && outOfStock));
  return picked.slice(0, 4).map((reply) => ({ text: reply.text, topic: reply.topic, role: "SELLER" as const }));
}

const hours = (ms: number) => Math.max(1, Math.round(ms / 3_600_000));
const ago = (ms: number) => (ms < DAY_MS ? `${hours(ms)} ساعة` : `${Math.round(ms / DAY_MS)} يوم`);

/** The deal block of one party's view: expiry, closure, current offer, summary and suggestions. */
export async function dealThreadView(row: InquiryRow, actorId: string, market: { minorUnitScale: number; currencyCode: string }, now = new Date()) {
  const role: Role = row.sellerId === actorId ? "SELLER" : "BUYER";
  const counterpart = role === "BUYER" ? "البائع" : "المشتري";
  const open = isOpen(row);
  const awaitingMe = (role === "SELLER" && row.status === "AWAITING_SELLER") || (role === "BUYER" && row.status === "AWAITING_BUYER");
  const thread: (ThreadMessage & { id: string })[] = await db
    .select({ id: messages.id, senderId: messages.senderId, body: messages.body, createdAt: messages.createdAt, metadata: messages.metadata })
    .from(messages)
    .where(eq(messages.conversationId, row.threadConversationId))
    .orderBy(messages.createdAt)
    .limit(60);
  const [closedEvent] = open ? [] : await db
    .select({ detail: marketplaceInquiryEvents.detail, eventType: marketplaceInquiryEvents.eventType })
    .from(marketplaceInquiryEvents)
    .where(and(eq(marketplaceInquiryEvents.inquiryId, row.id), inArray(marketplaceInquiryEvents.eventType, ["INQUIRY_CLOSED", "INQUIRY_BLOCKED"])))
    .orderBy(desc(marketplaceInquiryEvents.createdAt))
    .limit(1);
  const closedReason: DealCloseReason | null = open ? null
    : row.status === "BLOCKED" ? "PARTY_BLOCKED"
      : (["IDLE_EXPIRED", "LISTING_ENDED", "PARTY_CLOSED", "AGREED"] as const).find((reason) => reason === closedEvent?.detail?.reason) ?? "PARTY_CLOSED";
  const [negotiation] = await db
    .select()
    .from(negotiations)
    .where(and(eq(negotiations.listingId, row.listingId), eq(negotiations.buyerId, row.buyerId)))
    .orderBy(desc(negotiations.updatedAt))
    .limit(1);
  const amountMinor = negotiation ? (negotiation.agreedAmountMinor ?? negotiation.counterAmountMinor ?? negotiation.offerAmountMinor) : null;
  const offerLabels: Record<string, string> = { OPEN: "عرض المشتري بانتظار رد البائع", COUNTERED: "عرض مضاد من البائع بانتظار المشتري", ACCEPTED: "تم الاتفاق على السعر", REJECTED: "رُفض العرض", WITHDRAWN: "سُحب العرض", EXPIRED: "انتهت مهلة العرض" };
  const offer = negotiation && amountMinor !== null
    ? { status: negotiation.status, statusLabel: offerLabels[negotiation.status] ?? negotiation.status, amountLabel: formatMinorAmount(amountMinor, market.minorUnitScale, negotiation.currencyCode) }
    : null;
  const [listing] = await db.select({ inventoryMode: offers.inventoryMode, availableQuantity: offers.availableQuantity, reservedQuantity: offers.reservedQuantity }).from(offers).where(eq(offers.id, row.listingId));
  const availableQuantity = listing?.inventoryMode === "LIMITED" ? Math.max(0, (listing.availableQuantity ?? 0) - listing.reservedQuantity) : null;

  const expiresAt = open ? new Date(row.lastMessageAt.getTime() + IDLE_MS) : null;
  const daysLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS)) : null;
  const last = thread.at(-1);
  const askedTopics = [...new Set(thread.filter((message) => message.senderId === row.buyerId).flatMap((message) => dealTopics(message.body)))];
  const topicNames: Record<DealTopic, string> = { AVAILABILITY: "التوفر", PHOTOS: "الصور", PICKUP: "مكان الاستلام", DELIVERY: "التوصيل" };
  const summary = [
    thread.length ? `${thread.length} رسالة منذ ${ago(now.getTime() - thread[0]!.createdAt.getTime())}.` : "لا رسائل بعد.",
    open && last ? (awaitingMe ? `بانتظار ردك منذ ${ago(now.getTime() - last.createdAt.getTime())}.` : `بانتظار رد ${counterpart} منذ ${ago(now.getTime() - last.createdAt.getTime())}.`) : null,
    askedTopics.length ? `سأل المشتري عن: ${askedTopics.map((topic) => topicNames[topic]).join("، ")}.` : null,
    offer ? `السعر: ${offer.statusLabel} (${offer.amountLabel}).` : null,
  ].filter((line): line is string => Boolean(line));
  // PR-4: the latest agreement card in the thread and whether the other party confirmed it.
  const proposals = thread.filter((message) => message.metadata?.dealKind === "AGREEMENT");
  const latestProposal = proposals.at(-1);
  const terms = parseAgreementTerms(latestProposal?.metadata?.agreement);
  const confirmed = latestProposal ? thread.some((message) => message.metadata?.dealKind === "AGREEMENT_CONFIRMED" && message.metadata?.agreementMessageId === latestProposal.id) : false;
  const proposerRole: Role | null = latestProposal ? (latestProposal.senderId === row.sellerId ? "SELLER" : "BUYER") : null;
  const agreement = latestProposal && terms ? {
    messageId: latestProposal.id,
    status: confirmed ? "CONFIRMED" as const : open ? "PROPOSED" as const : "CLOSED" as const,
    statusLabel: confirmed ? "أكّد الطرفان الاتفاق" : open ? (latestProposal.senderId === actorId ? `بانتظار تأكيد ${counterpart}` : "بانتظار تأكيدك") : "لم يُؤكد قبل إغلاق المحادثة",
    proposerLabel: proposerRole === role ? "أنت" : counterpart,
    ...agreementLabels(terms),
    note: AGREEMENT_NOTE,
    canConfirm: open && !confirmed && latestProposal.senderId !== actorId,
  } : null;
  const commands: DealCommandSuggestion[] = !open ? []
    : agreement?.canConfirm ? [{ text: DEAL_AGREEMENT_COMMANDS.CONFIRM, kind: "AGREEMENT_CONFIRM" }]
      : !agreement || agreement.status !== "PROPOSED" ? (offer?.status === "ACCEPTED" || thread.length >= 2
        ? [{ text: DEAL_AGREEMENT_COMMANDS.PICKUP, kind: "AGREEMENT_PROPOSE" as const }, { text: DEAL_AGREEMENT_COMMANDS.DELIVERY, kind: "AGREEMENT_PROPOSE" as const }]
        : [])
        : [];
  const photos = thread.filter((message) => typeof message.metadata?.photoPath === "string");
  const myPhotos = photos.filter((message) => message.senderId === actorId).length;
  if (agreement) summary.push(`الاتفاق: ${agreement.statusLabel} (${agreement.quantityLabel} × ${agreement.unitLabel}، ${agreement.handoverLabel}).`);
  return {
    open,
    agreement,
    commands,
    photo: { canSend: open && myPhotos < 1, hint: open && myPhotos < 1 ? "لإرسال صورة: أرفق صورة واحدة هنا واكتب «أرسل له هذه الصورة». تُفحص قبل الإرسال ولا تُرسل إن ظهر فيها رقم أو رابط." : null },
    expiresAt: expiresAt?.toISOString() ?? null,
    daysLeft,
    expiryLabel: open ? `محادثة مؤقتة: تُغلق تلقائيًا بعد ${DEAL_THREAD_IDLE_DAYS} يومًا بلا رسائل (متبقٍ ${daysLeft} يوم).` : null,
    closedReason,
    closedLabel: closedReason ? DEAL_CLOSE_LABELS[closedReason] : null,
    offer,
    summary,
    suggestions: dealSuggestions({ role, open, awaitingMe, thread, actorId, availableQuantity }),
    privacyNote: "الأرقام لا تظهر هنا. يتواصل الطرفان عبر جاسم حتى يوافق كل منهما صراحة على مشاركة رقمه.",
  };
}
export { AGREEMENT_CONFIRMATION_TEXT };
export type DealThreadView = Awaited<ReturnType<typeof dealThreadView>>;

/**
 * A price typed into a message: the amount to offer through the negotiation authority instead.
 * The number next to a price cue («بمبلغ 100», «أعطيك 80», «25 دينار») wins; a lone number is taken
 * as is; several numbers with no cue («50 قطعة … 100») are ambiguous and give nothing.
 */
export function priceInText(text: string): number | undefined {
  const ascii = text.replace(/[٠-٩]/gu, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
  const cued =
    ascii.match(new RegExp(String.raw`(?:بمبلغ|بسعر|ب\s*سعر|[اأ]عطيك|[اأ]عطيه|[اأ]دفع(?:لك)?)\s*(?:بـ?\s*)?${NUMBER}`, "u"))?.[1] ??
    ascii.match(new RegExp(String.raw`${NUMBER}\s*(?:دينار|دنانير|jod|kwd|ريال|sar)`, "iu"))?.[1];
  const all = ascii.match(/\d+(?:[.,]\d+)?/gu) ?? [];
  const raw = cued ?? (all.length === 1 ? all[0] : undefined);
  const value = raw ? Number(raw.replace(",", ".")) : NaN;
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
