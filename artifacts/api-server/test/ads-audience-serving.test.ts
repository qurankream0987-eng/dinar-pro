/**
 * Jassim Ads (2026-12-16 completion) — who is shown an ad, on every serving path.
 * Disposable local PostgreSQL only.
 *
 *  AU-01 a paid subscription in the market (active, or cancelled at period end, period not over)
 *        is an ad-free plan; an ended period, another market or no account is not.
 *  AU-02 display placements (top bar here) show the campaign to a free viewer and, by default, to a
 *        subscriber; a subscriber who turned every ad off sees none, with the reason SUBSCRIBER.
 *        From there on, «subscriber» in this suite is one who turned ads off.
 *  AU-03 search: the labelled sponsored unit is shown to a free viewer and never to a subscriber;
 *        the organic page is exactly the same for both.
 *  AU-04 recommendations: a subscriber gets no sponsored suggestion; the organic suggestions are
 *        the same as a free viewer's.
 *  AU-05 the welcome cards are never chosen for a subscriber.
 *  AU-06 the viewer's own switch for Sponsored Search hides the paid search unit and leaves the
 *        top bar as it was.
 *  AU-07 frequency cap: a campaign shown to a viewer the capped number of times in the last 24
 *        hours is not served to that viewer again (display and search); older impressions and other
 *        viewers are unaffected.
 *  AU-08 the frequency cap is applied in the campaign query: when the 50 newest campaigns are all
 *        capped for a viewer, an older uncapped one is still served (welcome cards and top bar).
 *  AU-09 a stored result reopened later never shows its saved ad to a viewer who has since become
 *        a subscriber or turned that kind of ad off; a free viewer still sees it labelled.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { users } from "@workspace/db";
import { adInterestSignals, adPersonalizationSettings, aiResultSets, businessSubscriptions, conversations, db, listingPromotions, offers, pool, promotionAttributions, promotionProducts } from "@workspace/db";
import { account, request, run, server } from "./ads-harness";
import { idOf, SELLERS, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { marketFor } from "../src/lib/markets";
import { hasPaidPlan } from "../src/lib/business";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { recommendListings } from "../src/lib/recommendations";
import { displayPlacementCards, welcomeSponsoredCards } from "../src/lib/welcome-ads";
import { preferenceCardFor, setAdPreferenceFor, setAllAdsFor } from "../src/lib/ad-preferences-store";
import { frequencyCapFromEnv, frequencyCappedPromotions } from "../src/lib/ads/ad-audience";
import { executeAdsAssistantTurn } from "../src/ai/ads-assistant-turn";
import { parseAllAdsCommand } from "../src/lib/ads/ad-preferences";
import { executeRegisteredTool } from "../src/ai/tool-registry";
import { actorKey } from "../src/lib/commercial-policy";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
// One shared database may already hold the search fixture (organic-ads-separation seeds the same
// fixed ids when the suites run as one chain). Seed it only once; the rows are identical.
const [seeded] = await db.select({ id: users.id }).from(users).where(eq(users.id, SELLERS.a));
if (!seeded) await seedSearchFixture();
await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  delete process.env.ADS_FREQUENCY_CAP;
  server.close();
  await pool.end();
});

const DAY = 86_400_000;
const running = () => ({ startsAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 6 * DAY) });
const A55 = idOf("هاتف سامسونج جالكسي A55");

// Only this suite's campaigns serve.
// Only ACTIVE rows serve. Rows other suites left in a shared database (terminal, or awaiting a
// provider payment) cannot be paused by rule and never serve, so they are left as they are.
await db.update(listingPromotions).set({ status: "PAUSED" }).where(eq(listingPromotions.status, "ACTIVE"));
await db.insert(promotionProducts).values([
  { id: `au-tb-${run}`, marketId: "JO", categoryId: null, name: "AU top bar", priceMinor: 6_000, currencyCode: "JOD", durationDays: 7, placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"] },
  { id: `au-pro-${run}`, marketId: "JO", name: `AU Pro ${run}`, placement: "NONE", productType: "DINAR_BUSINESS", planCode: "DINAR_PRO", priceMinor: 9_000, currencyCode: "JOD", durationDays: 30, chargingMode: "SUBSCRIPTION", businessEntitlements: ["AI_USAGE_BUSINESS_PRO"], enabled: false },
] as any);
async function campaign(id: string, listingId: string, productId: string, placement: string, productType: string, sold: { priorityWeightSnapshot?: number; createdAt?: Date } = {}) {
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, listingId));
  await db.insert(listingPromotions).values({
    id, listingId, sellerId: offer!.sellerId, marketId: "JO", productId, productNameSnapshot: "AU fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 4_000, currencyCodeSnapshot: "JOD", placementSnapshot: placement,
    productTypeSnapshot: productType, durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", ...running(), ...sold,
  } as any);
}
const topBarId = `au-topbar-${run}`;
const boostId = `au-boost-${run}`;
await campaign(topBarId, A55, `au-tb-${run}`, "TOP_BAR", "TOP_BAR_AD");
await campaign(boostId, A55, "dev-product_boost-7d-JO", "PRODUCT_BOOST", "PRODUCT_BOOST");

async function subscribe(userId: string, status: string, periodEnd: Date, marketId = "JO") {
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId, marketId, planId: `au-pro-${run}`, planNameSnapshot: "Pro", priceMinorSnapshot: 9_000, currencyCodeSnapshot: "JOD",
    periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_PRO"], planCodeSnapshot: "DINAR_PRO",
    status, idempotencyKey: `au-${randomUUID()}`, currentPeriodStart: new Date(Date.now() - DAY), currentPeriodEnd: periodEnd,
  } as any);
}

const free = await account("au-free");
const subscriber = await account("au-sub");
const cancelling = await account("au-cancel");
const ended = await account("au-ended");
await subscribe(subscriber.id, "ACTIVE", new Date(Date.now() + 20 * DAY));
await subscribe(cancelling.id, "CANCEL_AT_PERIOD_END", new Date(Date.now() + 3 * DAY));
await subscribe(ended.id, "ACTIVE", new Date(Date.now() - 1000));

const searchOptions = { search: "سامسونج", conversational: true };

test("AU-01 a live paid subscription in the market is an ad-free plan; nothing else is", async () => {
  assert.equal(await hasPaidPlan(subscriber.id, "JO"), true);
  assert.equal(await hasPaidPlan(cancelling.id, "JO"), true, "paid until the period ends");
  assert.equal(await hasPaidPlan(ended.id, "JO"), false, "an ended period grants nothing");
  assert.equal(await hasPaidPlan(free.id, "JO"), false);
  assert.equal(await hasPaidPlan(subscriber.id, "KW"), false, "a plan is per market");
  assert.equal(await hasPaidPlan(undefined, "JO"), false);
});

test("AU-02 display placements: a free viewer sees the ad, a subscriber sees none", async () => {
  const shown = await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: free.id });
  assert.deepEqual(shown.cards.map((card) => card.promotionId), [topBarId]);
  for (const viewer of [subscriber, cancelling, ended]) {
    assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id })).cards.length, 1, "ads are on by default");
    await setAllAdsFor(viewer.id, false);
  }
  for (const viewer of [subscriber, cancelling]) {
    const hidden = await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id });
    assert.deepEqual(hidden.cards, []);
    assert.equal(hidden.reason, "SUBSCRIBER");
  }
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: ended.id })).cards.length, 1, "an ended plan sees ads again");
});

test("AU-03 search: the sponsored unit is never shown to a subscriber; organic results are identical", async () => {
  const forFree = await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: free.id });
  const forSubscriber = await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: subscriber.id });
  assert.ok(forFree.sponsored.some((row) => row.sponsoredCampaignId === boostId), "a free viewer sees the labelled ad");
  assert.deepEqual(forSubscriber.sponsored, []);
  assert.equal(forSubscriber.adSlots, 0);
  assert.deepEqual(forSubscriber.organic.map((row) => row.id), forFree.organic.map((row) => row.id), "payment and plan never change the organic page");
});

test("AU-04 recommendations: no sponsored suggestion for a subscriber, same organic suggestions", async () => {
  const anchorId = A55; // «هاتف …» shares a title word with the near-duplicate phones
  // Boost every near-duplicate phone, so some boosted listing is similar but not already on the organic page.
  for (let n = 1; n <= 30; n++) await campaign(`au-rec-${run}-${n}`, idOf(`هاتف مستعمل رقم ${n}`), "dev-product_boost-7d-JO", "PRODUCT_BOOST", "PRODUCT_BOOST");
  const forFree = await recommendListings(market, { anchorId, viewerId: free.id });
  const forSubscriber = await recommendListings(market, { anchorId, viewerId: subscriber.id });
  assert.ok(forFree.sponsoredIds.length >= 1, `a free viewer gets the paid suggestion: ${JSON.stringify(forFree.sponsoredIds)}`);
  assert.deepEqual(forSubscriber.sponsoredIds, []);
  assert.ok(!forSubscriber.listings.some((listing) => (listing as { isSponsored?: boolean }).isSponsored));
  const organic = (result: typeof forFree) => result.listings.filter((listing) => !result.sponsoredIds.includes(listing.id)).map((listing) => listing.id);
  assert.deepEqual(organic(forSubscriber), organic(forFree));
});

test("AU-05 welcome cards are never chosen for a subscriber", async () => {
  const welcome = await welcomeSponsoredCards({ actorId: subscriber.id, welcomeKey: `au-welcome-${run}`, market });
  assert.deepEqual(welcome.cards, []);
  assert.equal(welcome.reason, "SUBSCRIBER");
});

test("AU-06 the viewer's switch for Sponsored Search hides the paid search unit only", async () => {
  const viewer = await account("au-pref");
  await setAdPreferenceFor(viewer.id, "SPONSORED_SEARCH", false);
  const result = await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: viewer.id });
  assert.deepEqual(result.sponsored, []);
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id })).cards.length, 1, "other placements are untouched");
  await setAdPreferenceFor(viewer.id, "SPONSORED_SEARCH", true);
  assert.ok((await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: viewer.id })).sponsored.length >= 1);
});

test("AU-07 frequency cap: a campaign seen enough times today is not served to that viewer again", async () => {
  process.env.ADS_FREQUENCY_CAP = "2";
  assert.equal(frequencyCapFromEnv(), 2);
  assert.equal(frequencyCapFromEnv({ ADS_FREQUENCY_CAP: "0" } as NodeJS.ProcessEnv), 6, "an invalid value falls back to the default");
  const viewer = await account("au-cap");
  const other = await account("au-other");
  const [listing] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, A55));
  const impression = (promotionId: string, placement: string, at: Date) => ({
    id: randomUUID(), promotionId, listingId: A55, sellerId: listing!.sellerId, marketId: "JO", placement, viewerKey: actorKey(viewer.id),
    eventType: "IMPRESSION", chargeMinor: 0, chargeStatus: "NOT_BILLABLE", dedupKey: `au-imp:${randomUUID()}`, createdAt: at,
  });
  // One old impression (outside 24 hours) and one recent one: below the cap of 2.
  await db.insert(promotionAttributions).values([impression(topBarId, "TOP_BAR", new Date(Date.now() - 2 * DAY)), impression(topBarId, "TOP_BAR", new Date())] as any);
  assert.equal((await frequencyCappedPromotions(viewer.id, [topBarId])).size, 0, "an impression older than a day does not count");
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id })).cards.length, 1);
  await db.insert(promotionAttributions).values([impression(topBarId, "TOP_BAR", new Date()), impression(boostId, "PRODUCT_BOOST", new Date()), impression(boostId, "PRODUCT_BOOST", new Date())] as any);
  assert.deepEqual([...(await frequencyCappedPromotions(viewer.id, [topBarId, boostId]))].sort(), [boostId, topBarId].sort());
  assert.deepEqual((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id })).cards, [], "capped on display");
  assert.ok(!(await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: viewer.id })).sponsored.some((row) => row.sponsoredCampaignId === boostId), "capped in search");
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: other.id })).cards.length, 1, "another viewer is not capped");
  assert.ok((await searchMarketplaceListingsSplit(market, { ...searchOptions, viewerId: other.id })).sponsored.some((row) => row.sponsoredCampaignId === boostId));
});

test("AU-08 the cap is applied in the campaign query: an older uncapped campaign still serves behind 50 capped ones", async () => {
  process.env.ADS_FREQUENCY_CAP = "2";
  const viewer = await account("au-cap50");
  const [listing] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, A55));
  // Only this test's campaigns serve on the two placements read here (finished rows other suites
  // left cannot be paused by rule, and never serve).
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(and(eq(listingPromotions.status, "ACTIVE"), inArray(listingPromotions.placementSnapshot, ["TOP_BAR", "SPONSORED_RECOMMENDATION"])));
  // One live campaign per listing and placement, so each campaign gets its own copy of the A55 listing.
  const [source] = await db.select().from(offers).where(eq(offers.id, A55));
  const copies: string[] = [];
  const copy = async () => {
    const id = `au-cap-${run}-${copies.length}`;
    await db.insert(offers).values({ ...source!, id } as any);
    copies.push(id);
    return id;
  };
  const olderTop = `au-old-top-${run}`;
  const olderWelcome = `au-old-wel-${run}`;
  const olderListing = await copy();
  await campaign(olderTop, olderListing, `au-tb-${run}`, "TOP_BAR", "TOP_BAR_AD");
  await campaign(olderWelcome, olderListing, `au-tb-${run}`, "SPONSORED_RECOMMENDATION", "TOP_BAR_AD");
  const older = new Date(Date.now() - 60 * 60_000);
  await db.update(listingPromotions).set({ createdAt: older }).where(inArray(listingPromotions.id, [olderTop, olderWelcome]));
  const newer: string[] = [];
  for (let n = 0; n < 50; n++) {
    newer.push(`au-n-top-${run}-${n}`, `au-n-wel-${run}-${n}`);
    const listingId = await copy();
    await campaign(`au-n-top-${run}-${n}`, listingId, `au-tb-${run}`, "TOP_BAR", "TOP_BAR_AD");
    await campaign(`au-n-wel-${run}-${n}`, listingId, `au-tb-${run}`, "SPONSORED_RECOMMENDATION", "TOP_BAR_AD");
  }
  const impression = (promotionId: string, placement: string) => ({
    id: randomUUID(), promotionId, listingId: copies[Math.floor(newer.indexOf(promotionId) / 2) + 1], sellerId: listing!.sellerId, marketId: "JO", placement, viewerKey: actorKey(viewer.id),
    eventType: "IMPRESSION", chargeMinor: 0, chargeStatus: "NOT_BILLABLE", dedupKey: `au-imp:${randomUUID()}`, createdAt: new Date(),
  });
  await db.insert(promotionAttributions).values(newer.flatMap((id) => { const placement = id.includes("-top-") ? "TOP_BAR" : "SPONSORED_RECOMMENDATION"; return [impression(id, placement), impression(id, placement)]; }) as any);
  assert.equal((await frequencyCappedPromotions(viewer.id, newer)).size, 100, "all 100 newer campaigns are capped for this viewer");
  const top = await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id });
  assert.deepEqual(top.cards.map((card) => card.promotionId), [olderTop], JSON.stringify(top));
  const welcome = await welcomeSponsoredCards({ actorId: viewer.id, welcomeKey: randomUUID(), market });
  assert.deepEqual(welcome.cards.map((card) => card.promotionId), [olderWelcome], JSON.stringify(welcome));
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(inArray(listingPromotions.id, [...newer, olderTop, olderWelcome]));
  await db.update(offers).set({ status: "ARCHIVED" } as any).where(inArray(offers.id, copies));
  await db.update(listingPromotions).set({ status: "ACTIVE" }).where(eq(listingPromotions.id, topBarId));
});

test("AU-09 a reopened result never shows its saved ad to a viewer who may no longer see ads", async () => {
  delete process.env.ADS_FREQUENCY_CAP;
  const organicId = idOf("هاتف مستعمل رقم 1");
  const stored = { allowedIds: [organicId, A55], sponsoredIds: [A55] };
  // The library: the stored ad is left out (not shown unlabelled) for a subscriber and for a viewer
  // who turned sponsored search off; a free viewer still gets it, labelled.
  const freeResult = await searchMarketplaceListingsSplit(market, { search: "", ...stored, viewerId: free.id });
  assert.deepEqual(freeResult.sponsored.map((row) => row.id), [A55]);
  assert.ok(freeResult.sponsored[0]!.isSponsored);
  const subResult = await searchMarketplaceListingsSplit(market, { search: "", ...stored, viewerId: subscriber.id });
  assert.deepEqual(subResult.sponsored, []);
  assert.ok(!subResult.organic.some((row) => row.id === A55), "the saved ad is not slipped into the organic list");
  assert.deepEqual(subResult.organic.map((row) => row.id), [organicId], "the organic part is restored as it was");
  const optedOut = await account("au-restore-pref");
  await setAdPreferenceFor(optedOut.id, "SPONSORED_SEARCH", false);
  assert.deepEqual((await searchMarketplaceListingsSplit(market, { search: "", ...stored, viewerId: optedOut.id })).sponsored, []);

  // The reopening path itself: «افتح الثاني» from a saved result, as the conversation reads it.
  const conversationId = randomUUID();
  await db.insert(conversations).values({ id: conversationId, ownerUserId: subscriber.id, marketId: "JO", kind: "AI", title: "au restore" } as any);
  const resultSetId = randomUUID();
  await db.insert(aiResultSets).values({ id: resultSetId, conversationId, marketId: "JO", query: { sponsoredIds: [A55] }, resourceIds: [organicId, A55], expiresAt: new Date(Date.now() + DAY) } as any);
  const read = async (actorId: string) =>
    executeRegisteredTool("getResource", JSON.stringify({ resultSetId, resourceId: A55 }), { conversationId, market, actorId }).then((turn) => turn.result.listings ?? []);
  const forSubscriber = await read(subscriber.id);
  assert.ok(!forSubscriber.some((row: any) => row.isSponsored), JSON.stringify(forSubscriber));
  await db.update(conversations).set({ ownerUserId: free.id }).where(eq(conversations.id, conversationId));
  const forFree = await read(free.id);
  assert.ok(forFree.some((row: any) => row.id === A55 && row.isSponsored), JSON.stringify(forFree));
});

test("AU-10 «أوقف كل الإعلانات»: one switch for a subscriber, refused to others; «إعلاناتي» stays the seller's own ads", async () => {
  const say = async (actorId: string, message: string) => (await executeAdsAssistantTurn({ conversationId: randomUUID(), message, market, actorId }))!.result as any;
  const on = await say(subscriber.id, "شغّل الإعلانات");
  assert.equal(on.query.card.allAds.visible, true);
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: subscriber.id })).cards.length, 1);
  const off = await say(subscriber.id, "أوقف كل الإعلانات");
  assert.match(off.prompt, /أوقفت كل الإعلانات/u);
  assert.deepEqual((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: subscriber.id })).cards, []);
  const refused = await say(free.id, "أوقف كل الإعلانات");
  assert.match(refused.prompt, /Go وPro/u);
  assert.equal(refused.query.card.allAds, undefined);
  assert.equal((await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: free.id })).cards.length, 1);
  const put = (cookie: string) => request("/account/ad-preferences", "PUT", { placement: "ALL", visible: true }, cookie);
  assert.equal((await put(free.cookie)).status, 403);
  assert.equal((await put(subscriber.cookie)).data.card.allAds.visible, true);
  assert.equal((await preferenceCardFor(ended.id, "JO")).allAds, undefined, "the switch leaves with the plan");
  for (const own of ["أوقف إعلاناتي", "إعلاناتي", "احذف إعلاني", "أوقف الإعلان"]) assert.equal(parseAllAdsCommand(own), null, own);
});

/** A copy of the fixture phone with its own words and city, and a campaign on the top bar. */
async function rival(id: string, data: Record<string, unknown>, sold: Parameters<typeof campaign>[5] = {}) {
  const [phone] = await db.select().from(offers).where(eq(offers.id, A55));
  await db.insert(offers).values({ ...phone!, id, data: { ...(phone!.data as object), id, ...data } } as any);
  await campaign(`c-${id}`, id, `au-tb-${run}`, "TOP_BAR", "TOP_BAR_AD", sold);
}
const first = async (options: Partial<Parameters<typeof displayPlacementCards>[0]>) => (await displayPlacementCards({ placement: "TOP_BAR", market, ...options })).cards[0];

