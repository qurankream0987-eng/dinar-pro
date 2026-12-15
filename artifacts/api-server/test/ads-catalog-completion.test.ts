/**
 * Jassim Ads — the approved catalog is complete and consistent (owner decision 2026-12-13).
 *
 * Pure and offline: it reads the reviewed cell list, not a database. It proves the amounts, the
 * durations, the per-click budgets and the serving gate. It does not prove that any market has
 * these rows: that is the seed's job, and the seed refuses production.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APPROVED_AD_CELLS,
  APPROVED_CPC_CELL_COUNT,
  APPROVED_FIXED_CELL_COUNT,
  SERVED_PLACEMENTS,
  UNSERVED_PLACEMENTS,
  placementIsServed,
  validateApprovedCells,
} from "../src/lib/ads/catalog-cells.ts";

const fixedFor = (placement: string) =>
  APPROVED_AD_CELLS.filter((cell) => cell.placement === placement && cell.kind === "FIXED").map((cell) => [cell.days, cell.jod]);

test("CAT-01: the approved list holds 32 cells: 30 fixed prices and 2 per-click prices", () => {
  assert.equal(APPROVED_AD_CELLS.length, 32);
  assert.equal(APPROVED_FIXED_CELL_COUNT, 30);
  assert.equal(APPROVED_CPC_CELL_COUNT, 2);
});

test("CAT-02: the list is internally consistent", () => {
  assert.deepEqual(validateApprovedCells(), []);
});

test("CAT-03: Hero, Sidebar and the Promoted Products Strip carry the approved amounts", () => {
  assert.deepEqual(fixedFor("HERO"), [[3, 8], [7, 15], [14, 27]]);
  assert.deepEqual(fixedFor("SIDEBAR"), [[7, 4], [14, 7], [30, 12]]);
  assert.deepEqual(fixedFor("TOP_BAR"), [[3, 3], [7, 6], [14, 10], [30, 18]]);
});

test("CAT-04: Product Boost, Store Boost and Featured Store carry the approved amounts", () => {
  // 2026-12-15: Product Boost has its own placement; nothing is priced on FEATURED any more.
  assert.deepEqual(fixedFor("PRODUCT_BOOST"), [[3, 2], [7, 4], [14, 7], [30, 12]]);
  assert.deepEqual(fixedFor("FEATURED"), []);
  assert.deepEqual(fixedFor("STORE_BOOST"), [[7, 8], [14, 14], [30, 25]]);
  assert.deepEqual(fixedFor("FEATURED_STORE"), [[7, 15], [14, 27], [30, 45]]);
});

test("CAT-05: Category Sponsorship, Seasonal and Go Sell carry the approved amounts", () => {
  assert.deepEqual(fixedFor("CATEGORY_SPONSORSHIP"), [[7, 20], [14, 35], [30, 60]]);
  assert.deepEqual(fixedFor("SEASONAL"), [[7, 50], [14, 100], [30, 180]]);
  assert.deepEqual(fixedFor("DEMAND"), [[7, 4], [10, 5], [20, 9], [30, 13]]);
});

test("CAT-06: the two per-click cells carry their price and their starting daily budget", () => {
  const search = APPROVED_AD_CELLS.find((cell) => cell.placement === "SPONSORED_SEARCH")!;
  const contextual = APPROVED_AD_CELLS.find((cell) => cell.placement === "SPONSORED_RECOMMENDATION")!;
  assert.equal(search.kind, "CPC");
  assert.equal(search.jod, 0.1);
  assert.equal(search.dailyBudgetJod, 1);
  assert.equal(contextual.kind, "CPC");
  assert.equal(contextual.jod, 0.12);
  assert.equal(contextual.dailyBudgetJod, 2);
});

test("CAT-07: no placement sells two fixed prices for the same duration", () => {
  const seen = new Set<string>();
  for (const cell of APPROVED_AD_CELLS.filter((item) => item.kind === "FIXED")) {
    const key = `${cell.placement}|${cell.days}`;
    assert.equal(seen.has(key), false, `duplicate cell ${key}`);
    seen.add(key);
  }
});

test("CAT-08: the promoted products strip sells listings only", () => {
  for (const cell of APPROVED_AD_CELLS.filter((item) => item.placement === "TOP_BAR"))
    assert.deepEqual([...cell.subjectKinds], ["LISTING"]);
});

test("CAT-09: a placement without a serving surface is priced but not sold", () => {
  // Owner decision 2026-12-13: the four store and campaign types now have the shared shelf, so the
  // only placement still priced without a surface is PRODUCT_BOOST (a product type, not a surface).
  // 2026-12-15: Product Boost now has its own placement and serving path, so nothing priced is unserved.
  assert.deepEqual([...UNSERVED_PLACEMENTS], []);
  for (const placement of SERVED_PLACEMENTS) assert.equal(placementIsServed(placement), true);
  for (const placement of UNSERVED_PLACEMENTS) assert.equal(placementIsServed(placement), false);
});

test("CAT-10: every fixed cell is sold for a whole number of days the catalog can price", () => {
  for (const cell of APPROVED_AD_CELLS.filter((item) => item.kind === "FIXED")) {
    assert.ok(Number.isInteger(cell.days) && (cell.days as number) >= 1, cell.key);
    assert.ok(cell.jod > 0, cell.key);
  }
});
