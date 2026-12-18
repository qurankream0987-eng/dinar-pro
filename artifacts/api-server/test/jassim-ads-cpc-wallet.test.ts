/**
 * Jassim Ads — per-click campaigns from the conversation (2026-12-16): the contextual sponsored card
 * and Sponsored Search, paid from the sandbox wallet. Disposable local PostgreSQL only; real HTTP
 * turns, real wallet, real ledger, real click store.
 *
 *  CP-01 the sentences: the contextual card and Sponsored Search are named in plain words, and
 *        «في البحث والاقتراحات» stays Product Boost.
 *  CP-02 the contextual card is quoted per qualified click (0.12 JOD) with a daily budget (2 JOD a
 *        day), never as a fixed one-day period.
 *  CP-03 «موافق» reserves the budget (no purchase entry): the delivery row carries the budget, the
 *        click price and the run, the campaign is linked to the conversation; a second «موافق»
 *        reserves nothing more.
 *  CP-04 the serving engine selects the campaign for the contextual slot once its creative is approved.
 *  CP-05 a qualified click is charged once at the catalog price; the same viewer again, and the
 *        seller's own click, are not charged.
 *  CP-06 a click the invalid-traffic rule rejects is stored with its reason and never charged.
 *  CP-07 no day spends more than its daily budget; the campaign stays live for the next day.
 *  CP-08 «أوقف الحملة» stops it and returns the unused reserve to the wallet.
 *  CP-09 Sponsored Search: quoted per click (0.10 JOD) with its 1 JOD minimum daily budget.
 *  CP-10 a click made at once after its ad was shown is too soon: stored with CLICK_TOO_SOON, never charged.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, notLike } from "drizzle-orm";
import { adClickEvents, commercialLedger, db, listingPromotions, pool, promotionCampaigns, promotionProducts } from "@workspace/db";
import { account, conversation, publish, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { readAdWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { adsCampaignAction } from "../src/ai/task-session/ads-conversation-intent";
import { mintAttributionToken, recordTokenEvent } from "../src/lib/promotion-attribution";
import { RECOMMENDATION_PLACEMENTS, servingCampaignsFor } from "../src/lib/promotions";
import { decideCreativeReview, loadCreativeReview } from "../src/lib/ads/ad-review-store";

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

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `cp-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
const entriesOf = (userId: string, entryType: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, entryType)));
const available = async (userId: string) => {
  const wallet = await readAdWallet(userId, market);
  return wallet.status === "AVAILABLE" ? wallet.availableMinor : -1;
};
const promotionOf = async (id: string) => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, id)))[0]!;

const seller = await account("cpc");
const title = `سماعة لاسلكية ${run}`;
const listing = await publish(seller, title, "45.000");
let conv = "";
let promotionId = "";
let creditAfterReserve = 0;

async function click(viewerUserId: string, ip: string) {
  // Shown five seconds before the click, past the minimum gap, so these clicks are judged on their other facts.
  const token = await mintAttributionToken({ promotionId, listingId: listing, placement: "SPONSORED_RECOMMENDATION", marketId: market.id, viewerUserId, now: new Date(Date.now() - 5_000) });
  return recordTokenEvent({ token, event: "DETAIL_OPENED", viewerUserId, market, click: { ip, userAgent: `cp-agent-${viewerUserId}` } });
}

test("CP-01 the contextual card and Sponsored Search are named in plain words", () => {
  for (const message of ["بطاقة سياقية داخل المحادثة", "اعلان سياقي", "خليه داخل المحادثة"])
    assert.deepEqual(adsCampaignAction(message), { kind: "SLOT", slot: "IN_CONVERSATION" }, message);
  for (const message of ["إعلان في البحث", "بدي اعلان بحث ممول", "اظهره في نتائج البحث", "sponsored search"])
    assert.deepEqual(adsCampaignAction(message), { kind: "SLOT", slot: "SEARCH" }, message);
  assert.deepEqual(adsCampaignAction("ترويج المنتج في البحث والاقتراحات"), { kind: "SLOT", slot: "BOOST" });
});

test("CP-02 the contextual card is quoted per qualified click with a daily budget", async () => {
  await topUp(seller.id, 20_000);
  conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بطاقة سياقية داخل المحادثة")).status, 200);
  const quoted = await turn(seller, conv, "لمدة ثلاثة أيام");
  assert.equal(quoted.status, 200, quoted.raw);
  assert.equal(quoted.card?.budget?.status, "SUFFICIENT", quoted.raw);
  assert.match(quoted.body, /لكل نقرة مؤهلة 0\.12 JOD/, quoted.body);
  assert.match(quoted.body, /ميزانية 2 JOD لكل يوم، أي 6 JOD لـ3 يومًا/, quoted.body);
  assert.match(quoted.body, /النقرات غير الصالحة ونقراتك أنت لا تُحسب/);
  assert.equal((await entriesOf(seller.id, "CAMPAIGN_RESERVE")).length, 0, "a quote reserves nothing");
});

test("CP-03 approval reserves the click budget once, linked to the conversation", async () => {
  const before = await available(seller.id);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  assert.match(approved.body, /حجزتُ 6 JOD/, approved.body);
  assert.match(approved.body, /0\.12 JOD لكل نقرة مؤهلة فقط/);
  const rows = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing));
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  promotionId = row.id;
  assert.equal(row.placementSnapshot, "SPONSORED_RECOMMENDATION");
  assert.equal(row.budgetMinor, 6_000);
  assert.equal(row.unitChargeMinorSnapshot, 120);
  assert.equal(row.durationDaysSnapshot, 3);
  assert.equal(row.spentMinor, 0);
  assert.equal(row.refundPolicySnapshot, "RELEASE_UNUSED_BUDGET");
  assert.equal(Math.round((row.expiresAt.getTime() - row.startsAt.getTime()) / 86_400_000), 3);
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, row.campaignId!));
  assert.equal(campaign?.conversationId, conv);
  assert.equal(campaign?.totalMinor, 6_000);
  assert.equal(campaign?.paymentProviderKey, "ADS_WALLET_SANDBOX");
  assert.equal((await entriesOf(seller.id, "CAMPAIGN_RESERVE")).length, 1);
  assert.equal((await entriesOf(seller.id, "PROMOTION_PURCHASE")).length, 0, "a click budget is reserved, not bought");
  creditAfterReserve = await available(seller.id);
  assert.equal(creditAfterReserve, before - 6_000);
  const again = await turn(seller, conv, "موافق");
  assert.equal(again.status, 200, again.raw);
  assert.equal((await entriesOf(seller.id, "CAMPAIGN_RESERVE")).length, 1, "a second approval reserves nothing");
  assert.equal(await available(seller.id), creditAfterReserve);
});

test("CP-04 the serving engine selects the campaign for the contextual slot once approved", async () => {
  const review = await loadCreativeReview(listing);
  assert.ok(review, "the creative is on record for a reviewer");
  if (review!.state === "SUBMITTED")
    assert.equal((await decideCreativeReview({ listingId: listing, event: { type: "START_REVIEW", actorId: "cp-reviewer", actorRole: "REVIEWER" } })).ok, true);
  if (review!.state !== "APPROVED") {
    const decided = await decideCreativeReview({ listingId: listing, event: { type: "APPROVE", actorId: "cp-reviewer", actorRole: "REVIEWER" } });
    assert.equal(decided.ok, true, JSON.stringify(decided));
  }
  const serving = await servingCampaignsFor(market.id, [listing], new Date(), RECOMMENDATION_PLACEMENTS);
  assert.deepEqual(serving.map((campaign) => campaign.id), [promotionId]);
});

test("CP-05 a qualified click is charged once; a repeat and the seller's own click are not", async () => {
  const first = await click(`cp-viewer-${run}-1`, "203.0.113.10");
  assert.equal(first.chargeStatus, "CHARGED", JSON.stringify(first));
  assert.equal(first.chargeMinor, 120);
  const repeat = await click(`cp-viewer-${run}-1`, "203.0.113.10");
  assert.equal(repeat.chargeMinor, 0, JSON.stringify(repeat));
  const own = await click(seller.id, "203.0.113.11");
  assert.equal(own.chargeMinor, 0, JSON.stringify(own));
  assert.equal(own.chargeStatus, "SKIPPED_SELF");
  assert.equal((await promotionOf(promotionId)).spentMinor, 120);
  assert.equal((await entriesOf(seller.id, "CAMPAIGN_CHARGE")).length, 1);
  assert.equal(await available(seller.id), creditAfterReserve, "a click moves reserve to spent; available is unchanged");
});

test("CP-06 a click the invalid-traffic rule rejects is stored and never charged", async () => {
  process.env.ADS_IVT_POLICY = JSON.stringify({ maxClicksPerIp: 2 });
  try {
    const ip = "198.51.100.77";
    assert.equal((await click(`cp-ivt-${run}-a`, ip)).chargeStatus, "CHARGED");
    assert.equal((await click(`cp-ivt-${run}-b`, ip)).chargeStatus, "CHARGED");
    const flood = await click(`cp-ivt-${run}-c`, ip);
    assert.equal(flood.chargeMinor, 0, JSON.stringify(flood));
    assert.equal(flood.chargeStatus, "NOT_BILLABLE");
    const stored = await db.select().from(adClickEvents).where(and(eq(adClickEvents.promotionId, promotionId), eq(adClickEvents.qualified, false)));
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0]!.flags, ["IP_FLOOD"]);
  } finally {
    delete process.env.ADS_IVT_POLICY;
  }
  assert.equal((await promotionOf(promotionId)).spentMinor, 360);
});

test("CP-10 a click made at once after its ad was shown is too soon and never charged", async () => {
  const viewerUserId = `cp-fast-${run}`;
  const spent = (await promotionOf(promotionId)).spentMinor;
  const token = await mintAttributionToken({ promotionId, listingId: listing, placement: "SPONSORED_RECOMMENDATION", marketId: market.id, viewerUserId });
  const fast = await recordTokenEvent({ token, event: "DETAIL_OPENED", viewerUserId, market, click: { ip: "198.51.100.200", userAgent: "cp-fast-agent" } });
  assert.equal(fast.chargeMinor, 0, JSON.stringify(fast));
  const stored = (await db.select().from(adClickEvents).where(and(eq(adClickEvents.promotionId, promotionId), eq(adClickEvents.qualified, false)))).find((row) => row.flags?.includes("CLICK_TOO_SOON"));
  assert.ok(stored, "the click is stored as not qualified");
  assert.equal((await promotionOf(promotionId)).spentMinor, spent, "nothing charged");
});

test("CP-07 no day spends more than its daily budget; the campaign stays live", async () => {
  // 2 JOD a day at 0.12 per click: at most 16 charged clicks today (1.92 JOD).
  for (let index = 0; index < 16; index++) await click(`cp-day-${run}-${index}`, `192.0.2.${index + 1}`);
  const row = await promotionOf(promotionId);
  assert.equal(row.spentMinor, 1_920);
  assert.ok(row.spentMinor <= 2_000);
  assert.equal(row.status, "ACTIVE", "reaching the day's budget does not end a three-day run");
  const charges = await entriesOf(seller.id, "CAMPAIGN_CHARGE");
  assert.equal(charges.length, 16);
});

test("CP-08 stopping the campaign returns the unused reserve", async () => {
  const spent = (await promotionOf(promotionId)).spentMinor;
  const stop = await turn(seller, conv, "أوقف الحملة");
  assert.equal(stop.status, 200, stop.raw);
  let row = await promotionOf(promotionId);
  if (row.status !== "CANCELLED") {
    const confirmed = await turn(seller, conv, "نعم أوقفها");
    assert.equal(confirmed.status, 200, confirmed.raw);
    row = await promotionOf(promotionId);
  }
  assert.equal(row.status, "CANCELLED", stop.body);
  assert.equal(row.releasedMinor, 6_000 - spent);
  assert.equal(await available(seller.id), creditAfterReserve + (6_000 - spent), "the unused reserve is back in the wallet");
  assert.equal((await click(`cp-after-${run}`, "203.0.113.99")).chargeMinor, 0, "a stopped campaign is never charged");
});

test("CP-09 Sponsored Search is quoted per click with its minimum daily budget", async (t) => {
  // When suites share one database, earlier suites leave their own search rows behind (the search
  // fixture's "sf-product", test products in the search placements). Two rows for one placement and
  // duration are refused as ambiguous, by design. This case is about the approved per-click row
  // (ids "dev-…" from seedApprovedAdCatalog), so other enabled JO search rows are switched off for
  // this case only and restored afterwards.
  const foreign = await db
    .update(promotionProducts)
    .set({ enabled: false })
    .where(
      and(
        eq(promotionProducts.marketId, "JO"),
        eq(promotionProducts.enabled, true),
        inArray(promotionProducts.placement, ["SEARCH_AND_CHAT", "SPONSORED_SEARCH"]),
        notLike(promotionProducts.id, "dev-%"),
      ),
    )
    .returning({ id: promotionProducts.id });
  t.after(async () => {
    if (foreign.length) await db.update(promotionProducts).set({ enabled: true }).where(inArray(promotionProducts.id, foreign.map((row) => row.id)));
  });
  const other = await publish(seller, `شاحن سريع ${run}`, "12.000");
  const second = await conversation(seller);
  assert.equal((await turn(seller, second, "جاسم، أريد أن أروج بضاعتي")).status, 200);
  const picked = await turn(seller, second, `شاحن سريع ${run}`);
  assert.equal(picked.status, 200, picked.raw);
  assert.equal((await turn(seller, second, "إعلان في البحث")).status, 200);
  const quoted = await turn(seller, second, "لمدة أسبوع");
  assert.equal(quoted.status, 200, quoted.raw);
  assert.match(quoted.body, /لكل نقرة مؤهلة 0\.1 JOD/, quoted.body);
  assert.match(quoted.body, /ميزانية 1 JOD لكل يوم، أي 7 JOD لـ7 يومًا/, quoted.body);
  assert.equal((await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, other))).length, 0, "nothing reserved before approval");
});
