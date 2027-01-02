/**
 * Direct orders (owner decision 2026-12-26, DINAR_DIRECT_ORDERS, off by default): the whole purchase
 * in one conversation card. The buyer confirms quantity, place, phone and how they will pay; the
 * seller accepts or declines; both follow the same card until the handover.
 *
 * Nothing here is a new authority. The price, stock and reservation come from the marketplace
 * checkout, the place from lib/delivery, the payment steps from lib/deal-payments and the handover
 * from lib/order-closure. Jassim takes no money: cash on handover, or the seller's own CliQ.
 */
import { openDirectOrder } from "./open-direct-order";
import { cardQuantity, quickBuyEnabled } from "../ai/quick-buy";
import { placeLine } from "../ai/places";
import { and, eq, inArray, sql } from "drizzle-orm";
import { checkoutRequests, db, offers, orders, orderFulfillments, transactionLocations, users } from "@workspace/db";
import { acceptedPaymentsOf } from "./accepted-payments";
import { attachTransactionLocation, selectDeliveryMethod, transitionDelivery } from "./delivery";
import { applyDealAction, dealCard, dealInstructions, sellerMethodsView } from "./deal-payments/service";
import { MAX_ORDER_QUANTITY } from "./market-pricing";
import { directOrdersEnabled } from "./commerce-mode";
import { consentedSellerContact } from "./listing-contact-consent";
import { listingImages, listingPublicPhones, publicListingCompliant, publicPhoneOf } from "./publication-requirements";
import { inactiveBusinessListingIds } from "./marketplace-listings";
import { contactBlock, minimumQuantity } from "./merchant-policies/enforcement";
import { listingOptionsOf, offeredGroups } from "./product-options";
import { directPurchaseAllowed, priceRepresentationOf } from "@workspace/api-zod/listing-pricing";
import { savedPlace } from "./my-place";
import { wholesaleTermsOf } from "./wholesale-orders";
import { acceptedAgreementsByListing } from "./negotiations";
import { shownTemporaryPrice } from "./offer-metadata";
import { carrierView, orderReadyForCarrier } from "./order-delivery";
import { autoAcceptOn, savedOrderDetails } from "./order-preferences";
import { recordSalesEvent, salesAgentAcceptsOrders } from "./sales-agent";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type OrderRow = typeof orders.$inferSelect;
export type DirectPayment = "CASH_IN_PERSON" | "CLIQ";
export const DIRECT_PAYMENT_LABEL: Record<DirectPayment, string> = { CASH_IN_PERSON: "نقدًا عند التسليم", CLIQ: "تحويل CliQ إلى البائع" };
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
const notFound = () => fail(404, "الطلب غير موجود", "ORDER_NOT_FOUND");
const money = (minor: number, scale: number) => (minor / 10 ** scale).toFixed(scale);
export const directKey = (ref: string) => `direct:${ref}`;

export function assertDirectOrders() {
  if (!directOrdersEnabled()) throw fail(404, "غير متاح", "DIRECT_ORDERS_OFF");
}

/** The ways this seller may be paid here: what the listing declares, else both for the seller to accept. */
function paymentsFor(data: unknown, countryCode: string): DirectPayment[] {
  const possible: DirectPayment[] = countryCode === "JO" ? ["CASH_IN_PERSON", "CLIQ"] : ["CASH_IN_PERSON"];
  const declared = acceptedPaymentsOf(data)?.methods;
  if (!declared?.length) return possible;
  return possible.filter((method) => declared.includes(method === "CLIQ" ? "CLIQ" : "CASH"));
}

export type DirectFulfilment = "PICKUP" | "DELIVERY" | "SERVICE" | "DIGITAL";
const FULFILMENTS: DirectFulfilment[] = ["PICKUP", "DELIVERY", "SERVICE", "DIGITAL"];
/** A delivery or a service comes to the buyer, so it needs their address. */
export const needsAddress = (fulfilment: DirectFulfilment) => fulfilment === "DELIVERY" || fulfilment === "SERVICE";

