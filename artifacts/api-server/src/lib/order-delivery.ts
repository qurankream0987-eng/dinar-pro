/**
 * Delivery inside a direct order (owner decision 2026-12-26). The carrier is never Jassim's: an
 * independent driver answers in their own Jassim, a company without a system answers through its
 * link, and a company with a system receives the request through the tool it opened. Whoever asks for
 * the delivery pays the carrier directly; Jassim holds no money and takes no commission.
 *
 *   - The seller asks when the listing is delivered; the buyer asks when it is collected.
 *   - Before accepting, a carrier sees the areas only. The written address and the numbers follow the
 *     acceptance and are cleared when the order ends.
 *   - The buyer's own code ends it. A carrier with the code records the buyer's receipt; the deal is
 *     complete once the seller has the money too (both parties confirm, decision of 4 December).
 */
import { areaIn } from "../ai/places";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import { aiResultSets, connectTools, conversations, db, accountOrderPreferences, dealPaymentAgreements, driverProfiles, markets, offers, orderDeliveries, orderFulfillments, orders, partnerRegistryEntries, transactionLocations, users, type DeliveryPlace, type PartnerPrice } from "@workspace/db";
import { OTHER_AREAS, orderTypesOf, partnerRegistryEnabled } from "../connect/partner-registry";
import { validateListingPhotoPathsForOwner } from "./listing-photos";
import { callConnectTool, confirmToolCall } from "../connect/api-connector";
import { SLOT_LABELS, slotOf, type ConnectCapabilityProfile } from "../connect/capability-profile";
import { openConnectProfiles } from "../connect/intent-router";
import { customerToolsOf, quoteLine } from "../connect/request-flow";
import type { ConnectNetwork } from "../connect/network";
import { sameCourierCity } from "./courier-supply";
import { listingPublicPhones, publicPhoneOf } from "./publication-requirements";
import { logger } from "./logger";
import type { marketFor } from "./markets";
import { enterHandoverCode, type CodeOutcome } from "./order-closure";
import { announceCarrierAnswer, announceCarrierAsked, announceFare, announceOrder, announceOrderChange } from "./order-events";
import { savedOrderDetails } from "./order-preferences";
import { CANCEL_MARK, OPEN_DELIVERY, carrierCancelSyncOn, closeDeliveryLink, markCancelled } from "./order-delivery-end";
import { resolveMarket } from "./markets";
import { readDeliveryRequest } from "./notify-store";
import { driverProfileFor, driverWorkBlock, driverWorkOn, VEHICLE_LABELS, type VehicleType } from "./driver";
import { deliveryTimelines, noteDelivery } from "./delivery-events";
import { canAdvance, carrierWordOf, DELIVERY_SOURCE_LABELS, DELIVERY_STATUS_LABELS, deliveryStandardOn, FAILURE_REASON_LABELS, failureReasonOf, fromOrderDelivery, rowStatusOf, standardStatusOf, trackingSteps, type DeliveryStatus } from "./delivery-standard";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Row = typeof orderDeliveries.$inferSelect;
type Order = typeof orders.$inferSelect;
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

export const ANSWER_MS = 30 * 60_000;
const SYNC_MS = 60_000;
const MAX_COMPANIES = 5;
const MAX_DRIVERS = 6;
const MAX_ASKS = 6;

/** Tests hand in a stubbed network; the server uses the guarded one. */
let testNetwork: ConnectNetwork | undefined;
export const setOrderDeliveryNetworkForTests = (network: ConnectNetwork | undefined) => { testNetwork = network; };
const connect = () => (testNetwork ? { network: testNetwork, live: true } : {});

export type CarrierOption = { id: string; kind: "DRIVER" | "LINK" | "SYSTEM"; name: string; note: string | null; fee: string | null; asks: CarrierAsk[]; quotes?: boolean; table?: boolean };
/** One thing a company needs that the order does not hold; the person writes it in the card. */
export type CarrierAsk = { key: string; label: string; type: "text" | "number"; choices: string[] | null };

type Trip = { order: Order; role: "BUYER" | "SELLER"; title: string; pickup: DeliveryPlace; dropoff: DeliveryPlace | null; collect: string | null; buyerName: string };

/** The order as a delivery, for the party who may ask for one; null when it needs no carrier now. */
async function tripOf(order: Order, actorId: string, market: Market): Promise<Trip | null> {
  const data = order.data as Record<string, any>;
  if (!data.direct || !["ACCEPTED", "IN_PROGRESS"].includes(order.status) || data.closure?.confirmations?.BUYER) return null;
  const role = order.buyerId === actorId ? "BUYER" : "SELLER";
  if (!(data.fulfilmentType === "DELIVERY" && role === "SELLER") && !(data.fulfilmentType === "PICKUP" && role === "BUYER")) return null;
  const [[row], [place], [agreement]] = await Promise.all([
    db.select({ listing: offers, seller: users }).from(offers).innerJoin(users, eq(users.id, offers.sellerId)).where(eq(offers.id, String(data.listingId ?? ""))),
    db.select().from(transactionLocations).where(and(eq(transactionLocations.orderId, order.id), eq(transactionLocations.purpose, "DELIVERY_DESTINATION"))),
    db.select({ status: dealPaymentAgreements.status }).from(dealPaymentAgreements).where(eq(dealPaymentAgreements.orderId, order.id)).limit(1),
  ]);
  const listing = (row?.listing.data ?? {}) as Record<string, any>;
  // A listing saved with its neighbourhood alone («خلدا») still has a pickup: the town is known from it.
  const city = String(listing.city || (listing.area ? areaIn(market.id, String(listing.area))?.city ?? "" : ""));
  if (!city) return null;
  const phone = row ? listingPublicPhones(row.listing.data, row.seller, order.marketId)[0]?.e164 ?? null : null;
  const paid = agreement?.status === "SELLER_CONFIRMED_RECEIPT" || agreement?.status === "COMPLETED";
  return {
    order, role,
    title: titleOf(data),
    pickup: { city, area: String(listing.area ?? ""), phone },
    dropoff: place && !place.redactedAt ? { city: place.city, area: place.area, details: place.addressText, phone: publicPhoneOf(String(data.direct.buyerPhone ?? ""), market.id)?.e164 ?? null } : null,
    collect: data.direct.method === "CASH_IN_PERSON" && !paid ? `${(order.subtotalMinor / 10 ** order.minorUnitScale).toFixed(order.minorUnitScale)} ${order.currencyCode}` : null,
    buyerName: String(data.buyerName ?? ""),
  };
}

/** The listing's name without the quantity the order writes after it. */
const titleOf = (data: any) => String(data.listingTitle ?? "").replace(/\s*×\s*\d+$/u, "");
const lineOf = (place: DeliveryPlace) => [place.city, place.area, place.details].filter(Boolean).join("، ");

/**
 * Pure: one company's arguments from the order. `full` adds the written address, the numbers and the
 * buyer's name, sent only when the person chose this company; a quote is asked with the areas alone.
 */
type ArgumentSchema = { type?: string | string[]; title?: string; description?: string; enum?: unknown[]; properties?: Record<string, ArgumentSchema>; required?: string[] };
export function carrierArguments(
  schema: ArgumentSchema,
  trip: { title: string; quantity: number; pickup: DeliveryPlace; dropoff: DeliveryPlace; collect: string | null; buyerName: string },
  full: boolean,
  /** What the person wrote for a company's own questions; read only where the order holds nothing. */
  answers: Record<string, string> = {},
  path = "",
): { args: Record<string, unknown>; missing: string[]; asks: (CarrierAsk | null)[] } {
  const area = (place: DeliveryPlace) => [place.city, place.area].filter(Boolean).join("، ");
  const where = (place: DeliveryPlace) => (full ? lineOf(place) : area(place));
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  const asks: (CarrierAsk | null)[] = [];
  for (const [name, spec] of Object.entries(schema.properties ?? {})) {
    // An API's request body is one object argument: its own fields are filled the same way.
    if (spec?.properties) {
      const inner = carrierArguments(spec, trip, full, answers, `${path}${name}.`);
      if (Object.keys(inner.args).length) args[name] = inner.args;
      if (schema.required?.includes(name)) { missing.push(...inner.missing); asks.push(...inner.asks); }
      continue;
    }
    const slot = slotOf(name);
    const from = /pick_?up|origin|sender|from|seller/i.test(name);
    const place = from ? trip.pickup : trip.dropoff;
    const value = SECRET.test(name) ? null : /phone|mobile/i.test(name) ? (full ? place.phone : null)
      : /(?:cod|collect|cash)/i.test(name) ? (full && trip.collect ? trip.collect.split(" ")[0] : null)
        : /lat|lng|lon(?:g|$)/i.test(name) ? null
          : /city/i.test(name) ? place.city
            : /area|district|zone/i.test(name) ? place.area
              : slot === "ORIGIN" ? where(trip.pickup)
                : slot === "DESTINATION" || slot === "LOCATION" ? where(place)
                  : /name|customer|recipient/i.test(name) && slot !== "ITEM" ? (full && !from ? trip.buyerName : null)
                    : slot === "QUANTITY" ? trip.quantity
                      : slot === "ITEM" || slot === "DETAILS" ? `${trip.title}${trip.quantity > 1 ? ` × ${trip.quantity}` : ""}`
                        : null;
    let typed = typedValue(spec, value);
    if (typed === undefined && schema.required?.includes(name)) {
      const ask = askFor(name, `${path}${name}`, spec);
      typed = ask ? typedValue(spec, answers[ask.key] ?? answers[name]) : undefined;
      if (typed === undefined) asks.push(ask);
    }
    if (typed !== undefined) args[name] = typed;
  }
  return { args, asks, missing: [...missing, ...(schema.required ?? []).filter((name) => args[name] === undefined && !schema.properties?.[name]?.properties)] };
}

const typeOf = (spec: ArgumentSchema | undefined) => (Array.isArray(spec?.type) ? spec.type.find((type) => type !== "null") : spec?.type);
function typedValue(spec: ArgumentSchema | undefined, value: unknown): string | number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (spec?.enum) return spec.enum.find((item): item is string | number => (typeof item === "string" || typeof item === "number") && String(item) === String(value));
  const type = typeOf(spec);
  if (type === "number" || type === "integer") {
    const number = Number(String(value).trim().replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace("٫", "."));
    return Number.isFinite(number) && (type === "number" || Number.isInteger(number)) ? number : undefined;
  }
  return !type || type === "string" ? String(value) : undefined;
}

const ASK_LABELS: [RegExp, string][] = [
  [/weight/i, "وزن الطرد بالكيلوغرام"], [/dimension|size|volume/i, "حجم الطرد"], [/length/i, "الطول"], [/width/i, "العرض"], [/height/i, "الارتفاع"],
  [/vehicle/i, "نوع المركبة"], [/package|parcel/i, "نوع الطرد"], [/e?mail/i, "البريد الإلكتروني"], [/value|price|amount/i, "قيمة الطرد"], [/fragile/i, "هل الطرد قابل للكسر؟"],
  [/date|time|schedule/i, "الموعد"], [/floor/i, "الطابق"], [/building/i, "رقم البناية"], [/street/i, "الشارع"], [/post|zip/i, "الرمز البريدي"], [/service/i, "نوع الخدمة"], [/note|instruction|comment/i, "ملاحظة للموصّل"],
];
/** Never asked: a secret is not the customer's to give, and nobody writes coordinates by hand. */
const SECRET = /pass(?:word|code)|secret|token|api_?key|\bpin\b|cvv|card|iban|account/i;
const COORDINATE = /latitude|longitude|(?:^|_|pickup|dropoff|origin|destination)(?:lat|lng|lon|long)$/i;
/** Pure: the question for one required field, or null when a person cannot answer it. */
function askFor(name: string, key: string, spec: ArgumentSchema | undefined): CarrierAsk | null {
  const type = typeOf(spec);
  if (SECRET.test(name) || COORDINATE.test(name) || (type && !["string", "number", "integer"].includes(type))) return null;
  const choices = spec?.enum?.filter((item) => typeof item === "string" || typeof item === "number").map((item) => String(item).slice(0, 80)) ?? null;
  if (choices && (!choices.length || choices.length > 50)) return null;
  // The company's own words are shown as plain text, flattened and short.
  const own = String(spec?.title ?? spec?.description ?? "").replace(/https?:\S+/giu, "").replace(/\s+/gu, " ").trim().slice(0, 80);
  const slot = slotOf(name);
  const label = (/[\u0600-\u06ff]/u.test(own) && own) || ASK_LABELS.find(([pattern]) => pattern.test(name))?.[1] || (slot && SLOT_LABELS[slot]) || own || name.replace(/[_-]+/g, " ");
  return { key, label, type: type === "number" || type === "integer" ? "number" : "text", choices };
}

const ASKS = ["CREATE", "BOOK", "SCHEDULE"] as const;
async function companyTools(partnerId: string) {
  const tools = await customerToolsOf(partnerId);
  const write = ASKS.map((capability) => tools.find((tool) => tool.capability === capability)).find(Boolean);
  if (!write) return null;
  const [row] = await db.select({ operation: connectTools.operation }).from(connectTools).where(eq(connectTools.id, write.id));
  return { tools, write, manual: (row?.operation as { protocol?: string } | null)?.protocol === "MANUAL" };
}

