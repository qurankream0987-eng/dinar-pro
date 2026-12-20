/**
 * Deal thread PR-5: reminders and the seller's response time (DINAR_DEAL_THREAD).
 *
 * Reminders are in-app first: a short Jassim message with the thread card in the waiting party's
 * own conversation, then a generic push (DINAR_PUSH). Each reminder's message id is derived from the
 * thread and its last message, so a sweep that runs again, or on two servers, sends it once:
 *   - REPLY: 24 hours after a message that is still unanswered, to the party it waits for;
 *   - EXPIRING: two days before the 14-day idle closure, to both parties.
 * No new table, no model call, never the other party's words or numbers.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, gt, or, desc } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, conversations, db, marketplaceInquiries, messages, offers } from "@workspace/db";
import { DEAL_THREAD_IDLE_DAYS, dealThreadEnabled } from "./deal-thread";
import { deliveryConversation } from "./inquiries";
import { sendDealPush, type DealPushTemplate } from "./deal-push";

const HOUR = 3_600_000;
export const DEAL_REPLY_REMINDER_HOURS = 24;
export const DEAL_EXPIRY_WARNING_DAYS = 2;
const OPEN = ["AWAITING_SELLER", "AWAITING_BUYER"];

type InquiryRow = typeof marketplaceInquiries.$inferSelect;

async function remind(row: InquiryRow, recipientId: string, kind: "REPLY" | "EXPIRING", now: Date): Promise<boolean> {
  const messageId = `deal-${kind.toLowerCase()}-${row.id}-${row.lastMessageAt.getTime()}-${recipientId === row.sellerId ? "s" : "b"}`;
  const [listing] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, row.listingId));
  const title = typeof listing?.data.title === "string" ? listing.data.title : "الإعلان";
  const inserted = await db.transaction(async (tx) => {
    const preferred = recipientId === row.sellerId ? row.sellerConversationId : row.buyerConversationId;
    const conversationId = await deliveryConversation(tx, recipientId, row.marketId, preferred);
    const body = kind === "REPLY"
      ? `تذكير: ${recipientId === row.sellerId ? "مشترٍ" : "البائع"} بانتظار ردك بخصوص «${title}» منذ ${DEAL_REPLY_REMINDER_HOURS} ساعة. اكتب ردك هنا؛ لن يُرسل شيء قبل موافقتك.`
      : `تنبيه: محادثة الصفقة بخصوص «${title}» ستُغلق تلقائيًا بعد ${DEAL_EXPIRY_WARNING_DAYS} يوم إن لم يكتب أحد. أي رسالة منكما تمدها ${DEAL_THREAD_IDLE_DAYS} يومًا.`;
    const [message] = await tx
      .insert(messages)
      .values({ id: messageId, conversationId, actor: "ASSISTANT", body, contentType: "TEXT", metadata: { inquiryDelivery: true, inquiryId: row.id, dealReminder: kind } })
      .onConflictDoNothing()
      .returning({ id: messages.id });
    if (!message) return false;
    const resultSetId = randomUUID();
    await tx.insert(aiResultSets).values({
      id: resultSetId,
      conversationId,
      marketId: row.marketId,
      messageId,
      query: { kind: "INQUIRY", ownerId: recipientId, view: "STATUS", inquiryId: row.id },
      resourceIds: [row.id],
      expiresAt: new Date(now.getTime() + 30 * 24 * HOUR),
    });
    await tx.insert(aiUiBlocks).values({
      id: randomUUID(),
      conversationId,
      messageId,
      blockType: "SURFACE",
      version: 1,
      payload: { resultSetId, resourceIds: [row.id], listings: [], surface: "INQUIRY_STATUS", inquiry: { view: "STATUS", inquiryId: row.id } },
      ordinal: 0,
    });
    await tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, conversationId));
    return true;
  });
  if (inserted) void sendDealPush(recipientId, (kind === "REPLY" ? "DEAL_REMINDER" : "DEAL_EXPIRING") satisfies DealPushTemplate, row.id);
  return inserted;
}

/** One pass; safe to run every minute. Returns the reminders sent. */
export async function sweepDealReminders(now = new Date(), limit = 100): Promise<number> {
  if (!dealThreadEnabled()) return 0;
  const replyCutoff = new Date(now.getTime() - DEAL_REPLY_REMINDER_HOURS * HOUR);
  const expiryCutoff = new Date(now.getTime() - (DEAL_THREAD_IDLE_DAYS - DEAL_EXPIRY_WARNING_DAYS) * 24 * HOUR);
  const closeCutoff = new Date(now.getTime() - DEAL_THREAD_IDLE_DAYS * 24 * HOUR);
  const due = await db
    .select()
    .from(marketplaceInquiries)
    .where(and(inArray(marketplaceInquiries.status, OPEN), lt(marketplaceInquiries.lastMessageAt, replyCutoff), gt(marketplaceInquiries.lastMessageAt, closeCutoff)))
    .orderBy(marketplaceInquiries.lastMessageAt)
    .limit(limit);
  let sent = 0;
  for (const row of due) {
    const waiting = row.status === "AWAITING_SELLER" ? row.sellerId : row.buyerId;
    if (await remind(row, waiting, "REPLY", now)) sent += 1;
    if (row.lastMessageAt < expiryCutoff) {
      if (await remind(row, row.buyerId, "EXPIRING", now)) sent += 1;
      if (await remind(row, row.sellerId, "EXPIRING", now)) sent += 1;
    }
  }
  return sent;
}