/** A listing this buyer can order now, at its price or at the price they agreed with the seller; `null` when it is reached by contacting the seller instead. */
export async function orderableListing(listingId: string, market: Market, buyerId: string) {
  const [row] = await db.select({ offer: offers, seller: users }).from(offers).innerJoin(users, eq(users.id, offers.sellerId)).where(and(eq(offers.id, listingId), eq(offers.marketId, market.id))).limit(1);
  if (!row || row.offer.status !== "PUBLISHED" || row.seller.status !== "ACTIVE" || !publicListingCompliant(row.offer, row.seller)) return null;
  const data = row.offer.data as Record<string, any>;
  if (!FULFILMENTS.includes(data.fulfilmentType)) return null;
  const agreed = (await acceptedAgreementsByListing(buyerId, market.id, [row.offer.id])).get(row.offer.id);
  if (!agreed && (row.offer.unitPriceMinor === null || !directPurchaseAllowed(priceRepresentationOf(row.offer), row.offer.unitPriceMinor))) return null;
  const payments = paymentsFor(data, market.countryCode);
  if (!payments.length || (await inactiveBusinessListingIds(market.id)).has(row.offer.id) || (await contactBlock(row.offer))) return null;
  const available = row.offer.inventoryMode === "LIMITED" ? Math.max(0, (row.offer.availableQuantity ?? 0) - row.offer.reservedQuantity) : null;
  if (available === 0) return null;
  const terms = agreed ? { tiers: [], minimum: 1 } : wholesaleTermsOf(row.offer, market.minorUnitScale);
  // Less stock than the seller's own minimum, or a minimum no single order can hold: nothing to order here.
  if (terms.minimum > Math.min(available ?? MAX_ORDER_QUANTITY, MAX_ORDER_QUANTITY)) return null;
  return {
    ...row, data, payments, available, fulfilment: data.fulfilmentType as DirectFulfilment,
    unitPriceMinor: agreed?.agreedAmountMinor ?? shownTemporaryPrice(row.offer) ?? row.offer.unitPriceMinor!,
    agreedQuantity: agreed ? agreed.quantity : null,
    minQuantity: agreed ? 1 : Math.max(terms.minimum, await minimumQuantity(row.offer)),
    tiers: terms.tiers,
  };
}

/** One card places one order: a reload or a repeated tap finds the order it already created. */
export async function orderOfCard(actorId: string, ref: string): Promise<string | null> {
  const [done] = await db.select({ response: checkoutRequests.response }).from(checkoutRequests).where(and(eq(checkoutRequests.userId, actorId), eq(checkoutRequests.idempotencyKey, directKey(ref))));
  return (done?.response as { orders?: { id: string }[] } | undefined)?.orders?.[0]?.id ?? null;
}

