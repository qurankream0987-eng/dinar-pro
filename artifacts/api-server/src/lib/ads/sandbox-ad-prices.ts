/**
 * Acceptance only (lib/sandbox-payments.ts): the ad price table the owner approved on 2026-12-21, written
 * into a JOD market so every row can be tried with Whop's Sandbox. Prices are the registered,
 * non-subscriber ones; Go and Pro pay 20% less (lib/premium-ads-gate.ts), except «روح بِع لي», which only
 * they can buy and whose price here is already theirs. Insert-only: a row an operator set is kept.
 *
 * Whop collects fixed-price listing ads only. The two bundles are paid from the commercial balance and
 * the per-click budget is deferred (2026-12-22), so those three are recorded disabled.
 */
import { and, eq, isNull, like } from "drizzle-orm";
import { db, markets, promotionProducts } from "@workspace/db";
import { categoryIsRestricted, listMarketplaceCategories } from "../marketplace-categories";
import { sandboxPaymentsEnabled } from "../sandbox-payments";

type Row = { key: string; type: string; placement: string; days: number; jod: number; name: string } & Partial<typeof promotionProducts.$inferInsert>;
const refreshUnits = (units: number) => ({ productType: "REFRESH_LISTING", units, durationDays: 1 });

export const SANDBOX_AD_PRICES: readonly Row[] = [
  { key: "featured-3d", type: "FEATURED_LISTING", placement: "FEATURED", days: 3, jod: 1.5, name: "إعلان مميز — 3 أيام" },
  { key: "featured-7d", type: "FEATURED_LISTING", placement: "FEATURED", days: 7, jod: 3, name: "إعلان مميز — 7 أيام" },
  { key: "featured-30d", type: "FEATURED_LISTING", placement: "FEATURED", days: 30, jod: 9, name: "إعلان مميز — 30 يومًا" },
  { key: "vip-3d", type: "VIP_LISTING", placement: "VIP", days: 3, jod: 3, name: "VIP أول النتائج — 3 أيام" },
  { key: "vip-7d", type: "VIP_LISTING", placement: "VIP", days: 7, jod: 6, name: "VIP أول النتائج — 7 أيام" },
  // One dinar since 2026-12-26 (it was half, below the smallest amount the provider takes).
  // The table prices one refresh, not a duration: one day matches the policy's 24 hours between refreshes.
  { key: "refresh", type: "REFRESH_LISTING", placement: "REFRESH", days: 1, jod: 1, name: "إعادة نشر — مرة واحدة" },
  { key: "demand-7d", type: "DEMAND_CAPTURE", placement: "DEMAND", days: 7, jod: 4, name: "جاسم روح بِع لي — 7 أيام" },
  { key: "demand-30d", type: "DEMAND_CAPTURE", placement: "DEMAND", days: 30, jod: 12, name: "جاسم روح بِع لي — 30 يومًا" },
  { key: "refresh-x5", type: "PROMOTION_BUNDLE", placement: "NONE", days: 30, jod: 2, name: "إعادة نشر — 5 مرات", enabled: false, bundleItems: [refreshUnits(5)] },
  { key: "bundle-5-10", type: "PROMOTION_BUNDLE", placement: "NONE", days: 30, jod: 15, name: "5 إعلانات مميزة و10 إعادة نشر", enabled: false, bundleItems: [{ productType: "FEATURED_LISTING", units: 5, durationDays: 7 }, refreshUnits(10)] },
  { key: "search-cpc", type: "SPONSORED_SEARCH", placement: "SPONSORED_SEARCH", days: 1, jod: 1, name: "بحث مموّل — لكل نقرة", enabled: false, chargingMode: "PREPAID_BUDGET", unitChargeMinor: 0.05 },
];

/** Adds what the market lacks and returns how many rows were added. VIP and refresh are sold per category (a schema rule). */
export async function ensureSandboxAdPrices(marketId: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!sandboxPaymentsEnabled(env)) return 0;
  return db.transaction(async (tx) => {
    const [market] = await tx.select().from(markets).where(eq(markets.id, marketId)).for("update");
    if (!market || market.currencyCode !== "JOD") return 0;
    const scale = 10 ** market.minorUnitScale;
    const categories = (await listMarketplaceCategories(false, tx)).filter((row) => !categoryIsRestricted(market, row));
    let added = 0;
    // The rows this table itself wrote at the old half dinar follow the owner's new price; an operator's own row does not.
    await tx.update(promotionProducts).set({ priceMinor: scale, updatedAt: new Date() }).where(and(
      eq(promotionProducts.marketId, marketId), eq(promotionProducts.productType, "REFRESH_LISTING"), eq(promotionProducts.priceMinor, scale / 2),
      like(promotionProducts.id, "sandbox-ad-refresh-%"),
    ));
    for (const { key, type, placement, days, jod, unitChargeMinor, ...rest } of SANDBOX_AD_PRICES)
      for (const categoryId of placement === "VIP" || placement === "REFRESH" ? categories.map((row) => row.id) : [null]) {
        const id = `sandbox-ad-${key}-${marketId.toLowerCase()}${categoryId ? `-${categoryId}` : ""}`;
        const [sold] = type === "PROMOTION_BUNDLE" ? [] : await tx.select({ id: promotionProducts.id }).from(promotionProducts).where(and(
          eq(promotionProducts.marketId, marketId), eq(promotionProducts.productType, type), eq(promotionProducts.durationDays, days),
          categoryId ? eq(promotionProducts.categoryId, categoryId) : isNull(promotionProducts.categoryId),
        )).limit(1);
        if (sold) continue;
        const rows = await tx.insert(promotionProducts).values({
          ...rest, id, marketId, categoryId, productType: type, placement, durationDays: days, currencyCode: market.currencyCode,
          priceMinor: Math.round(jod * scale), ...(unitChargeMinor ? { unitChargeMinor: Math.round(unitChargeMinor * scale) } : {}),
        }).onConflictDoNothing().returning({ id: promotionProducts.id });
        added += rows.length;
      }
    return added;
  });
}
