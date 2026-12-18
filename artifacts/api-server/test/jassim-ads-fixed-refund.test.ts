/**
 * Jassim Ads — the full days left of a fixed-price campaign stopped early return to the ad wallet
 * (item 6, the owner's decision of 2026-12-18: «إرجاع الأيام المتبقية»).
 *
 * Disposable local PostgreSQL only. Every amount moves in the SANDBOX wallet (the commercial ledger
 * with no provider): no money moves. Each campaign turn goes through the app's own HTTP route.
 *
 *  FR-01 the rule's arithmetic: whole days left only, never more than the run, never more than was
 *        charged, and the return goes back to paid and promotional credit in the shares they paid.
 *  FR-02 which sales carry the rule: a fixed Jassim Ads campaign paid from the wallet does; a per-click
 *        budget, a bundle unit, a legacy featured or VIP purchase and a product marked NO_REFUND keep
 *        their own terms.
 *  FR-03 before «موافق», the fixed quote tells the seller that stopping early returns the whole days
 *        left; the paid campaign records that term on the campaign and on its charge.
 *  FR-04 the stop question names the amount that would return now; the confirmed stop returns exactly
 *        the whole days left (six of seven, on the first day) as one REFUND that reverses the purchase,
 *        and the ledger reconciles.
 *  FR-05 a second stop returns nothing more: one refund per purchase.
 *  FR-06 mid-run, part of a day is not a day; with less than one whole day left nothing returns.
 *  FR-07 a campaign sold without the term (a product marked NO_REFUND) keeps its terms: the quote
 *        does not promise it, and the stop returns nothing and says so. The sold term cannot be
 *        rewritten afterwards: the database refuses a change to the campaign's refund snapshot.
 *  FR-08 a store campaign stopped early returns its whole days left too, once.
 *  FR-09 a per-click campaign's stop says how much of its unspent budget returned, never «لا يعيد».
 *  FR-10 the commercial checkout's review shows the same term before payment, and its cancel returns
 *        the whole days left.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessProfiles, commercialAccounts, commercialLedger, db, listingPromotions, offers, pool, promotionProducts, storePromotions } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { readAdWallet } from "../src/lib/ads/ad-wallet";
import * as unusedDays from "../src/lib/ads/unused-days-refund";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { changePromotion, commercialProductView, purchaseCommercialProduct, reviewCommercialPurchase } from "../src/lib/promotions";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;
const run = randomUUID().slice(0, 5);
const DAY = 86_400_000;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_680_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Fr-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsRefund ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function publish(seller: Actor, title: string, price: string) {
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} — بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: price,
      inventoryMode: "LIMITED",
      availableQuantity: 2,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  const raw = await response.text();
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5));
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

const entriesOf = (userId: string, entryType: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, entryType)));
async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `fr-test-${randomUUID()}` });
  const captured = await simulateTopupCapture({ userId, market, topupId: intent.id });
  assert.equal(captured.credited, true);
}
async function available(userId: string) {
  const wallet = await readAdWallet(userId, market);
  assert.equal(wallet.status, "AVAILABLE");
  return wallet.status === "AVAILABLE" ? wallet.availableMinor : -1;
}
async function reconciles(userId: string) {
  const [acct] = await db.select().from(commercialAccounts).where(and(eq(commercialAccounts.userId, userId), eq(commercialAccounts.marketId, market.id)));
  assert.equal((await reconcileAccount(acct!.id)).matches, true, "the ledger sums equal the account");
}
/** A 7-day Product Boost (4 JOD) paid from the wallet through the conversation. */
async function paidBoost(seller: Actor, title: string) {
  const listing = await publish(seller, title, "180.000");
  const conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بدي بوست")).status, 200);
  const quoted = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(quoted.status, 200, quoted.raw);
  assert.equal(quoted.card?.price?.totalMinor, 4_000, quoted.raw);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.body);
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing));
  assert.ok(row, "the paid campaign exists");
  return { listing, conv, quoted, row: row! };
}
async function stop(actor: Actor) {
  const conv = await conversation(actor);
  const ask = await turn(actor, conv, "أوقف الحملة");
  assert.equal(ask.status, 200, ask.raw);
  const done = await turn(actor, conv, "نعم أوقفها");
  assert.equal(done.status, 200, done.raw);
  return { ask, done };
}

