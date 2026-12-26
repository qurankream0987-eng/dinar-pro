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
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { connectTools, db, dealPaymentAgreements, driverProfiles, offers, orderDeliveries, orders, transactionLocations, users, type DeliveryPlace } from "@workspace/db";
import { callConnectTool, confirmToolCall } from "../connect/api-connector";
import { slotOf, type ConnectCapabilityProfile } from "../connect/capability-profile";
import { openConnectProfiles } from "../connect/intent-router";
import { customerToolsOf, quoteLine } from "../connect/request-flow";
import type { ConnectNetwork } from "../connect/network";
import { sameCourierCity } from "./courier-supply";
import { listingPublicPhones, publicPhoneOf } from "./publication-requirements";
import { logger } from "./logger";
import type { marketFor } from "./markets";
import { enterHandoverCode, type CodeOutcome } from "./order-closure";
import { announceOrder, announceOrderChange } from "./order-events";
import { OPEN_DELIVERY, closeDeliveryLink } from "./order-delivery-end";
import { driverProfileFor, driverWorkBlock, VEHICLE_LABELS, type VehicleType } from "./driver";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Row = typeof orderDeliveries.$inferSelect;
type Order = typeof orders.$inferSelect;
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

export const ANSWER_MS = 30 * 60_000;
const SYNC_MS = 60_000;
const MAX_COMPANIES = 5;
const MAX_DRIVERS = 6;

/** Tests hand in a stubbed network; the server uses the guarded one. */
let testNetwork: ConnectNetwork | undefined;
export const setOrderDeliveryNetworkForTests = (network: ConnectNetwork | undefined) => { testNetwork = network; };
const connect = () => (testNetwork ? { network: testNetwork, live: true } : {});

export type CarrierOption = { id: string; kind: "DRIVER" | "LINK" | "SYSTEM"; name: string; note: string | null; fee: string | null };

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
  if (!listing.city) return null;
  const phone = row ? listingPublicPhones(row.listing.data, row.seller, order.marketId)[0]?.e164 ?? null : null;
  const paid = agreement?.status === "SELLER_CONFIRMED_RECEIPT" || agreement?.status === "COMPLETED";
  return {
    order, role,
    title: titleOf(data),
    pickup: { city: String(listing.city), area: String(listing.area ?? ""), phone },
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
type ArgumentSchema = { type?: string; enum?: unknown[]; properties?: Record<string, ArgumentSchema>; required?: string[] };
export function carrierArguments(
  schema: ArgumentSchema,
  trip: { title: string; quantity: number; pickup: DeliveryPlace; dropoff: DeliveryPlace; collect: string | null; buyerName: string },
  full: boolean,
): { args: Record<string, unknown>; missing: string[] } {
  const area = (place: DeliveryPlace) => [place.city, place.area].filter(Boolean).join("، ");
  const where = (place: DeliveryPlace) => (full ? lineOf(place) : area(place));
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const [name, spec] of Object.entries(schema.properties ?? {})) {
    // An API's request body is one object argument: its own fields are filled the same way.
    if (spec?.properties) {
      const inner = carrierArguments(spec, trip, full);
      if (Object.keys(inner.args).length) args[name] = inner.args;
      if (schema.required?.includes(name)) missing.push(...inner.missing);
      continue;
    }
    const slot = slotOf(name);
    const from = /pick_?up|origin|sender|from|seller/i.test(name);
    const place = from ? trip.pickup : trip.dropoff;
    const value = /phone|mobile/i.test(name) ? (full ? place.phone : null)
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
    if (value === null || value === undefined || value === "") continue;
    if (spec?.enum && !spec.enum.includes(value)) continue;
    if (spec?.type === "number" || spec?.type === "integer") { if (Number.isFinite(Number(value))) args[name] = Number(value); }
    else if (!spec?.type || spec.type === "string") args[name] = String(value);
  }
  return { args, missing: [...missing, ...(schema.required ?? []).filter((name) => args[name] === undefined && !schema.properties?.[name]?.properties)] };
}

const ASKS = ["CREATE", "BOOK", "SCHEDULE"] as const;
async function companyTools(partnerId: string) {
  const tools = await customerToolsOf(partnerId);
  const write = ASKS.map((capability) => tools.find((tool) => tool.capability === capability)).find(Boolean);
  if (!write) return null;
  const [row] = await db.select({ operation: connectTools.operation }).from(connectTools).where(eq(connectTools.id, write.id));
  return { tools, write, manual: (row?.operation as { protocol?: string } | null)?.protocol === "MANUAL" };
}

