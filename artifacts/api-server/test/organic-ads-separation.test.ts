/**
 * P2 — organic results are independent of paid placement (owner rule, 2026-12-12).
 * Real PostgreSQL over the deterministic search fixture (search-fixture.ts: three serving campaigns,
 * one early and one late in organic order).
 *
 *  OA-01 The organic list is identical with and without ads, for the same query and data.
 *  OA-02 No organic listing disappears or moves because a listing is paid; the organic page keeps
 *        its length and order, and its rows carry no paid label.
 *  OA-03 A changed budget / priority weight never changes the organic order.
 *  OA-04 A changed campaign status (paused, cancelled) never changes the organic order.
 *  OA-05 A user-chosen sort is respected and carries no ad unit.
 *  OA-06 Ads form a separate, labelled unit after the organic page, capped, without duplicates and
 *        without anything the organic page already shows.
 *  OA-07 With no serving ads (promotions off) search works and shows no ad unit.
 *  OA-08 Ads never enter organic recommendations; a restored stored result keeps its shown order.
 *  OA-09 A conversation page is one stored result set (≤ 24 ids): with a full organic page the ad
 *        unit still shows, the organic part keeps its order and ends earlier; wider pages are uncapped.
 */
import "./local-object-storage";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, listingPromotions, offers, pool } from "@workspace/db";
import { marketFor } from "../src/lib/markets";
import { composeSearchPage, CONVERSATION_PAGE, searchMarketplaceListings, searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { recommendListings } from "../src/lib/recommendations";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
await seedSearchFixture();
const market = await marketFor({ actor: { activeMarketId: "JO" } });

// The organic order is newest first: EARLY is met early in the scan, LATE only after the first page.
const EARLY = idOf("هاتف مستعمل رقم 29");
const LATE = idOf("جوال آيفون 13 مستعمل");
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
const QUERIES = [
  { search: "هاتف", conversational: true },
  { search: "مستعمل" },
  { search: "" },
  { categoryId: "electronics" },
  { search: "سماعة" },
] as const;

async function organicOnly(options: Record<string, unknown>) {
  return ids(await searchMarketplaceListings(market, { ...options, sponsoredPlacement: false }));
}

test("OA-01 the organic list is identical with and without ads", async () => {
  for (const options of QUERIES) {
    for (const limit of [3, 8, 24, 200]) {
      const split = await searchMarketplaceListingsSplit(market, { ...options, limit });
      assert.deepEqual(ids(split.organic), await organicOnly({ ...options, limit }), JSON.stringify({ options, limit }));
    }
  }
});

test("OA-02 a paid listing neither moves nor removes an organic listing", async () => {
  for (const options of QUERIES) {
    for (const limit of [3, 8, 24]) {
      const page = await searchMarketplaceListings(market, { ...options, limit });
      const organic = await organicOnly({ ...options, limit });
      const organicPart = page.filter((row) => !row.isSponsored);
      const adCount = page.length - organicPart.length;
      assert.deepEqual(ids(page.slice(0, organicPart.length)), ids(organicPart), "organic rows come first; ads only trail");
      assert.deepEqual(ids(organicPart), organic.slice(0, organicPart.length), "the organic rows keep the organic order, nothing skipped");
      // A full conversation page (24, one stored result set) ends the organic part earlier to fit its ad unit.
      const capped = "conversational" in options && limit === CONVERSATION_PAGE && organic.length + adCount > CONVERSATION_PAGE;
      assert.equal(organicPart.length, capped ? CONVERSATION_PAGE - adCount : organic.length, JSON.stringify({ options, limit }));
    }
  }
});

// A campaign's weight and budget are immutable contract snapshots (DB trigger, 0025), so a
// "changed budget/weight" is a new campaign with different terms, and budget use is spend growth.
const A55 = idOf("هاتف سامسونج جالكسي A55");
async function addBudgetCampaign(id: string, listingId: string, weight: number) {
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, listingId));
  await db.insert(listingPromotions).values({
    id, listingId, sellerId: offer!.sellerId, marketId: "JO", productId: "sf-product", productNameSnapshot: "SF fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 2_500, currencyCodeSnapshot: "JOD", placementSnapshot: "SEARCH_AND_CHAT",
    durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", priorityWeightSnapshot: weight,
    chargingModeSnapshot: "PREPAID_BUDGET", budgetMinor: 100_000, unitChargeMinorSnapshot: 50,
    startsAt: new Date(Date.now() - 86_400_000), expiresAt: new Date(Date.now() + 7 * 86_400_000),
  } as any);
}

