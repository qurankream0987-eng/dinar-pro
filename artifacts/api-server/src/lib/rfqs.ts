/**
 * Requests for quotes (batch 1). A buyer sends one request (what, how many, details) to the
 * sellers of up to five published listings in the active market; each seller answers once with a
 * quote (unit price in the market currency, quantity, note, validity) or declines, and the buyer
 * compares the quotes. No order, payment or contact detail comes from an RFQ: the buyer follows
 * up through the existing contact and inquiry flows. Every read and write checks that the actor
 * is the buyer or one of the addressed sellers; anyone else gets 404.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, offers, rfqRecipients, rfqs, users } from "@workspace/db";
import { parseListingPriceMinor } from "./listing-management";
import { formatMinorAmount } from "./offer-metadata";
import { inactiveBusinessListingIds } from "./marketplace-listings";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

export const RFQ_MAX_SUPPLIERS = 5;
const RFQ_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
const notFound = () => fail(404, "طلب عروض الأسعار غير موجود", "RFQ_NOT_FOUND");
const isOpen = (rfq: { status: string; expiresAt: Date }, now: Date) => rfq.status === "OPEN" && rfq.expiresAt.getTime() > now.getTime();

export async function createRfq(input: { buyerId: string; market: Market; title: string; details: string; quantity: number; listingIds: string[]; now?: Date }) {
  const now = input.now ?? new Date();
  const listingIds = [...new Set(input.listingIds)];
  if (!listingIds.length) throw fail(400, "اختر إعلانًا واحدًا على الأقل لإرسال الطلب إلى بائعه.", "RFQ_NO_SUPPLIERS");
  if (listingIds.length > RFQ_MAX_SUPPLIERS) throw fail(400, `يمكن إرسال الطلب إلى ${RFQ_MAX_SUPPLIERS} موردين كحد أقصى.`, "RFQ_TOO_MANY_SUPPLIERS");
  const inactive = await inactiveBusinessListingIds(input.market.id);
  const rows = await db
    .select({ id: offers.id, sellerId: offers.sellerId, status: offers.status, marketId: offers.marketId, sellerStatus: users.status })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(inArray(offers.id, listingIds));
  const usable = rows.filter((row) => row.status === "PUBLISHED" && row.marketId === input.market.id && row.sellerStatus === "ACTIVE" && !inactive.has(row.id));
  if (usable.length !== listingIds.length) throw fail(404, "أحد الإعلانات المختارة غير متاح في سوقك الحالي.", "RFQ_LISTING_UNAVAILABLE");
  if (usable.some((row) => row.sellerId === input.buyerId)) throw fail(409, "لا ترسل طلب عروض أسعار إلى إعلاناتك أنت.", "RFQ_OWN_LISTING");
  // One copy per seller, pointing at the first listing chosen from them.
  const bySeller = new Map<string, string>();
  for (const id of listingIds) {
    const row = usable.find((item) => item.id === id)!;
    if (!bySeller.has(row.sellerId)) bySeller.set(row.sellerId, row.id);
  }
  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(rfqs).values({ id, buyerId: input.buyerId, marketId: input.market.id, title: input.title, details: input.details, quantity: input.quantity, status: "OPEN", expiresAt: new Date(now.getTime() + RFQ_DAYS * DAY_MS) });
    await tx.insert(rfqRecipients).values(
      [...bySeller].map(([sellerId, listingId]) => ({ id: randomUUID(), rfqId: id, sellerId, listingId, status: "PENDING", currencyCode: input.market.currencyCode, minorUnitScale: input.market.minorUnitScale })),
    );
  });
  return buyerRfqView(input.buyerId, id, now);
}

function quoteView(row: typeof rfqRecipients.$inferSelect, now: Date) {
  const quoted = row.status === "QUOTED" && row.quoteUnitPriceMinor !== null && row.quoteQuantity !== null;
  return {
    status: row.status as "PENDING" | "QUOTED" | "DECLINED",
    listingId: row.listingId,
    ...(quoted
      ? {
          quote: {
            unitPrice: formatMinorAmount(row.quoteUnitPriceMinor!, row.minorUnitScale),
            total: formatMinorAmount(row.quoteUnitPriceMinor! * row.quoteQuantity!, row.minorUnitScale),
            quantity: row.quoteQuantity!,
            currencyCode: row.currencyCode,
            note: row.quoteNote,
            validUntil: row.quoteValidUntil?.toISOString() ?? null,
            expired: row.quoteValidUntil ? row.quoteValidUntil.getTime() <= now.getTime() : false,
          },
        }
      : {}),
    respondedAt: row.respondedAt?.toISOString() ?? null,
  };
}

function rfqHeader(rfq: typeof rfqs.$inferSelect, now: Date) {
  return {
    id: rfq.id,
    title: rfq.title,
    details: rfq.details,
    quantity: rfq.quantity,
    status: isOpen(rfq, now) ? ("OPEN" as const) : rfq.status === "OPEN" ? ("EXPIRED" as const) : ("CLOSED" as const),
    expiresAt: rfq.expiresAt.toISOString(),
    createdAt: rfq.createdAt.toISOString(),
  };
}

/** The buyer's view: every addressed seller and their quote; the cheapest valid quote first. */
export async function buyerRfqView(buyerId: string, rfqId: string, now = new Date()) {
  const [rfq] = await db.select().from(rfqs).where(and(eq(rfqs.id, rfqId), eq(rfqs.buyerId, buyerId)));
  if (!rfq) throw notFound();
  const recipients = await db
    .select({ recipient: rfqRecipients, sellerName: users.displayName })
    .from(rfqRecipients)
    .innerJoin(users, eq(users.id, rfqRecipients.sellerId))
    .where(eq(rfqRecipients.rfqId, rfq.id));
  const rank = (row: typeof rfqRecipients.$inferSelect) => (row.status === "QUOTED" ? row.quoteUnitPriceMinor! : Number.MAX_SAFE_INTEGER);
  return {
    ...rfqHeader(rfq, now),
    suppliers: recipients
      .sort((a, b) => rank(a.recipient) - rank(b.recipient))
      .map(({ recipient, sellerName }) => ({ sellerName, ...quoteView(recipient, now) })),
  };
}