/** The company's own price and time for this trip, when everything its quote needs is known. */
async function quoteOf(company: NonNullable<Awaited<ReturnType<typeof companyTools>>>, trip: Trip, actorId: string, market: Market, dropoff: DeliveryPlace, answers: Record<string, string> = {}): Promise<string | null> {
  const reader = company.tools.find((tool) => tool.capability === "READ" && tool.integrationId === company.write.integrationId);
  if (!reader) return null;
  const read = carrierArguments(reader.schema, { title: trip.title, quantity: trip.order.quantity, buyerName: "", collect: null, pickup: trip.pickup, dropoff }, false, answersByName(answers));
  if (read.missing.length) return null;
  const result = await callConnectTool({ actorId, market, integrationId: reader.integrationId, toolName: reader.name, arguments: read.args, ...connect() }).catch(() => null);
  return result?.status === "EXECUTED" ? quoteLine(result.result.data) : null;
}
/** The quote may name a field of the request without the object around it («body.weight» → «weight»). */
const answersByName = (answers: Record<string, string>) => ({ ...Object.fromEntries(Object.entries(answers).map(([key, value]) => [key.split(".").at(-1)!, value])), ...answers });

async function companyOptions(profiles: ConnectCapabilityProfile[], trip: Trip, actorId: string, market: Market, dropoff: DeliveryPlace | null): Promise<CarrierOption[]> {
  const options = await Promise.all(profiles.slice(0, MAX_COMPANIES).map(async (profile): Promise<CarrierOption | null> => {
    const company = await companyTools(profile.partnerId);
    if (!company) return null;
    const { tools, write, manual } = company;
    if (manual) return { id: `c:${profile.partnerId}`, kind: "LINK", name: profile.businessName, note: null, fee: null, asks: [] };
    // Judged with every value present: what is still missing is asked for in the card. A company that
    // needs something a person cannot write there is not offered.
    const whole = { title: trip.title, quantity: trip.order.quantity, buyerName: trip.buyerName || "-", collect: trip.collect ?? "0", pickup: trip.pickup, dropoff: { city: "-", area: "-", details: "-", ...dropoff, phone: "-" } };
    const { missing, asks } = carrierArguments(write.schema, whole, true);
    if (asks.length < missing.length || asks.length > MAX_ASKS || asks.includes(null)) return null;
    const fee = dropoff ? await quoteOf(company, trip, actorId, market, dropoff) : null;
    return { id: `c:${profile.partnerId}`, kind: "SYSTEM", name: profile.businessName, note: null, fee, asks: asks as CarrierAsk[], ...(!fee && asks.length && tools.some((tool) => tool.capability === "READ" && tool.integrationId === write.integrationId) ? { quotes: true } : {}) };
  }));
  return options.filter((option): option is CarrierOption => option !== null);
}

async function driverOptions(trip: Trip, declined: string[], dropoff: Pick<DeliveryPlace, "city" | "area"> | null = trip.dropoff): Promise<CarrierOption[]> {
  const rows = await db
    .select({ profile: driverProfiles, name: users.displayName })
    .from(driverProfiles)
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(driverProfiles.marketId, trip.order.marketId), eq(driverProfiles.status, "APPROVED"), eq(driverProfiles.availability, "AVAILABLE"), eq(users.status, "ACTIVE")))
    .limit(200);
  const serves = (profile: typeof driverProfiles.$inferSelect, place: DeliveryPlace) =>
    (profile.serviceAreas ?? []).some((area) => sameCourierCity(area, place.area) || sameCourierCity(area, place.city));
  const work = driverWorkOn();
  const now = Date.now();
  // Heading back to the buyer's area: a job on the way reaches them even from outside their own city.
  const heading = (profile: typeof driverProfiles.$inferSelect) => Boolean(work && dropoff && profile.headingArea && profile.headingUntil && profile.headingUntil.getTime() > now && (sameCourierCity(profile.headingArea, dropoff.area) || sameCourierCity(profile.headingArea, dropoff.city)));
  // Working only inside their own areas: the pickup must be in one of them.
  const reaches = (profile: typeof driverProfiles.$inferSelect) => (work && profile.zoneOnly ? serves(profile, trip.pickup) : sameCourierCity(profile.serviceCity, trip.pickup.city) || serves(profile, trip.pickup));
  // The kinds of goods they carry, when both sides are known.
  const kinds = work ? orderTypesOf(trip.title) : [];
  const fixed = fixedDriverOn() ? await fixedOf(trip.order.sellerId) : null;
  const pinned = fixed && withinHours(minuteNow(), fixed.from, fixed.to) ? fixed.driverId : null;
  const carries = (profile: typeof driverProfiles.$inferSelect) => !kinds.length || !(profile.shipmentTypes ?? []).length || kinds.some((kind) => (profile.shipmentTypes ?? []).includes(kind));
  // Between two towns (Amman → Irbid): only drivers who named the other town or are heading there.
  const intercity = compoundTasksOn() && dropoff ? !sameCourierCity(trip.pickup.city, dropoff.city) : false;
  const goesThere = (profile: typeof driverProfiles.$inferSelect) => !intercity || serves(profile, dropoff as DeliveryPlace) || sameCourierCity(profile.serviceCity, dropoff!.city) || heading(profile);
  return rows
    .filter(({ profile }) => ![trip.order.buyerId, trip.order.sellerId, ...declined].includes(profile.userId) && (reaches(profile) || heading(profile)) && carries(profile) && goesThere(profile))
    // The store's fixed driver in their hours first, so the cap never drops them; then those who named the
    // pickup area, then those who wrote their fee.
    .sort((a, b) => Number(b.profile.id === pinned) - Number(a.profile.id === pinned) || Number(serves(b.profile, trip.pickup)) - Number(serves(a.profile, trip.pickup)) || Number(Boolean(b.profile.deliveryPriceNote)) - Number(Boolean(a.profile.deliveryPriceNote)))
    .slice(0, MAX_DRIVERS)
    .map(({ profile, name }) => ({
      id: `d:${profile.id}`, kind: "DRIVER" as const, name: profile.companyName ?? name,
      note: [intercity ? `بين المدن: ${trip.pickup.city} ← ${dropoff!.city}` : null, profile.companyName ? "شركة توصيل" : profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] : null, profile.workingHoursNote, heading(profile) ? `في طريق عودته إلى ${profile.headingArea}` : null].filter(Boolean).join(" · ") || null,
      // With a price per order the written fee is only what the driver usually asks.
      fee: deliveryFareOn() ? (profile.deliveryPriceNote ? `يعرض أجرته لهذا الطلب، وعادةً: ${profile.deliveryPriceNote}` : "يعرض أجرته لهذا الطلب وتقبلها قبل أن يبدأ") : profile.deliveryPriceNote,
      asks: [],
    }));
}

/** Pure: the first number of a written fee, for ordering only («السعر 3.000 JOD» → 3). */
const feeNumber = (fee: string | null) => {
  const found = /\d+(?:[.,]\d+)?/.exec(String(fee ?? "").replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace("٫", "."));
  return found ? Number(found[0].replace(",", ".")) : null;
};
/** Pure: who can be asked now at a known fee first, the lowest first; the rest keep their order. */
export function suggestCarrier(options: CarrierOption[]): { options: CarrierOption[]; suggested: { id: string; reason: string } | null } {
  const rank = (option: CarrierOption) => (option.asks.length ? null : feeNumber(option.fee));
  const sorted = [...options].sort((a, b) => (rank(a) ?? Infinity) === (rank(b) ?? Infinity) ? 0 : (rank(a) ?? Infinity) - (rank(b) ?? Infinity));
  const [first] = sorted;
  if (!first) return { options: sorted, suggested: null };
  const priced = sorted.filter((option) => rank(option) !== null).length;
  return { options: sorted, suggested: { id: first.id, reason: priced > 1 ? "أقل أجرة معلنة بين المتاحين" : priced === 1 ? "أجرته معلنة" : first.kind === "DRIVER" ? "متاح ويخدم مكان الاستلام" : "شركة تستقبل الطلب الآن" } };
}

/** An unanswered request frees the order for another carrier after half an hour. */
async function expireStale(orderId: string) {
  const now = new Date();
  await db.transaction(async (tx) => {
    const gone = await tx.update(orderDeliveries).set({ status: "EXPIRED", updatedAt: now })
      .where(and(eq(orderDeliveries.orderId, orderId), eq(orderDeliveries.status, "REQUESTED"), inArray(orderDeliveries.kind, ["DRIVER", "LINK"]), lt(orderDeliveries.createdAt, new Date(now.getTime() - ANSWER_MS))))
      .returning({ requestId: orderDeliveries.manualRequestId, id: orderDeliveries.id, orderId: orderDeliveries.orderId, marketId: orderDeliveries.marketId });
    for (const { requestId } of gone) await closeDeliveryLink(tx, requestId, "CANCELLED", now);
    return gone;
  }).then(async (gone) => { for (const row of gone) await noteDelivery(row, { status: "EXPIRED", source: "SYSTEM", at: now }); });
}

async function ownOrder(actorId: string, orderId: string, market: Market): Promise<Order> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || order.marketId !== market.id || (order.buyerId !== actorId && order.sellerId !== actorId)) throw fail(404, "الطلب غير موجود", "ORDER_NOT_FOUND");
  return order;
}

const deliveriesOf = (orderId: string) => db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, orderId)).orderBy(desc(orderDeliveries.createdAt)).limit(20);

export async function carrierOptions(input: { actorId: string; orderId: string; market: Market; city?: string; area?: string; only?: string }) {
  const trip = await tripOf(await ownOrder(input.actorId, input.orderId, input.market), input.actorId, input.market);
  if (!trip) throw fail(409, "لا يحتاج هذا الطلب موصّلًا الآن.", "NO_DELIVERY_NEEDED");
  const past = await deliveriesOf(input.orderId);
  const dropoff = trip.dropoff ?? (input.city && input.area ? { city: input.city, area: input.area } : null);
  const profiles = (await openConnectProfiles(input.market.id).catch((): ConnectCapabilityProfile[] => [])).filter((profile) => profile.kindHint.kind === "DELIVERY" && (!input.only || input.only === `c:${profile.partnerId}`) && !past.some((row) => row.partnerId === profile.partnerId && row.status !== "CANCELLED"));
  const [companies, drivers] = await Promise.all([
    companyOptions(profiles, trip, input.actorId, input.market, dropoff),
    driverOptions(trip, past.filter((row) => ["DECLINED", "EXPIRED"].includes(row.status)).map((row) => row.driverId ?? ""), dropoff),
  ]);
  const priced = await withTablePrices([...companies.filter((option) => option.kind === "SYSTEM"), ...companies.filter((option) => option.kind === "LINK"), ...drivers], trip.order, dropoff);
  // Goods with a broken-down driver: only a driver can collect them from him.
  if (await custodyPickup(input.orderId, input.market)) priced.splice(0, priced.length, ...priced.filter((option) => option.kind === "DRIVER"));
  const route = compoundTasksOn() && dropoff && !sameCourierCity(trip.pickup.city, dropoff.city) ? `${trip.pickup.city} ← ${dropoff.city}` : null;
  return { payer: trip.role, collect: trip.collect, ...(route ? { route } : {}), ...(await withFixedDriver(suggestCarrier(priced), input.actorId, trip.order.sellerId)) };
}

// ─── A company's own price table (owner decision 2027-01-01, DINAR_DELIVERY_COMPANY_PRICES) ──────────────────

/**
 * A driver who works for a company does not set a price: the company's system quotes it, or the price table the
 * company wrote when it joined («أسعار التوصيل: عمان 2، باقي المناطق 3») gives it for the buyer's area. The same
 * price is shown to whoever asks before they confirm, and then to the other party and the carrier.
 */
export const companyPricesOn = (env: NodeJS.ProcessEnv = process.env) => partnerRegistryEnabled(env) && env.DINAR_DELIVERY_COMPANY_PRICES?.trim().toLowerCase() === "true";
/** Pure: the table's price for the place: its area first, then its city, then «every other area». */
export function tablePriceOf(prices: readonly PartnerPrice[] | undefined, place: Pick<DeliveryPlace, "city" | "area"> | null): string | null {
  if (!prices?.length || !place) return null;
  const named = prices.filter((row) => row.area !== OTHER_AREAS);
  return (named.find((row) => sameCourierCity(row.area, place.area)) ?? named.find((row) => sameCourierCity(row.area, place.city)) ?? prices.find((row) => row.area === OTHER_AREAS))?.amount ?? null;
}
async function withTablePrices(options: CarrierOption[], order: Order, place: Pick<DeliveryPlace, "city" | "area"> | null): Promise<CarrierOption[]> {
  if (!companyPricesOn() || !place || !options.length) return options;
  const partnerIds = options.filter((option) => option.kind !== "DRIVER").map((option) => option.id.slice(2));
  const driverIds = options.filter((option) => option.kind === "DRIVER").map((option) => option.id.slice(2));
  const entries = await db.select({ partnerId: partnerRegistryEntries.partnerId, driverProfileId: partnerRegistryEntries.driverProfileId, policies: partnerRegistryEntries.policies }).from(partnerRegistryEntries)
    .where(and(eq(partnerRegistryEntries.marketId, order.marketId), or(inArray(partnerRegistryEntries.partnerId, partnerIds.length ? partnerIds : [""]), inArray(partnerRegistryEntries.driverProfileId, driverIds.length ? driverIds : [""]))));
  const tables = new Map(entries.map((entry) => [entry.partnerId ? `c:${entry.partnerId}` : `d:${entry.driverProfileId}`, entry.policies?.prices] as const));
  return options.map((option) => {
    // A company's own system quote for this very order comes first.
    if (option.kind === "SYSTEM" && option.fee) return option;
    const amount = tablePriceOf(tables.get(option.id), place);
    const minor = amount ? fareMinorOf(amount, order.minorUnitScale) : null;
    return minor ? { ...option, fee: `${fareText(minor, order)} من أسعار ${option.name}`.slice(0, 120), table: true, quotes: false } : option;
  });
}

