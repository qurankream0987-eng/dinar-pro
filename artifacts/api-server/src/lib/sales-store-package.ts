/**
 * «جاسم روح بِع لي» for a whole store (owner decision 2026-12-26): one payment runs the service on the
 * seller's published products, up to 20 at a time. The purchase is a one-time extra (lib/paid-extras.ts);
 * each product it covers gets an ordinary paid DEMAND campaign ending with the package, so serving,
 * limits, reports and stopping one product work exactly as for a product bought alone.
 *
 * DINAR_SALES_STORE_PACKAGE opens the sale (off by default). A package already paid keeps working while
 * DINAR_SALES_AGENT is on.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, like, ne, sql } from "drizzle-orm";
import { accountExtraPurchases, db, listingPromotions, offers, promotionProducts, users } from "@workspace/db";
import { logger } from "./logger";
import { TEST_PROVIDER_KEY } from "./test-payments";
import { expireStalePromotions, listingPromotionEligibility, LIVE_STATUSES } from "./promotions";
import { salesAgentEnabled } from "./sales-agent";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Purchase = typeof accountExtraPurchases.$inferSelect;
const DAY_MS = 86_400_000;
/** Products one package runs at a time. */
export const STORE_PACKAGE_LIMIT = 20;
export const STORE_PACKAGE_DAYS = { SALES_STORE_WEEK: 7, SALES_STORE_MONTH: 30 } as const;
export type StorePackage = keyof typeof STORE_PACKAGE_DAYS;
const STORE_PACKAGES = Object.keys(STORE_PACKAGE_DAYS) as StorePackage[];
export const isStorePackage = (product: string): product is StorePackage => product in STORE_PACKAGE_DAYS;
export const storePackageOpen = (env: NodeJS.ProcessEnv = process.env) => salesAgentEnabled(env) && env.DINAR_SALES_STORE_PACKAGE?.trim().toLowerCase() === "true";

const keyOf = (purchaseId: string) => `store-package:${purchaseId}:`;

/** Paid packages one after another: a second one paid early starts when the first ends, so no paid day is lost. */
export function packageWindows<T extends { product: string; paidAt: Date | null }>(paid: T[]): { purchase: T; startsAt: Date; endsAt: Date }[] {
  let free = 0;
  return paid
    .filter((row) => row.paidAt && isStorePackage(row.product))
    .sort((a, b) => a.paidAt!.getTime() - b.paidAt!.getTime())
    .map((purchase) => {
      const start = Math.max(purchase.paidAt!.getTime(), free);
      free = start + STORE_PACKAGE_DAYS[purchase.product as StorePackage] * DAY_MS;
      return { purchase, startsAt: new Date(start), endsAt: new Date(free) };
    });
}

/** The package that works for this seller in this market now. */
export async function currentPackage(sellerId: string, marketId: string, now = new Date(), tx: any = db) {
  const paid: Purchase[] = await tx.select().from(accountExtraPurchases).where(and(
    eq(accountExtraPurchases.userId, sellerId), eq(accountExtraPurchases.marketId, marketId), eq(accountExtraPurchases.status, "PAID"), inArray(accountExtraPurchases.product, STORE_PACKAGES),
    ne(accountExtraPurchases.providerKey, TEST_PROVIDER_KEY), // a test payment puts nothing in front of buyers
  ));
  const windows = packageWindows(paid);
  const current = windows.find((row) => row.startsAt <= now && row.endsAt > now);
  return current && { ...current, lastEnd: windows.at(-1)!.endsAt };
}

/** The market's own «روح بِع لي» row of this length; without one the service is not sold there. */
export async function demandProduct(marketId: string, days: number, tx: any = db): Promise<typeof promotionProducts.$inferSelect | undefined> {
  const [row] = await tx.select().from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, marketId), eq(promotionProducts.placement, "DEMAND"), eq(promotionProducts.chargingMode, "FIXED"), eq(promotionProducts.durationDays, days), eq(promotionProducts.enabled, true)))
    .orderBy(asc(promotionProducts.createdAt), asc(promotionProducts.id)).limit(1);
  return row;
}

/**
 * Runs the paid package on the seller's published products, newest first, until 20 are covered. Safe to
 * repeat: called after the payment, after a product is published and when the card opens. A product that is
 * no longer published frees its place; one the seller stopped is not started again.
 */
