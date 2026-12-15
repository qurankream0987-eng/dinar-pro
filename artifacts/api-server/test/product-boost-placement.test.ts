/**
 * Jassim Ads (2026-12-15) — Product Boost is its own type and delivery path.
 *
 * Before: the four Product Boost cells were stored on the FEATURED placement, so a Product Boost
 * campaign was served wherever FEATURED is, including the desktop sidebar card. Migration 0101 lets
 * PRODUCT_BOOST be its own placement; this suite proves the path end to end on a disposable DB.
 *
 *  PB-01 the approved cells and the seeded catalog rows put Product Boost on PRODUCT_BOOST, never on
 *        FEATURED, at the approved prices (2/3d, 4/7d, 7/14d, 12/30d).
 *  PB-02 a legacy row (PRODUCT_BOOST stored on FEATURED) still loads (additive migration) but is not
 *        sold by the conversational catalog.
 *  PB-03 a running Product Boost campaign is served in the labelled sponsored unit of search, and
 *        the organic order is exactly the same with or without it.
 *  PB-04 it never reaches the sidebar, hero or top bar, and neither does a legacy FEATURED one.
 *  PB-05 in the conversation, «بوست»/«boost»/«رفع الظهور» pick the Product Boost slot, which is
 *        priced from the PRODUCT_BOOST rows; «أريد ترويج منتجي» alone does not pick it.
 *  PB-06 a store may not buy Product Boost.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { and, eq, ne } from "drizzle-orm";
import { db, listingPromotions, offers, pool, promotionProducts } from "@workspace/db";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { displayPlacementCards } from "../src/lib/welcome-ads";
import { APPROVED_AD_CELLS, seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { adsCatalogRows } from "../src/ai/task-session/ads-campaign-service";
import { adsSlotIn } from "../src/ai/task-session/ads-conversation-intent";
import { emptyCampaignDraft, quoteCampaignDraft, SLOT_CATALOG_PLACEMENT, type CampaignDraft } from "../src/lib/ads/conversational-campaign";
import { subjectMayUsePlacement } from "../src/lib/ads/placement-policy";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
await seedSearchFixture();
await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  await pool.end();
});

const DAY = 86_400_000;
const running = () => ({ startsAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 6 * DAY) });
const A55 = idOf("هاتف سامسونج جالكسي A55");
const S10 = idOf("Samsung Galaxy S10 SM-G973");

async function campaign(id: string, listingId: string, productId: string, placement: string) {
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, listingId));
  await db.insert(listingPromotions).values({
    id, listingId, sellerId: offer!.sellerId, marketId: "JO", productId, productNameSnapshot: "ترويج منتج — 7 أيام",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 4_000, currencyCodeSnapshot: "JOD", placementSnapshot: placement,
    productTypeSnapshot: "PRODUCT_BOOST", durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", ...running(),
  } as any);
}

test("PB-01 Product Boost is stored on its own placement at the approved prices", async () => {
  const cells = APPROVED_AD_CELLS.filter((cell) => cell.productType === "PRODUCT_BOOST");
  assert.deepEqual(cells.map((cell) => [cell.placement, cell.days, cell.jod]), [
    ["PRODUCT_BOOST", 3, 2], ["PRODUCT_BOOST", 7, 4], ["PRODUCT_BOOST", 14, 7], ["PRODUCT_BOOST", 30, 12],
  ]);
  assert.ok(!APPROVED_AD_CELLS.some((cell) => cell.productType === "PRODUCT_BOOST" && cell.placement === "FEATURED"));
  const rows = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "PRODUCT_BOOST")));
  assert.deepEqual(rows.map((row) => [row.placement, row.durationDays, row.priceMinor]).sort((a, b) => Number(a[1]) - Number(b[1])), [
    ["PRODUCT_BOOST", 3, 2_000], ["PRODUCT_BOOST", 7, 4_000], ["PRODUCT_BOOST", 14, 7_000], ["PRODUCT_BOOST", 30, 12_000],
  ]);
});

test("PB-02 a legacy Product Boost row on FEATURED still loads but is not sold", async () => {
  await db.insert(promotionProducts).values({
    id: "pb-legacy-featured", marketId: "JO", categoryId: null, name: "legacy", priceMinor: 4_000, currencyCode: "JOD", durationDays: 7,
    placement: "FEATURED", productType: "PRODUCT_BOOST", subjectKinds: ["LISTING"],
  } as any);
  const catalog = await adsCatalogRows("JO");
  assert.ok(!catalog.some((row) => row.productId === "pb-legacy-featured"), "the legacy row is not sold");
  assert.equal(catalog.filter((row) => row.placement === "PRODUCT_BOOST").length, 4);
  // The database refuses a pair the check does not list: Product Boost is not a sidebar product.
  await assert.rejects(
    db.insert(promotionProducts).values({
      id: "pb-sidebar", marketId: "JO", categoryId: null, name: "x", priceMinor: 1, currencyCode: "JOD", durationDays: 7,
      placement: "SIDEBAR", productType: "PRODUCT_BOOST", subjectKinds: ["LISTING"],
    } as any),
  );
});

test("PB-03 a running Product Boost campaign is a labelled search ad; the organic order is unchanged", async () => {
  // Only this campaign serves, so the ad unit can be read without the fixture's own campaigns.
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(ne(listingPromotions.status, "PAUSED"));
  await campaign("pb-live", A55, "dev-product_boost-7d-JO", "PRODUCT_BOOST");
  const options = { search: "سامسونج", conversational: true };
  const withAds = await searchMarketplaceListingsSplit(market, options);
  const sponsored = withAds.sponsored.find((row) => row.id === A55);
  assert.ok(sponsored, "the boosted listing is in the sponsored unit");
  assert.equal(sponsored!.sponsoredCampaignId, "pb-live");
  assert.equal(sponsored!.sponsoredPlacement, "PRODUCT_BOOST");
  process.env.BDINAR_PROMOTIONS_ENABLED = "false";
  const without = await searchMarketplaceListingsSplit(market, options);
  process.env.BDINAR_PROMOTIONS_ENABLED = "true";
  assert.deepEqual(withAds.organic.map((row) => row.id), without.organic.map((row) => row.id));
  assert.ok(!withAds.organic.some((row) => (row as { sponsoredCampaignId?: string }).sponsoredCampaignId), "organic rows carry no paid label");
});

test("PB-04 Product Boost never reaches the sidebar, hero or top bar (new or legacy row)", async () => {
  await campaign("pb-legacy-live", S10, "pb-legacy-featured", "FEATURED");
  for (const placement of ["SIDEBAR", "HERO", "TOP_BAR"] as const) {
    const cards = (await displayPlacementCards({ placement, market })).cards;
    assert.ok(!cards.some((card) => card.promotionId === "pb-live" || card.promotionId === "pb-legacy-live"), placement);
  }
});

test("PB-05 the conversation names Product Boost in the seller's words and prices it from its own rows", async () => {
  for (const message of ["أريد بوست لمنتجي", "boost my phone", "رفع الظهور لهذا المنتج", "تعزيز الظهور اسبوع"]) assert.equal(adsSlotIn(message), "BOOST", message);
  for (const message of ["أريد ترويج منتجي", "روّج المنتج الأخير", "في الشريط الجانبي"]) assert.notEqual(adsSlotIn(message), "BOOST", message);
  assert.equal(SLOT_CATALOG_PLACEMENT.BOOST, "PRODUCT_BOOST");
  const draft: CampaignDraft = { ...emptyCampaignDraft("pb-draft"), campaignType: "PRODUCT", subjectId: A55, subjectTitle: "A55", slot: "BOOST", days: 7 };
  const quote = quoteCampaignDraft({ draft, catalog: await adsCatalogRows("JO"), wallet: { status: "UNAVAILABLE", reason: "WALLET_UNAVAILABLE" } as any });
  assert.equal(quote.status, "QUOTED", JSON.stringify(quote));
  const lines = (quote as { lines: { productId: string; placement: string }[]; totalMinor: number }).lines;
  assert.deepEqual(lines.map((line) => [line.productId, line.placement]), [["dev-product_boost-7d-JO", "PRODUCT_BOOST"]]);
  assert.equal((quote as { totalMinor: number }).totalMinor, 4_000);
});

test("PB-06 a store may not buy Product Boost", () => {
  assert.equal(subjectMayUsePlacement("PRODUCT_BOOST", "LISTING"), true);
  assert.equal(subjectMayUsePlacement("PRODUCT_BOOST", "STORE"), false);
});

test("PB-07 the paid campaign catalog offers Product Boost on its own placement, never the legacy row", async () => {
  const { placementCatalog } = await import("../src/lib/promotion-campaigns");
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, S10));
  const catalog = await placementCatalog(offer!.sellerId, market as any, { kind: "LISTING", listingId: S10 });
  const boost = catalog.options.filter((option) => option.productId.includes("product_boost") || option.productId === "pb-legacy-featured");
  assert.ok(boost.length >= 1, "Product Boost is offered");
  assert.ok(boost.every((option) => option.placement === "PRODUCT_BOOST"), JSON.stringify(boost.map((o) => [o.productId, o.placement])));
  assert.ok(!catalog.options.some((option) => option.productId === "pb-legacy-featured"));
  assert.match(boost[0]!.where, /للبحث والاقتراحات/);
});
