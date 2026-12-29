/**
 * Acceptance only (lib/sandbox-payments.ts): the ad price table the owner approved on 2026-12-21 and 2026-12-26, written
 * into a JOD market so every row can be tried with Whop's Sandbox. Prices are the registered,
 * non-subscriber ones; Go and Pro pay 20% less (lib/premium-ads-gate.ts), except «روح بِع لي», which only
 * they can buy and whose price here is already theirs. Insert-only: a row an operator set is kept.
 *
 * Whop collects fixed-price listing ads only. The two bundles are paid from the commercial balance and
 * the per-click budget is deferred (2026-12-22), so those three are recorded disabled.
 */
import { and, eq, isNull, like, notLike } from "drizzle-orm";
import { db, markets, promotionProducts } from "@workspace/db";
import { categoryIsRestricted, listMarketplaceCategories } from "../marketplace-categories";
import { approvedPricesEnabled } from "../sandbox-payments";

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
  // Spots approved on 2026-12-26. HERO and SIDEBAR show a product or a store; the last two show a store.
  { key: "hero-3d", type: "HERO_BANNER", placement: "HERO", days: 3, jod: 5, name: "الواجهة الرئيسية — 3 أيام", subjectKinds: ["LISTING", "STORE"] },
  { key: "hero-7d", type: "HERO_BANNER", placement: "HERO", days: 7, jod: 10, name: "الواجهة الرئيسية — 7 أيام", subjectKinds: ["LISTING", "STORE"] },
  { key: "hero-14d", type: "HERO_BANNER", placement: "HERO", days: 14, jod: 18, name: "الواجهة الرئيسية — 14 يومًا", subjectKinds: ["LISTING", "STORE"] },
  { key: "sidebar-7d", type: "SIDEBAR_AD", placement: "SIDEBAR", days: 7, jod: 4, name: "الشريط الجانبي — 7 أيام", subjectKinds: ["LISTING", "STORE"] },
  { key: "sidebar-30d", type: "SIDEBAR_AD", placement: "SIDEBAR", days: 30, jod: 12, name: "الشريط الجانبي — 30 يومًا", subjectKinds: ["LISTING", "STORE"] },
  { key: "store-boost-7d", type: "STORE_BOOST", placement: "STORE_BOOST", days: 7, jod: 6, name: "تعزيز المتجر — 7 أيام", subjectKinds: ["STORE"] },
  { key: "store-boost-30d", type: "STORE_BOOST", placement: "STORE_BOOST", days: 30, jod: 20, name: "تعزيز المتجر — 30 يومًا", subjectKinds: ["STORE"] },
  { key: "featured-store-7d", type: "FEATURED_STORE", placement: "FEATURED_STORE", days: 7, jod: 10, name: "المتجر المميز — 7 أيام", subjectKinds: ["STORE"] },
  { key: "featured-store-30d", type: "FEATURED_STORE", placement: "FEATURED_STORE", days: 30, jod: 30, name: "المتجر المميز — 30 يومًا", subjectKinds: ["STORE"] },
  { key: "refresh-x5", type: "PROMOTION_BUNDLE", placement: "NONE", days: 30, jod: 2, name: "إعادة نشر — 5 مرات", enabled: false, bundleItems: [refreshUnits(5)] },
  { key: "bundle-5-10", type: "PROMOTION_BUNDLE", placement: "NONE", days: 30, jod: 15, name: "5 إعلانات مميزة و10 إعادة نشر", enabled: false, bundleItems: [{ productType: "FEATURED_LISTING", units: 5, durationDays: 7 }, refreshUnits(10)] },
  { key: "search-cpc", type: "SPONSORED_SEARCH", placement: "SPONSORED_SEARCH", days: 1, jod: 1, name: "بحث مموّل — لكل نقرة", enabled: false, chargingMode: "PREPAID_BUDGET", unitChargeMinor: 0.05 },
];

