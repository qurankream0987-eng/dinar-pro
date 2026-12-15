/**
 * Jassim Ads — seasonal campaigns follow a configurable season registry, and Category Sponsorship
 * is one validated, exclusive sponsor per category (2026-12-15). Disposable local PostgreSQL only.
 *
 *  SC-01 the registry: defaults, a valid configured list, an invalid one refused (defaults kept).
 *  SC-02 a run is in season when it starts in one, or one begins within its first half.
 *  SC-03 a seasonal campaign is paid only inside a season; out of season it is refused with the
 *        next seasons named, and nothing is charged.
 *  SC-04 the conversation names the season before the seller authorises.
 *  SC-05 one sponsor per category: a second seller is refused while the first holds it; another
 *        category stays free; nothing is charged for a refusal.
 *  SC-06 two sellers paying for the same free category at the same moment: exactly one wins.
 *  SC-07 a category sponsor is shown only to a viewer in that category, and only after review.
 *  SC-08 a seasonal banner is shown only while its season runs.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { commercialLedger, db, listingPromotions, pool } from "@workspace/db";
import { account, conversation, publish, run, server, turn, type Actor } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payCampaignFromWallet } from "../src/lib/ads/ad-wallet";
import { adSeasonRegistry, DEFAULT_AD_SEASONS, seasonAt, seasonForRun, upcomingSeasons } from "../src/lib/ads/seasons";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { displayPlacementCards } from "../src/lib/welcome-ads";
import { decideCreativeReview, recordCreativeSubmission } from "../src/lib/ads/ad-review-store";
import { randomUUID } from "node:crypto";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
// A configured registry with one season running now, so the suite does not depend on the date it runs.
const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
process.env.DINAR_AD_SEASONS = JSON.stringify([
  { key: "test-season", labelAr: "موسم الاختبار", labelEn: "Test season", markets: ["JO"], startsOn: isoDay(Date.now() - 2 * DAY_MS), endsOn: isoDay(Date.now() + 40 * DAY_MS) },
  { key: "later-season", labelAr: "موسم لاحق", labelEn: "Later season", markets: ["JO"], startsOn: isoDay(Date.now() + 200 * DAY_MS), endsOn: isoDay(Date.now() + 220 * DAY_MS) },
]);

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `sc-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
const purchasesOf = (userId: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, "PROMOTION_PURCHASE")));
/** A reviewer approves the listing's creative (the record a real submission writes, then a decision). */
async function approveCreative(listingId: string, advertiserId: string) {
  await recordCreativeSubmission({
    listingId,
    advertiserId,
    review: { campaignId: `c-${listingId}`, state: "SUBMITTED", seq: 1, submittedBy: advertiserId, creative: CREATIVE, decisions: [] } as any,
  });
  assert.equal((await decideCreativeReview({ listingId, event: { type: "START_REVIEW", actorId: "reviewer-1", actorRole: "REVIEWER" } })).ok, true);
  assert.equal((await decideCreativeReview({ listingId, event: { type: "APPROVE", actorId: "reviewer-1", actorRole: "REVIEWER" } })).ok, true);
}

const CREATIVE = { headline: "عرض", body: "منتج بحالة ممتازة", ctaLabel: "اعرض" };
const D = (iso: string) => new Date(`${iso}T12:00:00Z`);

test("SC-01 the season registry: defaults, a configured list, and an invalid one refused", () => {
  assert.equal(adSeasonRegistry().source, "CONFIGURED", "the suite runs on its configured registry");
  assert.equal(adSeasonRegistry({}).source, "DEFAULT");
  assert.equal(adSeasonRegistry({}).seasons, DEFAULT_AD_SEASONS);
  const configured = adSeasonRegistry({
    DINAR_AD_SEASONS: JSON.stringify([{ key: "summer-sale", labelAr: "تخفيضات الصيف", labelEn: "Summer sale", markets: ["JO"], startsOn: "2027-07-01", endsOn: "2027-07-20" }]),
  });
  assert.equal(configured.source, "CONFIGURED");
  assert.deepEqual(configured.seasons.map((season) => season.key), ["summer-sale"]);
  for (const bad of ["not json", "[]", JSON.stringify([{ key: "x", labelAr: "س", labelEn: "s", startsOn: "2027-07-20", endsOn: "2027-07-01" }])]) {
    const refused = adSeasonRegistry({ DINAR_AD_SEASONS: bad });
    assert.equal(refused.source, "DEFAULT", bad);
    assert.ok(refused.error, "the refusal says why");
  }
  // A market-scoped season does not apply to another market.
  assert.equal(seasonAt("KW", D("2027-07-05"), configured.seasons), null);
  assert.equal(seasonAt("JO", D("2027-07-05"), configured.seasons)?.key, "summer-sale");
});

