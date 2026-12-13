/**
 * Jassim Ads — writes the approved cells into `promotion_products` (development and test only).
 *
 * The amounts live in `catalog-cells.ts`, one reviewed list. This module only writes them:
 *   - it refuses when NODE_ENV is production,
 *   - it refuses unless DINAR_DEV_SEED=1 or the disposable test-database guard is set,
 *   - it refuses a market whose currency is not JOD (the cells are JOD),
 *   - it only inserts missing rows; it never updates or deletes a row.
 *
 * A cell whose placement has no serving surface is still written, with `enabled: true`, because the
 * price is approved data. It is not sold: `placementIsServed` refuses it in the quote and in the
 * campaign catalog, with a reason the seller can read.
 */
import { and, eq } from "drizzle-orm";
import { db, markets, promotionProducts } from "@workspace/db";
import { APPROVED_AD_CELLS, type AdCatalogCell } from "./catalog-cells.ts";

export { APPROVED_AD_CELLS, APPROVED_CPC_CELL_COUNT, APPROVED_FIXED_CELL_COUNT, validateApprovedCells } from "./catalog-cells.ts";
export type { AdCatalogCell } from "./catalog-cells.ts";

/** The JOD amounts, kept under the old name for the callers that already read it. */
export const APPROVED_AD_CELLS_JOD = APPROVED_AD_CELLS;

function valuesFor(cell: AdCatalogCell, marketId: string, currencyCode: string, scale: number) {
  const base = {
    id: `dev-${cell.key}-${marketId}`,
    marketId,
    categoryId: null,
    name: cell.name,
    placement: cell.placement,
    productType: cell.productType,
    pricingVersion: 1,
    currencyCode,
    subjectKinds: [...cell.subjectKinds],
    description: cell.description,
    enabled: true,
  };
  if (cell.kind === "CPC") {
    // A per-click cell is sold as one day of prepaid budget: the catalog's own PREPAID_BUDGET mode,
    // which the charging engine already understands. priceMinor is that day's budget, and
    // unitChargeMinor is the approved price of one qualified click.
    const dailyBudgetMinor = Math.round((cell.dailyBudgetJod ?? 0) * scale);
    return {
      ...base,
      chargingMode: "PREPAID_BUDGET",
      priceMinor: dailyBudgetMinor,
      unitChargeMinor: Math.round(cell.jod * scale),
      maxBudgetMinor: dailyBudgetMinor,
      dailyBudgetMinor,
      durationDays: 1,
      pricingUnit: "PERIOD",
    };
  }
  return {
    ...base,
    chargingMode: "FIXED",
    priceMinor: Math.round(cell.jod * scale),
    durationDays: cell.days as number,
    pricingUnit: "PERIOD",
  };
}

export async function seedApprovedAdCatalog(input: { marketCode: string }, env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV === "production") throw new Error("the approved ad catalog seed refuses to run with NODE_ENV=production");
  if (env.DINAR_DEV_SEED !== "1" && env.BDINAR_DISPOSABLE_TEST_DATABASE !== "1")
    throw new Error("set DINAR_DEV_SEED=1 to confirm this is a development or test database");
  const problems = (await import("./catalog-cells.ts")).validateApprovedCells();
  if (problems.length) throw new Error(`the approved ad catalog is inconsistent: ${problems.join("; ")}`);
  const [market] = await db.select().from(markets).where(eq(markets.countryCode, input.marketCode));
  if (!market) throw new Error(`market ${input.marketCode} not found`);
  if (market.currencyCode !== "JOD") throw new Error(`market ${input.marketCode} is ${market.currencyCode}; the approved prices are JOD only`);
  const scale = 10 ** market.minorUnitScale;
  let inserted = 0;
  let skipped = 0;
  for (const cell of APPROVED_AD_CELLS) {
    const [existing] = await db
      .select({ id: promotionProducts.id })
      .from(promotionProducts)
      .where(
        and(
          eq(promotionProducts.marketId, market.id),
          eq(promotionProducts.placement, cell.placement),
          eq(promotionProducts.productType, cell.productType),
          cell.kind === "FIXED"
            ? and(eq(promotionProducts.durationDays, cell.days as number), eq(promotionProducts.pricingUnit, "PERIOD"))!
            : eq(promotionProducts.chargingMode, "PREPAID_BUDGET"),
        ),
      );
    if (existing) {
      skipped += 1;
      continue;
    }
    await db.insert(promotionProducts).values(valuesFor(cell, market.id, market.currencyCode, scale));
    inserted += 1;
  }
  return { market: market.id, currency: market.currencyCode, inserted, skipped, cells: APPROVED_AD_CELLS.length };
}