/** The company's price once the person has answered what it asks; nothing is ordered. */
export async function carrierQuote(input: { actorId: string; orderId: string; market: Market; option: string; answers: Record<string, string>; city?: string; area?: string }) {
  const trip = await tripOf(await ownOrder(input.actorId, input.orderId, input.market), input.actorId, input.market);
  const dropoff = trip?.dropoff ?? (input.city && input.area ? { city: input.city, area: input.area } : null);
  const open = (await openConnectProfiles(input.market.id)).some((profile) => profile.kindHint.kind === "DELIVERY" && input.option === `c:${profile.partnerId}`);
  const company = trip && dropoff && open ? await companyTools(input.option.slice(2)) : null;
  return { fee: company && !company.manual ? await quoteOf(company, trip!, input.actorId, input.market, dropoff!, input.answers) : null };
}

/** The company's own references, for asking it about the status later; nothing else of its answer is kept. */
export function receiptOf(data: unknown): Record<string, string | number> {
  const source = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => /id$|number|track|ref|awb/i.test(key) && (typeof value === "number" || (typeof value === "string" && value.length <= 120))).slice(0, 10)) as Record<string, string | number>;
}

/** The person's own tap: this carrier, this order, everything read again on the server. */
export async function requestCarrier(input: { actorId: string; orderId: string; market: Market; option: string; address?: { city: string; area: string; details: string }; answers?: Record<string, string> }) {
  await expireStale(input.orderId);
  const trip = await tripOf(await ownOrder(input.actorId, input.orderId, input.market), input.actorId, input.market);
  if (!trip) throw fail(409, "لا يمكن طلب التوصيل في حالة الطلب الحالية.", "NO_DELIVERY_NEEDED");
  if (await waitsForReady(trip.order, trip.role)) throw fail(409, "ينتظر الطلب تجهيز البائع. اطلب من ينقله حين يجهز.", "NOT_READY");
  const custody = await custodyPickup(trip.order.id, input.market);
  const buyerPhone = publicPhoneOf(String((trip.order.data as any).direct.buyerPhone ?? ""), input.market.id)?.e164 ?? null;
  const dropoff = trip.dropoff ?? (input.address ? { ...input.address, phone: buyerPhone } : null);
  if (!dropoff) throw fail(400, "اكتب عنوان التوصيل.", "ADDRESS_REQUIRED");
  const { options } = await carrierOptions({ ...input, city: dropoff.city, area: dropoff.area, only: input.option });
  const chosen = options.find((option) => option.id === input.option);
  if (!chosen) throw fail(409, "لم يعد هذا الموصّل متاحًا. اختر غيره.", "CARRIER_UNAVAILABLE");
  const target = input.option.slice(2);
  const id = randomUUID();
  const answers = input.answers ?? {};
  if (custody && chosen.kind !== "DRIVER") throw fail(409, "الطلب مع السائق الذي تعطلت مركبته؛ اختر سائقًا يستلمه منه.", "CUSTODY_DRIVER_ONLY");
  const base = { id, orderId: trip.order.id, marketId: input.market.id, kind: chosen.kind, carrierName: chosen.name, requestedBy: input.actorId, payer: trip.role, feeNote: chosen.fee, pickup: custody?.pickup ?? trip.pickup, dropoff };
  const insert = async (values: Partial<typeof orderDeliveries.$inferInsert>) => {
    try {
      await db.transaction(async (tx) => {
        // The order cannot end between the check and the request.
        const [order] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, trip.order.id)).for("update");
        if (!order || !["ACCEPTED", "IN_PROGRESS"].includes(order.status)) throw fail(409, "تغيّرت حالة الطلب.", "NO_DELIVERY_NEEDED");
        await tx.insert(orderDeliveries).values({ ...base, ...values });
      });
    } catch (error) {
      if ((error as any)?.code === "23505" || (error as any)?.cause?.code === "23505") throw fail(409, "طُلب التوصيل لهذا الطلب بالفعل.", "DELIVERY_EXISTS");
      throw error;
    }
  };
  if (chosen.kind === "DRIVER") {
    const [profile] = await db.select({ userId: driverProfiles.userId }).from(driverProfiles).where(eq(driverProfiles.id, target));
    // The fare of this order is the one the asker accepts, not the driver's usual note.
    await insert({ driverId: profile!.userId, ...(deliveryFareOn() && !chosen.table ? { feeNote: null } : {}), ...(custody ? { receipt: { [CUSTODY_FROM_KEY]: custody.from.id } } : {}) });
    await noteDelivery({ id, orderId: trip.order.id, marketId: input.market.id }, { status: "REQUESTED", source: "REQUEST" });
    announceCarrierAsked(trip.order.id, { userId: profile!.userId });
    return;
  }
  const company = await companyTools(target);
  if (!company) throw fail(409, "لم تعد الشركة متاحة. اختر غيرها.", "CARRIER_UNAVAILABLE");
  // A link shows the areas until the company accepts; the address then comes from this row.
  const facts = { title: trip.title, quantity: trip.order.quantity, pickup: trip.pickup, dropoff, collect: trip.collect, buyerName: trip.buyerName };
  const { args, asks } = company.manual
    ? { args: { details: `توصيل: ${trip.title}`, ...(company.write.schema.properties?.quantity ? { quantity: Math.min(trip.order.quantity, 99) } : {}), pickup: lineOf({ ...trip.pickup, details: null }), dropoff: lineOf({ ...dropoff, details: null }) } as Record<string, unknown>, asks: [] }
    : carrierArguments(company.write.schema, facts, true, answers);
  if (asks.length) throw fail(400, `تحتاج ${chosen.name}: ${asks.map((ask) => ask?.label ?? "بيانات لا نملكها").join("، ")}.`, "CARRIER_NEEDS");
  if (!base.feeNote && !company.manual && Object.keys(answers).length) base.feeNote = await quoteOf(company, trip, input.actorId, input.market, dropoff, answers);
  await insert({ partnerId: target, integrationId: company.write.integrationId });
  try {
    const call = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: company.write.integrationId, toolName: company.write.name, arguments: args, ...connect() });
    // The tap on this company, with the order in front of the person, is the confirmation.
    const done = call.status === "CONFIRMATION_REQUIRED" ? await confirmToolCall({ actorId: input.actorId, market: input.market, confirmationId: call.confirmationId, ...connect() }) : call;
    if (done.status !== "EXECUTED") throw fail(502, "لم تستقبل الشركة الطلب. اختر غيرها.", "CARRIER_REFUSED");
    const data = done.result.data as { requestId?: string } | null;
    await db.update(orderDeliveries)
      .set(company.manual ? { manualRequestId: data?.requestId ?? null } : { receipt: receiptOf(data), syncedAt: new Date(), ...(base.feeNote ? {} : { feeNote: quoteLine(data) }) })
      .where(eq(orderDeliveries.id, id));
    await noteDelivery({ id, orderId: trip.order.id, marketId: input.market.id }, { status: "REQUESTED", source: "REQUEST" });
    announceCarrierAsked(trip.order.id, { partnerId: target });
  } catch (error) {
    await db.update(orderDeliveries).set({ status: "DECLINED", updatedAt: new Date() }).where(eq(orderDeliveries.id, id));
    const refused = (error as { code?: string }).code === "CARRIER_REFUSED";
    await noteDelivery({ id, orderId: trip.order.id, marketId: input.market.id }, { status: "DECLINED", source: refused ? "CARRIER_API" : "SYSTEM" });
    if ((error as { expose?: boolean }).expose && (error as { code?: string }).code === "CARRIER_REFUSED") throw error;
    logger.warn({ orderId: input.orderId, code: (error as { code?: string }).code ?? "PROVIDER_ERROR" }, "carrier did not take the delivery");
    throw fail(502, "تعذر الوصول إلى نظام الشركة، ولا أعرف إن وصلها الطلب. اسألها أو اختر غيرها.", "CARRIER_UNREACHABLE");
  }
}

export async function cancelCarrier(input: { actorId: string; orderId: string; market: Market }) {
  await ownOrder(input.actorId, input.orderId, input.market);
  const now = new Date();
  await db.transaction(async (tx) => {
    const [row] = await tx.update(orderDeliveries).set({ status: "CANCELLED", updatedAt: now, ...(carrierCancelSyncOn() ? markCancelled() : {}) })
      .where(and(eq(orderDeliveries.orderId, input.orderId), eq(orderDeliveries.requestedBy, input.actorId), inArray(orderDeliveries.status, ["REQUESTED", "ACCEPTED"])))
      .returning();
    if (!row) throw fail(409, "لا يمكن إلغاء التوصيل بعد خروجه.", "DELIVERY_LOCKED");
    await closeDeliveryLink(tx, row.manualRequestId, "CANCELLED", now);
    return row;
  }).then((row) => noteDelivery(row, { status: "CANCELLED", source: "PARTY", at: now }));
  await tellCompaniesCancelled(input.orderId);
}

// ─── A cancelled delivery, told to the company's own system ─────────────────────

type ReceiptValues = Record<string, string | number>;
/** Pure: the company's cancel arguments from its own references alone, or null when they are not enough. */
export function cancelArguments(schema: ArgumentSchema, receipt: ReceiptValues): Record<string, unknown> | null {
  const known = Object.entries(receipt).filter(([key]) => key !== CANCEL_MARK);
  const same = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const args: Record<string, unknown> = {};
  for (const name of schema.required ?? []) {
    const spec = schema.properties?.[name];
    if (spec?.properties) {
      const inner = cancelArguments(spec, receipt);
      if (!inner) return null;
      args[name] = inner;
      continue;
    }
    const exact = known.find(([key]) => same(key) === same(name))?.[1];
    // One reference only: it is the shipment, whatever the company calls it when cancelling.
    const only = known.length === 1 && /^id$|(?:order|shipment|tracking|delivery|parcel|awb|request|reference)/i.test(name) ? known[0]![1] : undefined;
    const value = typedValue(spec, exact ?? only ?? (/reason|note|comment/i.test(name) ? "أُلغي الطلب" : undefined));
    if (value === undefined) return null;
    args[name] = value;
  }
  // Without one of its references the company cannot know which delivery is meant.
  const sent = JSON.stringify(args);
  return known.some(([, value]) => sent.includes(JSON.stringify(value)) || sent.includes(JSON.stringify(String(value)))) ? args : null;
}

const cancelToolOf = async (row: Pick<Row, "partnerId" | "integrationId">) =>
  (await customerToolsOf(row.partnerId!)).find((tool) => tool.capability === "CANCEL" && tool.integrationId === row.integrationId);

/** A company can answer the call and still refuse in its words. */
const refusedBy = (data: unknown) => {
  const answer = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  return answer.success === false || answer.ok === false || Boolean(answer.error) || /fail|error|reject|denied|refus|not_|cannot|مرفوض|تعذر/iu.test(String(answer.status ?? answer.result ?? ""));
};

/**
 * Tells the company, once, about deliveries of this order that were cancelled here. The person who asked
 * for the delivery is the one who cancels it. What it could not confirm is said in the card as such.
 */
export async function tellCompaniesCancelled(orderId: string): Promise<void> {
  if (!carrierCancelSyncOn()) return;
  const mark = sql`${orderDeliveries.receipt} ->> ${CANCEL_MARK}`;
  const set = (to: string) => ({ receipt: sql`${orderDeliveries.receipt} || ${JSON.stringify({ [CANCEL_MARK]: to })}::jsonb` });
  const due: Row[] = await db.update(orderDeliveries).set(set("ASKED")).where(and(eq(orderDeliveries.orderId, orderId), eq(orderDeliveries.status, "CANCELLED"), sql`${mark} = 'DUE'`)).returning();
  for (const row of due) {
    let told = false;
    try {
      const tool = await cancelToolOf(row);
      const args = tool && cancelArguments(tool.schema, row.receipt ?? {});
      const [marketRow] = await db.select().from(markets).where(eq(markets.id, row.marketId));
      if (tool && args && marketRow) {
        const base = { actorId: row.requestedBy, market: await resolveMarket(marketRow), ...connect() };
        const call = await callConnectTool({ ...base, integrationId: tool.integrationId, toolName: tool.name, arguments: args });
        const done = call.status === "CONFIRMATION_REQUIRED" ? await confirmToolCall({ ...base, confirmationId: call.confirmationId }) : call;
        told = done.status === "EXECUTED" && !refusedBy(done.result.data);
      }
    } catch (error) {
      logger.warn({ event: "carrier_cancel_not_told", orderId, code: (error as { code?: string }).code ?? "PROVIDER_ERROR" }, "the company was not told of the cancellation");
    }
    await db.update(orderDeliveries).set(set(told ? "TOLD" : "FAILED")).where(eq(orderDeliveries.id, row.id));
  }
}
/** After an order was cancelled: never holds or undoes the cancellation. */
export function tellCompaniesInBackground(order: { id: string; status: string }): void {
  if (order.status === "CANCELLED") void tellCompaniesCancelled(order.id).catch((error) => logger.warn({ event: "carrier_cancel_not_told", err: error }, "the company was not told of the cancellation"));
}