async function companyOptions(profiles: ConnectCapabilityProfile[], trip: Trip, actorId: string, market: Market, dropoff: DeliveryPlace | null): Promise<CarrierOption[]> {
  const options = await Promise.all(profiles.slice(0, MAX_COMPANIES).map(async (profile): Promise<CarrierOption | null> => {
    const company = await companyTools(profile.partnerId);
    if (!company) return null;
    const { tools, write, manual } = company;
    if (manual) return { id: `c:${profile.partnerId}`, kind: "LINK", name: profile.businessName, note: null, fee: null };
    // Judged with every value present: a company that needs something Jassim does not hold is not offered.
    const whole = { title: trip.title, quantity: trip.order.quantity, buyerName: trip.buyerName || "-", collect: trip.collect ?? "0", pickup: trip.pickup, dropoff: { city: "-", area: "-", details: "-", ...dropoff, phone: "-" } };
    if (carrierArguments(write.schema, whole, true).missing.length) return null;
    let fee: string | null = null;
    const reader = tools.find((tool) => tool.capability === "READ" && tool.integrationId === write.integrationId);
    if (reader && dropoff) {
      const read = carrierArguments(reader.schema, { ...whole, dropoff }, false);
      if (!read.missing.length) {
        const result = await callConnectTool({ actorId, market, integrationId: reader.integrationId, toolName: reader.name, arguments: read.args, ...connect() }).catch(() => null);
        if (result?.status === "EXECUTED") fee = quoteLine(result.result.data);
      }
    }
    return { id: `c:${profile.partnerId}`, kind: "SYSTEM", name: profile.businessName, note: null, fee };
  }));
  return options.filter((option): option is CarrierOption => option !== null);
}

async function driverOptions(trip: Trip, declined: string[]): Promise<CarrierOption[]> {
  const rows = await db
    .select({ profile: driverProfiles, name: users.displayName })
    .from(driverProfiles)
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(driverProfiles.marketId, trip.order.marketId), eq(driverProfiles.status, "APPROVED"), eq(driverProfiles.availability, "AVAILABLE"), eq(users.status, "ACTIVE")))
    .limit(200);
  const serves = (profile: typeof driverProfiles.$inferSelect, place: DeliveryPlace) =>
    (profile.serviceAreas ?? []).some((area) => sameCourierCity(area, place.area) || sameCourierCity(area, place.city));
  return rows
    .filter(({ profile }) => ![trip.order.buyerId, trip.order.sellerId, ...declined].includes(profile.userId) && (sameCourierCity(profile.serviceCity, trip.pickup.city) || serves(profile, trip.pickup)))
    // Those who named the pickup area first, then those who wrote their fee.
    .sort((a, b) => Number(serves(b.profile, trip.pickup)) - Number(serves(a.profile, trip.pickup)) || Number(Boolean(b.profile.deliveryPriceNote)) - Number(Boolean(a.profile.deliveryPriceNote)))
    .slice(0, MAX_DRIVERS)
    .map(({ profile, name }) => ({
      id: `d:${profile.id}`, kind: "DRIVER" as const, name: profile.companyName ?? name,
      note: [profile.companyName ? "شركة توصيل" : profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] : null, profile.workingHoursNote].filter(Boolean).join(" · ") || null,
      fee: profile.deliveryPriceNote,
    }));
}

/** An unanswered request frees the order for another carrier after half an hour. */
async function expireStale(orderId: string) {
  const now = new Date();
  await db.transaction(async (tx) => {
    const gone = await tx.update(orderDeliveries).set({ status: "EXPIRED", updatedAt: now })
      .where(and(eq(orderDeliveries.orderId, orderId), eq(orderDeliveries.status, "REQUESTED"), inArray(orderDeliveries.kind, ["DRIVER", "LINK"]), lt(orderDeliveries.createdAt, new Date(now.getTime() - ANSWER_MS))))
      .returning({ requestId: orderDeliveries.manualRequestId });
    for (const { requestId } of gone) await closeDeliveryLink(tx, requestId, "CANCELLED", now);
  });
}

async function ownOrder(actorId: string, orderId: string, market: Market): Promise<Order> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || order.marketId !== market.id || (order.buyerId !== actorId && order.sellerId !== actorId)) throw fail(404, "الطلب غير موجود", "ORDER_NOT_FOUND");
  return order;
}

