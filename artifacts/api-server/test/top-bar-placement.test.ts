/**
 * P5 (Batch 1, 2026-12-12) — the TOP_BAR placement (0090) is served, so it is never sold without being
 * shown. No migration, no price change: the catalog and delivery rows already accept TOP_BAR.
 *
 *  TB-01 an eligible, paid, running TOP_BAR campaign is shown: one labelled card, through the route.
 *  TB-02 a paused or expired campaign is not shown; with nothing eligible the answer is empty (no filler,
 *        no empty slot) and says why.
 *  TB-03 no overlap: TOP_BAR shows only TOP_BAR campaigns (never a HERO/SIDEBAR/search one) and at most
 *        one card; HERO and SIDEBAR never show a TOP_BAR campaign.
 *  TB-04 every display placement that is sellable (approved catalog, conversation slot) is served.
 *  TB-05 a TOP_BAR campaign never changes the organic search order.
 *  TB-06 the route validates the slot; the viewer's own campaign is not shown to them.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, listingPromotions, offers, pool, promotionProducts } from "@workspace/db";
import app from "../src/app";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { DISPLAY_PLACEMENTS, displayPlacementCards } from "../src/lib/welcome-ads";
import { APPROVED_AD_CELLS_JOD } from "../src/lib/ads/approved-catalog";
import { SLOT_CATALOG_PLACEMENT } from "../src/lib/ads/conversational-campaign";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
await seedSearchFixture();
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});

const DAY = 86_400_000;
await db.insert(promotionProducts).values({
  id: "tb-product", marketId: "JO", categoryId: null, name: "TB fixture", priceMinor: 6_000, currencyCode: "JOD", durationDays: 7,
  placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"],
} as any);
async function topBarCampaign(id: string, listingId: string, window: { startsAt: Date; expiresAt: Date }, status = "ACTIVE") {
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, listingId));
  await db.insert(listingPromotions).values({
    id, listingId, sellerId: offer!.sellerId, marketId: "JO", productId: "tb-product", productNameSnapshot: "TB fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 6_000, currencyCodeSnapshot: "JOD", placementSnapshot: "TOP_BAR",
    durationDaysSnapshot: 7, status, paymentStatus: "SIMULATION_CAPTURED", ...window,
  } as any);
  return offer!.sellerId;
}
const running = () => ({ startsAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 6 * DAY) });
const A55 = idOf("هاتف سامسونج جالكسي A55");
const S10 = idOf("Samsung Galaxy S10 SM-G973");
const topBar = (options: Partial<Parameters<typeof displayPlacementCards>[0]> = {}) => displayPlacementCards({ placement: "TOP_BAR", market, ...options });

test("TB-02 with nothing eligible the top bar is empty, never a filler", async () => {
  const none = await topBar();
  assert.deepEqual(none.cards, []);
  assert.equal(none.reason, "NO_ELIGIBLE");
  // A paused campaign and an expired one are not shown.
  await topBarCampaign("tb-paused", S10, running(), "PAUSED");
  await topBarCampaign("tb-expired", idOf("جوال آيفون 13 مستعمل"), { startsAt: new Date(Date.now() - 9 * DAY), expiresAt: new Date(Date.now() - DAY) });
  assert.deepEqual((await topBar()).cards, [], "paused and expired campaigns never show");
});

let ownerOfTopBar = "";
test("TB-01 an eligible running TOP_BAR campaign is shown as one labelled card, through the route", async () => {
  ownerOfTopBar = await topBarCampaign("tb-live", A55, running());
  const result = await topBar();
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0]!.listingId, A55);
  assert.equal(result.cards[0]!.label, "إعلان ممول");
  // A signed-out visitor in the Jordan market (guest market cookie), as the web app sends it.
  const response = await fetch(`${base}/ads/placements?slot=TOP_BAR`, { headers: { cookie: "bdinar_guest_market=JO" } });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { cards: { listingId: string; label: string }[] };
  assert.deepEqual(body.cards.map((card) => card.listingId), [A55]);
});

test("TB-03 no overlap between placements; one card at most", async () => {
  // HERO/SIDEBAR never take a TOP_BAR campaign, and TOP_BAR never takes theirs or a search one.
  for (const placement of ["HERO", "SIDEBAR"] as const)
    assert.ok(!(await displayPlacementCards({ placement, market })).cards.some((card) => card.listingId === A55), placement);
  // The fixture's search campaigns (SEARCH_AND_CHAT) are serving, yet never reach the top bar.
  assert.deepEqual((await topBar()).cards.map((card) => card.listingId), [A55]);
  assert.deepEqual(DISPLAY_PLACEMENTS.TOP_BAR.sources, ["TOP_BAR"]);
  assert.equal(DISPLAY_PLACEMENTS.TOP_BAR.max, 1);
});

test("TB-04 every sellable display placement is served", async () => {
  const display = new Set(["HERO", "SIDEBAR", "TOP_BAR"]);
  for (const cell of APPROVED_AD_CELLS_JOD)
    if (display.has(cell.placement)) assert.ok(cell.placement in DISPLAY_PLACEMENTS, `${cell.placement} is sold and must be served`);
  for (const [slot, placement] of Object.entries(SLOT_CATALOG_PLACEMENT))
    if (placement && display.has(placement)) assert.ok(placement in DISPLAY_PLACEMENTS, `conversation slot ${slot} is served`);
});

test("TB-05 a TOP_BAR campaign never changes the organic search order", async () => {
  for (const options of [{ search: "هاتف", conversational: true }, { search: "سامسونج", conversational: true }, { categoryId: "electronics" }]) {
    const withAds = await searchMarketplaceListingsSplit(market, options);
    process.env.BDINAR_PROMOTIONS_ENABLED = "false";
    const without = await searchMarketplaceListingsSplit(market, options);
    process.env.BDINAR_PROMOTIONS_ENABLED = "true";
    assert.deepEqual(withAds.organic.map((row) => row.id), without.organic.map((row) => row.id), JSON.stringify(options));
    assert.ok(!withAds.sponsored.some((row) => row.sponsoredCampaignId === "tb-live"), "a top-bar campaign is not a search ad");
  }
});

test("TB-06 the route validates the slot; the advertiser does not see their own top-bar card", async () => {
  assert.equal((await fetch(`${base}/ads/placements?slot=BOTTOM`)).status, 400);
  assert.deepEqual((await topBar({ viewerId: ownerOfTopBar })).cards, []);
});