export async function coverStoreProducts(sellerId: string, market: Market, now = new Date()): Promise<{ until: Date; covered: number } | null> {
  if (!salesAgentEnabled() || !(await currentPackage(sellerId, market.id, now))) return null;
  const started: string[] = [];
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`store-package:${sellerId}`}, 0))`);
    const current = await currentPackage(sellerId, market.id, now, tx);
    if (!current) return null;
    const { purchase, endsAt } = current;
    const days = STORE_PACKAGE_DAYS[purchase.product as StorePackage];
    const key = keyOf(purchase.id);
    await expireStalePromotions({ sellerId, tx });
    const mine = await tx.select({ id: listingPromotions.id, listingId: listingPromotions.listingId, status: listingPromotions.status, published: offers.status })
      .from(listingPromotions).innerJoin(offers, eq(offers.id, listingPromotions.listingId))
      .where(and(eq(listingPromotions.sellerId, sellerId), like(listingPromotions.idempotencyKey, `${key}%`)));
    const live = mine.filter((row) => row.status === "ACTIVE" || row.status === "PAUSED");
    const gone = live.filter((row) => row.published !== "PUBLISHED");
    // EXPIRED, not CANCELLED (what a seller's own stop leaves): this product may be covered again later.
    for (const row of gone)
      await tx.update(listingPromotions).set({ status: "EXPIRED", endedAt: now, updatedAt: now }).where(eq(listingPromotions.id, row.id));
    let covered = live.length - gone.length;
    const [seller] = await tx.select({ status: users.status }).from(users).where(eq(users.id, sellerId));
    const product = await demandProduct(market.id, days, tx);
    if (covered >= STORE_PACKAGE_LIMIT || !product || seller?.status !== "ACTIVE") return { until: endsAt, covered };
    const stopped = new Set(mine.filter((row) => row.status === "CANCELLED").map((row) => row.listingId));
    const taken = new Set((await tx.select({ id: listingPromotions.listingId }).from(listingPromotions)
      .where(and(eq(listingPromotions.sellerId, sellerId), eq(listingPromotions.placementSnapshot, "DEMAND"), inArray(listingPromotions.status, [...LIVE_STATUSES])))).map((row) => row.id));
    const candidates = await tx.select().from(offers)
      .where(and(eq(offers.sellerId, sellerId), eq(offers.marketId, market.id), eq(offers.status, "PUBLISHED"))).orderBy(desc(offers.createdAt), asc(offers.id)).limit(200);
    for (const offer of candidates) {
      if (covered >= STORE_PACKAGE_LIMIT) break;
      if (taken.has(offer.id) || stopped.has(offer.id)) continue;
      const eligible = await listingPromotionEligibility(offer, seller.status, market, tx);
      if (!eligible.ok) continue;
      const [row] = await tx.insert(listingPromotions).values({
        id: randomUUID(), listingId: offer.id, sellerId, marketId: market.id, productId: product.id,
        productNameSnapshot: "جاسم روح بِع لي — باقة المتجر", categoryIdSnapshot: eligible.categoryId,
        // One place's share of the package, so its campaigns never add up to more than was paid.
        priceMinorSnapshot: Math.max(1, Math.floor(purchase.priceMinor / STORE_PACKAGE_LIMIT)), currencyCodeSnapshot: purchase.currencyCode,
        placementSnapshot: product.placement, durationDaysSnapshot: days, status: "ACTIVE",
        paymentMode: "PROVIDER_LIVE", paymentStatus: "PROVIDER_PAID", paymentSource: "PROVIDER_DIRECT",
        idempotencyKey: `${key}${randomUUID()}`, productTypeSnapshot: product.productType, chargingModeSnapshot: product.chargingMode,
        pricingVersionSnapshot: product.pricingVersion, refundPolicySnapshot: product.refundPolicy, priorityWeightSnapshot: product.priorityWeight,
        taxPolicyVersion: product.taxPolicyVersion, startsAt: now, expiresAt: endsAt,
      }).onConflictDoNothing().returning({ id: listingPromotions.id });
      if (!row) continue;
      covered += 1;
      started.push(row.id);
    }
    return { until: endsAt, covered };
  });
  if (started.length) {
    const { matchDemandCampaign } = await import("./demand-requests");
    for (const id of started) await matchDemandCampaign(id, market, now).catch((error) => logger.warn({ event: "demand_match_failed", err: error }, "demand match failed"));
  }
  return result;
}

/** After a publish or a payment: a failure here never undoes either; the card tries again when it opens. */
export async function coverStoreProductsQuietly(sellerId: string, market: Market): Promise<void> {
  await coverStoreProducts(sellerId, market).catch((error) => logger.warn({ event: "store_package_cover_failed", err: error }, "store package not applied yet"));
}

/** The money went back or is disputed: what the package runs stops with it. */
export async function endStorePackage(tx: any, purchase: Purchase, paymentStatus: "PROVIDER_REFUNDED" | "PROVIDER_DISPUTED", now: Date): Promise<void> {
  await tx.update(listingPromotions).set({ status: "CANCELLED", paymentStatus, endedAt: now, updatedAt: now })
    .where(and(eq(listingPromotions.sellerId, purchase.userId), like(listingPromotions.idempotencyKey, `${keyOf(purchase.id)}%`), inArray(listingPromotions.status, ["ACTIVE", "PAUSED"]), gt(listingPromotions.expiresAt, now)));
}
