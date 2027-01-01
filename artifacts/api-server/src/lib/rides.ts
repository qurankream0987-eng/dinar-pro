/**
 * Jassim Ride inside Connect (owner decision 2026-12-31: not a separate product). A transport company or an
 * independent driver joins through Connect or by telling Jassim, declares passenger transport with its licence and
 * insurance references, and an admin verifies it (connect/partner-registry). Only verified drivers are offered.
 *
 * A passenger asks one driver for a trip; the driver accepts and offers a fare; the passenger accepts it before the
 * trip starts; the driver marks arrived, started and finished. The fare is paid to the driver directly: Jassim holds
 * no money. No arrival time is predicted. Behind DINAR_JASSIM_RIDE (off). No model call.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db, driverProfiles, partnerRegistryEntries, rideRequests, users, type DeliveryPlace, type RideRequest } from "@workspace/db";
import { partnerRegistryEnabled } from "../connect/partner-registry";
import { sameCourierCity } from "./courier-supply";
import { VEHICLE_LABELS, type VehicleType } from "./driver";
import { notify } from "./notify";
import type { marketFor } from "./markets";
import { publicPhoneOf } from "./publication-requirements";

type Market = Awaited<ReturnType<typeof marketFor>>;
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
export const jassimRideOn = (env: NodeJS.ProcessEnv = process.env) => partnerRegistryEnabled() && env.DINAR_JASSIM_RIDE?.trim().toLowerCase() === "true";

const ANSWER_MS = 10 * 60_000;
const OPEN = ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"];
export const RIDE_STATUS_LABELS: Record<string, string> = { REQUESTED: "بانتظار رد السائق", ACCEPTED: "قبل السائق", ARRIVED: "وصل السائق إليك", STARTED: "المشوار بدأ", COMPLETED: "انتهى المشوار", DECLINED: "اعتذر السائق", EXPIRED: "لم يرد السائق", CANCELLED: "أُلغي المشوار" };
const amountOf = (minor: number, scale: number, currency: string) => `${(minor / 10 ** scale).toFixed(scale)} ${currency}`;
const tell = (event: "ride.requested" | "ride.update", recipientId: string) => { void notify(event, [recipientId], {}).catch(() => undefined); };

/** Drivers whose passenger transport is verified, who are available and serve the pickup town. */
export async function rideDrivers(market: Market, pickup: Pick<DeliveryPlace, "city" | "area">, exclude: string[] = []) {
  const rows = await db.select({ profile: driverProfiles, name: users.displayName }).from(partnerRegistryEntries)
    .innerJoin(driverProfiles, eq(driverProfiles.id, partnerRegistryEntries.driverProfileId))
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(partnerRegistryEntries.marketId, market.id), eq(partnerRegistryEntries.rideStatus, "VERIFIED"), eq(driverProfiles.status, "APPROVED"), eq(driverProfiles.availability, "AVAILABLE"), eq(users.status, "ACTIVE")))
    .limit(100);
  const serves = (profile: typeof driverProfiles.$inferSelect) => sameCourierCity(profile.serviceCity, pickup.city) || (profile.serviceAreas ?? []).some((area) => sameCourierCity(area, pickup.area) || sameCourierCity(area, pickup.city));
  return rows.filter(({ profile }) => serves(profile) && !exclude.includes(profile.userId) && !exclude.includes(profile.id))
    .map(({ profile, name }) => ({ id: profile.id, userId: profile.userId, name: profile.companyName ?? name, note: [profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] : null, profile.deliveryPriceNote ? `عادةً: ${profile.deliveryPriceNote}` : null].filter(Boolean).join(" · ") || null }))
    .slice(0, 5);
}

async function expire(where = sql`true`) {
  await db.update(rideRequests).set({ status: "EXPIRED", updatedAt: new Date() }).where(and(eq(rideRequests.status, "REQUESTED"), lt(rideRequests.answerBy, new Date()), where));
}
async function openRideOf(passengerId: string) {
  await expire(eq(rideRequests.passengerId, passengerId));
  const [row] = await db.select().from(rideRequests).where(and(eq(rideRequests.passengerId, passengerId), inArray(rideRequests.status, OPEN))).orderBy(desc(rideRequests.createdAt)).limit(1);
  return row ?? null;
}