export async function listBuyerRfqs(buyerId: string, market: Market, now = new Date()) {
  const rows = await db.select().from(rfqs).where(and(eq(rfqs.buyerId, buyerId), eq(rfqs.marketId, market.id))).orderBy(desc(rfqs.createdAt)).limit(20);
  return Promise.all(rows.map((row) => buyerRfqView(buyerId, row.id, now)));
}

/** The seller's inbox: requests addressed to them, without the buyer's identity. */
export async function sellerRfqInbox(sellerId: string, market: Market, now = new Date()) {
  const rows = await db
    .select({ rfq: rfqs, recipient: rfqRecipients })
    .from(rfqRecipients)
    .innerJoin(rfqs, eq(rfqs.id, rfqRecipients.rfqId))
    .where(and(eq(rfqRecipients.sellerId, sellerId), eq(rfqs.marketId, market.id)))
    .orderBy(desc(rfqRecipients.createdAt))
    .limit(30);
  return rows.map(({ rfq, recipient }) => ({ ...rfqHeader(rfq, now), response: quoteView(recipient, now) }));
}

async function sellerCopy(rfqId: string, sellerId: string, now: Date) {
  const [row] = await db
    .select({ rfq: rfqs, recipient: rfqRecipients })
    .from(rfqRecipients)
    .innerJoin(rfqs, eq(rfqs.id, rfqRecipients.rfqId))
    .where(and(eq(rfqRecipients.rfqId, rfqId), eq(rfqRecipients.sellerId, sellerId)));
  if (!row) throw notFound();
  if (!isOpen(row.rfq, now)) throw fail(409, "هذا الطلب مغلق أو منتهٍ؛ لا يقبل ردودًا جديدة.", "RFQ_CLOSED");
  if (row.recipient.status !== "PENDING") throw fail(409, "رددت على هذا الطلب من قبل.", "RFQ_ALREADY_ANSWERED");
  return row;
}

export async function quoteRfq(input: { rfqId: string; sellerId: string; unitPrice: string; quantity?: number; note?: string | null; validDays?: number; now?: Date }) {
  const now = input.now ?? new Date();
  const { rfq, recipient } = await sellerCopy(input.rfqId, input.sellerId, now);
  let priceMinor: number;
  try {
    priceMinor = parseListingPriceMinor(input.unitPrice, recipient.currencyCode);
  } catch {
    throw fail(400, "سعر العرض غير صالح لعملة السوق.", "RFQ_PRICE_INVALID");
  }
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 1) throw fail(400, "سعر العرض غير صالح لعملة السوق.", "RFQ_PRICE_INVALID");
  const quantity = input.quantity ?? rfq.quantity;
  if (!Number.isSafeInteger(priceMinor * quantity)) throw fail(400, "قيمة العرض كبيرة جدًا.", "RFQ_PRICE_INVALID");
  const updated = await db
    .update(rfqRecipients)
    .set({ status: "QUOTED", quoteUnitPriceMinor: priceMinor, quoteQuantity: quantity, quoteNote: input.note?.trim() || null, quoteValidUntil: new Date(now.getTime() + (input.validDays ?? 7) * DAY_MS), respondedAt: now })
    .where(and(eq(rfqRecipients.id, recipient.id), eq(rfqRecipients.status, "PENDING")))
    .returning();
  if (!updated.length) throw fail(409, "رددت على هذا الطلب من قبل.", "RFQ_ALREADY_ANSWERED");
  return { ...rfqHeader(rfq, now), response: quoteView(updated[0]!, now) };
}

export async function declineRfq(input: { rfqId: string; sellerId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const { rfq, recipient } = await sellerCopy(input.rfqId, input.sellerId, now);
  const updated = await db
    .update(rfqRecipients)
    .set({ status: "DECLINED", respondedAt: now })
    .where(and(eq(rfqRecipients.id, recipient.id), eq(rfqRecipients.status, "PENDING")))
    .returning();
  if (!updated.length) throw fail(409, "رددت على هذا الطلب من قبل.", "RFQ_ALREADY_ANSWERED");
  return { ...rfqHeader(rfq, now), response: quoteView(updated[0]!, now) };
}

export async function closeRfq(buyerId: string, rfqId: string, now = new Date()) {
  const updated = await db.update(rfqs).set({ status: "CLOSED", updatedAt: now }).where(and(eq(rfqs.id, rfqId), eq(rfqs.buyerId, buyerId))).returning({ id: rfqs.id });
  if (!updated.length) throw notFound();
  return buyerRfqView(buyerId, rfqId, now);
}