export async function directOrderForm(input: { actorId: string; listingId: string; ref: string; market: Market; another?: unknown }) {
  const orderId = await orderOfCard(input.actorId, input.ref);
  if (orderId) return { kind: "ORDER" as const, orderId };
  const already = input.another ? null : await openDirectOrder(input.actorId, input.listingId);
  if (already) return { kind: "ORDER" as const, orderId: already.id, another: true };
  const found = await orderableListing(input.listingId, input.market, input.actorId);
  if (!found) throw fail(409, "لا يمكن طلب هذا المنتج الآن. تواصل مع البائع من بطاقة المنتج.", "NOT_ORDERABLE");
  if (found.offer.sellerId === input.actorId) throw fail(409, "هذا عرضك؛ لا يمكنك طلبه من نفسك.", "OWN_LISTING");
  const [me] = await db.select({ phone: users.normalizedPhone }).from(users).where(eq(users.id, input.actorId));
  const saved = await savedOrderDetails(input.actorId);
  const place = needsAddress(found.fulfilment) && !saved?.city ? await savedPlace(input.actorId) : undefined;
  const limits = [found.available, found.agreedQuantity].filter((limit): limit is number => limit !== null);
  const quick = quickBuyEnabled();
  const asked = quick ? await cardQuantity(input.ref, input.listingId, input.actorId) : undefined;
  return {
    kind: "FORM" as const,
    // One review: what the account already knows is a line to check, and only what is missing is a field.
    ...(quick ? { quick, quantity: Math.max(found.minQuantity, Math.min(asked ?? 1, ...limits)) } : {}),
    listing: {
      id: found.offer.id,
      title: String(found.data.title ?? ""),
      imageUrl: listingImages(found.data)[0] ?? null,
      sellerName: found.seller.displayName,
      unitPriceMinor: found.unitPriceMinor,
      agreedPrice: found.agreedQuantity !== null,
      scale: input.market.minorUnitScale,
      currency: input.market.currencyCode,
      available: limits.length ? Math.min(...limits) : null,
      minQuantity: found.minQuantity,
      ...(found.tiers.length ? { tiers: found.tiers } : {}),
      fulfilment: found.fulfilment,
      // The seller's own words on area and fee (the description's delivery line); never part of the total.
      deliveryNote: found.fulfilment === "DELIVERY" ? /^التوصيل: (.{1,160})$/mu.exec(String(found.data.description ?? ""))?.[1] ?? null : null,
      pickupPlace: placeLine(found.data.area, found.data.city) || null,
      options: found.agreedQuantity !== null ? [] : offeredGroups(listingOptionsOf(found.data)),
    },
    payments: found.payments.map((code) => ({ code, label: DIRECT_PAYMENT_LABEL[code] })),
    phone: saved?.phone ?? me?.phone ?? null,
    place: saved?.city ? { city: saved.city, area: saved.area ?? "", details: saved.details ?? "" } : place ? { city: place.city, area: place.area, details: "" } : null,
    method: found.payments.find((code) => code === saved?.method) ?? null,
    saved: Boolean(saved),
  };
}

/** The number the seller will call: a valid local or international number, stored in E.164. */
export function buyerPhoneOf(raw: string, market: Market): string {
  const phone = publicPhoneOf(raw, market.id);
  if (!phone) throw fail(400, "اكتب رقم هاتف صحيحًا ليتواصل معك البائع.", "PHONE_INVALID");
  return phone.e164;
}

/** The buyer's place, written in the same transaction as the order; cleared when the order ends. */
export function arrangeDelivery(input: { actorId: string; market: Market; fulfilment: DirectFulfilment; address?: { city: string; area: string; details: string }; when?: string }) {
  return async (tx: any, order: OrderRow) => {
    if (input.fulfilment === "PICKUP" || input.fulfilment === "DELIVERY")
      await selectDeliveryMethod({ actorId: input.actorId, orderId: order.id, method: input.fulfilment === "PICKUP" ? "PICKUP" : "SELLER_DELIVERY", market: input.market }, tx);
    if (needsAddress(input.fulfilment))
      await attachTransactionLocation({ actorId: input.actorId, orderId: order.id, purpose: input.fulfilment === "SERVICE" ? "SERVICE_APPOINTMENT" : "DELIVERY_DESTINATION", location: { source: "MANUAL", city: input.address!.city, area: input.address!.area, addressText: input.address!.details, ...(input.when ? { note: input.when } : {}) }, market: input.market }, tx);
  };
}

async function partyOrder(actorId: string, orderId: string, market: Market): Promise<OrderRow & { method: DirectPayment }> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  const method = (order?.data as { direct?: { method?: unknown } } | undefined)?.direct?.method;
  if (!order || order.marketId !== market.id || ![order.buyerId, order.sellerId].includes(actorId) || (method !== "CASH_IN_PERSON" && method !== "CLIQ")) throw notFound();
  return Object.assign(order, { method: method as DirectPayment });
}

/**
 * The buyer chose the payment in the order and the seller accepted the order as a whole, so the
 * agreement is recorded once from those two acts. Repeating it changes nothing.
 */