const deliveriesOf = (orderId: string) => db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, orderId)).orderBy(desc(orderDeliveries.createdAt)).limit(20);

export async function carrierOptions(input: { actorId: string; orderId: string; market: Market; city?: string; area?: string }) {
  const trip = await tripOf(await ownOrder(input.actorId, input.orderId, input.market), input.actorId, input.market);
  if (!trip) throw fail(409, "لا يحتاج هذا الطلب موصّلًا الآن.", "NO_DELIVERY_NEEDED");
  const past = await deliveriesOf(input.orderId);
  const dropoff = trip.dropoff ?? (input.city && input.area ? { city: input.city, area: input.area } : null);
  const profiles = (await openConnectProfiles(input.market.id).catch((): ConnectCapabilityProfile[] => [])).filter((profile) => profile.kindHint.kind === "DELIVERY" && !past.some((row) => row.partnerId === profile.partnerId && row.status !== "CANCELLED"));
  const [companies, drivers] = await Promise.all([
    companyOptions(profiles, trip, input.actorId, input.market, dropoff),
    driverOptions(trip, past.filter((row) => ["DECLINED", "EXPIRED"].includes(row.status)).map((row) => row.driverId ?? "")),
  ]);
  return { payer: trip.role, collect: trip.collect, options: [...companies.filter((option) => option.kind === "SYSTEM"), ...companies.filter((option) => option.kind === "LINK"), ...drivers] };
}

/** The company's own references, for asking it about the status later; nothing else of its answer is kept. */
export function receiptOf(data: unknown): Record<string, string | number> {
  const source = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => /id$|number|track|ref|awb/i.test(key) && (typeof value === "number" || (typeof value === "string" && value.length <= 120))).slice(0, 10)) as Record<string, string | number>;
}

/** The person's own tap: this carrier, this order, everything read again on the server. */
export async function requestCarrier(input: { actorId: string; orderId: string; market: Market; option: string; address?: { city: string; area: string; details: string } }) {
  await expireStale(input.orderId);
  const trip = await tripOf(await ownOrder(input.actorId, input.orderId, input.market), input.actorId, input.market);
  if (!trip) throw fail(409, "لا يمكن طلب التوصيل في حالة الطلب الحالية.", "NO_DELIVERY_NEEDED");
  const buyerPhone = publicPhoneOf(String((trip.order.data as any).direct.buyerPhone ?? ""), input.market.id)?.e164 ?? null;
  const dropoff = trip.dropoff ?? (input.address ? { ...input.address, phone: buyerPhone } : null);
  if (!dropoff) throw fail(400, "اكتب عنوان التوصيل.", "ADDRESS_REQUIRED");
  const { options } = await carrierOptions({ ...input, city: dropoff.city, area: dropoff.area });
  const chosen = options.find((option) => option.id === input.option);
  if (!chosen) throw fail(409, "لم يعد هذا الموصّل متاحًا. اختر غيره.", "CARRIER_UNAVAILABLE");
  const target = input.option.slice(2);
  const id = randomUUID();
  const base = { id, orderId: trip.order.id, marketId: input.market.id, kind: chosen.kind, carrierName: chosen.name, requestedBy: input.actorId, payer: trip.role, feeNote: chosen.fee, pickup: trip.pickup, dropoff };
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
    await insert({ driverId: profile!.userId });
    return;
  }
  const company = await companyTools(target);
  if (!company) throw fail(409, "لم تعد الشركة متاحة. اختر غيرها.", "CARRIER_UNAVAILABLE");
  // A link shows the areas until the company accepts; the address then comes from this row.
  const facts = { title: trip.title, quantity: trip.order.quantity, pickup: trip.pickup, dropoff, collect: trip.collect, buyerName: trip.buyerName };
  const { args } = company.manual
    ? { args: { details: `توصيل: ${trip.title}`, ...(company.write.schema.properties?.quantity ? { quantity: Math.min(trip.order.quantity, 99) } : {}), pickup: lineOf({ ...trip.pickup, details: null }), dropoff: lineOf({ ...dropoff, details: null }) } as Record<string, unknown> }
    : carrierArguments(company.write.schema, facts, true);
  await insert({ partnerId: target, integrationId: company.write.integrationId });
  try {
    const call = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: company.write.integrationId, toolName: company.write.name, arguments: args, ...connect() });
    // The tap on this company, with the order in front of the person, is the confirmation.
    const done = call.status === "CONFIRMATION_REQUIRED" ? await confirmToolCall({ actorId: input.actorId, market: input.market, confirmationId: call.confirmationId, ...connect() }) : call;
    if (done.status !== "EXECUTED") throw fail(502, "لم تستقبل الشركة الطلب. اختر غيرها.", "CARRIER_REFUSED");
    const data = done.result.data as { requestId?: string } | null;
    await db.update(orderDeliveries)
      .set(company.manual ? { manualRequestId: data?.requestId ?? null } : { receipt: receiptOf(data), syncedAt: new Date() })
      .where(eq(orderDeliveries.id, id));
  } catch (error) {
    await db.update(orderDeliveries).set({ status: "DECLINED", updatedAt: new Date() }).where(eq(orderDeliveries.id, id));
    if ((error as { expose?: boolean }).expose && (error as { code?: string }).code === "CARRIER_REFUSED") throw error;
    logger.warn({ orderId: input.orderId, code: (error as { code?: string }).code ?? "PROVIDER_ERROR" }, "carrier did not take the delivery");
    throw fail(502, "تعذر الوصول إلى نظام الشركة، ولا أعرف إن وصلها الطلب. اسألها أو اختر غيرها.", "CARRIER_UNREACHABLE");
  }
}

