/**
 * Jassim Ads — the seller's campaign results come from the recorded events, day by day (2026-12-18).
 * Disposable local PostgreSQL only; real sandbox wallet, real click store, the real results query and
 * the real HTTP route. No money moves.
 *
 *  RP-01 a click campaign's results add up shown ads, clicks, invalid clicks and click spend from the
 *        recorded events; a click the invalid-traffic rule rejects is shown as invalid and is not
 *        counted among the seller's clicks.
 *  RP-02 events are grouped by the campaign's own run days (the days its daily budget is counted
 *        on), each labelled with its date in the seller's time zone.
 *  RP-03 the results route returns the same report the conversation reads.
 *  RP-04 a fixed-price campaign shows no click spend: its price is the whole cost.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, listingPromotions, pool, promotionAttributions, users } from "@workspace/db";
import { account, conversation, publish, request, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payCampaignFromWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { mintAttributionToken, recordTokenEvent } from "../src/lib/promotion-attribution";
import { decideCreativeReview, loadCreativeReview } from "../src/lib/ads/ad-review-store";
import { campaignResults } from "../src/lib/promotion-campaigns";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  delete process.env.ADS_IVT_POLICY;
  server.close();
  await pool.end();
});

const DAY_MS = 86_400_000;
const BOOST_7D = "dev-product_boost-7d-JO";
const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `rp-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}

const seller = await account("report");
await db.update(users).set({ timeZone: "Asia/Amman" }).where(eq(users.id, seller.id));
const listing = await publish(seller, `مكبر صوت ${run}`, "35.000");
let promotionId = "";
let campaignId = "";
let startsAt = new Date();

async function impression(viewerUserId: string) {
  const token = await mintAttributionToken({ promotionId, listingId: listing, placement: "SPONSORED_RECOMMENDATION", marketId: market.id, viewerUserId, now: new Date(Date.now() - 5_000) });
  return recordTokenEvent({ token, event: "IMPRESSION", viewerUserId, market });
}
async function click(viewerUserId: string, ip: string) {
  const token = await mintAttributionToken({ promotionId, listingId: listing, placement: "SPONSORED_RECOMMENDATION", marketId: market.id, viewerUserId, now: new Date(Date.now() - 5_000) });
  return recordTokenEvent({ token, event: "DETAIL_OPENED", viewerUserId, market, click: { ip, userAgent: `rp-agent-${viewerUserId}` } });
}

test("RP-01 results add up shown ads, clicks, invalid clicks and click spend from recorded events", async () => {
  await topUp(seller.id, 20_000);
  const conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بطاقة سياقية داخل المحادثة")).status, 200);
  assert.equal((await turn(seller, conv, "لمدة ثلاثة أيام")).card?.budget?.status, "SUFFICIENT");
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  const row = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing)))[0]!;
  promotionId = row.id;
  campaignId = row.campaignId!;
  startsAt = row.startsAt;
  const review = await loadCreativeReview(listing);
  if (review?.state === "SUBMITTED")
    assert.equal((await decideCreativeReview({ listingId: listing, event: { type: "START_REVIEW", actorId: "rp-reviewer", actorRole: "REVIEWER" } })).ok, true);
  if (review?.state !== "APPROVED")
    assert.equal((await decideCreativeReview({ listingId: listing, event: { type: "APPROVE", actorId: "rp-reviewer", actorRole: "REVIEWER" } })).ok, true);

  assert.equal((await impression(`rp-a-${run}`)).recorded, true);
  assert.equal((await impression(`rp-b-${run}`)).recorded, true);
  process.env.ADS_IVT_POLICY = JSON.stringify({ maxClicksPerIp: 2 });
  try {
    const ip = "198.51.100.91";
    assert.equal((await click(`rp-a-${run}`, ip)).chargeStatus, "CHARGED");
    assert.equal((await click(`rp-b-${run}`, ip)).chargeStatus, "CHARGED");
    const flood = await click(`rp-c-${run}`, ip);
    assert.equal(flood.chargeMinor, 0, JSON.stringify(flood));
  } finally {
    delete process.env.ADS_IVT_POLICY;
  }

  const [result] = await campaignResults(seller.id, market, campaignId);
  assert.ok(result?.report, JSON.stringify(result));
  const report = result!.report!;
  assert.equal(report.impressions, 2);
  assert.equal(report.clicks, 3, "every click is counted");
  assert.equal(report.invalidClicks, 1, "the rejected click is shown as invalid");
  assert.equal(report.validClicks, 2);
  assert.equal(report.spendMinor, 240, "two charged clicks at 0.12 JOD");
  assert.equal(report.spendLabel, "0.240 JOD");
  assert.equal(report.ctrPercent, 100);
  assert.equal(result!.totals.clicks, 2, "the seller's click count holds valid clicks only");
  assert.equal(result!.totals.impressions, report.impressions);
  assert.equal(report.daily.length, 1);
  assert.deepEqual(
    { dayNumber: report.daily[0]!.dayNumber, day: report.daily[0]!.day, impressions: report.daily[0]!.impressions, clicks: report.daily[0]!.clicks, invalidClicks: report.daily[0]!.invalidClicks, spendMinor: report.daily[0]!.spendMinor },
    { dayNumber: 1, day: localDate(startsAt, "Asia/Amman"), impressions: 2, clicks: 3, invalidClicks: 1, spendMinor: 240 },
  );
});

test("RP-02 events are grouped by the campaign's run days, dated in the seller's time zone", async () => {
  const secondDay = new Date(startsAt.getTime() + DAY_MS + 60_000);
  const [current] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId));
  await db.insert(promotionAttributions).values({
    id: randomUUID(),
    promotionId,
    listingId: listing,
    sellerId: seller.id,
    marketId: market.id,
    placement: current!.placementSnapshot,
    viewerKey: `rp-day2-${run}`,
    eventType: "IMPRESSION",
    chargeMinor: 0,
    chargeStatus: "NOT_BILLABLE",
    dedupKey: `rp-day2:${randomUUID()}`,
    createdAt: secondDay,
  });
  const [result] = await campaignResults(seller.id, market, campaignId);
  const report = result!.report!;
  assert.equal(report.impressions, 3);
  assert.deepEqual(report.daily.map((day) => day.dayNumber), [1, 2]);
  assert.equal(report.daily[1]!.day, localDate(new Date(startsAt.getTime() + DAY_MS), "Asia/Amman"));
  assert.equal(report.daily[1]!.impressions, 1);
  assert.equal(report.daily[1]!.clicks, 0);
  assert.equal(report.daily.reduce((sum, day) => sum + day.impressions, 0), report.impressions);
});

test("RP-03 the results route returns the same report", async () => {
  const response = await request(`/commercial/promotion-campaigns/${campaignId}`, "GET", undefined, seller.cookie);
  assert.equal(response.status, 200, response.raw);
  const [direct] = await campaignResults(seller.id, market, campaignId);
  assert.deepEqual(response.data.report, JSON.parse(JSON.stringify(direct!.report)));
  const other = await account("report-other");
  assert.equal((await request(`/commercial/promotion-campaigns/${campaignId}`, "GET", undefined, other.cookie)).status, 404, "another seller cannot read it");
});

test("RP-04 a fixed-price campaign shows no click spend", async () => {
  const other = await account("report-fixed");
  await topUp(other.id, 20_000);
  const boosted = await publish(other, `خلاط عصير ${run}`, "25.000");
  const paid = await payCampaignFromWallet({ actorId: other.id, market, listingId: boosted, productId: BOOST_7D, idempotencyKey: `rp-boost-${run}` });
  assert.equal(paid.status, "PAID", JSON.stringify(paid));
  const fixed = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, boosted)))[0]!;
  const [result] = await campaignResults(other.id, market, fixed.campaignId!);
  assert.ok(result?.report, JSON.stringify(result));
  assert.equal(result!.report!.spendMinor, 0);
  assert.equal(result!.report!.spendLabel, null, "the price paid is the whole cost; no click spend is shown");
  assert.deepEqual(result!.report!.daily, []);
});
