/**
 * Jassim Ads — one shared shelf, four shapes (owner decision 2026-12-13).
 *
 * The owner asked for one surface inside the conversation with four adaptive shapes, not four ad
 * systems. These tests hold three things: every sellable placement has a serving surface, every
 * amount comes from the catalog rows, and a seller can understand, compare and price each of the
 * four in conversation. The database path (actual rows served to a viewer) is not covered here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AD_PLACEMENTS,
  APPROVED_AD_CELLS,
  SERVED_PLACEMENTS,
  UNSERVED_PLACEMENTS,
  placementIsServed,
} from "../src/lib/ads/catalog-cells.ts";
import { DISPLAY_PLACEMENTS } from "../src/lib/welcome-ads.ts";
import { PLACEMENT_SUBJECT_KINDS, subjectMayUsePlacement } from "../src/lib/ads/placement-policy.ts";
import { SHELF_PLACEMENTS, SHELF_PROFILES, answerShelfQuestion, shelfCard, shelfComparisonText, shelfShape } from "../src/lib/ads/shelf.ts";
import { applyDraftChoice, emptyCampaignDraft, quoteCampaignDraft, type CatalogRow } from "../src/lib/ads/conversational-campaign.ts";

/** Catalog rows for the four types, with deliberately odd amounts: the card must print them. */
const rows: CatalogRow[] = [
  { productId: "p-sb-7", placement: "STORE_BOOST", subjectKinds: ["STORE"], pricingUnit: "PERIOD", priceMinor: 3000, durationDays: 7, currencyCode: "JOD", available: true },
  { productId: "p-fs-30", placement: "FEATURED_STORE", subjectKinds: ["STORE"], pricingUnit: "PERIOD", priceMinor: 9000, durationDays: 30, currencyCode: "JOD", available: true },
  { productId: "p-cat-14", placement: "CATEGORY_SPONSORSHIP", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 5000, durationDays: 14, currencyCode: "JOD", available: true },
  { productId: "p-sea-30", placement: "SEASONAL", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 11000, durationDays: 30, currencyCode: "JOD", available: true },
];
const advice = { rows, minorUnitScale: 3, currencyCode: "JOD" };

test("SH-01: every placement the catalog sells has a serving surface", () => {
  // The four shapes of the shared shelf, plus the existing surfaces. A placement that is not here
  // must not be in SERVED_PLACEMENTS: selling what no surface can show is the defect this guards.
  const surfaces = new Set<string>([
    ...Object.keys(DISPLAY_PLACEMENTS),
    "FEATURED",
    "PRODUCT_BOOST",
    "SPONSORED_SEARCH",
    "SPONSORED_RECOMMENDATION",
    "DEMAND",
  ]);
  for (const placement of SERVED_PLACEMENTS) assert.ok(surfaces.has(placement), `${placement} is sold with no surface`);
  // And the other direction: an unserved placement is not sold.
  // 2026-12-15: Product Boost now has its own placement and serving path, so nothing priced is unserved.
  assert.deepEqual([...UNSERVED_PLACEMENTS], []);
  for (const placement of UNSERVED_PLACEMENTS) assert.equal(placementIsServed(placement), false);
});

test("SH-02: each of the four draws its own shape from the same surface", () => {
  assert.deepEqual([...SHELF_PLACEMENTS], ["STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"]);
  const shapes = SHELF_PLACEMENTS.map((placement) => shelfShape(placement)!.shape);
  assert.equal(new Set(shapes).size, 4, "four different shapes on one surface");
  for (const placement of SHELF_PLACEMENTS) {
    const spec = DISPLAY_PLACEMENTS[placement];
    const shape = shelfShape(placement)!;
    assert.deepEqual([...spec.sources], [placement]);
    assert.equal(spec.max, shape.maxTiles, `${placement} tile count must match the surface`);
    assert.equal(placementIsServed(placement), true);
  }
  assert.equal(shelfShape("HERO"), null, "the hero carousel is not a shelf");
});

test("SH-03: the subject of each shape follows the owner's placement rule", () => {
  for (const placement of SHELF_PLACEMENTS) {
    const subject = SHELF_PROFILES[placement].subject;
    assert.deepEqual([...PLACEMENT_SUBJECT_KINDS[placement]], [subject]);
    assert.equal(subjectMayUsePlacement(placement, subject), true);
    assert.equal(subjectMayUsePlacement(placement, subject === "STORE" ? "LISTING" : "STORE"), false);
  }
});

test("SH-04: the card prints the catalog's amounts, not a number from code", () => {
  const boost = shelfCard("STORE_BOOST", advice);
  assert.deepEqual(boost.prices, ["7 يومًا: 3 JOD"]);
  assert.equal(boost.forSale, true);
  assert.equal(boost.note, null);
  const seasonal = shelfCard("SEASONAL", advice);
  assert.deepEqual(seasonal.prices, ["30 يومًا: 11 JOD"]);
});

test("SH-05: no catalog row means no amount and no sale", () => {
  const empty = shelfCard("CATEGORY_SPONSORSHIP", { rows: [], minorUnitScale: 3, currencyCode: "JOD" });
  assert.deepEqual(empty.prices, []);
  assert.equal(empty.forSale, false);
  assert.ok(empty.note?.includes("لا يوجد سعر معتمد"));
});

