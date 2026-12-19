/**
 * Listing views (batch 1). One count per listing, day (UTC) and viewer: a signed-in account or,
 * for a guest, the request address. Only a salted hash of the viewer is stored, never the
 * account id or the address, and the hash changes every day, so views cannot be joined across
 * days. The owner's own views are not counted. Recording never fails the page that shows the
 * listing.
 */
import { createHmac, randomBytes } from "node:crypto";
import { and, count, gte, inArray, sql } from "drizzle-orm";
import { db, listingViewDays } from "@workspace/db";
import { logger } from "./logger";

// Without a configured secret (a test run), guests still dedupe within this process.
const VIEW_SALT = process.env.SESSION_SECRET || randomBytes(32).toString("hex");
const DAY_MS = 24 * 60 * 60 * 1000;

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

export function viewerKey(input: { actorId?: string | null; address?: string | null; day: string }): string | null {
  const who = input.actorId ? `u:${input.actorId}` : input.address ? `a:${input.address}` : null;
  if (!who) return null;
  return createHmac("sha256", VIEW_SALT).update(`listing-view|${input.day}|${who}`).digest("hex").slice(0, 40);
}

export async function recordListingView(input: { listingId: string; sellerId: string; actorId?: string | null; address?: string | null; now?: Date }): Promise<void> {
  if (input.actorId && input.actorId === input.sellerId) return;
  const day = utcDay(input.now ?? new Date());
  const key = viewerKey({ actorId: input.actorId, address: input.address, day });
  if (!key) return;
  try {
    await db.insert(listingViewDays).values({ listingId: input.listingId, day, viewerKey: key }).onConflictDoNothing();
  } catch (error) {
    logger.warn({ err: error, listingId: input.listingId }, "listing view not recorded");
  }
}

/** Distinct daily viewers per listing over the last `days` days (today included). */
export async function listingViewCounts(listingIds: string[], days = 30, now = new Date()): Promise<Map<string, number>> {
  if (!listingIds.length) return new Map();
  const since = utcDay(new Date(now.getTime() - (days - 1) * DAY_MS));
  const rows = await db
    .select({ listingId: listingViewDays.listingId, total: count() })
    .from(listingViewDays)
    .where(and(inArray(listingViewDays.listingId, listingIds), gte(listingViewDays.day, sql`${since}::date`)))
    .groupBy(listingViewDays.listingId);
  return new Map(rows.map((row) => [row.listingId, Number(row.total)]));
}