test("SC-02 a run is in season when it starts in one or one begins in its first half", () => {
  assert.equal(seasonForRun("JO", D("2026-12-20"), 7, DEFAULT_AD_SEASONS)?.key, "year-end-2026");
  assert.equal(seasonForRun("JO", D("2027-11-12"), 14, DEFAULT_AD_SEASONS)?.key, "white-friday-2027", "begins on day 7 of 14");
  assert.equal(seasonForRun("JO", D("2027-11-01"), 14, DEFAULT_AD_SEASONS), null, "begins after the first half");
  assert.equal(seasonForRun("JO", D("2027-06-01"), 30, DEFAULT_AD_SEASONS), null);
  assert.deepEqual(upcomingSeasons("JO", D("2027-06-01"), 2, DEFAULT_AD_SEASONS).map((season) => season.key), ["back-to-school-2027", "white-friday-2027"]);
  assert.ok(DEFAULT_AD_SEASONS.filter((season) => season.key.startsWith("ramadan") || season.key.startsWith("eid")).every((season) => season.approximate), "lunar dates are marked approximate");
});

let seasonalSeller: Actor;
let seasonalListing = "";
test("SC-03 a seasonal campaign is paid only inside a season", async () => {
  seasonalSeller = await account("seasonal");
  seasonalListing = await publish(seasonalSeller, `فانوس زينة ${run}`, "12.000");
  await topUp(seasonalSeller.id, 200_000);
  const outside = await payCampaignFromWallet({ actorId: seasonalSeller.id, market, listingId: seasonalListing, productId: "dev-seasonal-7d-JO", idempotencyKey: `out-${run}`, now: new Date(Date.now() + 100 * DAY_MS) });
  assert.equal(outside.status, "REFUSED");
  assert.equal(outside.status === "REFUSED" && outside.code, "NO_SEASON");
  assert.match(outside.status === "REFUSED" ? outside.message : "", /موسم لاحق/, "the next season is named");
  assert.equal((await purchasesOf(seasonalSeller.id)).length, 0, "nothing charged");
  const inside = await payCampaignFromWallet({ actorId: seasonalSeller.id, market, listingId: seasonalListing, productId: "dev-seasonal-7d-JO", idempotencyKey: `in-${run}` });
  assert.equal(inside.status, "PAID", JSON.stringify(inside));
  assert.equal(inside.status === "PAID" && inside.season?.key, "test-season");
  assert.equal(inside.status === "PAID" && inside.amountMinor, 50_000, "7 seasonal days is 50 JOD");
});

test("SC-04 the conversation names the season before the seller authorises", async () => {
  const seller = await account("seasonal-conv");
  await publish(seller, `شجرة ميلاد ${run}`, "30.000");
  const conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) await turn(seller, conv, "الأول");
  const seasonal = await turn(seller, conv, "أريد حملة موسمية");
  assert.equal(seasonal.status, 200, seasonal.raw);
  const priced = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(priced.status, 200, priced.raw);
  assert.equal(priced.card?.price?.totalMinor, 50_000, priced.raw);
  assert.match(priced.body, /موسم «موسم الاختبار»/, priced.body);
  assert.notEqual(priced.card?.state, "ACTIVE");
});

let sponsorA: Actor;
let listingA = "";
test("SC-05 one sponsor per category; another category stays free", async () => {
  sponsorA = await account("cat-a");
  const sponsorB = await account("cat-b");
  listingA = await publish(sponsorA, `شاشة ألعاب ${run}`, "220.000");
  const listingB = await publish(sponsorB, `راوتر واي فاي ${run}`, "45.000");
  const homeB = await publish(sponsorB, `طاولة طعام ${run}`, "100.000", { label: "منزل", id: "home" });
  await topUp(sponsorA.id, 100_000);
  await topUp(sponsorB.id, 100_000);
  const first = await payCampaignFromWallet({ actorId: sponsorA.id, market, listingId: listingA, productId: "dev-category_sponsorship-7d-JO", idempotencyKey: `cat-a-${run}` });
  assert.equal(first.status, "PAID", JSON.stringify(first));
  const second = await payCampaignFromWallet({ actorId: sponsorB.id, market, listingId: listingB, productId: "dev-category_sponsorship-14d-JO", idempotencyKey: `cat-b-${run}` });
  assert.equal(second.status, "REFUSED");
  assert.equal(second.status === "REFUSED" && second.code, "CATEGORY_TAKEN");
  assert.match(second.status === "REFUSED" ? second.message : "", /لمعلن آخر/);
  assert.equal((await purchasesOf(sponsorB.id)).length, 0, "nothing charged for a refusal");
  const otherCategory = await payCampaignFromWallet({ actorId: sponsorB.id, market, listingId: homeB, productId: "dev-category_sponsorship-7d-JO", idempotencyKey: `cat-home-${run}` });
  assert.equal(otherCategory.status, "PAID", JSON.stringify(otherCategory));
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, homeB));
  assert.equal(row!.categoryIdSnapshot, "home", "the sponsored category is the listing's own, read by the server");
});