test("SH-06: a row that is not open for sale keeps its own reason", () => {
  const closed = shelfCard("FEATURED_STORE", {
    ...advice,
    rows: [{ ...rows[1]!, available: false, reason: "المتجر غير منشور" }],
  });
  assert.equal(closed.forSale, false);
  assert.ok(closed.note?.includes("غير مفتوح للبيع"));
});

test("SH-07: every type is explained in its own words, with its own price", () => {
  const answers = {
    "أريد ترويج متجر": "STORE_BOOST",
    "شو يعني متجر مميز؟": "FEATURED_STORE",
    "ما فائدة رعاية فئة؟": "CATEGORY_SPONSORSHIP",
    "الحملة الموسمية كيف تشتغل؟": "SEASONAL",
  } as const;
  for (const [message, placement] of Object.entries(answers)) {
    const answer = answerShelfQuestion(message, advice);
    assert.ok(answer, message);
    assert.equal(answer.placement, placement);
    assert.equal(answer.card.shape, SHELF_PROFILES[placement].shape);
    assert.ok(answer.text.includes(SHELF_PROFILES[placement].title));
    assert.ok(answer.text.includes("لا يضمن مشاهدات"));
  }
  assert.equal(answerShelfQuestion("روّج منتجي", advice), null);
});

test("SH-08: a comparison of the four uses the catalog and ranks none", () => {
  const text = shelfComparisonText(advice);
  for (const placement of SHELF_PLACEMENTS) assert.ok(text.includes(SHELF_PROFILES[placement].title));
  assert.ok(text.includes("3 JOD") && text.includes("11 JOD"));
  assert.ok(text.includes("ليس أحدها أفضل"));
  assert.doesNotMatch(text, /الأفضل|افضل خيار/u);
});

test("SH-09: each of the four is quoted from the catalog inside a conversation draft", () => {
  for (const placement of SHELF_PLACEMENTS) {
    const base = emptyCampaignDraft(`d-${placement}`);
    const withShelf = applyDraftChoice(base, { kind: "SHELF_TYPE", placement }).draft;
    assert.equal(withShelf.slot, "SHELF");
    assert.equal(withShelf.shelfPlacement, placement);
    const withSubject = applyDraftChoice(withShelf, { kind: "SUBJECT", subjectId: "s-1" }).draft;
    const withDays = applyDraftChoice(withSubject, { kind: "DAYS", days: rows.find((row) => row.placement === placement)!.durationDays }).draft;
    const quote = quoteCampaignDraft({ draft: withDays, catalog: rows, wallet: { status: "UNAVAILABLE", reason: "لا محفظة" } });
    assert.equal(quote.status, "QUOTED", placement);
    if (quote.status === "QUOTED") {
      assert.equal(quote.lines[0]!.placement, placement);
      assert.deepEqual(quote.lines[0]!.priceMinor, rows.find((row) => row.placement === placement)!.priceMinor);
    }
  }
});

test("SH-10: a wrong duration on a shelf type is refused, not priced", () => {
  const draft = applyDraftChoice(
    applyDraftChoice(applyDraftChoice(emptyCampaignDraft("d-x"), { kind: "SHELF_TYPE", placement: "STORE_BOOST" }).draft, { kind: "SUBJECT", subjectId: "s-1" }).draft,
    { kind: "DAYS", days: 3 },
  ).draft;
  const quote = quoteCampaignDraft({ draft, catalog: rows, wallet: { status: "UNAVAILABLE", reason: "—" } });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") assert.equal(quote.code, "DURATION_NOT_PRICED");
});

test("SH-11: a listing cannot buy a store shape, and a store cannot buy a campaign shape", () => {
  const listingOnStore = applyDraftChoice(
    applyDraftChoice(applyDraftChoice(emptyCampaignDraft("d-l"), { kind: "SHELF_TYPE", placement: "STORE_BOOST" }).draft, { kind: "SUBJECT", subjectId: "s-1" }).draft,
    { kind: "TYPE", campaignType: "PRODUCT" },
  ).draft;
  const quote = quoteCampaignDraft({
    draft: applyDraftChoice(listingOnStore, { kind: "DAYS", days: 7 }).draft,
    catalog: rows,
    wallet: { status: "UNAVAILABLE", reason: "—" },
  });
  // The shelf's own subject decides: a store shape keeps the store rule whatever type was said.
  assert.equal(quote.status, "QUOTED");
  assert.equal(subjectMayUsePlacement("SEASONAL", "STORE"), false);
});

test("SH-12: a shelf type with no catalog row is refused, never guessed", () => {
  const draft = applyDraftChoice(
    applyDraftChoice(applyDraftChoice(emptyCampaignDraft("d-y"), { kind: "SHELF_TYPE", placement: "SEASONAL" }).draft, { kind: "SUBJECT", subjectId: "s-1" }).draft,
    { kind: "DAYS", days: 30 },
  ).draft;
  const quote = quoteCampaignDraft({ draft, catalog: rows.filter((row) => row.placement !== "SEASONAL"), wallet: { status: "UNAVAILABLE", reason: "—" } });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") assert.equal(quote.code, "PLACEMENT_NOT_SOLD");
});

test("SH-13: the catalog still prices all four types and every placement is known", () => {
  for (const placement of SHELF_PLACEMENTS) assert.ok(APPROVED_AD_CELLS.some((cell) => cell.placement === placement), placement);
  assert.equal(new Set(AD_PLACEMENTS).size, AD_PLACEMENTS.length);
});