test("FR-01 whole days left only, never more than charged, back in the shares that paid", () => {
  const { fullDaysLeft, unusedDaysAmount, refundShares } = unusedDays;
  const now = new Date("2026-12-18T12:00:00Z");
  assert.equal(fullDaysLeft(new Date(now.getTime() + 5.5 * DAY), 7, now), 5, "part of a day is not a whole day");
  assert.equal(fullDaysLeft(new Date(now.getTime() + 7 * DAY), 7, now), 7, "a run not yet used returns every day");
  assert.equal(fullDaysLeft(new Date(now.getTime() + 9 * DAY), 7, now), 7, "never more days than the run");
  assert.equal(fullDaysLeft(new Date(now.getTime() + 0.9 * DAY), 7, now), 0);
  assert.equal(fullDaysLeft(new Date(now.getTime() - DAY), 7, now), 0, "an ended run returns nothing");
  assert.equal(unusedDaysAmount(4_000, 7, 5), 2_857, "rounded down to the smallest unit");
  assert.equal(unusedDaysAmount(4_000, 7, 7), 4_000);
  assert.equal(unusedDaysAmount(4_000, 7, 0), 0);
  assert.deepEqual(refundShares({ paidMinor: 4_000, promoMinor: 0 }, 2_857), { paid: 2_857, promo: 0 });
  assert.deepEqual(refundShares({ paidMinor: 0, promoMinor: 4_000 }, 2_857), { paid: 0, promo: 2_857 });
  assert.deepEqual(refundShares({ paidMinor: 1_000, promoMinor: 3_000 }, 2_000), { paid: 500, promo: 1_500 });
  const odd = refundShares({ paidMinor: 1_001, promoMinor: 2_999 }, 2_857);
  assert.equal(odd.paid + odd.promo, 2_857, "the shares add up to the refund exactly");
  assert.ok(odd.paid <= 1_001 && odd.promo <= 2_999, "neither share returns more than it paid");
});

test("FR-02 which sales carry the rule", () => {
  const { soldRefundPolicy, UNUSED_DAYS_TO_CREDIT } = unusedDays;
  const fixed = { chargingMode: "FIXED", productType: "PRODUCT_BOOST", refundPolicy: "NON_REFUNDABLE_ON_ACTIVATION" };
  assert.equal(UNUSED_DAYS_TO_CREDIT, "UNUSED_DAYS_TO_CREDIT");
  assert.equal(soldRefundPolicy(fixed, "WALLET"), UNUSED_DAYS_TO_CREDIT);
  assert.equal(soldRefundPolicy({ ...fixed, productType: "STORE_BOOST" }, "WALLET"), UNUSED_DAYS_TO_CREDIT);
  assert.equal(soldRefundPolicy({ ...fixed, productType: "DEMAND_CAPTURE" }, "WALLET"), UNUSED_DAYS_TO_CREDIT);
  assert.equal(soldRefundPolicy({ ...fixed, chargingMode: "PREPAID_BUDGET", refundPolicy: "RELEASE_UNUSED_BUDGET" }, "WALLET"), "RELEASE_UNUSED_BUDGET");
  assert.equal(soldRefundPolicy(fixed, "BUNDLE_UNIT"), "NON_REFUNDABLE_ON_ACTIVATION", "a bundle unit was not bought with this charge");
  for (const productType of ["FEATURED_LISTING", "VIP_LISTING", "REFRESH_LISTING", "PROMOTION_BUNDLE"])
    assert.equal(soldRefundPolicy({ ...fixed, productType }, "WALLET"), "NON_REFUNDABLE_ON_ACTIVATION", productType);
  assert.equal(soldRefundPolicy({ ...fixed, refundPolicy: "NO_REFUND" }, "WALLET"), "NO_REFUND", "a product marked NO_REFUND keeps it");
});

