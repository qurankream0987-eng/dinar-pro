/**
 * Jassim Ads — «جاسم روح بيع لي» on a real usage path.
 *
 * The engine (`ai/jassim-go-sell-engine.ts`) already scores a seller's listings against a mandate
 * and refuses to expose demand below the privacy threshold. This module supplies it with facts the
 * server owns — the seller's own published listings and the aggregated count of buyers waiting for
 * something like each one — and returns the top three with the engine's own rationale.
 *
 * It reads no conversation, returns no identity and promises no sale. It is the data path the
 * conversation uses when the seller asks for more customers, not a second engine.
 */
import { and, count, eq, gte, inArray, ne } from "drizzle-orm";
import { promotableListings } from "../promotions.ts";
import { db, offers, orderItems, orders, saleReports } from "@workspace/db";
import {
  DEMAND_PRIVACY_THRESHOLD,
  SellerMarketingMandateSchema,
  scoreGoSellOpportunities,
  type ScoredOpportunity,
  type SellerListingMetrics,
} from "../../ai/jassim-go-sell-engine.ts";
import { waitingBuyersForListing } from "../demand-requests.ts";
import { listingViewCounts } from "../listing-views.ts";
import type { marketFor } from "../markets.ts";

type Market = Awaited<ReturnType<typeof marketFor>>;

export type GoSellPlan = {
  threshold: number;
  items: (ScoredOpportunity & { waitingBuyers: number | null })[];
  /** Why an empty list is empty: no listing, or no demand cohort above the threshold. */
  reason: "NO_LISTINGS" | "NO_DEMAND_COHORT" | null;
};

/**
 * Builds the plan from the seller's own listings in this market. A listing with a demand cohort at
 * or above the threshold gets the demand placement; the rest are scored by the engine's own rules.
 */
export async function goSellPlanFor(input: { sellerId: string; market: Market; now?: Date }): Promise<GoSellPlan> {
  const now = input.now ?? new Date();
  const rows = await db
    .select({ id: offers.id, data: offers.data, unitPriceMinor: offers.unitPriceMinor, inventoryMode: offers.inventoryMode, availableQuantity: offers.availableQuantity, reservedQuantity: offers.reservedQuantity })
    .from(offers)
    .where(and(eq(offers.sellerId, input.sellerId), eq(offers.marketId, input.market.id), eq(offers.status, "PUBLISHED")))
    .limit(12);
  if (!rows.length) return { threshold: DEMAND_PRIVACY_THRESHOLD, items: [], reason: "NO_LISTINGS" };

  // The last thirty days: distinct daily viewers, orders placed, and sales both sides confirmed.
  const ids = rows.map((row) => row.id);
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [views, ordered, confirmed] = await Promise.all([
    listingViewCounts(ids, 30, now),
    db.select({ id: orderItems.offerId, n: count() }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orders.sellerId, input.sellerId), ne(orders.status, "CANCELLED"), gte(orders.createdAt, since), inArray(orderItems.offerId, ids))).groupBy(orderItems.offerId),
    db.select({ id: saleReports.listingId, n: count() }).from(saleReports)
      .where(and(eq(saleReports.sellerId, input.sellerId), eq(saleReports.buyerAnswer, "YES"), eq(saleReports.sellerAnswer, "YES"), gte(saleReports.createdAt, since), inArray(saleReports.listingId, ids))).groupBy(saleReports.listingId),
  ]);
  const sold = new Map<string, number>();
  for (const row of [...ordered, ...confirmed]) sold.set(row.id, (sold.get(row.id) ?? 0) + Number(row.n));

  const metrics: SellerListingMetrics[] = [];
  const waitingByListing = new Map<string, number | null>();
  for (const row of rows) {
    const data = (row.data ?? {}) as { title?: unknown; categoryId?: unknown };
    const waiting = await waitingBuyersForListing(row.id, input.sellerId, input.market, now).catch(() => ({ status: "NOT_ENOUGH_DATA" as const }));
    const count = waiting.status === "COUNT" ? waiting.buyers : null;
    waitingByListing.set(row.id, count);
    metrics.push({
      listingId: row.id,
      title: typeof data.title === "string" ? data.title.slice(0, 120) : "إعلان",
      category: typeof data.categoryId === "string" ? data.categoryId : "UNKNOWN",
      stockQuantity: row.inventoryMode === "UNLIMITED" ? 1 : Math.max((row.availableQuantity ?? 0) - row.reservedQuantity, 0),
      unitPriceMinor: row.unitPriceMinor ?? 0,
      recentViews: views.get(row.id) ?? 0,
      recentOrders: sold.get(row.id) ?? 0,
      matchedDemandCount: count ?? 0,
    });
  }

  const mandate = SellerMarketingMandateSchema.parse({
    mandateId: `go-sell-${input.sellerId.slice(0, 24)}`,
    sellerId: input.sellerId,
    marketId: (input.market as { countryCode?: string }).countryCode ?? "JO",
    currencyCode: input.market.currencyCode,
    allowedListingIds: metrics.slice(0, 50).map((item) => item.listingId),
    allowedPlacements: ["DEMAND_MATCH", "SPONSORED_SEARCH", "FEATURED_LISTING"],
    maxBudgetMinor: 1000,
    durationDays: 7,
    requireConfirmationForNewSpend: true,
  });

  // Only what the promotion rule accepts now is suggested; null when promotions are off here.
  const promotable = await promotableListings(input.sellerId, input.market).then((items) => new Set(items.map((item) => item.id)), () => null);
  const scored = scoreGoSellOpportunities(promotable ? metrics.filter((item) => promotable.has(item.listingId)) : metrics, mandate).slice(0, 3);
  return {
    threshold: DEMAND_PRIVACY_THRESHOLD,
    items: scored.map((item) => ({ ...item, waitingBuyers: waitingByListing.get(item.listingId) ?? null })),
    reason: scored.length ? null : "NO_DEMAND_COHORT",
  };
}

/** The prompt the seller reads: the engine's own reason and the market's own prices, never a promised sale. */
export function goSellPrompt(plan: GoSellPlan, prices: readonly { days: number; label: string }[] = []): string {
  if (plan.reason === "NO_LISTINGS")
    return "لا توجد لديك إعلانات منشورة في هذا السوق. انشر منتجك أولًا ثم أساعدك في الوصول إلى من يبحث عنه.";
  if (!plan.items.length)
    return `لا توجد بيانات اهتمام كافية الآن: لا أعرض أرقامًا تحت ${plan.threshold} مهتمًا، حماية لخصوصية المشترين. لم يتغير أي شيء ولم يُحجز أي مبلغ.`;
  return [
    "هذه أفضل فرص البيع من بيانات إعلاناتك (أرقام مجمّعة، بلا كشف هويات):",
    ...plan.items.map((item, index) => `${index + 1}. «${item.title}» — ${item.rationaleAr}${item.aggregatedDemandBadge ? ` ${item.aggregatedDemandBadge}.` : ""}`),
    "",
    `خدمة «جاسم روح بيع لي» تطابق منتجك مع هذه الفرص${prices.length ? `: ${prices.map((row) => `${row.days} ${row.days > 10 ? "يومًا" : "أيام"} ${row.label}`).join("، ")}` : ""}. لا أضمن مبيعات، والدفع يبقى في مسار الحملة المعتاد.`,
  ].join("\n");
}
