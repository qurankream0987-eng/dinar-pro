/**
 * P2.1b — contact details inside an order travel only with their owner's explicit, separate consent
 * (owner decision 04/12). Applies to both parties and to every channel (phone, WhatsApp).
 *
 *   - Never implied: not by a number chosen in a listing draft or form, not by placing an order, not
 *     by the seller accepting it, not by agreeing a payment method or the deal terms.
 *   - Explicit and informed: the party sees exactly which number and which channels will be shown,
 *     to whom (the other party of this order only, by name) and when, then confirms. Stored on the
 *     order with a server timestamp (`orders.data.contactConsent.{BUYER|SELLER}`); no migration.
 *   - Withdrawable at any time; the other party stops seeing it on the next read.
 *   - The seller's product-card consent (`offers.data.contactSharing`, P2.1) is separate: it shows
 *     the number on the listing to signed-in buyers and never implies this order consent, nor the
 *     reverse (owner decision 2026-12-04). Each is reviewed, granted and withdrawn on its own.
 *   - Shown only after the seller accepted the order and while it is live or completed normally;
 *     never to a stranger, a guest, the model as free text, or after cancellation.
 *   - Consent is not verification: a number is labelled verified only when it is the account's own
 *     verified number.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, orders, users } from "@workspace/db";

export type PartyRole = "BUYER" | "SELLER";
export const OrderContactConsentSchema = z.object({ phone: z.boolean(), whatsapp: z.boolean(), grantedAt: z.string().max(40) }).strict();
export type OrderContactConsent = z.infer<typeof OrderContactConsentSchema>;

/** Statuses in which a party may grant consent (withdrawal is always allowed). */
const GRANT_STATUSES = new Set(["CREATED", "PAYMENT_PENDING", "ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED", "BUYER_CONFIRMED"]);

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

/** A party's stored consent for this order, or undefined (absent, malformed or empty is never consent). */
export function orderContactConsentOf(data: unknown, role: PartyRole): OrderContactConsent | undefined {
  const raw = (data as { contactConsent?: Record<string, unknown> } | null | undefined)?.contactConsent?.[role];
  const parsed = OrderContactConsentSchema.safeParse(raw);
  return parsed.success && (parsed.data.phone || parsed.data.whatsapp) ? parsed.data : undefined;
}

export const orderReference = (orderId: string) => orderId.replace(/-/g, "").slice(0, 8).toUpperCase();

/** Exactly what the party would share, with whom — shown before they confirm. */
export function consentPreviewText(input: { number: string | null; phoneVerified: boolean; phone: boolean; whatsapp: boolean; recipientRole: PartyRole; recipientName: string; orderId: string }) {
  const channels = input.phone && input.whatsapp ? "رقمك للاتصال وواتساب" : input.whatsapp ? "رقمك على واتساب" : "رقمك للاتصال";
  const who = `${input.recipientRole === "SELLER" ? "البائع" : "المشتري"} «${input.recipientName}»`;
  return `سيظهر ${channels} (${input.number ?? "—"}${input.phoneVerified ? "" : "، رقم غير متحقق منه"}) لـ${who} في الطلب ${orderReference(input.orderId)} فقط، بعد قبول البائع للطلب وما دام الطلب قائمًا. لا يظهر لغيره ولا في الإعلانات، ويمكنك إيقاف المشاركة في أي وقت.`;
}

/**
 * Grant or withdraw a party's consent for one order. `confirmed` must be true for a grant: the
 * caller has shown the preview (what, to whom) and the party confirmed it.
 */
export async function setOrderContactConsent(input: { actorId: string; orderId: string; marketId: string; phone: boolean; whatsapp: boolean; confirmed: boolean }) {
  const grant = input.phone || input.whatsapp;
  if (grant && !input.confirmed) throw fail(400, "تحتاج المشاركة إلى تأكيدك الصريح بعد مراجعة ما سيظهر ولمن.", "CONSENT_CONFIRMATION_REQUIRED");
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update").limit(1);
    if (!order || order.marketId !== input.marketId || (order.buyerId !== input.actorId && order.sellerId !== input.actorId)) throw fail(404, "الطلب غير موجود", "ORDER_NOT_FOUND");
    const role: PartyRole = order.buyerId === input.actorId ? "BUYER" : "SELLER";
    if (grant && !GRANT_STATUSES.has(order.status)) throw fail(409, "لا يمكن مشاركة بيانات التواصل في طلب مغلق.", "ORDER_CLOSED");
    if (grant) {
      const [me] = await tx.select({ phone: users.normalizedPhone }).from(users).where(eq(users.id, input.actorId));
      if (!me?.phone) throw fail(409, "لا يوجد رقم هاتف في حسابك لمشاركته.", "NO_PHONE");
    }
    const previous = (order.data as { contactConsent?: Record<string, unknown> }).contactConsent ?? {};
    const existing = orderContactConsentOf(order.data, role);
    const unchanged = existing && existing.phone === input.phone && existing.whatsapp === input.whatsapp;
    const next: Record<string, unknown> = { ...previous };
    if (grant) next[role] = { phone: input.phone, whatsapp: input.whatsapp, grantedAt: unchanged ? existing!.grantedAt : new Date().toISOString() };
    else delete next[role];
    const data = { ...(order.data as object), contactConsent: next };
    await tx.update(orders).set({ data, updatedAt: new Date() }).where(and(eq(orders.id, order.id)));
    return { orderId: order.id, role, consent: grant ? (next[role] as OrderContactConsent) : null };
  });
}