test("OA-03 budget and priority weight never change the organic order", async () => {
  const options = { search: "هاتف", conversational: true, limit: 24 };
  const before = await searchMarketplaceListingsSplit(market, options);
  // A big new campaign (weight 10000, large prepaid budget) on a listing already in the organic page.
  await addBudgetCampaign("oa-promo-budget", A55, 10_000);
  const boosted = await searchMarketplaceListingsSplit(market, options);
  assert.deepEqual(ids(boosted.organic), ids(before.organic), "a high-weight, high-budget campaign moves nothing organic");
  assert.ok(ids(boosted.sponsored).includes(A55), "the new campaign does serve as an ad");
  // Spend most of the budget: still no organic change.
  await db.update(listingPromotions).set({ spentMinor: 99_000 }).where(eq(listingPromotions.id, "oa-promo-budget"));
  assert.deepEqual(ids((await searchMarketplaceListingsSplit(market, options)).organic), ids(before.organic), "budget spend");
  // Exhaust it: the ad stops serving, the organic order still does not move.
  await db.update(listingPromotions).set({ spentMinor: 100_000 }).where(eq(listingPromotions.id, "oa-promo-budget"));
  const exhausted = await searchMarketplaceListingsSplit(market, options);
  assert.deepEqual(ids(exhausted.organic), ids(before.organic), "budget exhausted");
  assert.ok(!ids(exhausted.sponsored).includes(A55), "an exhausted budget does not serve");
});

test("OA-04 a campaign's status never changes the organic order", async () => {
  const options = { search: "هاتف", conversational: true, limit: 5 };
  const serving = await searchMarketplaceListingsSplit(market, options);
  assert.ok(ids(serving.sponsored).includes(LATE), "the late listing's campaign serves");
  // Pause then resume (a live campaign may move between ACTIVE and PAUSED).
  await db.update(listingPromotions).set({ status: "PAUSED", pausedAt: new Date() }).where(eq(listingPromotions.id, "sf-promo-1"));
  const paused = await searchMarketplaceListingsSplit(market, options);
  assert.deepEqual(ids(paused.organic), ids(serving.organic), "PAUSED");
  assert.ok(!ids(paused.sponsored).includes(LATE), "a paused campaign does not serve");
  await db.update(listingPromotions).set({ status: "ACTIVE", pausedAt: null }).where(eq(listingPromotions.id, "sf-promo-1"));
  assert.deepEqual(ids((await searchMarketplaceListingsSplit(market, options)).organic), ids(serving.organic), "resumed");
  // Cancelled is terminal, so it is shown on a campaign of its own (the fixture's stay serving).
  await addBudgetCampaign("oa-promo-cancel", idOf("Samsung Galaxy S10 SM-G973"), 500);
  const withExtra = await searchMarketplaceListingsSplit(market, options);
  await db.update(listingPromotions).set({ status: "CANCELLED", endedAt: new Date() }).where(eq(listingPromotions.id, "oa-promo-cancel"));
  const cancelled = await searchMarketplaceListingsSplit(market, options);
  assert.deepEqual(ids(cancelled.organic), ids(withExtra.organic), "CANCELLED");
  assert.deepEqual(ids(cancelled.organic), ids(serving.organic), "CANCELLED vs original");
});

test("OA-05 a user-chosen sort is respected and has no ad unit", async () => {
  for (const sort of ["PRICE_ASC", "PRICE_DESC", "NEWEST"] as const) {
    const rows = await searchMarketplaceListings(market, { search: "هاتف", sort, limit: 24 });
    assert.ok(rows.every((row) => !row.isSponsored), sort);
    if (sort !== "NEWEST") {
      const prices = rows.map((row) => Number(row.unitPrice)).filter(Number.isFinite);
      assert.deepEqual(prices, [...prices].sort((a, b) => (sort === "PRICE_ASC" ? a - b : b - a)), sort);
    }
  }
});

test("OA-06 ads are a separate labelled unit after the organic page", async () => {
  const options = { search: "هاتف", conversational: true, limit: 5 };
  const split = await searchMarketplaceListingsSplit(market, options);
  const page = await searchMarketplaceListings(market, options);
  const organicIds = ids(split.organic);
  const adUnit = page.slice(organicIds.length);
  assert.ok(adUnit.length >= 1 && adUnit.length <= split.adSlots, "a capped ad unit is present");
  assert.ok(adUnit.every((row) => row.isSponsored && row.sponsoredCampaignId), "every ad is labelled with its campaign");
  assert.ok(adUnit.every((row) => !organicIds.includes(row.id)), "the ad unit never repeats what the organic page shows");
  assert.ok(ids(adUnit).includes(LATE), "a relevant paid listing outside the page is advertised");
  assert.equal(new Set(ids(page)).size, page.length, "no duplicate in one page");
  // Wide page: the early paid listing is already shown organically, unlabelled, at its own position.
  const wide = await searchMarketplaceListings(market, { ...options, limit: 200 });
  const early = wide.find((row) => row.id === EARLY);
  assert.ok(early && !early.isSponsored, "a paid listing the organic page already shows keeps its organic, unlabelled copy");
  // composeSearchPage alone: deterministic cap and dedup.
  const composed = composeSearchPage({ organic: split.organic.slice(0, 2), sponsored: split.sponsored, adSlots: 1 });
  assert.equal(composed.length, 3);
  assert.ok(composed[2]!.isSponsored);
});

