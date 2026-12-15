/**
 * P0-A regression: the approved catalog seed and the database category-scope constraint agree.
 *
 * Real PostgreSQL, guarded disposable database. It proves that:
 *  - the seed inserts all 32 approved cells into a market whose currency is JOD;
 *  - the three market-wide placements (Sponsored Search, Contextual Sponsored Card, Go Sell) are
 *    stored with a NULL category, as the approved catalog defines them;
 *  - the constraint still refuses a category-scoped placement without a category (23514): the
 *    valid rule was widened for the approved cells, not removed;
 *  - a second run inserts nothing (the seed is idempotent) and production is refused.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, markets, pool, promotionProducts } from "@workspace/db";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
after(async () => {
  await pool.end();
});

const first = await seedApprovedAdCatalog({ marketCode: "JO" });
const [market] = await db.select().from(markets).where(eq(markets.countryCode, "JO"));
assert.ok(market, "the JO market exists");

test("CATS-01 the approved catalog seed writes all 32 cells and is idempotent", async () => {
  assert.equal(first.cells, 32);
  assert.equal(first.inserted + first.skipped, 32);
  const second = await seedApprovedAdCatalog({ marketCode: "JO" });
  assert.equal(second.inserted, 0, "a second run inserts nothing");
  assert.equal(second.skipped, 32);
});

test("CATS-02 Sponsored Search, the Contextual Card and Go Sell are market-wide rows", async () => {
  const rows = await db
    .select({
      placement: promotionProducts.placement,
      productType: promotionProducts.productType,
      categoryId: promotionProducts.categoryId,
      chargingMode: promotionProducts.chargingMode,
    })
    .from(promotionProducts)
    .where(
      and(
        eq(promotionProducts.marketId, market!.id),
        isNull(promotionProducts.categoryId),
        inArray(promotionProducts.placement, ["DEMAND", "SPONSORED_SEARCH", "SPONSORED_RECOMMENDATION"]),
      ),
    );
  assert.equal(rows.filter((row) => row.placement === "DEMAND").length, 4);
  assert.equal(rows.filter((row) => row.placement === "SPONSORED_SEARCH").length, 1);
  assert.equal(rows.filter((row) => row.placement === "SPONSORED_RECOMMENDATION").length, 1);
  for (const row of rows) assert.equal(row.categoryId, null);
  assert.equal(rows.find((row) => row.placement === "SPONSORED_SEARCH")?.chargingMode, "PREPAID_BUDGET");
  assert.equal(rows.find((row) => row.placement === "SPONSORED_RECOMMENDATION")?.chargingMode, "PREPAID_BUDGET");
  assert.ok(rows.filter((row) => row.placement === "DEMAND").every((row) => row.productType === "DEMAND_CAPTURE"));
});

test("CATS-03 a category-scoped placement without a category is still refused (23514)", async () => {
  let code: string | undefined;
  try {
    await db.insert(promotionProducts).values({
      id: `cats-scoped-${Date.now()}`,
      marketId: market!.id,
      categoryId: null,
      name: "CATS scoped refusal",
      placement: "SEARCH_AND_CHAT",
      productType: "STANDARD_PROMOTION",
      priceMinor: 1_000,
      currencyCode: "JOD",
      durationDays: 7,
    });
  } catch (error) {
    code = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
  }
  assert.equal(code, "23514", "promotion_products_category_scope still requires a category for SEARCH_AND_CHAT");
});

test("CATS-04 the catalog seed refuses production", async () => {
  await assert.rejects(
    () => seedApprovedAdCatalog({ marketCode: "JO" }, { NODE_ENV: "production" } as NodeJS.ProcessEnv),
    /production/,
  );
});
