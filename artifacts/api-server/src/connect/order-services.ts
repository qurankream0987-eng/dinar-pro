/**
 * Jassim Connect G5 (2026-12-22): Jassim's own orders use connected businesses for what Jassim does not
 * do itself. «ابي احد يركّب الغسالة اللي اشتريتها» finds the person's own open order and offers the
 * connected businesses that install, repair or move, through the same G3 path (quote → confirmation →
 * receipt → tracking card).
 *
 *   - Only the buyer's own open order in this market; anyone else's is never read.
 *   - What reaches a business is the item's title and the person's words, nothing from the order record
 *     (no price, address, phone or seller); the person gives a business what it needs on confirmation.
 *   - A courier for the order itself stays with the marketplace delivery flow (Jassim drivers).
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, orders } from "@workspace/db";
import { connectAccess } from "./access-gate";
import { marketCapabilityProfiles } from "./capability-profile";
import { matchProfiles, serviceIntentOf, type ConnectMatch } from "./intent-router";
import { OPEN_ORDER_STATUSES } from "../lib/moderation";
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";

export type OrderService = "INSTALL" | "REPAIR" | "MOVE";
const SERVICE_WORDS: [OrderService, RegExp][] = [
  ["INSTALL", /(?:^|\s)(?:تركيب|ركب|يركب|يركبلي|تركيبه|يجمع|تجميع|فك\s+وتركيب)(?:\s|$)/u],
  ["REPAIR", /(?:^|\s)(?:صيانه|تصليح|صلح|يصلح|يصلحلي)(?:\s|$)/u],
  ["MOVE", /(?:^|\s)(?:نقل|ينقل|ينقللي|يشيل)(?:\s|$)/u],
];
// The person's own purchase: «طلبي», «اللي اشتريته/ها», «اللي طلبته/ها», «مشترياتي».
const MINE = /(?:^|\s)(?:طلبي|طلبيتي|مشترياتي|اللي\s+(?:اشتريته|اشتريتها|اشتريت|طلبته|طلبتها|شريته|شريتها))(?:\s|$)/u;
export const SERVICE_LABEL: Record<OrderService, string> = { INSTALL: "تركيب", REPAIR: "صيانة", MOVE: "نقل" };

const fold = (message: string) =>
  foldArabicLetters(normalizeDigits(message)).replace(/ة/g, "ه").replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Pure: the service the person wants for their own purchase; undefined otherwise. */
export function orderServiceOf(message: string): OrderService | undefined {
  const text = fold(message);
  if (!MINE.test(text)) return undefined;
  return SERVICE_WORDS.find(([, pattern]) => pattern.test(text))?.[0];
}

export type OrderServicePlan =
  | { status: "NO_ORDER"; service: OrderService }
  | { status: "NO_MATCH"; service: OrderService; title: string }
  | { status: "MATCHED"; service: OrderService; title: string; text: string; matches: ConnectMatch[] };

export async function planOrderService(input: { actorId: string; marketId: string; message: string }): Promise<OrderServicePlan | undefined> {
  const service = orderServiceOf(input.message);
  if (!service) return undefined;
  const [order] = await db
    .select({ data: orders.data })
    .from(orders)
    .where(and(eq(orders.buyerId, input.actorId), eq(orders.marketId, input.marketId), inArray(orders.status, [...OPEN_ORDER_STATUSES, "COMPLETED"])))
    .orderBy(desc(orders.createdAt))
    .limit(1);
  if (!order) return { status: "NO_ORDER", service };
  const title = String((order.data as { listingTitle?: unknown }).listingTitle ?? "").replace(/[:：\n]/gu, " ").trim().slice(0, 80) || "المنتج";
  const text = `ابي ${SERVICE_LABEL[service]} ${title}`;
  const intent = serviceIntentOf(text)!;
  const profiles = await marketCapabilityProfiles(input.marketId, 200, "CUSTOMER");
  const open = [];
  for (const profile of profiles) if ((await connectAccess(profile.ownerUserId, { id: input.marketId })).allowed) open.push(profile);
  const matches = matchProfiles(intent, open);
  return matches.length ? { status: "MATCHED", service, title, text, matches } : { status: "NO_MATCH", service, title };
}