test("SC-06 two sellers paying for the same free category at once: exactly one wins", async () => {
  const one = await account("race-1");
  const two = await account("race-2");
  const a = await publish(one, `ألعاب أطفال ${run}`, "15.000", { label: "أخرى", id: "other" });
  const b = await publish(two, `أدوات رسم ${run}`, "40.000", { label: "أخرى", id: "other" });
  await topUp(one.id, 100_000);
  await topUp(two.id, 100_000);
  const outcomes = await Promise.all([
    payCampaignFromWallet({ actorId: one.id, market, listingId: a, productId: "dev-category_sponsorship-7d-JO", idempotencyKey: `race-1-${run}` }),
    payCampaignFromWallet({ actorId: two.id, market, listingId: b, productId: "dev-category_sponsorship-7d-JO", idempotencyKey: `race-2-${run}` }),
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["PAID", "REFUSED"], JSON.stringify(outcomes));
  const live = await db
    .select()
    .from(listingPromotions)
    .where(and(eq(listingPromotions.placementSnapshot, "CATEGORY_SPONSORSHIP"), eq(listingPromotions.categoryIdSnapshot, "other")));
  assert.equal(live.length, 1);
  assert.equal((await purchasesOf(one.id)).length + (await purchasesOf(two.id)).length, 1, "exactly one charge");
});

test("SC-07 a category sponsor is shown only in its category, and only after review", async () => {
  const viewer = await account("viewer-cat");
  const noContext = await displayPlacementCards({ placement: "CATEGORY_SPONSORSHIP", market, viewerId: viewer.id });
  assert.equal(noContext.reason, "NO_CATEGORY_CONTEXT");
  assert.equal(noContext.cards.length, 0);
  await recordCreativeSubmission({ listingId: listingA, advertiserId: sponsorA.id, review: { campaignId: `c-${listingA}`, state: "SUBMITTED", seq: 1, submittedBy: sponsorA.id, creative: CREATIVE, decisions: [] } as any });
  const held = await displayPlacementCards({ placement: "CATEGORY_SPONSORSHIP", market, viewerId: viewer.id, categoryId: "electronics" });
  assert.ok(!held.cards.some((card: any) => JSON.stringify(card).includes(listingA)), "not shown while under review");
  assert.equal((await decideCreativeReview({ listingId: listingA, event: { type: "START_REVIEW", actorId: "reviewer-1", actorRole: "REVIEWER" } })).ok, true);
  assert.equal((await decideCreativeReview({ listingId: listingA, event: { type: "APPROVE", actorId: "reviewer-1", actorRole: "REVIEWER" } })).ok, true);
  const shown = await displayPlacementCards({ placement: "CATEGORY_SPONSORSHIP", market, viewerId: viewer.id, categoryId: "electronics" });
  assert.ok(shown.cards.some((card: any) => JSON.stringify(card).includes(listingA)), JSON.stringify(shown));
  const elsewhere = await displayPlacementCards({ placement: "CATEGORY_SPONSORSHIP", market, viewerId: viewer.id, categoryId: "cars" });
  assert.ok(!elsewhere.cards.some((card: any) => JSON.stringify(card).includes(listingA)), "never shown in another category");
});

test("SC-08 a seasonal banner is shown only while its season runs", async () => {
  const viewer = await account("viewer-season");
  await approveCreative(seasonalListing, seasonalSeller.id);
  const cards = await displayPlacementCards({ placement: "SEASONAL", market, viewerId: viewer.id });
  assert.ok(cards.cards.some((card: any) => JSON.stringify(card).includes(seasonalListing)), JSON.stringify(cards));
  const outside = await displayPlacementCards({ placement: "SEASONAL", market, viewerId: viewer.id, now: new Date(Date.now() + 100 * DAY_MS) });
  assert.equal(outside.reason, "OUT_OF_SEASON");
  assert.equal(outside.cards.length, 0);
});
