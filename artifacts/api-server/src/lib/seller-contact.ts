/**
 * Contact-first release — «تواصل مع البائع» and the lightweight sale confirmation.
 *
 * Contact: a signed-in buyer (owner decision 05/12: the seller's consent covers registered buyers)
 * asks for a public, compliant listing's contact. The answer is the seller's consented numbers
 * (tel:), WhatsApp when consented, and whether a Jassim message is possible. Nothing is bought,
 * reserved or paid; the parties agree price, quantity, payment and delivery between themselves.
 *
 * Sale confirmation: the first contact opens one `sale_reports` row per (listing, buyer). Each
 * party later answers on its own — the buyer «هل اشتريت هذا المنتج؟», the seller «هل بعت هذا
 * المنتج؟». Only two YES answers read as REPORTED_BY_BOTH; one YES is only that party's statement;
 * different answers stay UNRESOLVED. It is never a completed order, a payment or proof of delivery.
 * The seller is never told who the buyer is (only that a Jassim buyer asked for contact on a date).
 */
import { acceptedPaymentsOf, type AcceptedPayments } from "./accepted-payments";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { db, offers, saleReports, users } from "@workspace/db";
import { consentedSellerContact } from "./listing-contact-consent";
import { listingImages, listingPublicPhones, publicListingCompliant } from "./publication-requirements";
import { inactiveBusinessListingIds } from "./marketplace-listings";
import { contactBlock } from "./merchant-policies/enforcement";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code, expose: true } : {}) });

export type SellerContactCard = {
  listingId: string;
  title: string;
  sellerName: string;
  unitPrice: string | null;
  currency: string;
  images: string[];
  phones: Array<{ e164: string; display: string }>;
  whatsapp: string | null;
  phoneVerified: boolean;
  /** Payment methods the seller declared (paid outside Jassim); absent when none were declared. */
  acceptedPayments?: AcceptedPayments;
  /** A Jassim message to the seller is possible (the existing inquiry thread). */
  canMessage: boolean;
  /** A thing someone can carry (not a service, a digital item, a car or a property). */
  carried: boolean;
  saleReportId: string;
};

async function publicContactListing(listingId: string, market: Market) {
  const [row] = await db
    .select({ offer: offers, seller: users })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(and(eq(offers.id, listingId), eq(offers.marketId, market.id)))
    .limit(1);
  if (!row || row.offer.status !== "PUBLISHED" || row.seller.status !== "ACTIVE" || !publicListingCompliant(row.offer, row.seller))
    throw fail(404, "العرض غير موجود", "LISTING_UNAVAILABLE");
  if ((await inactiveBusinessListingIds(market.id)).has(row.offer.id)) throw fail(404, "العرض غير موجود", "LISTING_UNAVAILABLE");
  return row;
}

function listingSummary(row: Awaited<ReturnType<typeof publicContactListing>>, market: Market) {
  const scale = market.minorUnitScale;
  const data = row.offer.data as { title?: unknown; fulfilmentType?: unknown };
  return {
    listingId: row.offer.id,
    title: typeof data.title === "string" ? data.title : "",
    carried: data.fulfilmentType === "PICKUP" || data.fulfilmentType === "DELIVERY",
    sellerName: row.seller.displayName,
    unitPrice: row.offer.unitPriceMinor === null ? null : (row.offer.unitPriceMinor / 10 ** scale).toFixed(scale),
    currency: market.currencyCode,
    images: listingImages(row.offer.data).slice(0, 6),
    ...(acceptedPaymentsOf(row.offer.data) ? { acceptedPayments: acceptedPaymentsOf(row.offer.data) } : {}),
  };
}