async function recordPaymentAgreement(order: OrderRow & { method: DirectPayment }, market: Market) {
  const at = (actorId: string) => ({ actorId, orderId: order.id, market });
  let card = await dealCard(at(order.buyerId));
  if (card.agreedMethod || card.status === "CANCELLED") return;
  if (!card.proposal) card = (await applyDealAction({ ...at(order.buyerId), action: { type: "CHOOSE", method: order.method }, expectedVersion: card.version })).card;
  if (card.proposal?.by === "BUYER") await applyDealAction({ ...at(order.sellerId), action: { type: "RESPOND", accept: true }, expectedVersion: card.version });
}

const CLIQ_ALIAS = /^[\p{L}\d+][\p{L}\d._-]{1,39}$/u;
export function cliqAliasOf(raw: string | undefined): string {
  const alias = (raw ?? "").trim();
  if (!CLIQ_ALIAS.test(alias)) throw fail(400, "اكتب اسم CliQ أو رقمه كما هو في تطبيق بنكك.", "CLIQ_ALIAS_REQUIRED");
  return alias;
}

/** After the seller accepted: the payment agreement, their CliQ for this buyer, and their delivery. */
export async function afterAcceptance(input: { actorId: string; orderId: string; market: Market; alias?: string }) {
  const order = await partyOrder(input.actorId, input.orderId, input.market);
  await recordPaymentAgreement(order, input.market);
  if (input.alias && order.method === "CLIQ") await shareCliq({ ...input, alias: input.alias });
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ method: orderFulfillments.method, status: orderFulfillments.status }).from(orderFulfillments).where(eq(orderFulfillments.orderId, order.id));
    if (row?.method === "SELLER_DELIVERY" && row.status === "REQUESTED") await transitionDelivery({ actorId: input.actorId, orderId: order.id, to: "ACCEPTED", market: input.market }, tx);
  });
}

/**
 * Whether this order needs no answer from the seller: they agreed this price with this buyer, or they
 * chose to accept orders automatically. The stock is already reserved for it.
 */
export async function standingAcceptance(orderId: string): Promise<{ reason: "SETTING" | "AGREED"; sellerId: string } | null> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (order?.status !== "CREATED" || !order.data.direct) return null;
  if (Array.isArray(order.data.negotiationIds) && order.data.negotiationIds.length) return { reason: "AGREED", sellerId: order.sellerId };
  if (await autoAcceptOn(order.sellerId)) return { reason: "SETTING", sellerId: order.sellerId };
  // «روح بِع لي»: the seller let Jassim accept this product's orders at its published price.
  const listingId = String((order.data as { listingId?: unknown }).listingId ?? "");
  if (!(await salesAgentAcceptsOrders(listingId))) return null;
  await recordSalesEvent(listingId, "ORDER_ACCEPTED", order.id);
  return { reason: "SETTING", sellerId: order.sellerId };
}

/** The same follow-up as a tap on «اقبل», with the CliQ the seller already stored (asked for later when none). */
export async function afterStandingAcceptance(input: { orderId: string; market: Market; reason: "SETTING" | "AGREED"; sellerId: string }) {
  await db.update(orders).set({ data: sql`jsonb_set(${orders.data}, '{direct,accepted}', ${JSON.stringify(input.reason)}::jsonb)` }).where(eq(orders.id, input.orderId));
  const alias = (await sellerMethodsView(input.sellerId, input.market)).accepted.find((method) => method.code === "CLIQ")?.instructions?.alias;
  await afterAcceptance({ actorId: input.sellerId, orderId: input.orderId, market: input.market, ...(alias ? { alias } : {}) });
}

export async function shareCliq(input: { actorId: string; orderId: string; market: Market; alias: string }) {
  await applyDealAction({ actorId: input.actorId, orderId: input.orderId, market: input.market, action: { type: "PROVIDE_INSTRUCTIONS", instructions: { alias: cliqAliasOf(input.alias) } } });
}

/** The seller's CliQ for this order, read only when the buyer opens it (each opening is recorded). */
export async function sellerCliq(input: { actorId: string; orderId: string; market: Market }) {
  await partyOrder(input.actorId, input.orderId, input.market);
  return { cliq: (await dealInstructions(input)).instructions?.alias ?? null };
}