/** For whoever asked for the delivery: whether the company knows it is off. */
function droppedOf(row: Row | undefined, actorId: string) {
  const state = row?.status === "CANCELLED" && row.requestedBy === actorId ? (row.receipt ?? {})[CANCEL_MARK] : undefined;
  return state ? { name: row!.carrierName, told: state === "TOLD", tracking: trackingOf(row!.receipt) } : null;
}

// ─── The company's own system: its status, read at most once a minute while someone looks ───────

/** Pure: a company's own status word as one of ours; anything unknown changes nothing. */
export function carrierStatusOf(raw: unknown): "ACCEPTED" | "ON_THE_WAY" | "DELIVERED" | "CANCELLED" | null {
  const text = String(raw ?? "").toLowerCase().replace(/[\s-]+/g, "_").slice(0, 60);
  if (/^(?:un|not_|fail|undeliver)/.test(text)) return null;
  if (/out_for|on_the_way|in_transit|picked|transit|shipped|في_الطريق|خرج/u.test(text)) return "ON_THE_WAY";
  if (/^(?:delivered|completed)$|^(?:تم_التسليم|سُ?لّ?م)$/u.test(text)) return "DELIVERED";
  if (/cancel|reject|returned|ملغ|أُلغي/u.test(text)) return "CANCELLED";
  if (/accept|confirm|assigned|scheduled|قبل|مؤكد/u.test(text)) return "ACCEPTED";
  return null;
}

const ORDER_OF = ["REQUESTED", "ACCEPTED", "ON_THE_WAY", "DELIVERED"];
async function syncSystem(row: Row, market: Market): Promise<Row> {
  if (row.kind !== "SYSTEM" || !OPEN_DELIVERY.includes(row.status) || (row.syncedAt && Date.now() - row.syncedAt.getTime() < SYNC_MS)) return row;
  const now = new Date();
  await db.update(orderDeliveries).set({ syncedAt: now }).where(eq(orderDeliveries.id, row.id));
  const tracker = (await customerToolsOf(row.partnerId!)).find((tool) => tool.capability === "TRACK" && tool.integrationId === row.integrationId);
  if (!tracker) return row;
  const receipt = row.receipt ?? {};
  const args = Object.fromEntries((tracker.schema.required ?? []).map((name) => [name, receipt[name] ?? (/id$|number|track|ref|awb/i.test(name) ? Object.values(receipt)[0] : undefined)]).filter(([, value]) => value !== undefined));
  if ((tracker.schema.required ?? []).some((name) => args[name] === undefined)) return row;
  const read = await callConnectTool({ actorId: row.requestedBy, market, integrationId: tracker.integrationId, toolName: tracker.name, arguments: args, ...connect() }).catch(() => null);
  if (read?.status !== "EXECUTED") return row;
  const data = read.result.data as Record<string, unknown> | null;
  const word = typeof data === "object" && data ? data.status ?? data.state : data;
  if (deliveryStandardOn()) return applyCarrierWord(row, word, "CARRIER_API", { reason: typeof data === "object" && data ? data.reason ?? data.failure_reason : null, at: now });
  const next = carrierStatusOf(word);
  if (!next || (next !== "CANCELLED" && ORDER_OF.indexOf(next) <= ORDER_OF.indexOf(row.status))) return row;
  const [updated] = await db.update(orderDeliveries).set({ status: next, updatedAt: now }).where(and(eq(orderDeliveries.id, row.id), eq(orderDeliveries.status, row.status))).returning();
  if (updated && next === "ON_THE_WAY") announceOrder(row.orderId, "picked_up");
  return updated ?? row;
}

/**
 * A company's own word about its delivery (its system read, or its signed webhook), applied as the standard:
 * logged as said, and the row moves forward only. A failure closes the row (CANCELLED, without telling the
 * company back, since the word came from it) so that another carrier can be asked; the log keeps FAILED.
 */
export async function applyCarrierWord(row: Row, word: unknown, source: "CARRIER_API" | "CARRIER_WEBHOOK", extra: { reason?: unknown; providerEventId?: string | null; at?: Date } = {}): Promise<Row> {
  const status: DeliveryStatus | null = carrierWordOf(word);
  if (!status) return row;
  const at = extra.at ?? new Date();
  await noteDelivery(row, { status, source, providerStatus: String(word ?? "").slice(0, 80), providerEventId: extra.providerEventId ?? null, reason: status === "FAILED" ? failureReasonOf(extra.reason ?? word) : null, at });
  const current = fromOrderDelivery(row.status);
  const next = rowStatusOf(status);
  if (!current || next === row.status || !canAdvance(current, status === "PICKED_UP" ? "IN_TRANSIT" : status)) return row;
  const [updated] = await db.update(orderDeliveries).set({ status: next, updatedAt: at }).where(and(eq(orderDeliveries.id, row.id), eq(orderDeliveries.status, row.status))).returning();
  if (updated && next === "ON_THE_WAY") announceOrder(row.orderId, "picked_up");
  return updated ?? row;
}

/** On only with the standard itself and by the owner's word: a company's signed webhook moves its delivery. */
export const deliveryWebhookStatusOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DELIVERY_WEBHOOK_STATUS?.trim().toLowerCase() === "true";

const ORDER_EVENT_WORDS: Record<string, DeliveryStatus> = { RECEIVED: "ACCEPTED", ACCEPTED: "ACCEPTED", PREPARING: "ACCEPTED", READY: "ACCEPTED", OUT_FOR_DELIVERY: "IN_TRANSIT", DELIVERED: "DELIVERED", CANCELLED: "CANCELLED" };

/**
 * A verified, first-time webhook event of a company's integration (connect/webhook-receiver.ts): the open
 * delivery of THIS integration whose own reference the event names is moved forward, as its system read
 * would. Another integration's delivery, an unknown reference or a closed delivery changes nothing.
 */
export async function applyDeliveryWebhook(integrationId: string, event: { eventId: string; type: string; occurredAt: string; status: string; shipmentRef?: string; orderRef?: string; reason?: string }, nowMs = Date.now()): Promise<boolean> {
  const reference = event.shipmentRef ?? event.orderRef;
  const word: DeliveryStatus | undefined = event.type === "DELIVERY_STATUS_CHANGED" ? (event.status as DeliveryStatus) : ORDER_EVENT_WORDS[event.status];
  if (!reference || !word) return false;
  const [row] = await db.select().from(orderDeliveries)
    .where(and(eq(orderDeliveries.integrationId, integrationId), eq(orderDeliveries.kind, "SYSTEM"), inArray(orderDeliveries.status, OPEN_DELIVERY), sql`exists (select 1 from jsonb_each_text(${orderDeliveries.receipt}) as ref(key, value) where ref.value = ${reference} and ref.key <> ${CANCEL_MARK})`))
    .orderBy(desc(orderDeliveries.createdAt)).limit(1);
  if (!row) return false;
  const said = Date.parse(event.occurredAt);
  const at = new Date(Number.isFinite(said) ? Math.min(said, nowMs) : nowMs);
  const after = await applyCarrierWord(row, word, "CARRIER_WEBHOOK", { providerEventId: event.eventId, reason: event.reason ?? word, at });
  return after !== row;
}

const trackingOf = (receipt: Row["receipt"]) => {
  const found = Object.entries(receipt ?? {}).find(([key]) => /track.*(?:number|id|code|no)$|awb|^tracking$/i.test(key));
  return found ? String(found[1]).slice(0, 60) : null;
};

/** What both parties see about the carrier in the order card. */
/** The area the buyer named for this order in the conversation («لبيتي بالجبيهة»), theirs to complete. */
async function namedDestination(orderId: string, actorId: string): Promise<{ city: string; area: string } | null> {
  const [set] = await db.select({ query: aiResultSets.query }).from(aiResultSets)
    .innerJoin(conversations, eq(conversations.id, aiResultSets.conversationId))
    .where(and(eq(conversations.ownerUserId, actorId), sql`${aiResultSets.query} ->> 'orderId' = ${orderId}`, sql`${aiResultSets.query} ? 'deliverTo'`, sql`${aiResultSets.createdAt} > now() - interval '2 days'`))
    .orderBy(desc(aiResultSets.createdAt)).limit(1);
  const to = (set?.query as { deliverTo?: { city?: unknown; area?: unknown } } | undefined)?.deliverTo;
  return to ? { city: String(to.city ?? ""), area: String(to.area ?? "") } : null;
}

export async function carrierView(input: { actorId: string; order: Order; market: Market }) {
  if (input.order.status === "CANCELLED" && carrierCancelSyncOn()) {
    await tellCompaniesCancelled(input.order.id);
    const dropped = droppedOf((await deliveriesOf(input.order.id))[0], input.actorId);
    return dropped ? { canRequest: false, needsAddress: false, place: null, missed: null, dropped, current: null } : null;
  }
  if (!["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED", "COMPLETED"].includes(input.order.status)) return null;
  await expireStale(input.order.id);
  const [latest] = await deliveriesOf(input.order.id);
  const row = latest ? await syncSystem(latest, input.market) : undefined;
  const current = row && [...OPEN_DELIVERY, "DELIVERED"].includes(row.status) ? row : null;
  const trip = current ? null : await tripOf(input.order, input.actorId, input.market);
  const saved = trip && !trip.dropoff ? await savedOrderDetails(input.actorId) : null;
  const named = trip && !trip.dropoff ? await namedDestination(input.order.id, input.actorId) : null;
  let phone = null;
  if (current?.driverId && ["ACCEPTED", "ON_THE_WAY"].includes(current.status)) {
    const profile = await driverProfileFor(current.driverId, input.market.id);
    phone = profile?.publicPhoneConsentAt ? publicPhoneOf(profile.publicPhone, input.market.id) ?? null : null;
  }
  const canCancel = Boolean(current && current.requestedBy === input.actorId && ["REQUESTED", "ACCEPTED"].includes(current.status));
  const tellsCompany = Boolean(canCancel && current!.kind === "SYSTEM" && carrierCancelSyncOn() && (await cancelToolOf(current!)));
  const waiting = trip ? await waitsForReady(trip.order, trip.role) : false;
  return {
    canRequest: Boolean(trip) && !waiting,
    ...(waiting ? { waitingReady: "ينتظر الطلب تجهيز البائع. يصلك تنبيه حين يجهز، ثم تطلب من ينقله بضغطة." } : {}),
    dropped: current ? null : droppedOf(row, input.actorId),
    needsAddress: Boolean(trip && !trip.dropoff),
    /** The buyer's own saved address, so a carrier can be suggested without typing. */
    place: named && !(saved?.details && saved.area === named.area && saved.city === named.city) ? { ...named, details: "" }
      : saved?.city && saved.area && saved.details ? { city: saved.city, area: saved.area, details: saved.details } : null,
    /** Why the last one did not work out, so the person knows to choose again. */
    missed: !current && row && ["DECLINED", "EXPIRED"].includes(row.status) && trip ? { name: row.carrierName, status: row.status, ...(driverStepsOn() && declineReasonOf(row) ? { reason: DECLINE_LABELS[declineReasonOf(row)!] } : {}), ...(row.status === "DECLINED" && row.fareState === "PROPOSED" && row.requestedBy === input.actorId ? { fareDeclined: true } : {}) } : null,
    current: current
      ? { name: current.carrierName, kind: current.kind, status: current.status, fee: current.feeNote, payer: current.payer, tracking: trackingOf(current.receipt), phone, canCancel, tellsCompany, ...fareOf(current, input.order, input.actorId), ...(current.kind === "OWN" ? { own: true, canSetOff: current.status === "ACCEPTED" && current.driverId === input.actorId } : {}), ...problemFor(current, input.order, input.actorId), ...(driverStepsOn() && current.kind === "DRIVER" ? { steps: stepsOf(current) } : {}), ...(merchantHandoffOn() && custodyOf(current, current.carrierName) ? { custody: custodyOf(current, current.carrierName) } : {}), ...(deliveryCardOn() ? { standard: await standardView(current), payment: paymentOf(input.order, (await agreementsOf([input.order.id])).get(input.order.id)) } : {}) }
      : null,
    /** The seller may carry it themselves: no carrier is asked, and the buyer's code ends it as always. */
    ...(deliveryCardOn() && trip?.role === "SELLER" ? { selfDelivery: ownDeliveryOn() ? "أو وصّله بنفسك أو بموصّلي متجرك، ويتابع المشتري الخطوات نفسها حتى يعطيك رمز الاستلام." : "أو وصّله بنفسك أو بموصّلي متجرك: لا تطلب موصّلًا، وعند التسليم أدخل رمز المشتري." } : {}),
    ...(ownDeliveryOn() && trip?.role === "SELLER" && trip.dropoff ? { canDeliverOwn: true } : {}),
  };
}

// ─── The independent driver, in their own Jassim ───────────────────────────────

/**
 * What the carrier and both parties see about the product's money, the same words for all three: already
 * paid to the seller, to be collected in cash at the door (and how much), or a transfer the seller has not
 * confirmed yet. Jassim holds none of it; the seller's own confirmation is what makes it paid.
 */
