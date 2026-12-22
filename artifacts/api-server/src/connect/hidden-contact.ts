/**
 * Jassim Connect G6 (2026-12-22): hidden contact. The customer and the business that serves them talk
 * inside the app without either seeing the other's number.
 *
 *   - A business with its own contact channel (a MESSAGE tool it opened to customers) is used through
 *     the same confirmation as any tool.
 *   - Otherwise Jassim relays text through the request itself: the customer writes in the conversation,
 *     the business reads and answers on its request link, and its answer appears in the customer's
 *     conversation. Neither side receives a phone number, email, account or conversation id.
 *   - Digits that look like a phone number and emails are masked in both directions; a relay lives only
 *     while the request is open, and each side is rate-limited.
 *   - A voice call inside the app needs a relay (TURN) provider: an owner decision, not built here.
 */
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { connectManualRequests, db, messages } from "@workspace/db";
import { byToken, storeOf } from "./manual-link";
import { connectError } from "./provider-registry";

export const RELAY_TO_BUSINESS = "CONNECT_RELAY_TO_BUSINESS";
export const RELAY_FROM_BUSINESS = "CONNECT_RELAY_FROM_BUSINESS";
const RELAY_PER_HOUR = 20;
const TEXT_MAX = 500;

/** Pure: phone-like digit runs and emails are masked, whatever their separators. */
export function maskContact(raw: string): { text: string; masked: boolean } {
  let masked = false;
  const text = raw
    .replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, () => ((masked = true), "[بريد مخفي]"))
    .replace(/(?:\+|00)?\d(?:[\s\-().]*\d){6,}/gu, () => ((masked = true), "[رقم مخفي]"))
    .slice(0, TEXT_MAX)
    .trim();
  return { text, masked };
}

async function relayCount(requestId: string, kind: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(sql`${messages.metadata} ->> 'requestId' = ${requestId}`, sql`${messages.metadata} ->> 'kind' = ${kind}`, gt(messages.createdAt, new Date(Date.now() - 60 * 60_000))));
  return row?.n ?? 0;
}

/** The person's open request that can carry a relay: newest first, optionally of one named business. */
export async function openRelayRequest(actorId: string, businessName?: string) {
  const rows = await db
    .select()
    .from(connectManualRequests)
    .where(and(eq(connectManualRequests.requesterId, actorId), eq(connectManualRequests.purpose, "REQUEST"), isNull(connectManualRequests.closedAt), gt(connectManualRequests.linkExpiresAt, new Date())))
    .orderBy(desc(connectManualRequests.createdAt))
    .limit(10);
  for (const row of rows) {
    if (!row.conversationId) continue;
    const store = await storeOf(row.partnerId);
    if (!businessName || store === businessName) return { row, store };
  }
  return null;
}

export type RelaySent = { status: "SENT"; store: string; text: string; masked: boolean } | { status: "NO_OPEN_REQUEST" } | { status: "RATE_LIMITED"; store: string };

/** Customer → business. The text is stored on the person's own conversation, nothing else is shared. */
export async function sendToBusiness(input: { actorId: string; text: string; businessName?: string }): Promise<RelaySent> {
  const open = await openRelayRequest(input.actorId, input.businessName);
  if (!open) return { status: "NO_OPEN_REQUEST" };
  if ((await relayCount(open.row.id, RELAY_TO_BUSINESS)) >= RELAY_PER_HOUR) return { status: "RATE_LIMITED", store: open.store };
  const { text, masked } = maskContact(input.text);
  if (!text) return { status: "NO_OPEN_REQUEST" };
  await db.insert(messages).values({
    id: randomUUID(),
    conversationId: open.row.conversationId!,
    senderId: null,
    actor: "ASSISTANT",
    body: `رسالتك إلى «${open.store}»: ${text}`,
    metadata: { kind: RELAY_TO_BUSINESS, requestId: open.row.id, text },
  });
  return { status: "SENT", store: open.store, text, masked };
}

export const RelayReplyInput = z.object({ text: z.string().trim().min(1).max(TEXT_MAX) }).strict();

/** Business → customer, through its request link only. */
export async function replyFromBusiness(token: string, raw: unknown) {
  const input = RelayReplyInput.parse(raw);
  const row = await byToken(db, token);
  if (row.purpose !== "REQUEST" || !row.conversationId) throw connectError(409, "RELAY_UNAVAILABLE", "لا يمكن مراسلة صاحب هذا الطلب");
  if ((await relayCount(row.id, RELAY_FROM_BUSINESS)) >= RELAY_PER_HOUR) throw connectError(429, "RATE_LIMITED", "رسائل كثيرة؛ حاول لاحقًا.");
  const { text, masked } = maskContact(input.text);
  const store = await storeOf(row.partnerId);
  await db.insert(messages).values({
    id: randomUUID(),
    conversationId: row.conversationId,
    senderId: null,
    actor: "ASSISTANT",
    body: `رسالة من «${store}»: ${text}`,
    metadata: { kind: RELAY_FROM_BUSINESS, requestId: row.id, text },
  });
  return { sent: true, masked };
}

/** The thread as the business sees it on its link: texts and times, never who wrote on the customer's side. */
export async function relayThreadByToken(token: string) {
  const row = await byToken(db, token);
  if (row.purpose !== "REQUEST") return { messages: [] };
  const rows = await db
    .select({ metadata: messages.metadata, createdAt: messages.createdAt })
    .from(messages)
    .where(and(sql`${messages.metadata} ->> 'requestId' = ${row.id}`, inArray(sql<string>`${messages.metadata} ->> 'kind'`, [RELAY_TO_BUSINESS, RELAY_FROM_BUSINESS])))
    .orderBy(messages.createdAt)
    .limit(50);
  return {
    messages: rows.map((item) => {
      const meta = item.metadata as { kind: string; text?: string };
      return { from: meta.kind === RELAY_FROM_BUSINESS ? ("BUSINESS" as const) : ("CUSTOMER" as const), text: String(meta.text ?? ""), at: item.createdAt.toISOString() };
    }),
  };
}
