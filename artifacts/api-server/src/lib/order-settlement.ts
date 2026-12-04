import { contactSharingOf } from "./listing-contact-consent";
import { consentPreviewText, orderContactConsentOf } from "./order-contact-consent";
/**
 * Until DINAR offers in-app card payment for orders, buyer and seller settle directly. Two
 * things make that safe and simple:
 *
 * 1. Contact after acceptance: once the SELLER has accepted the order, the buyer and the seller
 *    each see the other's name; a phone or WhatsApp number only with its owner's explicit consent
 *    for this order (lib/order-contact-consent.ts, P2.1b). Nothing is revealed before acceptance,
 *    to anyone else, or after cancellation.
 * 2. Settlement preference: the buyer can state how they prefer to pay outside DINAR (cash,
 *    bank transfer, or the country's local instant method). It is information for the seller
 *    only: it never marks an order paid, never moves money and never changes order status,
 *    commission or the price snapshot.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, offers, orders, users } from "@workspace/db";

export const SETTLEMENT_METHODS = ["CASH", "BANK_TRANSFER", "CLIQ", "KNET", "MADA", "STC_PAY", "BENEFIT_PAY"] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

export const SETTLEMENT_LABELS: Record<SettlementMethod, string> = {
  CASH: "نقدًا عند الاستلام",
  BANK_TRANSFER: "تحويل بنكي",
  CLIQ: "كليك (CliQ)",
  KNET: "كي نت (KNET)",
  MADA: "مدى (mada)",
  STC_PAY: "STC Pay",
  BENEFIT_PAY: "بنفت باي (BenefitPay)",
};

/** Local instant methods by market country; every market also offers cash and bank transfer. */
const LOCAL_METHODS: Record<string, SettlementMethod[]> = {
  JO: ["CLIQ"],
  KW: ["KNET"],
  SA: ["MADA", "STC_PAY"],
  BH: ["BENEFIT_PAY"],
};

export function settlementMethodsFor(countryCode: string): SettlementMethod[] {
  return ["CASH", "BANK_TRANSFER", ...(LOCAL_METHODS[countryCode] ?? [])];
}

/** The seller accepted and the order is still live or finished normally. */
const CONTACT_STATUSES = new Set(["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED", "BUYER_CONFIRMED", "COMPLETED"]);
const PREFERENCE_STATUSES = new Set(["CREATED", "ACCEPTED", "IN_PROGRESS"]);

const notFound = () => Object.assign(new Error("الطلب غير موجود"), { status: 404, code: "ORDER_NOT_FOUND", expose: true });
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

type Preference = { method: SettlementMethod; label: string; setAt: string } | null;

function preferenceOf(data: any): Preference {
  const value = data?.settlementPreference;
  return value && (SETTLEMENT_METHODS as readonly string[]).includes(value.method)
    ? { method: value.method, label: SETTLEMENT_LABELS[value.method as SettlementMethod], setAt: String(value.setAt) }
    : null;
}

export type CounterpartContact = {
  orderId: string;
  available: boolean;
  /** Why contact is not shown yet: the seller has not accepted, or the order ended. */
  reason: "AVAILABLE" | "AWAITING_SELLER_ACCEPTANCE" | "ORDER_CLOSED";
  counterpart: null | { role: "BUYER" | "SELLER"; name: string; phone: string | null; whatsapp: string | null; phoneVerified: boolean; consentedAt: string | null };
  /** The viewer's own consent for this order and exactly what it shows, to whom (P2.1b). */
  myContactSharing: { phone: boolean; whatsapp: boolean; grantedAt: string | null; number: string | null; phoneVerified: boolean; recipientRole: "BUYER" | "SELLER"; recipientName: string; preview: string };
  settlementPreference: Preference;
  settlementMethods: { method: SettlementMethod; label: string }[];
  notice: string;
};

const NOTICE = "الدفع يتم مباشرة بينكما خارج جاسم. لا يحتفظ جاسم بالمال ولا يؤكد الدفع؛ لا تدفع قبل التأكد من المنتج والبائع.";

/**
 * The number a party shares and on which channels, from explicit consent only (P2.1b): the party's
 * own consent for this order, or — for the seller — the reviewed product-card consent on one of
 * the order's listings. A listing contact number is the number shown, never the consent itself.
 */