/**
 * A JOD price in another currency (owner, 2026-12-29: the Arab markets sell the same table converted
 * from the approved JOD prices). Rounded to a price a person reads easily: half a unit for two-decimal
 * currencies, a tenth for three-decimal ones, whole units for the rest and from 100 units up; never below that step.
 */
export function convertedAdPriceMinor(jod: number, perJod: number, minorUnitScale: number): number {
  const scale = 10 ** minorUnitScale;
  // A hundred units or more (pounds, Algerian dinars) reads best as a whole number.
  const step = jod * perJod >= 100 ? scale : minorUnitScale >= 3 ? scale / 10 : minorUnitScale === 2 ? scale / 2 : scale;
  return Math.max(step, Math.round((jod * perJod * scale) / step) * step);
}

/**
 * Adds what the market lacks and returns how many rows were added. VIP and refresh are sold per category (a schema rule).
 * A JOD market takes the table as it is; another market takes it converted with `perJod` (its currency per 1 JOD),
 * and gets nothing without a rate.
 */
export async function ensureSandboxAdPrices(marketId: string, env: NodeJS.ProcessEnv = process.env, perJod?: number): Promise<number> {
  // Acceptance's Sandbox, or a real deployment that opted in with DINAR_APPROVED_PRICES=true.
  if (!approvedPricesEnabled(env)) return 0;
  return db.transaction(async (tx) => {
    const [market] = await tx.select().from(markets).where(eq(markets.id, marketId)).for("update");
    if (!market) return 0;
    const isJod = market.currencyCode === "JOD";
    if (!isJod && !(perJod && perJod > 0)) return 0;
    const scale = 10 ** market.minorUnitScale;
    const priceOf = (jod: number) => (isJod ? Math.round(jod * scale) : convertedAdPriceMinor(jod, perJod!, market.minorUnitScale));
    const categories = (await listMarketplaceCategories(false, tx)).filter((row) => !categoryIsRestricted(market, row));
    let added = 0;
    // The rows this table itself wrote at the old half dinar follow the owner's new price; an operator's own row does not.
    if (isJod) await tx.update(promotionProducts).set({ priceMinor: scale, updatedAt: new Date() }).where(and(
      eq(promotionProducts.marketId, marketId), eq(promotionProducts.productType, "REFRESH_LISTING"), eq(promotionProducts.priceMinor, scale / 2),
      like(promotionProducts.id, "sandbox-ad-refresh-%"),
    ));
    for (const { key, type, placement, days, jod, unitChargeMinor, ...rest } of SANDBOX_AD_PRICES)
      for (const categoryId of placement === "VIP" || placement === "REFRESH" ? categories.map((row) => row.id) : [null]) {
        const id = `sandbox-ad-${key}-${marketId.toLowerCase()}${categoryId ? `-${categoryId}` : ""}`;
        const [sold] = type === "PROMOTION_BUNDLE" ? [] : await tx.select({ id: promotionProducts.id }).from(promotionProducts).where(and(
          eq(promotionProducts.marketId, marketId), eq(promotionProducts.productType, type), eq(promotionProducts.durationDays, days),
          // The demo market's own rows are never on sale (lib/demo-market.ts), so they do not count as a price.
          notLike(promotionProducts.id, "demo-ad-%"),
          categoryId ? eq(promotionProducts.categoryId, categoryId) : isNull(promotionProducts.categoryId),
        )).limit(1);
        if (sold) continue;
        const rows = await tx.insert(promotionProducts).values({
          ...rest, id, marketId, categoryId, productType: type, placement, durationDays: days, currencyCode: market.currencyCode,
          priceMinor: priceOf(jod), ...(unitChargeMinor ? { unitChargeMinor: Math.max(1, Math.round(unitChargeMinor * (isJod ? 1 : perJod!) * scale)) } : {}),
        }).onConflictDoNothing().returning({ id: promotionProducts.id });
        added += rows.length;
      }
    return added;
  });
}