export const DIRECT_STEPS = ["READY", "OUT", "PAID", "RECEIVED", "NOT_RECEIVED"] as const;
export async function directOrderStep(input: { actorId: string; orderId: string; market: Market; step: (typeof DIRECT_STEPS)[number] }) {
  await partyOrder(input.actorId, input.orderId, input.market);
  if (input.step === "READY" || input.step === "OUT") {
    await db.transaction((tx) => transitionDelivery({ actorId: input.actorId, orderId: input.orderId, to: input.step === "READY" ? "READY_FOR_PICKUP" : "OUT_FOR_DELIVERY", market: input.market }, tx));
    if (input.step === "READY") await orderReadyForCarrier(input.orderId);
    return;
  }
  const type = input.step === "PAID" ? "REPORT_PAID" : input.step === "RECEIVED" ? "CONFIRM_RECEIPT" : "REPORT_NOT_RECEIVED";
  await applyDealAction({ actorId: input.actorId, orderId: input.orderId, market: input.market, action: { type } });
}

const LIVE = ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"];

/** The same card for both parties, each seeing only what is theirs at this stage. */
export async function directOrderCard(input: { actorId: string; orderId: string; market: Market }) {
  const order = await partyOrder(input.actorId, input.orderId, input.market);
  const role = order.buyerId === input.actorId ? "BUYER" : "SELLER";
  const live = LIVE.includes(order.status);
  if (live) await recordPaymentAgreement(order, input.market);
  const data = order.data as Record<string, any>;
  if (role === "SELLER" && data.direct.accepted && !data.direct.seenAt)
    await db.update(orders).set({ data: sql`jsonb_set(${orders.data}, '{direct,seenAt}', ${JSON.stringify(new Date().toISOString())}::jsonb)` }).where(eq(orders.id, order.id));
  const item = (Array.isArray(data.items) ? data.items[0] : undefined) as Record<string, any> | undefined;
  const [[fulfilment], [place], [listing], [seller]] = await Promise.all([
    db.select({ method: orderFulfillments.method, status: orderFulfillments.status }).from(orderFulfillments).where(eq(orderFulfillments.orderId, order.id)),
    db.select().from(transactionLocations).where(and(eq(transactionLocations.orderId, order.id), inArray(transactionLocations.purpose, ["DELIVERY_DESTINATION", "SERVICE_APPOINTMENT"]))),
    db.select().from(offers).where(eq(offers.id, String(data.listingId ?? ""))),
    db.select().from(users).where(eq(users.id, order.sellerId)),
  ]);
  const card = live || order.status === "COMPLETED" ? await dealCard({ actorId: input.actorId, orderId: order.id, market: input.market }) : null;
  const cliqReady = Boolean(card && live && order.method === "CLIQ" && card.instructionsAvailable && ["AWAITING_PAYMENT", "BUYER_REPORTED_PAID", "DISPUTED"].includes(card.status));
  // The seller's stored CliQ is offered back to them only, so accepting takes one tap.
  const storedCliq = role === "SELLER" && order.method === "CLIQ" && !cliqReady && (order.status === "CREATED" || live)
    ? (await sellerMethodsView(order.sellerId, input.market)).accepted.find((method) => method.code === "CLIQ")?.instructions?.alias ?? null
    : null;
  const sellerPhones = role === "BUYER" && live && listing && seller && consentedSellerContact({ data: listing.data, sellerId: listing.sellerId, seller, viewerId: input.actorId, countryCode: listing.marketId })
    ? listingPublicPhones(listing.data, seller, listing.marketId)
    : [];
  const kind: DirectFulfilment = FULFILMENTS.includes(data.fulfilmentType) ? data.fulfilmentType : "PICKUP";
  const agreed = role === "BUYER" && order.status === "CANCELLED" && data.direct.repriced
    ? (await acceptedAgreementsByListing(order.buyerId, order.marketId, [String(data.listingId)])).get(String(data.listingId))
    : undefined;
  const buyerPhone = role === "SELLER" && live && data.direct?.buyerPhone ? publicPhoneOf(String(data.direct.buyerPhone), input.market.id) : undefined;
  return {
    kind: "DIRECT_ORDER" as const,
    orderId: order.id,
    reference: order.id.replace(/-/g, "").slice(0, 8).toUpperCase(),
    role,
    status: order.status,
    title: String(item?.listingTitle ?? data.listingTitle ?? ""),
    imageUrl: typeof item?.listingImageUrl === "string" ? item.listingImageUrl : null,
    options: (Array.isArray(item?.options) ? item.options : []).map((option: { valueLabel?: string }) => String(option.valueLabel ?? "")).filter(Boolean),
    quantity: order.quantity,
    total: money(order.subtotalMinor, order.minorUnitScale),
    currency: order.currencyCode,
    otherName: String((role === "BUYER" ? data.sellerName : data.buyerName) ?? ""),
    automatic: data.direct?.accepted === "SETTING" || data.direct?.accepted === "AGREED" ? data.direct.accepted as "SETTING" | "AGREED" : null,
    autoAccept: role === "SELLER" ? await autoAcceptOn(order.sellerId) : null,
    answerBy: order.status === "CREATED" ? order.reservationExpiresAt?.toISOString() ?? null : null,
    // Closed for a lower agreed price: the buyer sends it again at that price with one tap.
    reorder: agreed ? { listingId: agreed.listingId, price: money(agreed.agreedAmountMinor!, order.minorUnitScale) } : null,
    closedReason: order.status === "CANCELLED" && typeof data.issue === "string" ? data.issue : null,
    payment: { method: order.method, label: DIRECT_PAYMENT_LABEL[order.method], state: card?.status ?? null, cliqReady, storedCliq },
    delivery: {
      method: kind,
      status: fulfilment?.status ?? null,
      // Before accepting, the seller sees the area only; the written address needs their acceptance.
      place: needsAddress(kind)
        ? place ? { city: place.city, area: place.area, details: role === "BUYER" || live ? place.addressText : null } : null
        : kind === "PICKUP" ? { city: String((listing?.data as any)?.city ?? ""), area: String((listing?.data as any)?.area ?? ""), details: null } : null,
      when: place?.note ?? null,
    },
    carrier: await carrierView({ actorId: input.actorId, order, market: input.market }),
    phones: role === "BUYER" ? sellerPhones : buyerPhone ? [buyerPhone] : [],
  };
}