export async function requestRide(input: { passengerId: string; market: Market; pickup: DeliveryPlace; dropoff: DeliveryPlace; seats?: number; driverProfileId: string }) {
  if (!jassimRideOn()) throw fail(404, "غير متاح.", "NOT_AVAILABLE");
  if (await openRideOf(input.passengerId)) throw fail(409, "عندك مشوار مفتوح. أنهِه أو ألغِه أولًا.", "RIDE_OPEN");
  const seats = Math.min(8, Math.max(1, Math.round(input.seats ?? 1)));
  const drivers = await rideDrivers(input.market, input.pickup, [input.passengerId]);
  const chosen = drivers.find((driver) => driver.id === input.driverProfileId);
  if (!chosen) throw fail(409, "هذا السائق غير متاح لمشوار من مكانك الآن.", "DRIVER_UNAVAILABLE");
  const [row] = await db.insert(rideRequests).values({
    id: randomUUID(), marketId: input.market.id, passengerId: input.passengerId, driverProfileId: chosen.id,
    pickup: { city: input.pickup.city, area: input.pickup.area, details: input.pickup.details ?? null }, dropoff: { city: input.dropoff.city, area: input.dropoff.area, details: input.dropoff.details ?? null },
    seats, currencyCode: input.market.currencyCode, minorUnitScale: input.market.minorUnitScale, answerBy: new Date(Date.now() + ANSWER_MS),
  }).returning();
  tell("ride.requested", chosen.userId);
  return { ride: row!, driver: chosen.name };
}

const DRIVER_FROM: Record<string, string[]> = { ACCEPT: ["REQUESTED"], DECLINE: ["REQUESTED"], QUOTE: ["ACCEPTED", "ARRIVED"], ARRIVED: ["ACCEPTED"], START: ["ARRIVED", "ACCEPTED"], DONE: ["STARTED"] };
export const RIDE_DRIVER_ACTIONS = Object.keys(DRIVER_FROM) as ("ACCEPT" | "DECLINE" | "QUOTE" | "ARRIVED" | "START" | "DONE")[];

async function driverRide(userId: string, rideId: string) {
  const [row] = await db.select({ ride: rideRequests, profile: driverProfiles }).from(rideRequests).innerJoin(driverProfiles, eq(driverProfiles.id, rideRequests.driverProfileId)).where(eq(rideRequests.id, rideId));
  if (!row || row.profile.userId !== userId) throw fail(404, "المشوار غير موجود.", "RIDE_NOT_FOUND");
  return row;
}

export async function driverRideAction(input: { userId: string; rideId: string; action: (typeof RIDE_DRIVER_ACTIONS)[number]; fare?: string }) {
  if (!jassimRideOn()) throw fail(404, "غير متاح.", "NOT_AVAILABLE");
  await expire(eq(rideRequests.id, input.rideId));
  const { ride } = await driverRide(input.userId, input.rideId);
  if (!DRIVER_FROM[input.action]!.includes(ride.status)) throw fail(409, `المشوار الآن: ${RIDE_STATUS_LABELS[ride.status]}.`, "RIDE_CHANGED");
  // The trip starts only once the passenger accepted the fare.
  if (input.action === "START" && ride.fareState !== "ACCEPTED") throw fail(409, "اعرض أجرتك ويقبلها الراكب قبل أن يبدأ المشوار.", "FARE_FIRST");
  const now = new Date();
  let set: Partial<typeof rideRequests.$inferInsert>;
  if (input.action === "QUOTE") {
    const amount = Number(String(input.fare ?? "").replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[,٫]/u, "."));
    const minor = Math.round(amount * 10 ** ride.minorUnitScale);
    if (!Number.isFinite(amount) || minor <= 0 || amount > 1000) throw fail(400, "اكتب الأجرة رقمًا، مثل 3 أو 2.5.", "FARE_INVALID");
    set = { fareMinor: minor, fareState: "PROPOSED" };
  } else {
    const status = { ACCEPT: "ACCEPTED", DECLINE: "DECLINED", ARRIVED: "ARRIVED", START: "STARTED", DONE: "COMPLETED" }[input.action]!;
    set = { status, marks: sql`${rideRequests.marks} || ${JSON.stringify({ [status]: now.toISOString() })}::jsonb` as never };
  }
  const [updated] = await db.update(rideRequests).set({ ...set, updatedAt: now }).where(and(eq(rideRequests.id, ride.id), eq(rideRequests.status, ride.status))).returning();
  if (!updated) throw fail(409, "تغيّر المشوار. حدّث البطاقة.", "RIDE_CHANGED");
  tell("ride.update", ride.passengerId);
  return updated;
}