export type DeliveryPayment = { state: "PAID" | "COLLECT" | "TRANSFER_UNCONFIRMED"; label: string; collect: string | null };
export function paymentOf(order: Pick<Order, "data" | "subtotalMinor" | "minorUnitScale" | "currencyCode">, agreementStatus: string | null | undefined): DeliveryPayment {
  const amount = `${(order.subtotalMinor / 10 ** order.minorUnitScale).toFixed(order.minorUnitScale)} ${order.currencyCode}`;
  if (agreementStatus === "SELLER_CONFIRMED_RECEIPT" || agreementStatus === "COMPLETED") return { state: "PAID", label: "ثمن الطلب مدفوع للبائع، لا تستلم من المشتري شيئًا", collect: null };
  if ((order.data as any)?.direct?.method === "CASH_IN_PERSON") return { state: "COLLECT", label: `الدفع عند الاستلام: يستلم الموصّل ${amount} من المشتري ويسلّمها للبائع`, collect: amount };
  return { state: "TRANSFER_UNCONFIRMED", label: "الدفع بتحويل لم يؤكد البائع استلامه بعد، لا تستلم من المشتري شيئًا", collect: null };
}
const agreementsOf = async (orderIds: readonly string[]) => new Map(orderIds.length ? (await db.select({ orderId: dealPaymentAgreements.orderId, status: dealPaymentAgreements.status }).from(dealPaymentAgreements).where(inArray(dealPaymentAgreements.orderId, [...orderIds]))).map((row) => [row.orderId, row.status] as const) : []);

/** The tracking card's part from the delivery standard: one status, its steps and who said each step. */
async function standardView(row: Row) {
  if (!deliveryCardOn()) return null;
  const timeline = (await deliveryTimelines([row.id])).get(row.id) ?? [];
  const status = standardStatusOf(row.status, timeline);
  const last = timeline.at(-1);
  return {
    status, label: DELIVERY_STATUS_LABELS[status], steps: trackingSteps(status),
    timeline: timeline.map((event) => ({ status: event.status, label: DELIVERY_STATUS_LABELS[event.status], by: DELIVERY_SOURCE_LABELS[event.source], at: event.at, reason: event.reason ? FAILURE_REASON_LABELS[event.reason] : null })),
    updatedAt: last?.at ?? row.updatedAt.toISOString(),
  };
}
/** The one tracking card and the payment words, on the owner's word only (needs the standard too). */
export const deliveryCardOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DELIVERY_CARD?.trim().toLowerCase() === "true";

function jobView(row: Row, order: Order, agreementStatus?: string | null) {
  const taken = ["ACCEPTED", "ON_THE_WAY"].includes(row.status);
  const place = (value: DeliveryPlace) => ({ city: value.city, area: value.area, details: taken ? value.details ?? null : null, phone: taken && value.phone ? publicPhoneOf(value.phone, row.marketId) ?? null : null });
  return {
    id: row.id, status: row.status, title: titleOf(order.data), quantity: order.quantity,
    pickup: place(row.pickup), dropoff: place(row.dropoff), fee: row.feeNote, payer: row.payer,
    // Only what is still owed: once the seller confirmed the money, the driver collects nothing.
    collect: paymentOf(order, agreementStatus).collect,
    ...(deliveryCardOn() ? { payment: paymentOf(order, agreementStatus) } : {}),
    ...(deliveryFareOn() && row.kind === "DRIVER" ? { fare: fareView(row, order) } : {}),
    ...(deliveryProblemsOn() && row.kind === "DRIVER" ? { problem: problemOf(row), ...(merchantHandoffOn() ? { canBreakdown: true } : {}) } : {}),
    ...(driverStepsOn() && row.kind === "DRIVER" ? { steps: stepsOf(row), photoRequired: photoRequired(order) } : {}),
    answerBy: row.status === "REQUESTED" ? new Date(row.createdAt.getTime() + ANSWER_MS).toISOString() : null,
  };
}

/**
 * Nothing is left for the driver, whoever ended it. The seller's own word («تم البيع بدون رمز») is not here: the
 * driver may still be on the way and needs the address.
 */
const NOTHING_TO_CARRY = ["BUYER_CONFIRMED", "COMPLETED", "CANCELLED", "RESOLVED"];

export async function driverJobs(driverId: string, marketId: string) {
  const rows = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .where(and(eq(orderDeliveries.driverId, driverId), eq(orderDeliveries.marketId, marketId), sql`${orderDeliveries.kind} <> 'OWN'`, notInArray(orders.status, NOTHING_TO_CARRY), sql`(${orderDeliveries.status} IN ('ACCEPTED','ON_THE_WAY') OR (${orderDeliveries.status} = 'REQUESTED' AND ${orderDeliveries.createdAt} > now() - interval '30 minutes'))`))
    .orderBy(sql`(${orderDeliveries.status} = 'REQUESTED') desc, ${orderDeliveries.createdAt}`).limit(20);
  const agreements = await agreementsOf(rows.map(({ order }) => order.id));
  // A new request while another is still being carried: said, never hidden (the driver decides).
  const carrying = rows.filter(({ row }) => ["ACCEPTED", "ON_THE_WAY"].includes(row.status)).length;
  return { jobs: rows.map(({ row, order }) => ({ ...jobView(row, order, agreements.get(order.id)), ...(deliveryProblemsOn() && row.status === "REQUESTED" && carrying ? { carrying } : {}) })) };
}

export const DRIVER_ACTIONS = ["ACCEPT", "DECLINE", "ON_THE_WAY", "DELIVERED", "QUOTE", "PROBLEM", "AT_PICKUP", "AT_DROPOFF"] as const;
export async function answerJob(input: { actorId: string; id: string; market: Market; action: (typeof DRIVER_ACTIONS)[number]; code?: string; fare?: string; problem?: ProblemKind; reason?: DeclineReason; photo?: string }) {
  const [row] = await db.select().from(orderDeliveries).where(and(eq(orderDeliveries.id, input.id), eq(orderDeliveries.driverId, input.actorId), eq(orderDeliveries.marketId, input.market.id)));
  if (!row) throw fail(404, "طلب التوصيل غير موجود", "DELIVERY_NOT_FOUND");
  if (input.action === "DELIVERED") return handOver(row, input.actorId, input.code ?? "");
  if (input.action === "DECLINE" && row.status === "REQUESTED" && Date.now() - row.createdAt.getTime() > ANSWER_MS) throw fail(409, "انتهت مهلة هذا الطلب.", "DELIVERY_EXPIRED");
  if (input.action === "ACCEPT" || input.action === "QUOTE") {
    const [user] = await db.select().from(users).where(eq(users.id, input.actorId));
    const blocked = driverWorkBlock(await driverProfileFor(input.actorId, input.market.id), user, input.market);
    if (blocked) throw fail(409, blocked, "DRIVER_BLOCKED");
    if (Date.now() - row.createdAt.getTime() > ANSWER_MS) throw fail(409, "انتهت مهلة هذا الطلب.", "DELIVERY_EXPIRED");
  }
  if (input.action === "QUOTE") return quoteFare(row, input.fare ?? "");
  if (input.action === "PROBLEM") return reportProblem(row, input.problem ?? "BUYER_UNAVAILABLE");
  if (input.action === "AT_PICKUP" || input.action === "AT_DROPOFF") return arrived(row, input.action);
  if (driverStepsOn() && row.kind === "DRIVER") {
    // The reason and the photo are kept only for a step the row still allows.
    const to = input.action === "DECLINE" ? "DECLINED" : input.action === "ON_THE_WAY" ? "ON_THE_WAY" : null;
    if (to && !FROM[to]!.includes(row.status)) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
    if (input.action === "DECLINE" && input.reason) await markReceipt(row, { [DECLINE_KEY]: input.reason });
    if (input.action === "ON_THE_WAY") await pickupProof(row, input.actorId, input.photo);
  }
  // With a price per order the asker's yes to the fare is what accepts the delivery.
  if (input.action === "ACCEPT" && deliveryFareOn() && !row.feeNote) throw fail(409, "اكتب أجرتك لهذا الطلب، ويبدأ التوصيل حين يقبلها من طلبه.", "FARE_FIRST");
  await move(row, input.action === "ACCEPT" ? "ACCEPTED" : input.action === "DECLINE" ? "DECLINED" : "ON_THE_WAY", input.actorId);
  if (input.action === "ON_THE_WAY" && merchantHandoffOn()) await custodyTaken(row);
  await readDeliveryRequest(input.actorId, row.orderId);
}

const FROM: Record<string, string[]> = { ACCEPTED: ["REQUESTED"], DECLINED: ["REQUESTED"], ON_THE_WAY: ["ACCEPTED"], CANCELLED: ["REQUESTED", "ACCEPTED", "ON_THE_WAY"] };
async function move(row: Row, to: "ACCEPTED" | "DECLINED" | "ON_THE_WAY" | "CANCELLED", actorId?: string) {
  if (row.status === to) return;
  const [updated] = await db.update(orderDeliveries).set({ status: to, updatedAt: new Date() }).where(and(eq(orderDeliveries.id, row.id), inArray(orderDeliveries.status, FROM[to]!))).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  await noteDelivery(row, { status: fromOrderDelivery(to)!, source: actorId ? (row.kind === "DRIVER" ? "DRIVER" : "PARTY") : row.kind === "LINK" ? "CARRIER_LINK" : "SYSTEM" });
  if (to === "ON_THE_WAY") announceOrder(row.orderId, "picked_up", actorId);
  // A company's link already tells whoever asked; the driver's answer is told here.
  else if (row.kind === "DRIVER" && to !== "CANCELLED") announceCarrierAnswer(row.orderId, row.requestedBy, to);
}

/** The buyer's code, entered by whoever carried the order. A wrong try is kept, as for the seller. */
async function handOver(row: Row, driverId: string | null, code: string) {
  if (!["ACCEPTED", "ON_THE_WAY"].includes(row.status)) throw fail(409, "لا يمكن تسجيل التسليم الآن.", "DELIVERY_CHANGED");
  let before = "";
  const result: CodeOutcome = await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, row.orderId)).for("update");
    const [still] = await tx.select({ status: orderDeliveries.status }).from(orderDeliveries).where(eq(orderDeliveries.id, row.id)).for("update");
    if (!still || !["ACCEPTED", "ON_THE_WAY"].includes(still.status)) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
    before = order!.status;
    const [agreement] = await tx.select({ status: dealPaymentAgreements.status }).from(dealPaymentAgreements).where(eq(dealPaymentAgreements.orderId, row.orderId)).limit(1);
    const now = new Date();
    const outcome = await enterHandoverCode(tx, order!, driverId ?? order!.sellerId, code, now, { sellerPaid: agreement?.status === "SELLER_CONFIRMED_RECEIPT" });
    if (outcome.outcome === "ACCEPTED") {
      await tx.update(orderDeliveries).set({ status: "DELIVERED", updatedAt: now }).where(eq(orderDeliveries.id, row.id));
      await closeDeliveryLink(tx, row.manualRequestId, "DELIVERED", now);
    }
    return outcome;
  });
  if (result.outcome === "REJECTED") throw fail(422, `رمز التسليم غير صحيح. المحاولات المتبقية: ${result.attemptsRemaining}`, "HANDOVER_CODE_WRONG");
  if (result.outcome === "LOCKED") throw fail(423, "قُفل رمز التسليم. يؤكد المشتري الاستلام من حسابه.", "HANDOVER_LOCKED");
  await noteDelivery(row, { status: "DELIVERED", source: "BUYER_CODE" });
  announceOrderChange(before, result.order, driverId);
}

// ─── The independent driver's price for one order (owner decision 2027-01-01, DINAR_DELIVERY_FARE) ─────────────

/** The driver offers a price while the request waits; the party who asked accepts it with one tap before it starts. */
export const deliveryFareOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DELIVERY_FARE?.trim().toLowerCase() === "true";
const FARE_MAX_MINOR = 100_000_000;
/** Pure: a written price in the order's minor units («3», «2.5», «٣٫٢٥٠»), or null when it is not one. */
export function fareMinorOf(value: string, scale: number): number | null {
  const plain = String(value ?? "").trim().replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[٫,]/, ".");
  const found = /^(\d{1,7})(?:\.(\d+))?$/.exec(plain);
  if (!found || (found[2]?.length ?? 0) > scale) return null;
  const minor = Number(found[1]) * 10 ** scale + Number((found[2] ?? "").padEnd(scale, "0") || 0);
  return minor > 0 && minor <= FARE_MAX_MINOR ? minor : null;
}
const fareText = (minor: number, order: Pick<Order, "minorUnitScale" | "currencyCode">) => `${(minor / 10 ** order.minorUnitScale).toFixed(order.minorUnitScale)} ${order.currencyCode}`;
function fareView(row: Row, order: Pick<Order, "minorUnitScale" | "currencyCode">) {
  return row.fareState && row.fareMinor ? { amount: fareText(row.fareMinor, order), minor: row.fareMinor, state: row.fareState as "PROPOSED" | "ACCEPTED" } : null;
}
/** The order card's part: the offered fare, and the one-tap yes for whoever asked. */
function fareOf(row: Row, order: Order, actorId: string) {
  if (!deliveryFareOn() || row.kind !== "DRIVER") return {};
  const fare = fareView(row, order);
  return { fare, canAnswerFare: Boolean(fare?.state === "PROPOSED" && row.status === "REQUESTED" && row.requestedBy === actorId) };
}

async function quoteFare(row: Row, written: string) {
  if (!deliveryFareOn() || row.kind !== "DRIVER") throw fail(404, "عرض الأجرة غير متاح.", "FARE_OFF");
  if (row.status !== "REQUESTED" || row.fareState === "ACCEPTED") throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  if (row.feeNote) throw fail(409, "أجرة هذا الطلب من جدول أسعارك، فاقبله أو اعتذر.", "FARE_FROM_TABLE");
  const [order] = await db.select().from(orders).where(eq(orders.id, row.orderId));
  const minor = fareMinorOf(written, order!.minorUnitScale);
  if (!minor) throw fail(422, `اكتب الأجرة رقمًا بعملة الطلب (${order!.currencyCode}).`, "FARE_INVALID");
  const [updated] = await db.update(orderDeliveries).set({ fareMinor: minor, fareState: "PROPOSED", updatedAt: new Date() })
    .where(and(eq(orderDeliveries.id, row.id), eq(orderDeliveries.status, "REQUESTED"), sql`${orderDeliveries.fareState} IS DISTINCT FROM 'ACCEPTED'`)).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  await readDeliveryRequest(row.driverId!, row.orderId);
  announceFare(row.orderId, row.requestedBy, "delivery.fare_offered");
}

