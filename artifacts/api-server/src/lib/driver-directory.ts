/**
 * Contact-first release — optional driver discovery.
 *
 * A driver (an ordinary account with an APPROVED Block F4 driver profile) may publish a number it
 * consents to show to buyers and its own declared delivery price note. A buyer who needs delivery
 * sees only drivers that are APPROVED, currently AVAILABLE, active, in the buyer's market, and that
 * published a number. The buyer calls the driver and the two agree on everything.
 *
 * Jassim does not assign, dispatch, track, price or guarantee anything here: no location, no
 * shipment status, no fee calculation. An empty result says so and leaves the buyer free to arrange
 * delivery any way they like.
 */
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db, driverProfiles, users } from "@workspace/db";
import { publicPhoneOf } from "./publication-requirements";
import { VEHICLE_LABELS, type VehicleType } from "./driver";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code, expose: true } : {}) });

export type PublicDriver = {
  id: string;
  name: string;
  vehicle: string | null;
  serviceCity: string | null;
  phone: { e164: string; display: string };
  priceNote: string | null;
  avatar: string | null;
};

/** The driver's own choice: publish a number (with consent) and a price note, or withdraw both. */
export async function setDriverPublicContact(input: { userId: string; market: Market; publish: boolean; phone?: string; priceNote?: string | null }) {
  const [profile] = await db.select().from(driverProfiles).where(and(eq(driverProfiles.userId, input.userId), eq(driverProfiles.marketId, input.market.id))).limit(1);
  if (!profile) throw fail(404, "لا يوجد ملف سائق لهذا الحساب في هذا السوق", "DRIVER_NOT_FOUND");
  if (!input.publish) {
    const [row] = await db.update(driverProfiles).set({ publicPhone: null, publicPhoneConsentAt: null, deliveryPriceNote: null, updatedAt: new Date(), version: profile.version + 1 }).where(eq(driverProfiles.id, profile.id)).returning();
    return row!;
  }
  const [account] = await db.select({ normalizedPhone: users.normalizedPhone }).from(users).where(eq(users.id, input.userId));
  const phone = publicPhoneOf(input.phone ?? account?.normalizedPhone ?? "", input.market.id);
  if (!phone) throw fail(400, "رقم الهاتف غير صالح لهذا السوق", "DRIVER_PHONE_INVALID");
  const note = typeof input.priceNote === "string" ? input.priceNote.trim().replace(/[<>]/g, "").slice(0, 200) : "";
  const [row] = await db
    .update(driverProfiles)
    .set({ publicPhone: phone.e164, publicPhoneConsentAt: new Date(), deliveryPriceNote: note || null, updatedAt: new Date(), version: profile.version + 1 })
    .where(eq(driverProfiles.id, profile.id))
    .returning();
  return row!;
}

/** Drivers a buyer may contact now: approved, available, active, in this market, with a published number. */
export async function searchAvailableDrivers(market: Market, input: { city?: string; limit?: number } = {}): Promise<PublicDriver[]> {
  const city = input.city?.trim().slice(0, 60);
  const rows = await db
    .select({ profile: driverProfiles, name: users.displayName, avatar: users.avatarObjectPath })
    .from(driverProfiles)
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(
      eq(driverProfiles.marketId, market.id),
      eq(driverProfiles.status, "APPROVED"),
      eq(driverProfiles.availability, "AVAILABLE"),
      eq(users.status, "ACTIVE"),
      isNotNull(driverProfiles.publicPhone),
      isNotNull(driverProfiles.publicPhoneConsentAt),
      ...(city ? [sql`lower(${driverProfiles.serviceCity}) = lower(${city})`] : []),
    ))
    .orderBy(asc(driverProfiles.updatedAt), asc(driverProfiles.id))
    .limit(Math.min(input.limit ?? 6, 6));
  const drivers: PublicDriver[] = [];
  for (const { profile, name, avatar } of rows) {
    const phone = publicPhoneOf(profile.publicPhone, market.id);
    if (!phone) continue;
    drivers.push({
      id: profile.id,
      name,
      vehicle: profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] ?? null : null,
      serviceCity: profile.serviceCity,
      phone,
      priceNote: profile.deliveryPriceNote,
      avatar: typeof avatar === "string" && /^\/objects\//.test(avatar) ? avatar : null,
    });
  }
  return drivers;
}
