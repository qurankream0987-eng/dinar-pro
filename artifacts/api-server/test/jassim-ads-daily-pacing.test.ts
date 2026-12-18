/**
 * Jassim Ads — a per-click campaign bought in the conversation stops being shown once today's share of
 * its budget is spent (2026-12-18). Disposable local PostgreSQL only; real sandbox wallet, real ledger,
 * the real serving query. No money moves.
 *
 *  DP-01 a three-day click campaign is shown before any click.
 *  DP-02 once today's share is charged, the next click is not charged and the campaign is no longer
 *        shown today; it stays live and keeps the rest of its budget.
 *  DP-03 the next day of its run, it is shown again.
 *  DP-04 a raise of its budget adds to today's share, so it is shown again today.
 *  DP-05 a campaign with no daily share (a fixed-price boost) is shown as before.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, listingPromotions, pool } from "@workspace/db";
import { account, conversation, publish, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payCampaignFromWallet, raiseCampaignBudgetFromWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { chargeCampaignEvent, servingCampaignsFor } from "../src/lib/promotions";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

const BOOST_7D = "dev-product_boost-7d-JO";
const DAY_MS = 86_400_000;

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `dp-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
const promotionOf = async (id: string) => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, id)))[0]!;
const shown = async (listingId: string, placement: string, now = new Date()) =>
  (await servingCampaignsFor(market.id, [listingId], now, [placement])).map((row) => row.id);

const seller = await account("pacing");
const listing = await publish(seller, `سماعة لاسلكية ${run}`, "40.000");
let promotionId = "";
let placement = "";

test("DP-01 a three-day click campaign is shown before any click", async () => {
  await topUp(seller.id, 20_000);
  const conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بطاقة سياقية داخل المحادثة")).status, 200);
  assert.equal((await turn(seller, conv, "لمدة ثلاثة أيام")).card?.budget?.status, "SUFFICIENT");
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  const campaign = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing)))[0]!;
  promotionId = campaign.id;
  placement = campaign.placementSnapshot;
  assert.equal(campaign.budgetMinor, 6_000);
  assert.equal(campaign.unitChargeMinorSnapshot, 120);
  assert.deepEqual(await shown(listing, placement), [promotionId]);
});

test("DP-02 once today's share is charged, the campaign is not shown again today", async () => {
  // 2 JOD a day at 0.12 a click: 16 clicks fit, the 17th does not.
  for (let index = 0; index < 16; index++)
    assert.equal((await db.transaction((tx) => chargeCampaignEvent(tx, promotionId, `dp-click-${index}`, "CLICK"))).status, "CHARGED");
  assert.equal((await db.transaction((tx) => chargeCampaignEvent(tx, promotionId, "dp-click-16", "CLICK"))).status, "SKIPPED_BUDGET");
  assert.deepEqual(await shown(listing, placement), [], "spent for today: not shown");
  const campaign = await promotionOf(promotionId);
  assert.equal(campaign.status, "ACTIVE", "the campaign stays live");
  assert.equal(campaign.spentMinor, 1_920);
  assert.equal(campaign.releasedMinor, 0, "nothing is released for a spent day");
});

test("DP-03 the next day of its run, it is shown again", async () => {
  const tomorrow = new Date(Date.now() + DAY_MS);
  assert.deepEqual(await shown(listing, placement, tomorrow), [promotionId]);
});

test("DP-04 a raise adds to today's share, so it is shown again today", async () => {
  const raised = await raiseCampaignBudgetFromWallet({
    actorId: seller.id,
    market,
    promotionId,
    amountMinor: 3_000,
    idempotencyKey: `dp-raise-${run}`,
  });
  assert.equal(raised.status, "RAISED", JSON.stringify(raised));
  // 3 JOD over the 3 days left adds 1 JOD to today: 3 JOD in all, 1.92 spent, so 9 more clicks fit.
  assert.deepEqual(await shown(listing, placement), [promotionId]);
  for (let index = 0; index < 9; index++)
    assert.equal((await db.transaction((tx) => chargeCampaignEvent(tx, promotionId, `dp-after-raise-${index}`, "CLICK"))).status, "CHARGED");
  assert.equal((await db.transaction((tx) => chargeCampaignEvent(tx, promotionId, "dp-after-raise-9", "CLICK"))).status, "SKIPPED_BUDGET");
  assert.deepEqual(await shown(listing, placement), []);
});

test("DP-05 a fixed-price boost has no daily share and is shown as before", async () => {
  const other = await account("pacing-fixed");
  await topUp(other.id, 20_000);
  const boosted = await publish(other, `خلاط مطبخ ${run}`, "30.000");
  const paid = await payCampaignFromWallet({ actorId: other.id, market, listingId: boosted, productId: BOOST_7D, idempotencyKey: `dp-boost-${run}` });
  assert.equal(paid.status, "PAID", JSON.stringify(paid));
  const campaign = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, boosted)))[0]!;
  assert.equal(campaign.budgetMinor, null);
  assert.deepEqual(await shown(boosted, campaign.placementSnapshot), [campaign.id]);
});
