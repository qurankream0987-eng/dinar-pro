/**
 * Jassim Ads — raising a live per-click campaign's budget (2026-12-18). Disposable local PostgreSQL
 * only; real HTTP turns, real sandbox wallet, real ledger. No money moves.
 *
 *  BR-01 the sentences: «زد ميزانية حملتي 3 دنانير» asks for a raise of 3, «ارفع ميزانية الحملة» asks
 *        for a raise with no amount, «أضف 2.5 دينار لميزانية حملتي» keeps the decimal, and
 *        «مدّد الحملة أسبوعًا» stays a renewal.
 *  BR-02 with no amount, Jassim names the campaign's budget and what was spent and asks how much;
 *        nothing is reserved.
 *  BR-03 with an amount, Jassim quotes the new total, how the raise is spread over the days left, the
 *        unchanged click price and the wallet; nothing is reserved until «موافق».
 *  BR-04 «موافق» reserves the raise once from the wallet: the budget grows, the ledger carries one
 *        raise entry, the account reconciles; a second «موافق» reserves nothing more.
 *  BR-05 the day's spending cap grows by the raise's share of the days left, and no further.
 *  BR-06 refusals change nothing: another seller's campaign, a fixed-price campaign, an ended one, an
 *        amount smaller than one click, a balance that is short; a retried raise reserves once.
 *  BR-07 the database keeps the rule: a budget never shrinks, an ended or fixed-price campaign's budget
 *        never changes, and the promotional share never grows by more than the raise.
 *  BR-08 stopping the campaign returns all of the unused budget, the raise included.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { commercialAccounts, commercialLedger, db, listingPromotions, pool } from "@workspace/db";
import { account, conversation, publish, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payCampaignFromWallet, raiseCampaignBudgetFromWallet, readAdWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { adsCampaignAction } from "../src/ai/task-session/ads-conversation-intent";
import { chargeCampaignEvent } from "../src/lib/promotions";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

const CPC_CONTEXTUAL = "dev-sponsored_recommendation-cpc-JO";
const BOOST_7D = "dev-product_boost-7d-JO";

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `br-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
const reservesOf = (userId: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, "CAMPAIGN_RESERVE")));
const available = async (userId: string) => {
  const wallet = await readAdWallet(userId, market);
  return wallet.status === "AVAILABLE" ? wallet.availableMinor : -1;
};
const promotionOf = async (id: string) => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, id)))[0]!;
async function reconciles(userId: string) {
  const [row] = await db.select().from(commercialAccounts).where(and(eq(commercialAccounts.userId, userId), eq(commercialAccounts.marketId, market.id)));
  return (await reconcileAccount(row!.id)).matches;
}

const seller = await account("raise");
const title = `مكنسة روبوت ${run}`;
const listing = await publish(seller, title, "150.000");
let conv = "";
let promotionId = "";

test("BR-01 the sentences ask for a raise, with or without an amount", () => {
  assert.deepEqual(adsCampaignAction("زد ميزانية حملتي 3 دنانير"), { kind: "EXTEND", budget: true, amount: 3 });
  assert.deepEqual(adsCampaignAction("ارفع ميزانية الحملة"), { kind: "EXTEND", budget: true });
  assert.deepEqual(adsCampaignAction("أضف 2.5 دينار لميزانية حملتي"), { kind: "EXTEND", budget: true, amount: 2.5 });
  assert.deepEqual(adsCampaignAction("زود الميزانية ٤ دنانير"), { kind: "EXTEND", budget: true, amount: 4 });
  assert.deepEqual(adsCampaignAction("مدد الحملة أسبوعا"), { kind: "EXTEND", days: 7 });
});

test("BR-02 with no amount, Jassim names the budget and asks how much", async () => {
  await topUp(seller.id, 20_000);
  conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بطاقة سياقية داخل المحادثة")).status, 200);
  const quoted = await turn(seller, conv, "لمدة ثلاثة أيام");
  assert.equal(quoted.card?.budget?.status, "SUFFICIENT", quoted.raw);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  promotionId = (await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing)))[0]!.id;
  assert.equal((await promotionOf(promotionId)).budgetMinor, 6_000);

  const asked = await turn(seller, conv, "ارفع ميزانية الحملة");
  assert.equal(asked.status, 200, asked.raw);
  assert.match(asked.body, /ميزانية 6 JOD/, asked.body);
  assert.match(asked.body, /صُرف منها 0 JOD/, asked.body);
  assert.match(asked.body, /كم تريد أن تضيف/, asked.body);
  assert.match(asked.body, /لم يُخصم شيء/);
  assert.equal((await reservesOf(seller.id)).length, 1, "asking reserves nothing");
});

test("BR-03 with an amount, Jassim quotes the new total and the spread; nothing is reserved", async () => {
  const before = await available(seller.id);
  const quoted = await turn(seller, conv, "زد ميزانية حملتي 3 دنانير");
  assert.equal(quoted.status, 200, quoted.raw);
  assert.match(quoted.body, /إضافة 3 JOD/, quoted.body);
  assert.match(quoted.body, /تصبح الميزانية 9 JOD/, quoted.body);
  assert.match(quoted.body, /3 أيام/, quoted.body);
  assert.match(quoted.body, /1 JOD أكثر لكل يوم/, quoted.body);
  assert.match(quoted.body, /سعر النقرة يبقى 0\.12 JOD/, quoted.body);
  assert.match(quoted.body, /يعود إلى رصيدك/, quoted.body);
  assert.match(quoted.body, /«موافق»/, quoted.body);
  assert.equal((await reservesOf(seller.id)).length, 1, "a quote reserves nothing");
  assert.equal(await available(seller.id), before);
  assert.equal((await promotionOf(promotionId)).budgetMinor, 6_000);
});

test("BR-04 «موافق» reserves the raise once and the account reconciles", async () => {
  const before = await available(seller.id);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.match(approved.body, /حجزتُ 3 JOD إضافية/, approved.body);
  assert.match(approved.body, /لا تنتقل أموال حقيقية/);
  assert.match(approved.body, /الآن 9 JOD/, approved.body);
  const row = await promotionOf(promotionId);
  assert.equal(row.budgetMinor, 9_000);
  assert.equal(row.status, "ACTIVE");
  assert.equal(row.unitChargeMinorSnapshot, 120, "the click price does not change");
  const reserves = await reservesOf(seller.id);
  assert.equal(reserves.length, 2);
  const raise = reserves.find((entry) => (entry.metadata as Record<string, unknown> | null)?.raise === true);
  assert.ok(raise, "the raise is its own ledger entry");
  assert.equal(raise!.amountMinor, 3_000);
  assert.equal(raise!.promotionId, promotionId);
  assert.equal(await available(seller.id), before - 3_000);
  assert.equal(await reconciles(seller.id), true);

  const again = await turn(seller, conv, "موافق");
  assert.equal(again.status, 200, again.raw);
  assert.equal((await reservesOf(seller.id)).length, 2, "a second approval reserves nothing");
  assert.equal((await promotionOf(promotionId)).budgetMinor, 9_000);
  assert.equal(await available(seller.id), before - 3_000);
});

test("BR-05 the day's cap grows by the raise's share of the days left, and no further", async () => {
  // 6 JOD over 3 days is 2 JOD a day; 3 JOD added with 3 days left is 1 JOD more a day: 3 JOD today.
  // At 0.12 a click that is 25 charged clicks (3.00 JOD), never 26.
  const outcomes: string[] = [];
  for (let index = 0; index < 27; index++)
    outcomes.push((await db.transaction((tx) => chargeCampaignEvent(tx, promotionId, `br-day-${run}-${index}`, "CLICK"))).status);
  assert.equal(outcomes.filter((status) => status === "CHARGED").length, 25, outcomes.join(","));
  const row = await promotionOf(promotionId);
  assert.equal(row.spentMinor, 3_000);
  assert.equal(row.status, "ACTIVE", "reaching the day's cap does not end the run");
  assert.equal(await reconciles(seller.id), true);
});

test("BR-06 refusals change nothing; a retried raise reserves once", async () => {
  const other = await account("raise-other");
  await topUp(other.id, 20_000);
  const refusedOther = await raiseCampaignBudgetFromWallet({ actorId: other.id, market, promotionId, amountMinor: 1_000, idempotencyKey: `br-other-${run}` });
  assert.equal(refusedOther.status, "REFUSED");
  assert.equal(refusedOther.status === "REFUSED" && refusedOther.code, "NOT_ELIGIBLE");

  const otherListing = await publish(other, `خلاط كهربائي ${run}`, "40.000");
  const fixed = await payCampaignFromWallet({ actorId: other.id, market, listingId: otherListing, productId: BOOST_7D, idempotencyKey: `br-fixed-${run}` });
  assert.equal(fixed.status, "PAID", JSON.stringify(fixed));
  const fixedId = fixed.status === "PAID" ? fixed.promotionId : "";
  const refusedFixed = await raiseCampaignBudgetFromWallet({ actorId: other.id, market, promotionId: fixedId, amountMinor: 1_000, idempotencyKey: `br-fixed-raise-${run}` });
  assert.equal(refusedFixed.status === "REFUSED" && refusedFixed.code, "NOT_PER_CLICK", JSON.stringify(refusedFixed));

  const tiny = await raiseCampaignBudgetFromWallet({ actorId: seller.id, market, promotionId, amountMinor: 100, idempotencyKey: `br-tiny-${run}` });
  assert.equal(tiny.status === "REFUSED" && tiny.code, "AMOUNT_INVALID", JSON.stringify(tiny));

  const poor = await account("raise-poor");
  await topUp(poor.id, 7_000);
  const poorListing = await publish(poor, `مروحة سقف ${run}`, "30.000");
  const poorCampaign = await payCampaignFromWallet({ actorId: poor.id, market, listingId: poorListing, productId: CPC_CONTEXTUAL, idempotencyKey: `br-poor-${run}`, days: 3 });
  assert.equal(poorCampaign.status, "PAID", JSON.stringify(poorCampaign));
  const poorId = poorCampaign.status === "PAID" ? poorCampaign.promotionId : "";
  const short = await raiseCampaignBudgetFromWallet({ actorId: poor.id, market, promotionId: poorId, amountMinor: 3_000, idempotencyKey: `br-short-${run}` });
  assert.equal(short.status === "REFUSED" && short.code, "INSUFFICIENT", JSON.stringify(short));
  assert.equal(short.status === "REFUSED" && short.shortfallMinor, 2_000);
  assert.equal((await promotionOf(poorId)).budgetMinor, 6_000);
  assert.equal((await reservesOf(poor.id)).length, 1);

  const key = `br-retry-${run}`;
  const once = await raiseCampaignBudgetFromWallet({ actorId: poor.id, market, promotionId: poorId, amountMinor: 1_000, idempotencyKey: key });
  assert.equal(once.status === "RAISED" && once.created, true, JSON.stringify(once));
  const twice = await raiseCampaignBudgetFromWallet({ actorId: poor.id, market, promotionId: poorId, amountMinor: 1_000, idempotencyKey: key });
  assert.equal(twice.status === "RAISED" && twice.created, false, JSON.stringify(twice));
  assert.equal((await promotionOf(poorId)).budgetMinor, 7_000);
  assert.equal((await reservesOf(poor.id)).length, 2);
  assert.equal(await reconciles(poor.id), true);

  await db.update(listingPromotions).set({ status: "CANCELLED", endedAt: new Date() }).where(eq(listingPromotions.id, poorId));
  const ended = await raiseCampaignBudgetFromWallet({ actorId: poor.id, market, promotionId: poorId, amountMinor: 1_000, idempotencyKey: `br-ended-${run}` });
  assert.equal(ended.status === "REFUSED" && ended.code, "NOT_LIVE", JSON.stringify(ended));
  assert.equal((await promotionOf(poorId)).budgetMinor, 7_000);
});

test("BR-07 the database keeps the budget rule", async () => {
  const live = await promotionOf(promotionId);
  await assert.rejects(
    db.update(listingPromotions).set({ budgetMinor: live.budgetMinor! - 1_000 }).where(eq(listingPromotions.id, promotionId)),
    /immutable|budget/,
    "a budget never shrinks",
  );
  await assert.rejects(
    db.update(listingPromotions).set({ budgetMinor: live.budgetMinor! + 1_000, budgetPromoMinor: live.budgetPromoMinor + 2_000 }).where(eq(listingPromotions.id, promotionId)),
    /immutable|budget/,
    "the promotional share never grows by more than the raise",
  );
  const [fixed] = await db.select().from(listingPromotions).where(and(sql`${listingPromotions.budgetMinor} IS NULL`, eq(listingPromotions.status, "ACTIVE"))).limit(1);
  assert.ok(fixed, "a fixed-price campaign exists");
  await assert.rejects(db.update(listingPromotions).set({ budgetMinor: 1_000 }).where(eq(listingPromotions.id, fixed!.id)), /immutable|budget/);
  const [ended] = await db.select().from(listingPromotions).where(and(sql`${listingPromotions.budgetMinor} IS NOT NULL`, eq(listingPromotions.status, "CANCELLED"))).limit(1);
  assert.ok(ended, "an ended per-click campaign exists");
  await assert.rejects(db.update(listingPromotions).set({ budgetMinor: ended!.budgetMinor! + 1_000 }).where(eq(listingPromotions.id, ended!.id)), /immutable|budget|final/);
  assert.equal((await promotionOf(promotionId)).budgetMinor, live.budgetMinor);
});

test("BR-08 stopping the campaign returns the unused budget, the raise included", async () => {
  const before = await available(seller.id);
  const spent = (await promotionOf(promotionId)).spentMinor;
  const stop = await turn(seller, conv, "أوقف الحملة");
  assert.equal(stop.status, 200, stop.raw);
  let row = await promotionOf(promotionId);
  if (row.status !== "CANCELLED") {
    assert.equal((await turn(seller, conv, "نعم أوقفها")).status, 200);
    row = await promotionOf(promotionId);
  }
  assert.equal(row.status, "CANCELLED", stop.body);
  assert.equal(row.releasedMinor, 9_000 - spent);
  assert.equal(await available(seller.id), before + (9_000 - spent));
  assert.equal(await reconciles(seller.id), true);
});