/** The listing's public contact for a signed-in buyer; records the contact for the later question. */
export async function revealSellerContact(input: { listingId: string; buyerId: string; market: Market; source?: "CONTACT_REVEAL" | "INQUIRY" }): Promise<SellerContactCard> {
  const row = await publicContactListing(input.listingId, input.market);
  if (row.offer.sellerId === input.buyerId) throw fail(409, "هذا عرضك؛ لا تحتاج إلى التواصل مع نفسك.", "OWN_LISTING");
  // G-12 in contact-first: a paused store or an out-of-stock listing with the merchant's message
  // withholds the number here exactly as on the offer page (kill switch DINAR_MERCHANT_POLICIES).
  const blocked = await contactBlock(row.offer);
  if (blocked) throw fail(409, blocked.message, blocked.code);
  const consented = consentedSellerContact({ data: row.offer.data, sellerId: row.offer.sellerId, seller: row.seller, viewerId: input.buyerId, countryCode: row.offer.marketId });
  const phones = listingPublicPhones(row.offer.data, row.seller, row.offer.marketId);
  if (!consented || !phones.length) throw fail(404, "العرض غير موجود", "LISTING_UNAVAILABLE");
  const id = randomUUID();
  await db
    .insert(saleReports)
    .values({ id, listingId: row.offer.id, marketId: row.offer.marketId, buyerId: input.buyerId, sellerId: row.offer.sellerId, source: input.source ?? "CONTACT_REVEAL" })
    .onConflictDoNothing();
  const [report] = await db.select({ id: saleReports.id }).from(saleReports).where(and(eq(saleReports.listingId, row.offer.id), eq(saleReports.buyerId, input.buyerId))).limit(1);
  return {
    ...listingSummary(row, input.market),
    phones,
    whatsapp: consented.whatsapp ? phones[0]!.e164 : null,
    phoneVerified: consented.phoneVerified,
    canMessage: true,
    saleReportId: report?.id ?? id,
  };
}

/**
 * Guest contact (owner decision 2026-12-20, option A, behind DINAR_GUEST_SELLER_CONTACT): a visitor
 * who is not signed in sees the seller's numbers only when the seller gave the separate visitor
 * consent. Otherwise the card names the seller and the listing without any number, and points to
 * asking Jassim about the product here, or a free sign-up to message the seller through Jassim.
 * Nothing is recorded about the visitor (no sale report, no identity).
 */
export type GuestSellerContactCard = Omit<SellerContactCard, "saleReportId" | "canMessage" | "carried"> & {
  canMessage: false;
  numbersShown: boolean;
  note: string | null;
};

export const GUEST_CONTACT_HIDDEN_NOTE =
  "البائع لم يسمح بإظهار رقمه للزوار. اسأل جاسم عن المنتج هنا، أو سجّل مجاناً لمراسلة البائع عبر جاسم.";

export async function revealSellerContactToGuest(input: { listingId: string; market: Market; withholdNumbers?: boolean }): Promise<GuestSellerContactCard> {
  const row = await publicContactListing(input.listingId, input.market);
  const blocked = await contactBlock(row.offer);
  if (blocked) throw fail(409, blocked.message, blocked.code);
  const consented = input.withholdNumbers
    ? undefined
    : consentedSellerContact({ data: row.offer.data, sellerId: row.offer.sellerId, seller: row.seller, viewerId: undefined, guestViewer: true, countryCode: row.offer.marketId });
  const phones = consented ? listingPublicPhones(row.offer.data, row.seller, row.offer.marketId) : [];
  const shown = Boolean(consented && phones.length);
  return {
    ...listingSummary(row, input.market),
    phones: shown ? phones : [],
    whatsapp: shown && consented!.whatsapp ? phones[0]!.e164 : null,
    phoneVerified: shown ? consented!.phoneVerified : false,
    canMessage: false,
    numbersShown: shown,
    note: shown ? null : GUEST_CONTACT_HIDDEN_NOTE,
  };
}

export type SaleReportRole = "BUYER" | "SELLER";
export type SaleReportStatus = "AWAITING_BOTH" | "AWAITING_BUYER" | "AWAITING_SELLER" | "REPORTED_BY_BOTH" | "DECLINED_BY_BOTH" | "UNRESOLVED";

export function saleReportStatus(row: Pick<typeof saleReports.$inferSelect, "buyerAnswer" | "sellerAnswer">): SaleReportStatus {
  const { buyerAnswer: b, sellerAnswer: s } = row;
  if (!b && !s) return "AWAITING_BOTH";
  if (!b) return "AWAITING_BUYER";
  if (!s) return "AWAITING_SELLER";
  if (b === "YES" && s === "YES") return "REPORTED_BY_BOTH";
  if (b === "NO" && s === "NO") return "DECLINED_BY_BOTH";
  return "UNRESOLVED";
}