/** New orders this seller has to answer or, when accepted for them, has not opened yet. */
export async function ordersAwaitingSeller(sellerId: string, marketId: string): Promise<{ count: number; accepted: boolean; confirm: boolean; latest: { id: string; title: string } | null }> {
  const rows = await db
    .select({ id: orders.id, status: orders.status, title: sql<string>`${orders.data} ->> 'listingTitle'`, count: sql<number>`count(*) over (partition by ${orders.status})::int` })
    .from(orders)
    .where(and(
      eq(orders.sellerId, sellerId), eq(orders.marketId, marketId), sql`${orders.data} ? 'direct'`,
      sql`((${orders.status} = 'CREATED' AND ${orders.reservationExpiresAt} > now()) OR (${orders.status} = 'ACCEPTED' AND ${orders.data} #> '{direct,accepted}' IS NOT NULL AND ${orders.data} #> '{direct,seenAt}' IS NULL) OR (${orders.status} = 'SELLER_MARKED_DELIVERED' AND ${orders.data} #> '{closure,confirmations,BUYER}' IS NOT NULL AND ${orders.data} #> '{closure,confirmations,SELLER}' IS NULL))`,
    ))
    // An order that needs an answer comes first, then one whose money the seller has yet to confirm.
    .orderBy(sql`(${orders.status} = 'CREATED') desc, (${orders.status} = 'SELLER_MARKED_DELIVERED') desc, ${orders.createdAt} desc`)
    .limit(1);
  const [first] = rows;
  return { count: first?.count ?? 0, accepted: first?.status === "ACCEPTED", confirm: first?.status === "SELLER_MARKED_DELIVERED", latest: first ? { id: first.id, title: first.title } : null };
}