let seller: Actor;
let boost: Awaited<ReturnType<typeof paidBoost>>;
test("FR-03 the quote states the term before «موافق»; the paid campaign records it", async () => {
  seller = await account("seller");
  await topUp(seller.id, 10_000);
  boost = await paidBoost(seller, `شاشة ${run}`);
  assert.match(boost.quoted.body, /إن أوقفت الحملة قبل نهايتها تعود الأيام الكاملة المتبقية إلى رصيد محفظة الإعلانات/, boost.quoted.body);
  assert.equal(boost.row.refundPolicySnapshot, "UNUSED_DAYS_TO_CREDIT");
  const [purchase] = await entriesOf(seller.id, "PROMOTION_PURCHASE");
  assert.equal(purchase!.promotionId, boost.row.id);
  assert.equal((purchase!.metadata as { refundPolicy?: string }).refundPolicy, "UNUSED_DAYS_TO_CREDIT", "the charge records the term it was sold with");
  assert.equal(await available(seller.id), 6_000);
});

test("FR-04 the stop names the amount, and returns exactly the whole days left once", async () => {
  // Stopped on its first day: six whole days of seven are left, floor(4000 × 6 / 7) = 3428.
  const { ask, done } = await stop(seller);
  assert.match(ask.body, /3\.428 JOD/, ask.body);
  assert.doesNotMatch(ask.body, /لا يعيد أي مبلغ/, ask.body);
  assert.match(done.body, /أوقفت/, done.body);
  assert.match(done.body, /عاد إلى رصيد محفظة الإعلانات 3\.428 JOD/, done.body);
  const [purchase] = await entriesOf(seller.id, "PROMOTION_PURCHASE");
  const refunds = await entriesOf(seller.id, "REFUND");
  assert.equal(refunds.length, 1);
  assert.deepEqual(
    [refunds[0]!.amountMinor, refunds[0]!.paidDeltaMinor, refunds[0]!.promoDeltaMinor, refunds[0]!.spentDeltaMinor, refunds[0]!.reversesEntryId, refunds[0]!.promotionId],
    [3_428, 3_428, 0, -3_428, purchase!.id, boost.row.id],
  );
  assert.equal((refunds[0]!.metadata as { daysLeft?: number }).daysLeft, 6);
  assert.equal(await available(seller.id), 6_000 + 3_428);
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, boost.row.id));
  assert.equal(row!.status, "CANCELLED");
  await reconciles(seller.id);
});

test("FR-05 a second stop returns nothing more", async () => {
  const again = await stop(seller);
  assert.doesNotMatch(again.done.body, /عاد إلى رصيد/, again.done.body);
  const repeated = await changePromotion({ actorId: seller.id, market, promotionId: boost.row.id, action: "CANCEL" });
  assert.equal(repeated.changed, false);
  assert.equal((await entriesOf(seller.id, "REFUND")).length, 1, "one refund per purchase");
  assert.equal(await available(seller.id), 6_000 + 3_428);
  // Even called directly, the refund of one purchase is posted once.
  const direct = await db.transaction((tx) => unusedDays.refundUnusedDays(tx, { kind: "LISTING", id: boost.row.id, now: new Date() }));
  assert.equal(direct.refundedMinor, 0);
  assert.equal((await entriesOf(seller.id, "REFUND")).length, 1);
  await reconciles(seller.id);
});

test("FR-06 mid-run part of a day is not a day; less than one whole day left returns nothing", async () => {
  const mid = await account("mid");
  await topUp(mid.id, 10_000);
  const first = await paidBoost(mid, `سماعة ${run}`);
  // A day and a half into the run: five and a half days left, five whole days, floor(4000 × 5 / 7).
  const midRun = await changePromotion({ actorId: mid.id, market, promotionId: first.row.id, action: "CANCEL", now: new Date(first.row.startsAt.getTime() + 1.5 * DAY) });
  assert.deepEqual([midRun.changed, midRun.returnedMinor], [true, 2_857]);
  const second = await paidBoost(mid, `ميكروفون ${run}`);
  // Four fifths of the last day left: no whole day, nothing returns.
  const late = await changePromotion({ actorId: mid.id, market, promotionId: second.row.id, action: "CANCEL", now: new Date(second.row.expiresAt.getTime() - 0.8 * DAY) });
  assert.deepEqual([late.changed, late.returnedMinor], [true, 0]);
  const refunds = await entriesOf(mid.id, "REFUND");
  assert.deepEqual(refunds.map((entry) => [entry.amountMinor, entry.promotionId]), [[2_857, first.row.id]]);
  assert.equal(await available(mid.id), 10_000 - 8_000 + 2_857);
  await reconciles(mid.id);
});