export async function passengerRideAction(input: { userId: string; rideId: string; action: "FARE_YES" | "FARE_NO" | "CANCEL"; fare?: number }) {
  if (!jassimRideOn()) throw fail(404, "غير متاح.", "NOT_AVAILABLE");
  await expire(eq(rideRequests.id, input.rideId));
  const [ride] = await db.select().from(rideRequests).where(eq(rideRequests.id, input.rideId));
  if (!ride || ride.passengerId !== input.userId) throw fail(404, "المشوار غير موجود.", "RIDE_NOT_FOUND");
  const now = new Date();
  let set: Partial<typeof rideRequests.$inferInsert>;
  if (input.action === "CANCEL") {
    if (!["REQUESTED", "ACCEPTED", "ARRIVED"].includes(ride.status)) throw fail(409, `المشوار الآن: ${RIDE_STATUS_LABELS[ride.status]}.`, "RIDE_CHANGED");
    set = { status: "CANCELLED", marks: sql`${rideRequests.marks} || ${JSON.stringify({ CANCELLED: now.toISOString() })}::jsonb` as never };
  } else {
    if (ride.fareState !== "PROPOSED" || !OPEN.includes(ride.status)) throw fail(409, "لا أجرة تنتظر ردك.", "NO_FARE");
    // The amount the passenger saw is the one accepted; a new offer since then needs a new look.
    if (input.action === "FARE_YES" && input.fare !== undefined && input.fare !== ride.fareMinor) throw fail(409, "تغيّرت الأجرة. راجعها من جديد.", "FARE_CHANGED");
    set = input.action === "FARE_YES" ? { fareState: "ACCEPTED" } : { status: "CANCELLED", fareMinor: null, fareState: null, marks: sql`${rideRequests.marks} || ${JSON.stringify({ FARE_DECLINED: now.toISOString() })}::jsonb` as never };
  }
  const [updated] = await db.update(rideRequests).set({ ...set, updatedAt: now }).where(and(eq(rideRequests.id, ride.id), eq(rideRequests.status, ride.status))).returning();
  if (!updated) throw fail(409, "تغيّر المشوار. حدّث البطاقة.", "RIDE_CHANGED");
  const [profile] = await db.select({ userId: driverProfiles.userId }).from(driverProfiles).where(eq(driverProfiles.id, ride.driverProfileId));
  if (profile) tell("ride.update", profile.userId);
  return updated;
}

/** What each side sees: the passenger the driver and the fare; the driver the places; phones only once accepted. */
export async function rideView(ride: RideRequest, viewerId: string) {
  const [row] = await db.select({ profile: driverProfiles, name: users.displayName }).from(driverProfiles).innerJoin(users, eq(users.id, driverProfiles.userId)).where(eq(driverProfiles.id, ride.driverProfileId));
  const accepted = !["REQUESTED", "DECLINED", "EXPIRED"].includes(ride.status);
  const asDriver = row?.profile.userId === viewerId;
  return {
    id: ride.id, status: ride.status, label: RIDE_STATUS_LABELS[ride.status], seats: ride.seats, asDriver,
    pickup: { city: ride.pickup.city, area: ride.pickup.area, details: asDriver && !accepted ? null : ride.pickup.details ?? null },
    dropoff: { city: ride.dropoff.city, area: ride.dropoff.area },
    driver: row ? { name: row.profile.companyName ?? row.name, vehicle: row.profile.vehicleType ? VEHICLE_LABELS[row.profile.vehicleType as VehicleType] : null, phone: accepted && row.profile.publicPhoneConsentAt ? publicPhoneOf(row.profile.publicPhone, ride.marketId)?.e164 ?? null : null } : null,
    fare: ride.fareMinor ? { amount: amountOf(ride.fareMinor, ride.minorUnitScale, ride.currencyCode), minor: ride.fareMinor, state: ride.fareState } : null,
    answerBy: ride.status === "REQUESTED" ? ride.answerBy.toISOString() : null,
  };
}

export async function myRide(passengerId: string) {
  const row = await openRideOf(passengerId);
  return row ? rideView(row, passengerId) : null;
}
export async function driverRideJobs(userId: string) {
  const profiles = await db.select({ id: driverProfiles.id }).from(driverProfiles).where(eq(driverProfiles.userId, userId));
  if (!profiles.length) return [];
  await expire(inArray(rideRequests.driverProfileId, profiles.map((profile) => profile.id)));
  const rows = await db.select().from(rideRequests).where(and(inArray(rideRequests.driverProfileId, profiles.map((profile) => profile.id)), inArray(rideRequests.status, OPEN))).orderBy(desc(rideRequests.createdAt)).limit(10);
  return Promise.all(rows.map((row) => rideView(row, userId)));
}
