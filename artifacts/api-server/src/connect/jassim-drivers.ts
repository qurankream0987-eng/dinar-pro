/**
 * Jassim Connect G7 (2026-12-22): Jassim's own drivers as one more connected business with delivery
 * capability. They take the same general path as any business with no system (G3 confirmation, the
 * manual link, status, location, tracking card and hidden contact), and are offered only after the
 * connected businesses (G3b orders the routes).
 *
 *   - The business: a connected business the owner set up in each market and named in
 *     DINAR_CONNECT_JASSIM_DRIVERS_PARTNERS (comma-separated partner ids). Nothing is created here.
 *   - Assignment: the request's link goes to the nearest available driver (an approved, available
 *     driver of the market whose service city or areas appear in the pickup place, then the others),
 *     never the requester and never a driver who already holds an open request. A decline passes
 *     it to the next one.
 *   - Closing: the requester receives a handover code; the driver marks it delivered only with it.
 *     The code is stored as its SHA-256, five wrong tries lock it.
 * Internal fields live under details._jassim and never leave the server.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { birdCampaigns, birdRewards, businessProfiles, connectManualRequests, connectPartners, conversations, db, driverProfiles, messages, users } from "@workspace/db";
import { areaCentre } from "../ai/places";
import { myPlaceEnabled, nearestFirst } from "../lib/my-place";
import { registerJassimDriverRoute } from "./delivery-fallback";
import { isJassimDriversPartner, jassimDriversPartnerIds } from "./jassim-drivers-config";

export { isJassimDriversPartner, jassimDriversPartnerIds };

export const HANDOVER_MAX_TRIES = 5;
export type JassimFields = { driverId: string; handoverSha256: string; tries: number; declined: string[] };

/** Pure: what a view may show of a request's facts. */
export function publicDetails(details: unknown): Record<string, unknown> {
  const { _jassim, ...rest } = (details ?? {}) as Record<string, unknown>;
  void _jassim;
  return rest;
}
export function jassimFieldsOf(details: unknown): JassimFields | null {
  const value = (details as { _jassim?: JassimFields } | null)?._jassim;
  return value && typeof value.driverId === "string" ? value : null;
}

export const handoverDigest = (code: string) => createHash("sha256").update(`dinar-connect-handover:${code}`).digest("hex");
export function newHandoverCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

const normalize = (text: string) => text.replace(/[إأآا]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").toLowerCase();

/** The nearest available driver of the market for this pickup place, or null. */
export async function nearestDriver(tx: any, input: { marketId: string; pickup?: string; exclude: string[] }) {
  const rows = await tx
    .select({ userId: driverProfiles.userId, serviceCity: driverProfiles.serviceCity, serviceAreas: driverProfiles.serviceAreas, updatedAt: driverProfiles.updatedAt })
    .from(driverProfiles)
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(driverProfiles.marketId, input.marketId), eq(driverProfiles.status, "APPROVED"), eq(driverProfiles.availability, "AVAILABLE"), eq(users.status, "ACTIVE")))
    .orderBy(desc(driverProfiles.updatedAt))
    .limit(200);
  if (!rows.length) return null;
  const busy = new Set<string>(
    (
      await tx
        .select({ driverId: sql<string>`${connectManualRequests.details} -> '_jassim' ->> 'driverId'` })
        .from(connectManualRequests)
        .where(and(isNull(connectManualRequests.closedAt), sql`${connectManualRequests.details} -> '_jassim' ->> 'driverId' IS NOT NULL`))
    ).map((row: { driverId: string }) => row.driverId),
  );
  const place = normalize(input.pickup ?? "");
  const near = (row: { serviceCity: string | null; serviceAreas: string[] }) =>
    [row.serviceCity ?? "", ...(row.serviceAreas ?? [])].some((area) => area.trim().length > 1 && place.includes(normalize(area.trim())));
  const free = rows.filter((row: { userId: string }) => !busy.has(row.userId) && !input.exclude.includes(row.userId));
  if (myPlaceEnabled()) return ((await nearestFirst(input.marketId, areaCentre(input.marketId, input.pickup ?? ""), free, tx))[0] ?? null) as { userId: string } | null;
  return (free.find(near) ?? free[0] ?? null) as { userId: string } | null;
}