test("FR-07 a campaign sold without the term keeps its terms, and the term cannot be rewritten", async () => {
  const older = await account("older");
  await topUp(older.id, 10_000);
  const [product] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, market.id), eq(promotionProducts.placement, "PRODUCT_BOOST"), eq(promotionProducts.durationDays, 7), eq(promotionProducts.chargingMode, "FIXED")));
  assert.ok(product, "the 7-day Product Boost");
  const before = product!.refundPolicy;
  let paid: Awaited<ReturnType<typeof paidBoost>>;
  try {
    await db.update(promotionProducts).set({ refundPolicy: "NO_REFUND" }).where(eq(promotionProducts.id, product!.id));
    paid = await paidBoost(older, `كاميرا ${run}`);
  } finally {
    await db.update(promotionProducts).set({ refundPolicy: before }).where(eq(promotionProducts.id, product!.id));
  }
  assert.doesNotMatch(paid.quoted.body, /تعود الأيام الكاملة المتبقية/, "the quote promises no refund it will not give");
  assert.equal(paid.row.refundPolicySnapshot, "NO_REFUND");
  // The sold term is part of the campaign's contract: the database refuses to rewrite it.
  await assert.rejects(
    db.update(listingPromotions).set({ refundPolicySnapshot: "UNUSED_DAYS_TO_CREDIT" }).where(eq(listingPromotions.id, paid.row.id)),
  );
  const { ask, done } = await stop(older);
  assert.match(ask.body, /لا يعود أي مبلغ/, ask.body);
  assert.match(done.body, /أوقفت/, done.body);
  assert.match(done.body, /لم يعد أي مبلغ إلى رصيدك/, done.body);
  assert.equal((await entriesOf(older.id, "REFUND")).length, 0);
  assert.equal(await available(older.id), 6_000);
});