/**
 * The asker's answer to the offered fare. Yes accepts the delivery at that price, the same words for the three of
 * them; the amount they saw must still be the one offered. No ends this request, so another carrier can be chosen.
 */
export async function answerFare(input: { actorId: string; orderId: string; market: Market; accept: boolean; fare?: number }) {
  if (!deliveryFareOn()) throw fail(404, "عرض الأجرة غير متاح.", "FARE_OFF");
  const order = await ownOrder(input.actorId, input.orderId, input.market);
  await expireStale(input.orderId);
  const [row] = await deliveriesOf(input.orderId);
  if (!row || row.kind !== "DRIVER" || row.requestedBy !== input.actorId || row.status !== "REQUESTED" || row.fareState !== "PROPOSED" || !row.fareMinor) throw fail(409, "لا توجد أجرة تنتظر ردك. حدّث البطاقة.", "DELIVERY_CHANGED");
  if (input.accept && input.fare !== row.fareMinor) throw fail(409, "غيّر السائق أجرته. راجعها ثم اقبلها.", "FARE_CHANGED");
  const [updated] = await db.update(orderDeliveries)
    .set(input.accept ? { status: "ACCEPTED", fareState: "ACCEPTED", feeNote: fareText(row.fareMinor, order), updatedAt: new Date() } : { status: "DECLINED", updatedAt: new Date() })
    .where(and(eq(orderDeliveries.id, row.id), eq(orderDeliveries.status, "REQUESTED"), eq(orderDeliveries.fareState, "PROPOSED"), eq(orderDeliveries.fareMinor, row.fareMinor))).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  await noteDelivery(row, { status: input.accept ? "ACCEPTED" : "DECLINED", source: "PARTY" });
  if (input.accept) announceFare(row.orderId, row.driverId!, "delivery.fare_accepted");
}

// ─── The store carries its own order (owner decision 2026-12-31, DINAR_DELIVERY_OWN) ────────────────────────────

/**
 * The seller (a store with its own drivers, or the seller themselves) carries the order: one tap starts it, one tap
 * says it left, and the buyer's code ends it as always. The buyer follows the same steps as with any carrier.
 */
export const ownDeliveryOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DELIVERY_OWN?.trim().toLowerCase() === "true";
export async function deliverOwn(input: { actorId: string; orderId: string; market: Market; step: "START" | "ON_THE_WAY" }) {
  if (!ownDeliveryOn()) throw fail(404, "غير متاح.", "OWN_OFF");
  await expireStale(input.orderId);
  const order = await ownOrder(input.actorId, input.orderId, input.market);
  if (input.step === "ON_THE_WAY") {
    const [row] = await deliveriesOf(input.orderId);
    if (!row || row.kind !== "OWN" || row.driverId !== input.actorId || row.status !== "ACCEPTED") throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
    return move(row, "ON_THE_WAY", input.actorId);
  }
  const trip = await tripOf(order, input.actorId, input.market);
  if (!trip || trip.role !== "SELLER" || !trip.dropoff) throw fail(409, "لا يمكن توصيله بنفسك في حالة الطلب الحالية.", "NO_DELIVERY_NEEDED");
  const id = randomUUID();
  try {
    await db.transaction(async (tx) => {
      const [locked] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, order.id)).for("update");
      if (!locked || !["ACCEPTED", "IN_PROGRESS"].includes(locked.status)) throw fail(409, "تغيّرت حالة الطلب.", "NO_DELIVERY_NEEDED");
      await tx.insert(orderDeliveries).values({ id, orderId: order.id, marketId: input.market.id, kind: "OWN", driverId: input.actorId, carrierName: "البائع نفسه", requestedBy: input.actorId, payer: "SELLER", feeNote: null, status: "ACCEPTED", pickup: trip.pickup, dropoff: trip.dropoff! });
    });
  } catch (error) {
    if ((error as any)?.code === "23505" || (error as any)?.cause?.code === "23505") throw fail(409, "طُلب التوصيل لهذا الطلب بالفعل.", "DELIVERY_EXISTS");
    throw error;
  }
  await noteDelivery({ id, orderId: order.id, marketId: input.market.id }, { status: "ACCEPTED", source: "PARTY" });
}
/** The buyer's code was entered on the order itself: the store's own delivery ends with it. Never throws. */
export async function ownDeliveryHandedOver(orderId: string): Promise<void> {
  try {
    const [closed] = await db.update(orderDeliveries).set({ status: "DELIVERED", updatedAt: new Date() })
      .where(and(eq(orderDeliveries.orderId, orderId), eq(orderDeliveries.kind, "OWN"), inArray(orderDeliveries.status, ["ACCEPTED", "ON_THE_WAY"]))).returning();
    // A completed order may already have closed it without its step: log DELIVERED once, never twice.
    const [row] = closed ? [closed] : await db.select().from(orderDeliveries).where(and(eq(orderDeliveries.orderId, orderId), eq(orderDeliveries.kind, "OWN"), eq(orderDeliveries.status, "DELIVERED"))).orderBy(desc(orderDeliveries.createdAt)).limit(1);
    const logged = row ? (await deliveryTimelines([row.id])).get(row.id)?.some((step) => step.status === "DELIVERED") : false;
    if (row && !logged) await noteDelivery(row, { status: "DELIVERED", source: "BUYER_CODE" });
  } catch (error) {
    logger.warn({ err: error, orderId }, "own delivery not closed after the handover code");
  }
}

// ─── The driver at the door (item 7, DINAR_DELIVERY_PROBLEMS) ─────────────────────────────────────────────────────

/**
 * The buyer is not there, or the address cannot be reached. The driver says so; both parties hear it at once, and the
 * seller decides: try again, or have it brought back. The driver never hands it to someone else or keeps it without
 * that word, and no arrival time is made up.
 */
export const deliveryProblemsOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DELIVERY_PROBLEMS?.trim().toLowerCase() === "true";
export const PROBLEM_KINDS = ["BUYER_UNAVAILABLE", "ADDRESS_UNREACHABLE", "VEHICLE_BREAKDOWN"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];
const PROBLEM_LABELS: Record<ProblemKind, string> = { BUYER_UNAVAILABLE: "وصل السائق ولم يجد المشتري", ADDRESS_UNREACHABLE: "لم يصل السائق إلى العنوان", VEHICLE_BREAKDOWN: "تعطلت مركبة السائق" };
const PROBLEM_KEY = "jassimProblem";
export function problemOf(row: Pick<Row, "receipt">): { kind: ProblemKind; label: string; at: string } | null {
  const [kind, at] = String((row.receipt ?? {})[PROBLEM_KEY] ?? "").split("|");
  return (PROBLEM_KINDS as readonly string[]).includes(kind ?? "") ? { kind: kind as ProblemKind, label: PROBLEM_LABELS[kind as ProblemKind], at: at ?? "" } : null;
}
function problemFor(row: Row, order: Order, actorId: string) {
  if (!deliveryProblemsOn() || row.kind !== "DRIVER") return {};
  const problem = problemOf(row);
  return problem ? { problem, canAnswerProblem: order.sellerId === actorId } : {};
}
async function reportProblem(row: Row, kind: ProblemKind) {
  if (!deliveryProblemsOn() || row.kind !== "DRIVER") throw fail(404, "غير متاح.", "PROBLEM_OFF");
  if (!["ACCEPTED", "ON_THE_WAY"].includes(row.status)) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  if (!(PROBLEM_KINDS as readonly string[]).includes(kind) || (kind === "VEHICLE_BREAKDOWN" && !merchantHandoffOn())) throw fail(400, "نوع المشكلة غير معروف.", "PROBLEM_INVALID");
  const [updated] = await db.update(orderDeliveries).set({ receipt: sql`${orderDeliveries.receipt} || ${JSON.stringify({ [PROBLEM_KEY]: `${kind}|${new Date().toISOString()}` })}::jsonb`, updatedAt: new Date() })
    .where(and(eq(orderDeliveries.id, row.id), inArray(orderDeliveries.status, ["ACCEPTED", "ON_THE_WAY"]))).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  const [order] = await db.select({ buyerId: orders.buyerId, sellerId: orders.sellerId }).from(orders).where(eq(orders.id, row.orderId));
  for (const party of [order!.buyerId, order!.sellerId]) announceFare(row.orderId, party, "delivery.problem");
}
/** The seller's word on it: try again (the driver keeps going), or bring it back (the delivery ends as failed). */
export async function answerProblem(input: { actorId: string; orderId: string; market: Market; decision: "RETRY" | "RETURN" | "REASSIGN" }) {
  if (!deliveryProblemsOn()) throw fail(404, "غير متاح.", "PROBLEM_OFF");
  const order = await ownOrder(input.actorId, input.orderId, input.market);
  if (order.sellerId !== input.actorId) throw fail(403, "هذا قرار البائع.", "SELLER_ONLY");
  const [row] = await deliveriesOf(input.orderId);
  const problem = row ? problemOf(row) : null;
  if (!row || !problem || !["ACCEPTED", "ON_THE_WAY"].includes(row.status)) throw fail(409, "لا توجد مشكلة توصيل تنتظر قرارك.", "DELIVERY_CHANGED");
  if (input.decision === "REASSIGN") return reassign(row, problem.kind);
  const now = new Date();
  const cleared = sql`${orderDeliveries.receipt} - ${PROBLEM_KEY}`;
  const [updated] = await db.update(orderDeliveries).set(input.decision === "RETRY" ? { receipt: cleared, updatedAt: now } : { receipt: cleared, status: "CANCELLED", updatedAt: now })
    .where(and(eq(orderDeliveries.id, row.id), inArray(orderDeliveries.status, ["ACCEPTED", "ON_THE_WAY"]), sql`(${orderDeliveries.receipt} ->> ${PROBLEM_KEY}) = ${`${problem.kind}|${problem.at}`}`)).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  if (input.decision === "RETURN") {
    await noteDelivery(row, { status: "FAILED", source: "PARTY", reason: problem.kind === "VEHICLE_BREAKDOWN" ? "CARRIER_UNABLE" : problem.kind, at: now });
    announceOrder(row.orderId, "failed", input.actorId);
  }
  announceFare(row.orderId, row.driverId!, "delivery.problem");
}

/** What the driver earned today by their own accepted fares: agreed amounts only, paid to them outside Jassim. */
export async function driverDayOf(driverId: string, market: Market) {
  // Today in the market's own time, from midnight there.
  const since = new Date(Date.now() - minuteNow() * 60_000 - new Date().getSeconds() * 1000);
  const rows = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .where(and(eq(orderDeliveries.driverId, driverId), eq(orderDeliveries.marketId, market.id), eq(orderDeliveries.kind, "DRIVER"), eq(orderDeliveries.status, "DELIVERED"), sql`${orderDeliveries.updatedAt} > ${since}`));
  const priced = rows.filter(({ row }) => row.fareState === "ACCEPTED" && row.fareMinor);
  const scale = rows[0]?.order.minorUnitScale ?? 3;
  const total = priced.reduce((sum, { row }) => sum + row.fareMinor!, 0);
  return { delivered: rows.length, priced: priced.length, total: priced.length ? `${(total / 10 ** scale).toFixed(scale)} ${rows[0]!.order.currencyCode}` : null, open: (await driverJobs(driverId, market.id)).jobs.length };
}

// ─── The driver's finer steps (item 7, DINAR_DRIVER_STEPS) ───────────────────────────────────────────────────────

/**
 * Arrived to collect, arrived at the buyer, a photo when collecting goods that need one, and a reason with a
 * refusal. Each is a mark on the driver's own row with its time, said by the driver; no arrival time is predicted.
 */