test("AU-TIE equal ads: the brand searched, the city named, then interests of who turned them on; what was sold stays first", async () => {
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(eq(listingPromotions.placementSnapshot, "TOP_BAR"));
  const [amman, irbid] = [`tie-a-${run}`, `tie-b-${run}`];
  await rival(amman, { title: "هاتف هواوي نظيف", description: "هاتف للبيع بحالة ممتازة", city: "عمان" });
  await rival(irbid, { title: "هاتف شاومي نظيف", description: "هاتف للبيع بحالة ممتازة", city: "إربد" });
  // Each of the two wins when asked for, so neither result is an accident of the ids.
  assert.equal((await first({ search: "هاتف هواوي" }))?.listingId, amman);
  assert.equal((await first({ search: "هاتف شاومي" }))?.listingId, irbid);
  assert.equal((await first({ search: "هاتف في عمان" }))?.listingId, amman);
  assert.equal((await first({ search: "هاتف في اربد" }))?.listingId, irbid);

  const viewer = await account("au-tie");
  const usual = (await first({ viewerId: viewer.id }))!.listingId;
  const other = usual === amman ? irbid : amman;
  await db.insert(adInterestSignals).values({ userId: viewer.id, kind: "TERM", key: other === amman ? "هواوي" : "شاومي", score: 3, lastSeenAt: new Date() } as any);
  assert.equal((await first({ viewerId: viewer.id }))?.listingId, usual, "interests are never used while the viewer's switch is off");
  await db.insert(adPersonalizationSettings).values({ userId: viewer.id, status: "ON" } as any);
  const personal = await first({ viewerId: viewer.id });
  assert.equal(personal?.listingId, other);
  assert.match(personal!.whyShown, /هواوي|شاومي/u, "the reason is told");
  assert.equal((await first({}))?.listingId, usual, "a visitor's order is not personal");

  // Sold with more priority: ahead of a better match.
  const stronger = `tie-c-${run}`;
  await rival(stronger, { title: "هاتف نوكيا", description: "هاتف", city: "الزرقاء" }, { priorityWeightSnapshot: 200 });
  assert.equal((await first({ viewerId: viewer.id }))?.listingId, stronger);
  assert.equal((await first({ search: "هاتف هواوي في عمان" }))?.listingId, stronger);
});

test("AU-50 an older campaign still competes when more than fifty newer ones run", async () => {
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(eq(listingPromotions.placementSnapshot, "TOP_BAR"));
  const old = `old-${run}`;
  await rival(old, { title: "كاميرا كانون قديمة" }, { priorityWeightSnapshot: 200, createdAt: new Date(Date.now() - 30 * DAY) });
  await Promise.all(Array.from({ length: 55 }, (_, index) => rival(`new-${index}-${run}`, { title: `هاتف جديد ${index}` })));
  assert.equal((await first({ search: "كاميرا كانون" }))?.listingId, old, "found among them");
  assert.equal((await first({}))?.listingId, old, "sold with more priority, so first");
});