async function consentedContactOf(order: typeof orders.$inferSelect, role: "BUYER" | "SELLER", person: { phone: string | null }) {
  const own = orderContactConsentOf(order.data, role);
  let listingPhone: string | undefined;
  let listing: { phone: boolean; whatsapp: boolean; grantedAt: string } | undefined;
  if (role === "SELLER") {
    const items = Array.isArray(order.data?.items) ? order.data.items : [];
    const listingIds = [...new Set(items.map((item: any) => item?.listingId).filter((id: unknown): id is string => typeof id === "string"))];
    if (listingIds.length) {
      const rows = await db
        .select({ data: offers.data })
        .from(offers)
        .where(and(inArray(offers.id, listingIds), eq(offers.sellerId, order.sellerId), eq(offers.marketId, order.marketId)));
      listingPhone = rows.map((row) => (row.data as any)?.contactPhone).find((value: unknown): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
      for (const row of rows) {
        const sharing = contactSharingOf(row.data);
        if (sharing?.grantedAt && (sharing.phone || sharing.whatsapp)) listing = { phone: sharing.phone, whatsapp: sharing.whatsapp, grantedAt: sharing.grantedAt };
      }
    }
  }
  const consent = own ?? listing;
  const number = (role === "SELLER" ? listingPhone : undefined) ?? person.phone ?? null;
  return { consent, number };
}

export async function counterpartContact(input: { actorId: string; orderId: string; marketId: string; countryCode: string }): Promise<CounterpartContact> {
  const [order] = await db.select().from(orders).where(eq(orders.id, input.orderId)).limit(1);
  if (!order || order.marketId !== input.marketId || (order.buyerId !== input.actorId && order.sellerId !== input.actorId)) throw notFound();
  const role = order.buyerId === input.actorId ? "BUYER" : "SELLER";
  const otherRole = role === "BUYER" ? "SELLER" : "BUYER";
  const counterpartId = role === "BUYER" ? order.sellerId : order.buyerId;
  const people = await db
    .select({ id: users.id, name: users.displayName, phone: users.normalizedPhone, phoneVerified: users.phoneVerified, status: users.status })
    .from(users)
    .where(inArray(users.id, [input.actorId, counterpartId]));
  const me = people.find((p) => p.id === input.actorId);
  const person = people.find((p) => p.id === counterpartId);
  // The viewer's own consent and its exact preview: their own number, the channels, the recipient.
  const mine = await consentedContactOf(order, role, { phone: me?.phone ?? null });
  const ownOrder = orderContactConsentOf(order.data, role);
  const myPhoneVerified = Boolean(mine.number && mine.number === me?.phone && me?.phoneVerified);
  const myContactSharing = {
    phone: Boolean(mine.consent?.phone),
    whatsapp: Boolean(mine.consent?.whatsapp),
    grantedAt: mine.consent?.grantedAt ?? null,
    number: mine.number,
    phoneVerified: myPhoneVerified,
    recipientRole: otherRole as "BUYER" | "SELLER",
    recipientName: person?.name ?? "",
    preview: consentPreviewText({ number: mine.number, phoneVerified: myPhoneVerified, phone: ownOrder?.phone ?? true, whatsapp: ownOrder?.whatsapp ?? false, recipientRole: otherRole, recipientName: person?.name ?? "", orderId: order.id }),
  };
  const base = {
    orderId: order.id,
    myContactSharing,
    settlementPreference: preferenceOf(order.data),
    settlementMethods: settlementMethodsFor(input.countryCode).map((method) => ({ method, label: SETTLEMENT_LABELS[method] })),
    notice: NOTICE,
  };
  if (!CONTACT_STATUSES.has(order.status))
    return { ...base, available: false, reason: order.status === "CREATED" ? "AWAITING_SELLER_ACCEPTANCE" : "ORDER_CLOSED", counterpart: null };
  if (!person || person.status !== "ACTIVE")
    return { ...base, available: false, reason: "ORDER_CLOSED", counterpart: null };
  // P2.1b: the other party's number only with that party's explicit consent — never because the
  // order was placed or accepted, nor because a number was chosen in a listing draft.
  const theirs = await consentedContactOf(order, otherRole, { phone: person.phone });
  const phone = theirs.consent?.phone ? theirs.number : null;
  const whatsapp = theirs.consent?.whatsapp ? theirs.number : null;
  return {
    ...base,
    available: true,
    reason: "AVAILABLE",
    counterpart: {
      role: otherRole,
      name: person.name,
      phone,
      whatsapp,
      // Verified only when the number shown is the verified account number itself.
      phoneVerified: (phone ?? whatsapp) !== null && (phone ?? whatsapp) === person.phone && person.phoneVerified,
      consentedAt: phone || whatsapp ? theirs.consent!.grantedAt : null,
    },
  };
}

export async function setSettlementPreference(input: { actorId: string; orderId: string; marketId: string; countryCode: string; method: string }) {
  if (!(settlementMethodsFor(input.countryCode) as string[]).includes(input.method))
    throw fail(400, "طريقة الدفع هذه غير متاحة في سوقك.", "SETTLEMENT_METHOD_UNAVAILABLE");
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update").limit(1);
    if (!order || order.marketId !== input.marketId || order.buyerId !== input.actorId) throw notFound();
    if (!PREFERENCE_STATUSES.has(order.status)) throw fail(409, "لا يمكن تغيير طريقة الدفع المفضلة بعد انتهاء الطلب.", "ORDER_CLOSED");
    const now = new Date();
    const data = { ...(order.data as object), settlementPreference: { method: input.method, setAt: now.toISOString() } };
    await tx.update(orders).set({ data, updatedAt: now }).where(and(eq(orders.id, order.id), eq(orders.buyerId, input.actorId)));
    return { orderId: order.id, settlementPreference: preferenceOf(data) };
  });
}