/**
 * The seller's own response time over the last 30 days: for each buyer message that started a wait,
 * the time to the seller's next message in the same thread. Shown to the seller only.
 */
export async function sellerResponseTime(sellerId: string, marketId: string, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 24 * HOUR);
  const threads = await db
    .select({ id: marketplaceInquiries.id, conversationId: marketplaceInquiries.threadConversationId, buyerId: marketplaceInquiries.buyerId })
    .from(marketplaceInquiries)
    .where(and(eq(marketplaceInquiries.sellerId, sellerId), eq(marketplaceInquiries.marketId, marketId), gt(marketplaceInquiries.lastMessageAt, since)))
    .orderBy(desc(marketplaceInquiries.lastMessageAt))
    .limit(50);
  if (!threads.length) return { replies: 0, medianHours: null as number | null, label: "لا توجد محادثات خلال آخر 30 يومًا." };
  const rows = await db
    .select({ conversationId: messages.conversationId, senderId: messages.senderId, createdAt: messages.createdAt })
    .from(messages)
    .where(and(inArray(messages.conversationId, threads.map((thread) => thread.conversationId)), gt(messages.createdAt, since), or(eq(messages.senderId, sellerId), inArray(messages.senderId, threads.map((thread) => thread.buyerId)))))
    .orderBy(messages.createdAt)
    .limit(2000);
  const waits: number[] = [];
  const startedAt = new Map<string, number>();
  for (const row of rows) {
    if (row.senderId === sellerId) {
      const start = startedAt.get(row.conversationId);
      if (start !== undefined) waits.push(row.createdAt.getTime() - start);
      startedAt.delete(row.conversationId);
    } else if (!startedAt.has(row.conversationId)) startedAt.set(row.conversationId, row.createdAt.getTime());
  }
  if (!waits.length) return { replies: 0, medianHours: null, label: "لم ترد بعد على رسائل المشترين خلال آخر 30 يومًا." };
  const sorted = waits.sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const hours = Math.round((median / HOUR) * 10) / 10;
  const human = median < HOUR ? `أقل من ساعة` : hours < 24 ? `نحو ${Math.round(hours)} ساعة` : `نحو ${Math.round(hours / 24)} يوم`;
  return { replies: waits.length, medianHours: hours, label: `زمن ردك المعتاد: ${human} (${waits.length} رد خلال آخر 30 يومًا). يراه أنت فقط.` };
}