/** The driver's card in their latest conversation with Jassim in the market (one is opened if none). */
export async function tellDriver(tx: any, input: { driverId: string; marketId: string; requestId: string; link: string; expiresAt: string; details: Record<string, unknown> }) {
  const [latest] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.ownerUserId, input.driverId), eq(conversations.marketId, input.marketId), eq(conversations.kind, "AI")))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  let conversationId = latest?.id as string | undefined;
  if (!conversationId) {
    conversationId = randomUUID();
    await tx.insert(conversations).values({ id: conversationId, orderId: null, ownerUserId: input.driverId, marketId: input.marketId, kind: "AI", title: "توصيلات جاسم" });
  }
  const facts = [input.details.pickup ? `من: ${input.details.pickup}` : "", input.details.dropoff ? `إلى: ${input.details.dropoff}` : "", input.details.time ? `الوقت: ${input.details.time}` : ""].filter(Boolean);
  await tx.insert(messages).values({
    id: randomUUID(),
    conversationId,
    senderId: null,
    actor: "ASSISTANT",
    body: `توصيلة جديدة لك من سائقي جاسم: «${String(input.details.details ?? "").slice(0, 200)}»${facts.length ? ` (${facts.join("، ")})` : ""}. افتح الرابط لتقبلها أو تعتذر وتحدّث حالتها؛ عند التسليم اطلب رمز التسليم من صاحب الطلب (صالح 24 ساعة): ${input.link}`,
    metadata: { kind: "CONNECT_MANUAL_REQUEST_LINK", requestId: input.requestId, link: input.link, expiresAt: input.expiresAt, jassimDriver: true },
  });
}

export async function marketOfPartner(tx: any, partnerId: string): Promise<string | null> {
  const [row] = await tx.select({ marketId: connectPartners.marketId }).from(connectPartners).where(eq(connectPartners.id, partnerId));
  return row?.marketId ?? null;
}

/** G3b's third route: offered only when the market has the business and an available driver. */
async function jassimDriverRoute(marketId: string) {
  const ids = jassimDriversPartnerIds();
  if (!ids.length) return null;
  const [partner] = await db
    .select({ id: connectPartners.id, name: businessProfiles.displayName })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(inArray(connectPartners.id, ids), eq(connectPartners.marketId, marketId), eq(connectPartners.status, "APPROVED")))
    .limit(1);
  if (!partner || !(await nearestDriver(db, { marketId, exclude: [] }))) return null;
  return { via: "JASSIM_DRIVERS" as const, businessName: partner.name as string, missing: [] };
}
registerJassimDriverRoute(jassimDriverRoute);

/** The name of the market's Jassim-drivers business, for «اطلب سائق جاسم: …». */
export async function jassimDriversBusinessName(marketId: string) {
  return (await jassimDriverRoute(marketId))?.businessName ?? null;
}

/** Bird on the same path: the person's newest live physical prize in the market and its advertiser. */
export async function prizeToDeliver(userId: string, marketId: string) {
  const [prize] = await db
    .select({ label: birdRewards.label, sellerId: birdRewards.sellerId })
    .from(birdRewards)
    .innerJoin(birdCampaigns, eq(birdCampaigns.id, birdRewards.birdCampaignId))
    .where(and(eq(birdRewards.userId, userId), eq(birdRewards.kind, "PHYSICAL"), eq(birdRewards.status, "ISSUED"), gt(birdRewards.expiresAt, new Date()), eq(birdCampaigns.marketId, marketId)))
    .orderBy(desc(birdRewards.issuedAt))
    .limit(1);
  if (!prize) return null;
  const [store] = await db.select({ name: businessProfiles.displayName }).from(businessProfiles).where(and(eq(businessProfiles.ownerUserId, prize.sellerId), eq(businessProfiles.marketId, marketId))).limit(1);
  return { label: prize.label.slice(0, 60), store: (store?.name ?? "المعلن").slice(0, 60) };
}