export const driverStepsOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_DRIVER_STEPS?.trim().toLowerCase() === "true";
export const DECLINE_REASONS = ["BUSY", "FAR", "PRICE", "VEHICLE", "OTHER"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
const DECLINE_LABELS: Record<DeclineReason, string> = { BUSY: "مشغول الآن", FAR: "المكان بعيد عنه", PRICE: "الأجرة لا تناسبه", VEHICLE: "مركبته لا تناسب الطلب", OTHER: "لسبب آخر" };
const DECLINE_KEY = "jassimDeclineReason";
const AT_PICKUP_KEY = "jassimAtPickup";
const AT_DROPOFF_KEY = "jassimAtDropoff";
const PHOTO_KEY = "jassimPickupPhoto";
/** Goods whose state is worth a picture when the driver takes them: phones and electronics, furniture, appliances. */
const PHOTO_GOODS = /هاتف|هواتف|جوال|موبايل|تلفون|ايفون|iphone|galaxy|سامسونج|لابتوب|laptop|حاسوب|كمبيوتر|تابلت|ايباد|ipad|شاشه|تلفزيون|كاميرا|بلايستيشن|اثاث|عفش|كنب|طاول|خزان|سرير|غساله|ثلاجه|فرن|مكيف|ميكرويف|الكترون/iu;
const foldTitle = (text: string) => text.replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "");
export const photoRequired = (order: Pick<Order, "data">) => PHOTO_GOODS.test(foldTitle(titleOf(order.data))) || orderTypesOf(titleOf(order.data)).some((type) => ["ELECTRONICS", "USED_PHONE", "FURNITURE", "APPLIANCES"].includes(type));
const declineReasonOf = (row: Pick<Row, "receipt">) => ((DECLINE_REASONS as readonly string[]).includes(String(row.receipt?.[DECLINE_KEY] ?? "")) ? (row.receipt![DECLINE_KEY] as DeclineReason) : null);
export function stepsOf(row: Pick<Row, "receipt">) {
  const at = (key: string) => (typeof row.receipt?.[key] === "string" ? String(row.receipt[key]) : null);
  return { atPickup: at(AT_PICKUP_KEY), atDropoff: at(AT_DROPOFF_KEY), photo: Boolean(row.receipt?.[PHOTO_KEY]) };
}
async function markReceipt(row: Row, marks: Record<string, string>) {
  await db.update(orderDeliveries).set({ receipt: sql`${orderDeliveries.receipt} || ${JSON.stringify(marks)}::jsonb`, updatedAt: new Date() }).where(eq(orderDeliveries.id, row.id));
}
async function arrived(row: Row, step: "AT_PICKUP" | "AT_DROPOFF") {
  if (!driverStepsOn() || row.kind !== "DRIVER") throw fail(404, "غير متاح.", "STEPS_OFF");
  if (row.status !== (step === "AT_PICKUP" ? "ACCEPTED" : "ON_THE_WAY")) throw fail(409, step === "AT_PICKUP" ? "سجّل وصولك للاستلام بعد قبول التوصيل وقبل الانطلاق." : "سجّل وصولك للمشتري بعد انطلاقك بالطلب.", "DELIVERY_CHANGED");
  const key = step === "AT_PICKUP" ? AT_PICKUP_KEY : AT_DROPOFF_KEY;
  if (row.receipt?.[key]) return;
  await markReceipt(row, { [key]: new Date().toISOString() });
  const [order] = await db.select({ buyerId: orders.buyerId, sellerId: orders.sellerId }).from(orders).where(eq(orders.id, row.orderId));
  announceFare(row.orderId, step === "AT_PICKUP" ? order!.sellerId : order!.buyerId, step === "AT_PICKUP" ? "delivery.at_pickup" : "delivery.arriving");
}
/** A photo of what was taken, required for the kinds of goods above; it must be one the driver uploaded. */
async function pickupProof(row: Row, driverId: string, photo: string | undefined) {
  const [order] = await db.select().from(orders).where(eq(orders.id, row.orderId));
  if (!photo) {
    if (photoRequired(order!)) throw fail(409, "صوّر الطلب عند استلامه قبل الانطلاق: هذا النوع من البضاعة يحتاج صورة.", "PHOTO_REQUIRED");
    return;
  }
  await validateListingPhotoPathsForOwner([photo], driverId);
  await markReceipt(row, { [PHOTO_KEY]: photo });
}

// ─── The merchant's deliveries at once (item 8, DINAR_MERCHANT_DISPATCH) ─────────────────────────────────────────

/**
 * A store with many orders asks once: Jassim groups the orders that still need a carrier by the buyer's area and
 * proposes one carrier per group, chosen by code from each order's own list. Nothing is assigned: each order is a
 * request the carrier accepts or declines, as from the card. The day's summary counts steps by their own times only.
 */
export const merchantDispatchOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_MERCHANT_DISPATCH?.trim().toLowerCase() === "true";
export type DispatchGroup = { area: string; orders: { orderId: string; title: string }[]; carrier: { id: string; name: string; fee: string | null } };
export async function dispatchPlan(sellerId: string, market: Market): Promise<{ groups: DispatchGroup[]; left: { orderId: string; title: string; why: string }[]; more: boolean }> {
  const fetched = await db.select().from(orders)
    .where(and(eq(orders.sellerId, sellerId), eq(orders.marketId, market.id), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS"]), sql`${orders.data} ? 'direct'`))
    .orderBy(orders.createdAt).limit(31);
  // Thirty at a time; the card says when more are waiting behind them.
  const more = fetched.length > 30;
  const mine = fetched.slice(0, 30);
  const needing: { order: Order; area: string; options: CarrierOption[]; suggested: string | null }[] = [];
  const left: { orderId: string; title: string; why: string }[] = [];
  for (const order of mine) {
    await expireStale(order.id);
    const trip = await tripOf(order, sellerId, market);
    if (!trip?.dropoff) continue;
    const [latest] = await deliveriesOf(order.id);
    if (latest && [...OPEN_DELIVERY, "DELIVERED"].includes(latest.status)) continue;
    const list = await carrierOptions({ actorId: sellerId, orderId: order.id, market }).catch((error) => { logger.warn({ err: error, orderId: order.id }, "carrier options for dispatch failed"); return undefined; });
    if (list === undefined) { left.push({ orderId: order.id, title: trip.title, why: "تعذّر جلب الموصّلين لهذا الطلب الآن" }); continue; }
    const usable = list.options.filter((option) => !option.asks.length);
    if (!usable.length) { left.push({ orderId: order.id, title: trip.title, why: "لا موصّل متاح لمنطقته الآن" }); continue; }
    needing.push({ order, area: trip.dropoff.area || trip.dropoff.city, options: usable, suggested: list!.suggested?.id ?? null });
  }
  const groups: DispatchGroup[] = [];
  for (const entry of needing) {
    const group = groups.find((candidate) => sameCourierCity(candidate.area, entry.area) && entry.options.some((option) => option.id === candidate.carrier.id && option.fee === candidate.carrier.fee));
    if (group) { group.orders.push({ orderId: entry.order.id, title: titleOf(entry.order.data) }); continue; }
    // One carrier for the area: the one Jassim suggests for the first order, if it can take it.
    const chosen = entry.options.find((option) => option.id === entry.suggested) ?? entry.options[0]!;
    groups.push({ area: entry.area, orders: [{ orderId: entry.order.id, title: titleOf(entry.order.data) }], carrier: { id: chosen.id, name: chosen.name, fee: chosen.fee } });
  }
  return { groups, left, more };
}
/** Sends each planned request as the card would; what fails is said, never hidden. */
export async function runDispatch(sellerId: string, market: Market, plan: { orderId: string; option: string; fee?: string | null; address?: { city: string; area: string; details: string } }[]) {
  const sent: string[] = [];
  const failed: { orderId: string; why: string }[] = [];
  for (const { orderId, option, fee, address } of plan.slice(0, 30)) {
    try {
      // What was reviewed still holds: no delivery since, and the same fee.
      const [latest] = await deliveriesOf(orderId);
      if (latest && [...OPEN_DELIVERY, "DELIVERED"].includes(latest.status)) throw fail(409, "صار له توصيل منذ المراجعة", "DELIVERY_CHANGED");
      if (fee !== undefined) {
        const now = (await carrierOptions({ actorId: sellerId, orderId, market, ...(address ? { city: address.city, area: address.area } : {}) })).options.find((row) => row.id === option);
        if (now && (now.fee ?? null) !== (fee ?? null)) throw fail(409, `تغيّرت أجرة ${now.name} منذ المراجعة؛ راجعها من بطاقة الطلب`, "FEE_CHANGED");
      }
      await requestCarrier({ actorId: sellerId, orderId, market, option, ...(address ? { address } : {}) });
      sent.push(orderId);
    } catch (error) {
      failed.push({ orderId, why: error instanceof Error ? error.message : "تعذر" });
    }
  }
  return { sent, failed };
}
/** Late by Jassim's own clock since the last step, never by a predicted arrival time. */
const LATE_MS = { REQUESTED: 20 * 60_000, ACCEPTED: 60 * 60_000, ON_THE_WAY: 120 * 60_000 } as const;
export async function merchantDay(sellerId: string, market: Market) {
  const since = new Date(Date.now() - 24 * 3_600_000);
  const rows = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .where(and(eq(orders.sellerId, sellerId), eq(orderDeliveries.marketId, market.id), sql`(${orderDeliveries.status} IN ('REQUESTED','ACCEPTED','ON_THE_WAY') OR ${orderDeliveries.updatedAt} > ${since})`))
    .orderBy(desc(orderDeliveries.createdAt)).limit(100);
  const latest = new Map<string, (typeof rows)[number]>();
  for (const entry of rows) if (!latest.has(entry.order.id)) latest.set(entry.order.id, entry);
  const now = Date.now();
  const count = (status: string) => [...latest.values()].filter(({ row }) => row.status === status).length;
  const late = [...latest.values()].filter(({ row }) => row.status in LATE_MS && now - row.updatedAt.getTime() > LATE_MS[row.status as keyof typeof LATE_MS])
    .map(({ row, order }) => ({ orderId: order.id, title: titleOf(order.data), carrier: row.carrierName, status: row.status, since: row.updatedAt.toISOString() }));
  const problems = [...latest.values()].filter(({ row }) => problemOf(row)).length;
  const { groups, left } = await dispatchPlan(sellerId, market);
  return { waiting: count("REQUESTED"), accepted: count("ACCEPTED"), onTheWay: count("ON_THE_WAY"), delivered: count("DELIVERED"), problems, late, needCarrier: groups.reduce((sum, group) => sum + group.orders.length, 0) + left.length };
}

// ─── Compound tasks (item 9, DINAR_COMPOUND_TASKS) ───────────────────────────────────────────────────────────────

/**
 * A buyer with orders from several stores today: one driver who can collect them all in one trip, or each on its
 * own, said by «اجمع طلباتي». Each order is still its own request with its own fare, accepted by the driver
 * before it starts; Jassim predicts no arrival time. Orders between two towns only reach drivers who go there.
 */
export const compoundTasksOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_COMPOUND_TASKS?.trim().toLowerCase() === "true";
export type CombinedPlan = {
  together: { carrier: { id: string; name: string; fee: string | null }; orders: { orderId: string; title: string; store: string }[] } | null;
  separate: { orderId: string; title: string; store: string; carrier: { id: string; name: string; fee: string | null } }[];
  /** The buyer's saved address, for pickup orders that have none yet; shown in the review before anything is sent. */
  address: { city: string; area: string; details: string } | null;
  left: { orderId: string; title: string; why: string }[];
};
export async function combinedPlan(buyerId: string, market: Market): Promise<CombinedPlan> {
  const mine = await db.select().from(orders)
    .where(and(eq(orders.buyerId, buyerId), eq(orders.marketId, market.id), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS"]), sql`${orders.data} ? 'direct'`, sql`${orders.data}->>'fulfilmentType' = 'PICKUP'`))
    .orderBy(orders.createdAt).limit(20);
  const ready: { orderId: string; title: string; store: string; options: CarrierOption[]; suggested: string | null }[] = [];
  const left: CombinedPlan["left"] = [];
  const saved = await savedOrderDetails(buyerId);
  const address = saved?.city && saved.area && saved.details ? { city: saved.city, area: saved.area, details: saved.details } : null;
  let usedSaved = false;
  for (const order of mine) {
    await expireStale(order.id);
    const trip = await tripOf(order, buyerId, market);
    if (!trip) continue;
    const [latest] = await deliveriesOf(order.id);
    if (latest && [...OPEN_DELIVERY, "DELIVERED"].includes(latest.status)) continue;
    if (await waitsForReady(order, "BUYER")) { left.push({ orderId: order.id, title: trip.title, why: "ينتظر تجهيز البائع" }); continue; }
    if (!trip.dropoff && !address) { left.push({ orderId: order.id, title: trip.title, why: "أضف عنوانك من بطاقة الطلب" }); continue; }
    if (!trip.dropoff) usedSaved = true;
    const list = await carrierOptions({ actorId: buyerId, orderId: order.id, market, ...(trip.dropoff ? {} : { city: address!.city, area: address!.area }) }).catch(() => null);
    const usable = (list?.options ?? []).filter((option) => !option.asks.length);
    if (!usable.length) { left.push({ orderId: order.id, title: trip.title, why: "لا موصّل متاح له الآن" }); continue; }
    const [seller] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, order.sellerId));
    ready.push({ orderId: order.id, title: trip.title, store: seller?.name ?? "", options: usable, suggested: list!.suggested?.id ?? null });
  }
  const separate = ready.map((entry) => {
    const chosen = entry.options.find((option) => option.id === entry.suggested) ?? entry.options[0]!;
    return { orderId: entry.orderId, title: entry.title, store: entry.store, carrier: { id: chosen.id, name: chosen.name, fee: chosen.fee } };
  });
  // One trip: a driver every one of these orders can go to, the lowest written fee first.
  const shared = ready.length > 1 ? ready[0]!.options.filter((option) => option.kind === "DRIVER" && ready.every((entry) => entry.options.some((other) => other.id === option.id))) : [];
  const pick = shared.sort((a, b) => (feeNumber(a.fee) ?? Infinity) - (feeNumber(b.fee) ?? Infinity))[0];
  return {
    together: pick ? { carrier: { id: pick.id, name: pick.name, fee: pick.fee }, orders: ready.map(({ orderId, title, store }) => ({ orderId, title, store })) } : null,
    separate, left, address: usedSaved ? address : null,
  };
}

// ─── A store's fixed driver for set hours (item 8, DINAR_FIXED_DRIVER) ────────────────────────────────────────────

/**
 * The seller names a driver who already delivered for them, and the hours. In those hours that driver is the one
 * Jassim suggests first, in the card and in «وزّع طلباتي»; outside them nothing changes. The driver still accepts
 * each order; Jassim arranges no contract and no pay between them.
 */
export const fixedDriverOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_FIXED_DRIVER?.trim().toLowerCase() === "true";
const minuteNow = (timeZone = "Asia/Amman", now = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return Number(parts.find((part) => part.type === "hour")!.value) * 60 + Number(parts.find((part) => part.type === "minute")!.value);
};
/** Pure: whether a minute of the day is inside the hours; hours past midnight wrap. */
export const withinHours = (minute: number, from: number, to: number) => (from < to ? minute >= from && minute < to : minute >= from || minute < to);
const clock = (minute: number) => {
  const hour = Math.floor(minute / 60), rest = minute % 60;
  const twelve = hour % 12 || 12;
  return `${twelve}${rest ? `:${String(rest).padStart(2, "0")}` : ""} ${hour < 12 ? "صباحًا" : "مساءً"}`;
};
export const hoursLabel = (from: number, to: number) => `من ${clock(from)} إلى ${clock(to)}`;
async function fixedOf(sellerId: string) {
  const [row] = await db.select({ driverId: accountOrderPreferences.fixedDriverId, from: accountOrderPreferences.fixedFrom, to: accountOrderPreferences.fixedTo }).from(accountOrderPreferences).where(eq(accountOrderPreferences.userId, sellerId));
  return row?.driverId && row.from !== null && row.to !== null ? { driverId: row.driverId, from: row.from, to: row.to } : null;
}
/** Drivers who delivered or carried an order of this seller before: the only ones they can name. */
async function driversOfSeller(sellerId: string, market: Market) {
  const rows = await db.selectDistinct({ id: driverProfiles.id, name: users.displayName }).from(orderDeliveries)
    .innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .innerJoin(driverProfiles, eq(driverProfiles.userId, orderDeliveries.driverId))
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(orders.sellerId, sellerId), eq(orderDeliveries.marketId, market.id), eq(orderDeliveries.kind, "DRIVER"), inArray(orderDeliveries.status, ["ACCEPTED", "ON_THE_WAY", "DELIVERED"]), eq(driverProfiles.marketId, market.id)));
  return rows;
}
export async function setFixedDriver(input: { sellerId: string; market: Market; name: string; from: number; to: number }) {
  if (!fixedDriverOn()) throw fail(404, "غير متاح.", "NOT_AVAILABLE");
  if (input.from === input.to || [input.from, input.to].some((minute) => !Number.isInteger(minute) || minute < 0 || minute > 1439)) throw fail(400, "اكتب ساعات صحيحة، مثل: من 4 إلى 10 مساءً.", "HOURS_INVALID");
  const wanted = foldTitle(input.name.trim());
  const known = await driversOfSeller(input.sellerId, input.market);
  const matches = known.filter((profile) => foldTitle(profile.name).includes(wanted) && wanted.length >= 2);
  if (!matches.length) throw fail(404, known.length ? `لم أجد «${input.name}» بين من وصّلوا لك. من وصّلوا لك: ${known.slice(0, 5).map((profile) => profile.name).join("، ")}.` : "اختر سائقًا وصّل لك طلبًا من قبل.", "DRIVER_NOT_KNOWN");
  if (matches.length > 1) throw fail(409, `أكثر من سائق بهذا الاسم: ${matches.slice(0, 5).map((profile) => profile.name).join("، ")}. اكتب الاسم كاملًا.`, "DRIVER_AMBIGUOUS");
  const set = { fixedDriverId: matches[0]!.id, fixedFrom: input.from, fixedTo: input.to, updatedAt: new Date() };
  await db.insert(accountOrderPreferences).values({ userId: input.sellerId, ...set }).onConflictDoUpdate({ target: accountOrderPreferences.userId, set });
  return { name: matches[0]!.name, hours: hoursLabel(input.from, input.to) };
}
export async function clearFixedDriver(sellerId: string) {
  await db.update(accountOrderPreferences).set({ fixedDriverId: null, fixedFrom: null, fixedTo: null, updatedAt: new Date() }).where(eq(accountOrderPreferences.userId, sellerId));
}
export async function fixedDriverView(sellerId: string, market: Market) {
  const fixed = fixedDriverOn() ? await fixedOf(sellerId) : null;
  if (!fixed) return null;
  const [profile] = await db.select({ name: users.displayName }).from(driverProfiles).innerJoin(users, eq(users.id, driverProfiles.userId)).where(eq(driverProfiles.id, fixed.driverId));
  return profile ? { name: profile.name, hours: hoursLabel(fixed.from, fixed.to), now: withinHours(minuteNow(), fixed.from, fixed.to) } : null;
}
/** In the fixed hours, the seller's own driver goes first when they can take the order. */
async function withFixedDriver<T extends { options: CarrierOption[]; suggested: { id: string; reason: string } | null }>(picked: T, actorId: string, sellerId: string): Promise<T> {
  if (!fixedDriverOn() || actorId !== sellerId) return picked;
  const fixed = await fixedOf(sellerId);
  if (!fixed || !withinHours(minuteNow(), fixed.from, fixed.to)) return picked;
  const own = picked.options.find((option) => option.id === `d:${fixed.driverId}` && !option.asks.length);
  if (!own) return picked;
  return { ...picked, options: [own, ...picked.options.filter((option) => option !== own)], suggested: { id: own.id, reason: `سائقك الثابت ${hoursLabel(fixed.from, fixed.to)}` } };
}