test("FR-08 a store campaign stopped early returns its whole days left, once", async () => {
  const owner = await account("store");
  await publish(owner, `منتج متجر ${run}`, "90.000");
  const reviewer = await account("store-reviewer");
  const storeId = randomUUID();
  await db.insert(businessProfiles).values({
    id: storeId,
    ownerUserId: owner.id,
    marketId: "JO",
    displayName: `متجر النور ${run}`,
    normalizedName: `store-${storeId}`,
    categoryKey: "OTHER",
    legalName: "Synthetic Store",
    legalForm: "COMPANY",
    verificationStatus: "VERIFIED",
    verifiedAt: new Date(),
    verifiedBy: reviewer.id,
    publicationStatus: "PUBLISHED",
    idempotencyKey: randomUUID(),
  });
  await topUp(owner.id, 20_000);
  const conv = await conversation(owner);
  assert.equal((await turn(owner, conv, "أريد ترويج متجر")).status, 200);
  const quoted = await turn(owner, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(quoted.card?.price?.totalMinor, 8_000, quoted.raw);
  assert.match(quoted.body, /تعود الأيام الكاملة المتبقية إلى رصيد محفظة الإعلانات/, quoted.body);
  const approved = await turn(owner, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.body);
  const [row] = await db.select().from(storePromotions).where(eq(storePromotions.businessId, storeId));
  const [purchase] = await entriesOf(owner.id, "PROMOTION_PURCHASE");
  assert.equal((purchase!.metadata as { refundPolicy?: string }).refundPolicy, "UNUSED_DAYS_TO_CREDIT");
  // Stopped on its first day: six whole days of seven, floor(8000 × 6 / 7) = 6857.
  const { ask, done } = await stop(owner);
  assert.match(ask.body, /6\.857 JOD/, ask.body);
  assert.match(done.body, /عاد إلى رصيد محفظة الإعلانات 6\.857 JOD/, done.body);
  const refunds = await entriesOf(owner.id, "REFUND");
  assert.equal(refunds.length, 1);
  assert.deepEqual([refunds[0]!.amountMinor, refunds[0]!.reversesEntryId], [6_857, purchase!.id]);
  assert.equal((refunds[0]!.metadata as { storePromotionId?: string }).storePromotionId, row!.id);
  assert.equal(await available(owner.id), 12_000 + 6_857);
  const [stopped] = await db.select().from(storePromotions).where(eq(storePromotions.id, row!.id));
  assert.equal(stopped!.status, "CANCELLED");
  await stop(owner);
  assert.equal((await entriesOf(owner.id, "REFUND")).length, 1, "a second stop returns nothing more");
  await reconciles(owner.id);
});

test("FR-09 a per-click campaign's stop says how much unspent budget returned", async () => {
  const clicker = await account("clicks");
  await publish(clicker, `خلاط ${run}`, "40.000");
  await topUp(clicker.id, 20_000);
  const conv = await conversation(clicker);
  const first = await turn(clicker, conv, "جاسم، أريد أن أروج بضاعتي");
  if (!first.card) assert.equal((await turn(clicker, conv, "الأول")).status, 200);
  assert.equal((await turn(clicker, conv, "بطاقة سياقية داخل المحادثة")).status, 200);
  const quoted = await turn(clicker, conv, "لمدة ثلاثة أيام");
  assert.equal(quoted.card?.budget?.status, "SUFFICIENT", quoted.raw);
  assert.doesNotMatch(quoted.body, /تعود الأيام الكاملة المتبقية/, "a click budget has its own term");
  const approved = await turn(clicker, conv, "موافق");
  assert.match(approved.body, /حجزتُ 6 JOD/, approved.body);
  const { ask, done } = await stop(clicker);
  assert.doesNotMatch(ask.body, /لا يعيد أي مبلغ/, ask.body);
  assert.match(ask.body, /6 JOD/, ask.body);
  assert.match(done.body, /عاد إلى رصيد محفظة الإعلانات 6 JOD/, done.body);
  assert.equal((await entriesOf(clicker.id, "REFUND")).length, 0, "a click budget is released, not refunded");
  assert.equal(await available(clicker.id), 20_000);
  await reconciles(clicker.id);
});

test("FR-10 the commercial checkout shows the term before payment and its cancel returns the days", async () => {
  const buyer = await account("checkout");
  const listing = await publish(buyer, `طابعة ${run}`, "60.000");
  await topUp(buyer.id, 10_000);
  const [product] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, "dev-demand-7d-JO"));
  assert.ok(product, "the approved catalog holds the 7-day Go Sell package");
  assert.equal(commercialProductView(product!, market).refundPolicyLabel, "إن أوقفت الحملة قبل نهايتها تعود الأيام الكاملة المتبقية إلى رصيد محفظة الإعلانات");
  const review = await reviewCommercialPurchase({ actorId: buyer.id, market, productId: product!.id, listingId: listing });
  assert.equal(review.refundNote, "إن أوقفت الحملة قبل نهايتها تعود الأيام الكاملة المتبقية إلى رصيد محفظة الإعلانات");
  const bought = await purchaseCommercialProduct({ actorId: buyer.id, market, productId: product!.id, listingId: listing, idempotencyKey: `fr10-${run}` });
  const promotionId = (bought as { promotion?: { id: string } }).promotion?.id ?? (bought as { promotionId?: string }).promotionId;
  assert.ok(promotionId, JSON.stringify(bought));
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId!));
  assert.equal(row!.refundPolicySnapshot, "UNUSED_DAYS_TO_CREDIT");
  // Three and a half days in: three whole days left, floor(4000 × 3 / 7) = 1714.
  const cancelled = await changePromotion({ actorId: buyer.id, market, promotionId: row!.id, action: "CANCEL", now: new Date(row!.startsAt.getTime() + 3.5 * DAY) });
  assert.equal(cancelled.changed, true);
  assert.equal(cancelled.returnedMinor, 1_714);
  const refunds = await entriesOf(buyer.id, "REFUND");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0]!.amountMinor, 1_714);
  assert.equal(await available(buyer.id), 6_000 + 1_714);
  await reconciles(buyer.id);
});
