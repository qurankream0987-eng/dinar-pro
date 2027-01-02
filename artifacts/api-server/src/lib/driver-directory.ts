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
import { nearestFirst } from "./my-place";
import type { Point } from "../ai/places";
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
  /** H7 (0092): the driver's own card, in their words. */
  serviceAreas: string[];
  workingHours: string | null;
  bio: string | null;
};

/**
 * H7 — the independent driver edits their own public card: coarse areas served, working hours and
 * a short bio. Text is the driver's own and bounded; a phone number or link inside it is refused
 * (contact goes only through the consented public number). The edit is optimistic: a stale
 * `expectedVersion` gets DRIVER_CARD_STALE instead of overwriting a newer card.
 */
const CONTACT_IN_TEXT = /(?:https?:|www\.|@[a-z0-9_]{3,}|(?:\+|00)?[\d٠-٩][\d٠-٩\s-]{6,})/iu;
const cleanText = (value: string, max: number) => value.trim().replace(/[<>]/g, "").replace(/\s+/g, " ").slice(0, max);

export function normalizeDriverCard(input: { serviceAreas?: string[]; workingHours?: string | null; bio?: string | null }) {
  const out: { serviceAreas?: string[]; workingHoursNote?: string | null; bioText?: string | null } = {};
  if (input.serviceAreas !== undefined) {
    const seen = new Set<string>();
    const areas: string[] = [];
    for (const raw of input.serviceAreas) {
      const area = cleanText(String(raw ?? ""), 60);
      if (!area || seen.has(area.toLocaleLowerCase("ar"))) continue;
      seen.add(area.toLocaleLowerCase("ar"));
      areas.push(area);
    }
    if (areas.length > 5) throw fail(400, "يمكن ذكر خمس مناطق على الأكثر", "DRIVER_CARD_INVALID");
    out.serviceAreas = areas;
  }
  for (const [key, value, max] of [["workingHoursNote", input.workingHours, 120], ["bioText", input.bio, 280]] as const) {
    if (value === undefined) continue;
    const text = value === null ? "" : cleanText(value, max);
    if (text && CONTACT_IN_TEXT.test(text)) throw fail(400, "لا تضع رقمًا أو رابطًا في البطاقة؛ يظهر رقمك المنشور بموافقتك فقط", "DRIVER_CARD_CONTACT_IN_TEXT");
    out[key] = text || null;
  }
  return out;
}

export async function updateDriverPublicCard(input: { userId: string; market: Market; expectedVersion: number; serviceAreas?: string[]; workingHours?: string | null; bio?: string | null }) {
  const card = normalizeDriverCard(input);
  const [profile] = await db.select().from(driverProfiles).where(and(eq(driverProfiles.userId, input.userId), eq(driverProfiles.marketId, input.market.id))).limit(1);
  if (!profile) throw fail(404, "لا يوجد ملف سائق لهذا الحساب في هذا السوق", "DRIVER_NOT_FOUND");
  const [row] = await db
    .update(driverProfiles)
    .set({
      ...(card.serviceAreas !== undefined ? { serviceAreas: card.serviceAreas } : {}),
      ...(card.workingHoursNote !== undefined ? { workingHoursNote: card.workingHoursNote } : {}),
      ...(card.bioText !== undefined ? { bio: card.bioText } : {}),
      updatedAt: new Date(),
      version: sql`${driverProfiles.version} + 1`,
    })
    .where(and(eq(driverProfiles.id, profile.id), eq(driverProfiles.version, input.expectedVersion)))
    .returning();
  if (!row) throw fail(409, "تغيّرت بطاقتك من مكان آخر؛ راجع النسخة الأحدث ثم عدّل", "DRIVER_CARD_STALE");
  return row;
}

/** The driver's own card as they see it (including the version to edit against). */
export function driverCardView(row: typeof driverProfiles.$inferSelect) {
  return {
    version: row.version,
    status: row.status,
    availability: row.availability,
    serviceCity: row.serviceCity,
    serviceAreas: Array.isArray(row.serviceAreas) ? row.serviceAreas : [],
    workingHours: row.workingHoursNote,
    bio: row.bio,
    published: Boolean(row.publicPhone && row.publicPhoneConsentAt),
    priceNote: row.deliveryPriceNote,
  };
}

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
export async function searchAvailableDrivers(market: Market, input: { city?: string; limit?: number; near?: Point; exclude?: string } = {}): Promise<PublicDriver[]> {
  const city = input.city?.trim().slice(0, 60);
  const limit = Math.min(input.limit ?? 6, 6);
  let rows = await db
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
      ...(city
        ? [sql`(lower(${driverProfiles.serviceCity}) = lower(${city}) OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(${driverProfiles.serviceAreas}) AS served(served_area) WHERE lower(served.served_area) = lower(${city})))`]
        : []),
    ))
    .orderBy(asc(driverProfiles.updatedAt), asc(driverProfiles.id))
    .limit(input.near || input.exclude ? 200 : limit);
  if (input.exclude) rows = rows.filter(({ profile }) => profile.userId !== input.exclude);
  if (input.near) {
    const order = await nearestFirst(market.id, input.near, rows.map(({ profile }) => profile));
    rows = order.map((profile) => rows.find((row) => row.profile === profile)!);
  }
  rows = rows.slice(0, limit);
  const drivers: PublicDriver[] = [];
  for (const { profile, name, avatar } of rows) {
    const phone = publicPhoneOf(profile.publicPhone, market.id);
    if (!phone) continue;
    drivers.push({
      id: profile.id,
      name: profile.companyName ?? name,
      vehicle: profile.companyName ? "شركة توصيل" : profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] ?? null : null,
      serviceCity: profile.serviceCity,
      phone,
      priceNote: profile.deliveryPriceNote,
      avatar: typeof avatar === "string" && /^\/objects\//.test(avatar) ? avatar : null,
      serviceAreas: Array.isArray(profile.serviceAreas) ? profile.serviceAreas : [],
      workingHours: profile.workingHoursNote,
      bio: profile.bio,
    });
  }
  return drivers;
}