export async function cancelCarrier(input: { actorId: string; orderId: string; market: Market }) {
  await ownOrder(input.actorId, input.orderId, input.market);
  const now = new Date();
  await db.transaction(async (tx) => {
    const [row] = await tx.update(orderDeliveries).set({ status: "CANCELLED", updatedAt: now })
      .where(and(eq(orderDeliveries.orderId, input.orderId), eq(orderDeliveries.requestedBy, input.actorId), inArray(orderDeliveries.status, ["REQUESTED", "ACCEPTED"])))
      .returning();
    if (!row) throw fail(409, "لا يمكن إلغاء التوصيل بعد خروجه.", "DELIVERY_LOCKED");
    await closeDeliveryLink(tx, row.manualRequestId, "CANCELLED", now);
  });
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
  const next = carrierStatusOf(typeof data === "object" && data ? data.status ?? data.state : data);
  if (!next || (next !== "CANCELLED" && ORDER_OF.indexOf(next) <= ORDER_OF.indexOf(row.status))) return row;
  const [updated] = await db.update(orderDeliveries).set({ status: next, updatedAt: now }).where(and(eq(orderDeliveries.id, row.id), eq(orderDeliveries.status, row.status))).returning();
  if (updated && next === "ON_THE_WAY") announceOrder(row.orderId, "picked_up");
  return updated ?? row;
}

/** What both parties see about the carrier in the order card. */
export async function carrierView(input: { actorId: string; order: Order; market: Market }) {
  if (!["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED", "COMPLETED"].includes(input.order.status)) return null;
  await expireStale(input.order.id);
  const [latest] = await deliveriesOf(input.order.id);
  const row = latest ? await syncSystem(latest, input.market) : undefined;
  const current = row && [...OPEN_DELIVERY, "DELIVERED"].includes(row.status) ? row : null;
  const trip = current ? null : await tripOf(input.order, input.actorId, input.market);
  let phone = null;
  if (current?.driverId && ["ACCEPTED", "ON_THE_WAY"].includes(current.status)) {
    const profile = await driverProfileFor(current.driverId, input.market.id);
    phone = profile?.publicPhoneConsentAt ? publicPhoneOf(profile.publicPhone, input.market.id) ?? null : null;
  }
  return {
    canRequest: Boolean(trip),
    needsAddress: Boolean(trip && !trip.dropoff),
    /** Why the last one did not work out, so the person knows to choose again. */
    missed: !current && row && ["DECLINED", "EXPIRED"].includes(row.status) && trip ? { name: row.carrierName, status: row.status } : null,
    current: current
      ? { name: current.carrierName, kind: current.kind, status: current.status, fee: current.feeNote, payer: current.payer, phone, canCancel: current.requestedBy === input.actorId && ["REQUESTED", "ACCEPTED"].includes(current.status) }
      : null,
  };
}

// ─── The independent driver, in their own Jassim ───────────────────────────────