export const SALE_STATUS_TEXT: Record<SaleReportStatus, string> = {
  AWAITING_BOTH: "لم يُجب أي طرف بعد",
  AWAITING_BUYER: "بانتظار إجابة المشتري",
  AWAITING_SELLER: "بانتظار إجابة البائع",
  REPORTED_BY_BOTH: "أفاد الطرفان بإتمام البيع (إفادة منهما، وليست تحققًا من الدفع أو الاستلام)",
  DECLINED_BY_BOTH: "أفاد الطرفان بعدم إتمام البيع",
  UNRESOLVED: "إجابتا الطرفين مختلفتان؛ تبقى الحالة غير محسومة",
};

export type SaleReportView = {
  id: string;
  role: SaleReportRole;
  listingId: string;
  title: string;
  question: string;
  myAnswer: "YES" | "NO" | null;
  status: SaleReportStatus;
  statusText: string;
  contactedOn: string;
};

function viewOf(row: typeof saleReports.$inferSelect, title: string, actorId: string): SaleReportView {
  const role: SaleReportRole = row.buyerId === actorId ? "BUYER" : "SELLER";
  const status = saleReportStatus(row);
  return {
    id: row.id,
    role,
    listingId: row.listingId,
    title,
    question: role === "BUYER" ? `هل اشتريت «${title}»؟` : `هل بعت «${title}» لمشترٍ تواصل معك عبر جاسم بتاريخ ${row.createdAt.toISOString().slice(0, 10)}؟`,
    myAnswer: (role === "BUYER" ? row.buyerAnswer : row.sellerAnswer) ?? null,
    status,
    statusText: SALE_STATUS_TEXT[status],
    contactedOn: row.createdAt.toISOString().slice(0, 10),
  };
}

/** The actor's own reports (as buyer or seller) in the market; `pending` keeps those awaiting the actor. */
export async function listSaleReports(input: { actorId: string; marketId: string; pending?: boolean; limit?: number }): Promise<SaleReportView[]> {
  const mine = or(eq(saleReports.buyerId, input.actorId), eq(saleReports.sellerId, input.actorId));
  const awaitingMe = or(and(eq(saleReports.buyerId, input.actorId), isNull(saleReports.buyerAnswer)), and(eq(saleReports.sellerId, input.actorId), isNull(saleReports.sellerAnswer)));
  const rows = await db
    .select({ report: saleReports, data: offers.data })
    .from(saleReports)
    .innerJoin(offers, eq(offers.id, saleReports.listingId))
    .where(and(eq(saleReports.marketId, input.marketId), input.pending ? awaitingMe! : mine!))
    .orderBy(desc(saleReports.createdAt))
    .limit(Math.min(input.limit ?? 20, 50));
  return rows.map(({ report, data }) => viewOf(report, typeof (data as { title?: unknown }).title === "string" ? (data as { title: string }).title : "", input.actorId));
}

/** One party's own answer. The role comes from the row, never from the caller; others get 404. */
export async function answerSaleReport(input: { reportId: string; actorId: string; marketId: string; answer: "YES" | "NO" }): Promise<SaleReportView> {
  if (input.answer !== "YES" && input.answer !== "NO") throw fail(400, "الإجابة نعم أو لا فقط", "ANSWER_INVALID");
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(saleReports).where(and(eq(saleReports.id, input.reportId), eq(saleReports.marketId, input.marketId))).for("update").limit(1);
    if (!row || (row.buyerId !== input.actorId && row.sellerId !== input.actorId)) throw fail(404, "السؤال غير موجود", "NOT_FOUND");
    const now = new Date();
    const patch = row.buyerId === input.actorId ? { buyerAnswer: input.answer, buyerAnsweredAt: now } : { sellerAnswer: input.answer, sellerAnsweredAt: now };
    const [updated] = await tx.update(saleReports).set({ ...patch, updatedAt: now }).where(eq(saleReports.id, row.id)).returning();
    const [offer] = await tx.select({ data: offers.data }).from(offers).where(eq(offers.id, row.listingId));
    const title = typeof (offer?.data as { title?: unknown } | undefined)?.title === "string" ? (offer!.data as { title: string }).title : "";
    return viewOf(updated!, title, input.actorId);
  });
}