test("OA-10 with no order chosen, both engines start with the newest listing", async () => {
  const engine = process.env.DINAR_SEARCH_ENGINE;
  try {
    for (const name of ["SQL", "LEGACY"]) {
      process.env.DINAR_SEARCH_ENGINE = name;
      const rows = await searchMarketplaceListings(market, { search: "هاتف", conversational: true, limit: 8, sponsoredPlacement: false });
      const times = rows.map((row) => new Date(row.createdAt).getTime());
      assert.ok(rows.length > 1);
      assert.deepEqual(times, [...times].sort((a, b) => b - a), name);
    }
  } finally {
    if (engine === undefined) delete process.env.DINAR_SEARCH_ENGINE; else process.env.DINAR_SEARCH_ENGINE = engine;
  }
});

test("OA-07 with no serving ads, search works and shows no ad unit", async () => {
  process.env.BDINAR_PROMOTIONS_ENABLED = "false";
  try {
    const split = await searchMarketplaceListingsSplit(market, { search: "هاتف", conversational: true, limit: 5 });
    assert.ok(split.organic.length > 0);
    assert.equal(split.sponsored.length, 0);
    const page = await searchMarketplaceListings(market, { search: "هاتف", conversational: true, limit: 5 });
    assert.deepEqual(ids(page), ids(split.organic));
  } finally {
    process.env.BDINAR_PROMOTIONS_ENABLED = "true";
  }
});

test("OA-08 ads never enter organic recommendations; stored results keep their order", async () => {
  const plain = await recommendListings(market, { categoryId: "electronics" });
  assert.ok(plain.listings.length > 0 && plain.listings.every((row) => !row.isSponsored), "without an anchor nothing paid is recommended");
  // With an anchor a paid slot may exist, but only after the organic page, never inside it.
  const anchored = await recommendListings(market, { anchorId: idOf("هاتف سامسونج جالكسي A55") });
  process.env.BDINAR_PROMOTIONS_ENABLED = "false";
  const organicOnlyRecs = await recommendListings(market, { anchorId: idOf("هاتف سامسونج جالكسي A55") });
  process.env.BDINAR_PROMOTIONS_ENABLED = "true";
  const organicPart = anchored.listings.filter((row) => !row.isSponsored);
  assert.deepEqual(ids(organicPart), ids(organicOnlyRecs.listings), "the organic recommendations are identical with and without ads");
  assert.deepEqual(ids(anchored.listings.slice(0, organicPart.length)), ids(organicPart), "paid recommendations come only after the organic page");
  assert.equal(new Set(ids(anchored.listings)).size, anchored.listings.length);
  // A stored result (organic then its ad unit) is restored exactly as it was shown.
  const shown = await searchMarketplaceListings(market, { search: "هاتف", conversational: true, limit: 5 });
  const restored = await searchMarketplaceListings(market, { search: "", allowedIds: ids(shown), sponsoredIds: ids(shown.filter((row) => row.isSponsored)), limit: 24 });
  assert.deepEqual(ids(restored), ids(shown));
  assert.deepEqual(restored.map((row) => Boolean(row.isSponsored)), shown.map((row) => Boolean(row.isSponsored)));
});

after(async () => {
  await pool.end();
});

test("OA-09 a full conversation page fits one stored result set and still shows its ad unit", async () => {
  const organic = ids(await searchMarketplaceListings(market, { search: "هاتف", conversational: true, limit: 200, sponsoredPlacement: false }));
  // Synthetic split: 30 organic rows and one ad outside them.
  const rows = organic.slice(0, 30).map((id) => ({ id }) as any);
  assert.ok(rows.length > CONVERSATION_PAGE, "the fixture has more than one page of phones");
  const ad = { ...rows.at(-1), isSponsored: true };
  const page = composeSearchPage({ organic: rows, sponsored: [ad], adSlots: 2 }, CONVERSATION_PAGE, CONVERSATION_PAGE);
  assert.equal(page.length, CONVERSATION_PAGE);
  assert.deepEqual(ids(page.slice(0, CONVERSATION_PAGE - 1)), ids(rows.slice(0, CONVERSATION_PAGE - 1)), "organic order kept");
  assert.equal(page.at(-1)!.id, ad.id, "the ad unit is last");
  // An ad already inside the shortened organic part is not repeated.
  const inside = { ...rows[3], isSponsored: true };
  const page2 = composeSearchPage({ organic: rows, sponsored: [inside], adSlots: 2 }, CONVERSATION_PAGE, CONVERSATION_PAGE);
  assert.deepEqual(ids(page2), ids(rows.slice(0, CONVERSATION_PAGE)), "nothing to advertise: the full organic page");
  // Uncapped (route search, wide pages): the organic page keeps its full length.
  const wide = composeSearchPage({ organic: rows, sponsored: [ad], adSlots: 2 }, 30);
  assert.equal(wide.filter((row) => !row.isSponsored).length, 30);
  // Through search: a wide conversational organic-only search is never truncated.
  assert.ok(organic.length > CONVERSATION_PAGE);
});