// ─── Another driver after a breakdown, with the goods' custody on record (item 8, DINAR_MERCHANT_HANDOFF) ─────────

/**
 * A driver whose vehicle broke down says so; the seller asks for another carrier. If the goods were already with the
 * first driver, the new request says where to collect them, and the moment the new driver takes them is recorded on
 * both rows. A pickup order waits for the seller's «جاهز» before a carrier is asked, so nobody arrives too early.
 */
export const merchantHandoffOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_MERCHANT_HANDOFF?.trim().toLowerCase() === "true";
const CUSTODY_KEY = "jassimCustody";
const CUSTODY_FROM_KEY = "jassimCustodyFrom";
async function reassign(row: Row, kind: ProblemKind) {
  if (!merchantHandoffOn() || kind !== "VEHICLE_BREAKDOWN") throw fail(409, "اختر: يحاول مرة ثانية، أو يعيده إليك.", "REASSIGN_ONLY_BREAKDOWN");
  const now = new Date();
  const carrying = row.status === "ON_THE_WAY";
  const [updated] = await db.update(orderDeliveries)
    .set({ status: "CANCELLED", updatedAt: now, receipt: sql`(${orderDeliveries.receipt} - ${PROBLEM_KEY}) || ${JSON.stringify(carrying ? { [CUSTODY_KEY]: `WITH_DRIVER|${now.toISOString()}` } : {})}::jsonb` })
    .where(and(eq(orderDeliveries.id, row.id), inArray(orderDeliveries.status, ["ACCEPTED", "ON_THE_WAY"]), sql`(${orderDeliveries.receipt} ->> ${PROBLEM_KEY}) IS NOT NULL`)).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  await noteDelivery(row, { status: "FAILED", source: "PARTY", reason: "CARRIER_UNABLE", at: now });
  announceFare(row.orderId, row.driverId!, "delivery.problem");
}
/** The goods are with the last driver: the next request collects them from there, not from the seller. */
async function custodyPickup(orderId: string, market: Market): Promise<{ pickup: DeliveryPlace; from: Row } | null> {
  if (!merchantHandoffOn()) return null;
  const last = (await deliveriesOf(orderId)).find((row) => row.kind === "DRIVER" && row.receipt?.[CUSTODY_KEY]);
  if (!last || !String(last.receipt?.[CUSTODY_KEY] ?? "").startsWith("WITH_DRIVER")) return null;
  const profile = last.driverId ? await driverProfileFor(last.driverId, market.id) : undefined;
  const phone = profile?.publicPhoneConsentAt ? publicPhoneOf(profile.publicPhone, market.id)?.e164 ?? null : null;
  return { from: last, pickup: { city: last.pickup.city, area: last.pickup.area, details: `استلمه من ${last.carrierName}: تعطلت مركبته والطلب معه`, phone } };
}
/** The new driver took the goods: recorded on both rows, with the time. */
async function custodyTaken(row: Row) {
  const from = String(row.receipt?.[CUSTODY_FROM_KEY] ?? "");
  if (!from) return;
  const now = new Date().toISOString();
  await db.update(orderDeliveries).set({ receipt: sql`${orderDeliveries.receipt} || ${JSON.stringify({ [CUSTODY_KEY]: `HANDED|${now}|${row.carrierName}` })}::jsonb` }).where(eq(orderDeliveries.id, from));
  await markReceipt(row, { [CUSTODY_KEY]: `TAKEN|${now}` });
}
export function custodyOf(row: Pick<Row, "receipt">, carrierName: string): string | null {
  const from = row.receipt?.[CUSTODY_FROM_KEY];
  if (!from) return null;
  const taken = String(row.receipt?.[CUSTODY_KEY] ?? "").startsWith("TAKEN|");
  return taken ? `استلم ${carrierName} الطلب من السائق السابق` : `يستلم ${carrierName} الطلب من السائق السابق الذي تعطلت مركبته`;
}
/** The seller said «جاهز»: the buyer who arranges the transport hears it and asks a carrier with one tap. */
export async function orderReadyForCarrier(orderId: string) {
  if (!merchantHandoffOn()) return;
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || (order.data as Record<string, any>)?.fulfilmentType !== "PICKUP" || !order.buyerId) return;
  announceFare(orderId, order.buyerId, "delivery.ready");
}
/** Pure: a buyer's pickup order is asked for a carrier only once the seller said it is ready. */
async function waitsForReady(order: Order, role: "BUYER" | "SELLER") {
  if (!merchantHandoffOn() || role !== "BUYER") return false;
  const [fulfilment] = await db.select({ status: orderFulfillments.status }).from(orderFulfillments).where(eq(orderFulfillments.orderId, order.id));
  return Boolean(fulfilment && fulfilment.status !== "READY_FOR_PICKUP");
}

// ─── Delivery steps by typing, voice or call (DINAR_DELIVERY_CHAT, with DINAR_CHAT_FULL_CONTROL) ──────────────────

/** The conversation's delivery steps: the same authorities as the card's buttons, found by code, never by a model. */
export const deliveryChatOn = (env: NodeJS.ProcessEnv = process.env) => deliveryStandardOn(env) && env.DINAR_CHAT_FULL_CONTROL === "true" && env.DINAR_DELIVERY_CHAT?.trim().toLowerCase() === "true";
export type ChatDeliveryTarget = { orderId: string; title: string; as: "PARTY" | "DRIVER"; card: Awaited<ReturnType<typeof carrierView>> | null; job: ReturnType<typeof jobView> | null; row: Row | null };
/** What the person can move by words right now: their own open direct orders, and the deliveries they carry. */
export async function chatDeliveryTargets(actorId: string, market: Market): Promise<ChatDeliveryTarget[]> {
  const own = await db.select().from(orders)
    .where(and(eq(orders.marketId, market.id), or(eq(orders.buyerId, actorId), eq(orders.sellerId, actorId)), inArray(orders.status, ["ACCEPTED", "IN_PROGRESS"]), sql`${orders.data} ? 'direct'`))
    .orderBy(desc(orders.createdAt)).limit(6);
  const party = await Promise.all(own.map(async (order): Promise<ChatDeliveryTarget> => {
    const card = await carrierView({ actorId, order, market }).catch((error) => { logger.warn({ err: error, orderId: order.id }, "delivery card for chat failed"); return null; });
    const [row] = await deliveriesOf(order.id);
    return { orderId: order.id, title: titleOf(order.data), as: "PARTY", card, job: null, row: row ?? null };
  }));
  const carried = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .where(and(eq(orderDeliveries.driverId, actorId), eq(orderDeliveries.marketId, market.id), eq(orderDeliveries.kind, "DRIVER"), inArray(orderDeliveries.status, ["REQUESTED", "ACCEPTED", "ON_THE_WAY"]), notInArray(orders.status, NOTHING_TO_CARRY), or(notInArray(orderDeliveries.status, ["REQUESTED"]), sql`${orderDeliveries.createdAt} > ${new Date(Date.now() - ANSWER_MS)}`)))
    .orderBy(desc(orderDeliveries.createdAt)).limit(6);
  const agreements = await agreementsOf(carried.map(({ order }) => order.id));
  return [...party, ...carried.map(({ row, order }): ChatDeliveryTarget => ({ orderId: order.id, title: titleOf(order.data), as: "DRIVER", card: null, job: jobView(row, order, agreements.get(order.id)), row }))];
}
/** The open or latest delivery of an order, for the review's state check. */
export async function latestDeliveryOf(orderId: string): Promise<Row | null> {
  return (await deliveriesOf(orderId))[0] ?? null;
}

// ─── The company without a system, through its link (called by connect/manual-link) ──────────────

export async function deliveryOfLink(requestId: string) {
  const [found] = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId)).where(eq(orderDeliveries.manualRequestId, requestId));
  return found ? { row: found.row, view: jobView(found.row, found.order, (await agreementsOf([found.order.id])).get(found.order.id)) } : null;
}
export async function linkAnswered(row: Row, status: string, code?: string) {
  if (status === "DELIVERED") return handOver(row, null, code ?? "");
  const to = status === "ACCEPTED" ? "ACCEPTED" : status === "DECLINED" ? "DECLINED" : status === "OUT_FOR_DELIVERY" ? "ON_THE_WAY" : status === "CANCELLED" ? "CANCELLED" : null;
  if (to) await move(row, to);
}
