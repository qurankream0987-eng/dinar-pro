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
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, marketAudit, markets, promotionProducts, users } from "@workspace/db";
import { canConfigurePromotionCatalog } from "../promotion-policy";
import { sandboxPaymentsEnabled } from "../sandbox-payments";
import { formatMoneyLabel } from "./bird-fx";
import { APPROVED_AD_CELLS, type AdCatalogCell } from "./catalog-cells.ts";

export { APPROVED_AD_CELLS, APPROVED_CPC_CELL_COUNT, APPROVED_FIXED_CELL_COUNT, validateApprovedCells } from "./catalog-cells.ts";
export type { AdCatalogCell } from "./catalog-cells.ts";

/** The JOD amounts, kept under the old name for the callers that already read it. */
export const APPROVED_AD_CELLS_JOD = APPROVED_AD_CELLS;

function valuesFor(cell: AdCatalogCell, marketId: string, currencyCode: string, scale: number, idPrefix = "dev") {
  const base = {
    id: `${idPrefix}-${cell.key}-${marketId}`,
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

/** A row with the cell's terms, whatever its price, enabled state or id: an operator's row counts. */
async function existingRowFor(tx: any, marketId: string, cell: AdCatalogCell) {
  const [existing] = await tx
    .select({ id: promotionProducts.id })
    .from(promotionProducts)
    .where(
      and(
        eq(promotionProducts.marketId, marketId),
        eq(promotionProducts.placement, cell.placement),
        eq(promotionProducts.productType, cell.productType),
        cell.kind === "FIXED"
          ? and(eq(promotionProducts.durationDays, cell.days as number), eq(promotionProducts.pricingUnit, "PERIOD"))!
          : eq(promotionProducts.chargingMode, "PREPAID_BUDGET"),
      ),
    )
    .limit(1);
  return existing as { id: string } | undefined;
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
    const existing = await existingRowFor(db, market.id, cell);
    if (existing) {
      skipped += 1;
      continue;
    }
    await db.insert(promotionProducts).values(valuesFor(cell, market.id, market.currencyCode, scale));
    inserted += 1;
  }
  return { market: market.id, currency: market.currencyCode, inserted, skipped, cells: APPROVED_AD_CELLS.length };
}

export type ApprovedCatalogSyncItem = {
  key: string;
  productId: string;
  name: string;
  placement: string;
  kind: "FIXED" | "CPC";
  days: number | null;
  priceLabel: string;
  /** CPC cells are written disabled: pay-per-click is deferred (owner decision 2026-12-22). */
  enabled: boolean;
};

/**
 * PR-A2: the approved prices into a real (production-like) source market, as an admin command.
 *
 *   - Preview first: `apply: false` lists what would be added and writes nothing.
 *   - Insert-only: a cell whose terms already have a row (an operator's row, an edited price, a
 *     disabled row) is left exactly as it is. Nothing is updated or deleted.
 *   - The actor must be an active ADMIN; with NODE_ENV=production it also needs
 *     DINAR_APPROVED_CATALOG_SYNC=confirm.
 *   - One transaction with the market row locked, and one market_audit entry for what was added.
 *   - The cells are JOD: only a JOD market takes them. Other markets get converted prices through
 *     the existing JOD sync (`syncJodPromotionCatalog`), which this command does not replace.
 *   - Pay-per-click is deferred (owner decision 2026-12-22): CPC cells are written disabled, so the
 *     price is recorded but not sold until that step.
 */
export async function syncApprovedAdCatalog(
  input: { marketCode?: string; apply: boolean; actorId: string },
  env: NodeJS.ProcessEnv = process.env,
) {
  const fail = (message: string, code: string) => Object.assign(new Error(message), { code });
  if (env.NODE_ENV === "production" && env.DINAR_APPROVED_CATALOG_SYNC !== "confirm")
    throw fail("set DINAR_APPROVED_CATALOG_SYNC=confirm to run the approved catalog sync in production", "CONFIRM_REQUIRED");
  const problems = (await import("./catalog-cells.ts")).validateApprovedCells();
  if (problems.length) throw fail(`the approved ad catalog is inconsistent: ${problems.join("; ")}`, "CATALOG_INCONSISTENT");
  const marketCode = input.marketCode ?? "JO";
  const run = async (tx: any) => {
    const [actor] = await tx.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, input.actorId)).limit(1);
    if (!actor || actor.status !== "ACTIVE" || !canConfigurePromotionCatalog(actor.role))
      throw fail("the actor must be an active admin account", "ADMIN_REQUIRED");
    let query = tx.select().from(markets).where(eq(markets.countryCode, marketCode));
    if (input.apply) query = query.for("update");
    const [market] = await query;
    if (!market) throw fail(`market ${marketCode} not found`, "MARKET_NOT_FOUND");
    if (market.currencyCode !== "JOD")
      throw fail(`market ${marketCode} is ${market.currencyCode}; the approved prices are JOD, use the JOD sync for converted prices`, "NOT_JOD");
    const scale = 10 ** market.minorUnitScale;
    const items: ApprovedCatalogSyncItem[] = [];
    let present = 0;
    for (const cell of APPROVED_AD_CELLS) {
      if (await existingRowFor(tx, market.id, cell)) {
        present += 1;
        continue;
      }
      const values = { ...valuesFor(cell, market.id, market.currencyCode, scale, "approved"), enabled: cell.kind === "FIXED", createdBy: actor.id, updatedBy: actor.id };
      items.push({ key: cell.key, productId: values.id, name: cell.name, placement: cell.placement, kind: cell.kind, days: cell.days, priceLabel: formatMoneyLabel(values.priceMinor, market.currencyCode), enabled: values.enabled });
      if (input.apply) await tx.insert(promotionProducts).values(values);
    }
    if (input.apply && items.length)
      await tx.insert(marketAudit).values({
        id: randomUUID(),
        marketId: market.id,
        actorId: actor.id,
        action: "COMMERCIAL_PRODUCTS_APPROVED_SYNC",
        data: { cells: APPROVED_AD_CELLS.length, added: items.map(({ key, productId, priceLabel, enabled }) => ({ key, productId, priceLabel, enabled })) },
      });
    return { marketId: market.id, currencyCode: market.currencyCode, applied: input.apply && items.length > 0, cells: APPROVED_AD_CELLS.length, present, toAdd: items.length, items };
  };
  return input.apply ? db.transaction(run) : run(db);
}

/**
 * Acceptance only (lib/sandbox-payments.ts): the approved prices a JOD market lacks, so ad campaigns can
 * be tried with Whop's Sandbox. Insert-only like the admin command, whose row ids it shares; there is no
 * acting admin, so the start log records it instead of market_audit. Pay-per-click stays disabled.
 */
export async function ensureSandboxAdPrices(marketId: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!sandboxPaymentsEnabled(env)) return 0;
  return db.transaction(async (tx) => {
    const [market] = await tx.select().from(markets).where(eq(markets.id, marketId)).for("update");
    if (!market || market.currencyCode !== "JOD") return 0;
    let added = 0;
    for (const cell of APPROVED_AD_CELLS) {
      if (await existingRowFor(tx, market.id, cell)) continue;
      await tx.insert(promotionProducts).values({ ...valuesFor(cell, market.id, market.currencyCode, 10 ** market.minorUnitScale, "approved"), enabled: cell.kind === "FIXED" });
      added += 1;
    }
    return added;
  });
}