function jobView(row: Row, order: Order) {
  const taken = ["ACCEPTED", "ON_THE_WAY"].includes(row.status);
  const place = (value: DeliveryPlace) => ({ city: value.city, area: value.area, details: taken ? value.details ?? null : null, phone: taken && value.phone ? publicPhoneOf(value.phone, row.marketId) ?? null : null });
  return {
    id: row.id, status: row.status, title: titleOf(order.data), quantity: order.quantity,
    pickup: place(row.pickup), dropoff: place(row.dropoff), fee: row.feeNote, payer: row.payer,
    collect: (order.data as any).direct?.method === "CASH_IN_PERSON" ? `${(order.subtotalMinor / 10 ** order.minorUnitScale).toFixed(order.minorUnitScale)} ${order.currencyCode}` : null,
    answerBy: row.status === "REQUESTED" ? new Date(row.createdAt.getTime() + ANSWER_MS).toISOString() : null,
  };
}

export async function driverJobs(driverId: string, marketId: string) {
  const rows = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId))
    .where(and(eq(orderDeliveries.driverId, driverId), eq(orderDeliveries.marketId, marketId), sql`(${orderDeliveries.status} IN ('ACCEPTED','ON_THE_WAY') OR (${orderDeliveries.status} = 'REQUESTED' AND ${orderDeliveries.createdAt} > now() - interval '30 minutes'))`))
    .orderBy(sql`(${orderDeliveries.status} = 'REQUESTED') desc, ${orderDeliveries.createdAt}`).limit(20);
  return { jobs: rows.map(({ row, order }) => jobView(row, order)) };
}

export const DRIVER_ACTIONS = ["ACCEPT", "DECLINE", "ON_THE_WAY", "DELIVERED"] as const;
export async function answerJob(input: { actorId: string; id: string; market: Market; action: (typeof DRIVER_ACTIONS)[number]; code?: string }) {
  const [row] = await db.select().from(orderDeliveries).where(and(eq(orderDeliveries.id, input.id), eq(orderDeliveries.driverId, input.actorId), eq(orderDeliveries.marketId, input.market.id)));
  if (!row) throw fail(404, "طلب التوصيل غير موجود", "DELIVERY_NOT_FOUND");
  if (input.action === "DELIVERED") return handOver(row, input.actorId, input.code ?? "");
  if (input.action === "ACCEPT") {
    const [user] = await db.select().from(users).where(eq(users.id, input.actorId));
    const blocked = driverWorkBlock(await driverProfileFor(input.actorId, input.market.id), user, input.market);
    if (blocked) throw fail(409, blocked, "DRIVER_BLOCKED");
    if (Date.now() - row.createdAt.getTime() > ANSWER_MS) throw fail(409, "انتهت مهلة هذا الطلب.", "DELIVERY_EXPIRED");
  }
  await move(row, input.action === "ACCEPT" ? "ACCEPTED" : input.action === "DECLINE" ? "DECLINED" : "ON_THE_WAY", input.actorId);
}

const FROM: Record<string, string[]> = { ACCEPTED: ["REQUESTED"], DECLINED: ["REQUESTED"], ON_THE_WAY: ["ACCEPTED"], CANCELLED: ["REQUESTED", "ACCEPTED", "ON_THE_WAY"] };
async function move(row: Row, to: "ACCEPTED" | "DECLINED" | "ON_THE_WAY" | "CANCELLED", actorId?: string) {
  if (row.status === to) return;
  const [updated] = await db.update(orderDeliveries).set({ status: to, updatedAt: new Date() }).where(and(eq(orderDeliveries.id, row.id), inArray(orderDeliveries.status, FROM[to]!))).returning();
  if (!updated) throw fail(409, "تغيّرت حالة التوصيل. حدّث البطاقة.", "DELIVERY_CHANGED");
  if (to === "ON_THE_WAY") announceOrder(row.orderId, "picked_up", actorId);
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
  announceOrderChange(before, result.order, driverId);
}

// ─── The company without a system, through its link (called by connect/manual-link) ──────────────

export async function deliveryOfLink(requestId: string) {
  const [found] = await db.select({ row: orderDeliveries, order: orders }).from(orderDeliveries).innerJoin(orders, eq(orders.id, orderDeliveries.orderId)).where(eq(orderDeliveries.manualRequestId, requestId));
  return found ? { row: found.row, view: jobView(found.row, found.order) } : null;
}
export async function linkAnswered(row: Row, status: string, code?: string) {
  if (status === "DELIVERED") return handOver(row, null, code ?? "");
  const to = status === "ACCEPTED" ? "ACCEPTED" : status === "DECLINED" ? "DECLINED" : status === "OUT_FOR_DELIVERY" ? "ON_THE_WAY" : status === "CANCELLED" ? "CANCELLED" : null;
  if (to) await move(row, to);
}
