/**
 * My place (owner request 2026-12-24, DINAR_MY_PLACE, off by default): one place per account, read by the user's
 * own tap and saved only after their consent. It is rounded to about one kilometre, replaced and never kept as a
 * history, and removed when they ask, when they stop location sharing or when the account closes. Other users see
 * only the public area a seller writes on a listing; a saved point never leaves the server.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { accountPlaces, db, privacyConsentEvents } from "@workspace/db";
import { areaCentre, areaNameAt, distanceKm, placeOfChoice, type Point } from "../ai/places";
import { myPlaceEnabled } from "../ai/my-place-instruction";
import { deviceLocationSharingAllowed } from "./privacy-rights";

export { myPlaceEnabled };
export const PLACE_CONSENT = "SAVED_PLACE";
/** Change it whenever what the notice says changes (the browser shows the text and sends this back). */
export const PLACE_NOTICE_VERSION = "place-2026-12-24b";

export type SavedPlace = Point & { area: string; city: string; label: string; updatedAt: Date };
export async function savedPlace(userId: string | undefined): Promise<SavedPlace | undefined> {
  if (!userId || !myPlaceEnabled()) return undefined;
  const [row] = await db.select().from(accountPlaces).where(eq(accountPlaces.userId, userId));
  return row && { lat: row.lat, lng: row.lng, area: row.area, city: row.city, label: [row.area, row.city].filter(Boolean).join("، "), updatedAt: row.updatedAt };
}

const coarse = (value: number) => Math.round(value * 100) / 100;
export async function savePlace(userId: string, marketId: string, given: Point | { name: string }): Promise<SavedPlace> {
  const picked = "name" in given ? placeOfChoice(marketId, given.name) : undefined;
  if ("name" in given && !picked) throw Object.assign(new Error("اختر منطقتك من القائمة."), { status: 400, code: "UNKNOWN_AREA", expose: true });
  const point = picked ?? (given as Point);
  // The name is read from the exact point, which is then dropped.
  const name = picked ? { area: picked.area, city: picked.city } : areaNameAt(marketId, point);
  await db.transaction(async (tx) => {
    if (!(await deviceLocationSharingAllowed(userId, tx)))
      throw Object.assign(new Error("أوقفت مشاركة الموقع في تفضيلاتك. قل لجاسم «اسمح بمشاركة موقعي» ثم أعد المحاولة."), { status: 409, code: "LOCATION_SHARING_DISABLED", expose: true });
    const row = { lat: coarse(point.lat), lng: coarse(point.lng), ...name, updatedAt: new Date() };
    await tx.insert(accountPlaces).values({ userId, ...row }).onConflictDoUpdate({ target: accountPlaces.userId, set: row });
    const [last] = await tx.select().from(privacyConsentEvents).where(and(eq(privacyConsentEvents.userId, userId), eq(privacyConsentEvents.consentKey, PLACE_CONSENT))).orderBy(desc(privacyConsentEvents.createdAt)).limit(1);
    if (!last?.granted || last.policyVersion !== PLACE_NOTICE_VERSION)
      await tx.insert(privacyConsentEvents).values({ id: randomUUID(), userId, consentKey: PLACE_CONSENT, granted: true, source: "API", policyVersion: PLACE_NOTICE_VERSION });
  });
  return (await savedPlace(userId))!;
}

/** Works with the switch off too: a place can always be withdrawn. */
export async function forgetPlace(userId: string, source: "API" | "CONVERSATION"): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx.delete(accountPlaces).where(eq(accountPlaces.userId, userId)).returning({ userId: accountPlaces.userId });
    if (gone.length) await tx.insert(privacyConsentEvents).values({ id: randomUUID(), userId, consentKey: PLACE_CONSENT, granted: false, source, policyVersion: PLACE_NOTICE_VERSION });
    return gone.length > 0;
  });
}

type Served = { userId: string; serviceCity: string | null; serviceAreas: string[] | null };
/** Farther than this from every place they serve, a driver is left out. */
const SERVES_KM = 40;
/** Drivers nearest to a point first: by their saved place, else by the areas they wrote. Those of unknown place come last. */
export async function nearestFirst<T extends Served>(marketId: string, at: Point | undefined, drivers: T[], tx: any = db): Promise<T[]> {
  if (!at || !drivers.length) return drivers;
  const saved: { userId: string; lat: number; lng: number }[] = await tx.select().from(accountPlaces).where(inArray(accountPlaces.userId, drivers.map((driver) => driver.userId)));
  const own = new Map(saved.map((place) => [place.userId, place]));
  return drivers.map((driver) => {
    const served = [driver.serviceCity ?? "", ...(driver.serviceAreas ?? [])].flatMap((area) => areaCentre(marketId, area) ?? []).map((centre) => distanceKm(centre, at));
    const place = own.get(driver.userId);
    return { driver, serves: served.length ? Math.min(...served) : 0, far: place ? distanceKm(place, at) : served.length ? Math.min(...served) : Infinity };
  }).filter(({ serves }) => serves <= SERVES_KM).sort((a, b) => a.far - b.far || 0).map(({ driver }) => driver);
}
