import { and, eq, inArray } from "drizzle-orm";
import { db, offers, orders, users } from "@workspace/db";
import { contactSharingOf } from "./listing-contact-consent";
import { orderContactConsentOf } from "./order-contact-consent";

export type SellerContactRelease = {
  orderId: string;
  contacts: { listingTitle: string; phone: string }[];
};

/**
 * Read-only, buyer-only contact gate. A simulated card intent is never proof
 * of payment; this release path currently authorizes confirmed cash orders only.
 * P2.1b: a number chosen in the listing draft or form is the number shown, never consent. It is
 * released only with the seller's explicit consent — for this order (order-contact-consent.ts)
 * or the reviewed product-card consent on that listing.
 */
export async function getAuthorizedSellerContacts(input: {
  actorId: string;
  orderId: string;
  marketId: string;
  now?: Date;
}): Promise<SellerContactRelease | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, input.orderId))
    .limit(1);
  if (
    !order ||
    order.buyerId !== input.actorId ||
    order.marketId !== input.marketId ||
    !["CREATED", "ACCEPTED", "SELLER_MARKED_DELIVERED", "COMPLETED"].includes(order.status) ||
    (order.status === "CREATED" &&
      (!order.reservationExpiresAt ||
        order.reservationExpiresAt <= (input.now ?? new Date()))) ||
    order.data.selectedPaymentMethod !== "CASH_DIRECT"
  ) return null;

  const items = Array.isArray(order.data.items) ? order.data.items : [];
  const listingIds = [...new Set(items.map((item: any) => item?.listingId).filter((id: unknown): id is string => typeof id === "string"))];
  if (!listingIds.length) return null;
  const contactOffers = await db
    .select({ offer: offers, sellerStatus: users.status, sellerPhone: users.normalizedPhone })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(and(
      inArray(offers.id, listingIds),
      eq(offers.sellerId, order.sellerId),
      eq(offers.marketId, order.marketId),
    ));
  const byId = new Map(contactOffers.map(({ offer, sellerStatus, sellerPhone }) => [offer.id, { offer, sellerStatus, sellerPhone }]));
  const orderConsent = orderContactConsentOf(order.data, "SELLER");
  const contacts = items.flatMap((item: any) => {
    const row = typeof item?.listingId === "string" ? byId.get(item.listingId) : undefined;
    const listingConsent = row ? contactSharingOf(row.offer.data) : undefined;
    const consented = Boolean(orderConsent) || Boolean(listingConsent?.grantedAt && (listingConsent.phone || listingConsent.whatsapp));
    const chosen = typeof row?.offer.data.contactPhone === "string" ? row.offer.data.contactPhone.trim() : "";
    const phone = row?.sellerStatus === "ACTIVE" && consented ? chosen || row.sellerPhone || "" : "";
    return phone
      ? [{ listingTitle: String(item.listingTitle ?? ""), phone }]
      : [];
  });
  const unique = [...new Map(contacts.map((contact) => [contact.phone, contact])).values()];
  return unique.length ? { orderId: order.id, contacts: unique } : null;
}
