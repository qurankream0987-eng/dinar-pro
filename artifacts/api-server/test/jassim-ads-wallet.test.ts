/**
 * Jassim Ads — the independent ad wallet, through the real conversation route (2026-12-15).
 *
 * Disposable local PostgreSQL only. Every amount moves in the SANDBOX wallet (the existing
 * commercial ledger with the test-only payment adapter): no provider is configured and no money
 * moves. Each campaign turn goes through the same HTTP route the app uses.
 *
 *  W-01 the wallet's three states: WALLET_OPERATIONAL, PROVIDER_NOT_CONFIGURED, GATEWAY_INTEGRATION_READY.
 *  W-02 with no credit, the quote shows the real shortfall and «موافق» charges nothing and creates nothing.
 *  W-03 after a sandbox top-up, «موافق» charges the catalog price once and writes one delivery row;
 *       the ledger reconciles with the account.
 *  W-04 a second «موافق» on the same draft does not charge again.
 *  W-05 a new draft for the same product and placement is refused as a duplicate, with no charge.
 *  W-06 merchant authorisation is not creative approval: the paid campaign is not served in search
 *       until a reviewer approves it, and the organic results never change.
 *  W-07 another seller cannot pay for, or read the wallet of, this seller's listing.
 *  W-08 a catalog price changed between the quote and «موافق» is not charged: the seller is told the
 *       new price and asked again; the next «موافق» pays the price shown.
 *  W-09 a retried authorisation returns the campaign it already paid for, even after the product was
 *       withdrawn, and never charges twice.
 *  W-10 a paused campaign on the same listing and placement is a duplicate: a clean refusal, no charge.
 *  W-11 a catalog price outside its effective dates when «موافق» arrives is not charged.
 *  W-12 a retried authorisation names the campaign's current state (a paused campaign is not "live").
 *  W-13 a store owner's «موافق» pays a store boost from the wallet once; the store card serves.
 *  W-14 a second «موافق» on the paid store draft does not charge again.
 *  W-15 a store payment is refused for another owner's store, a listing-only placement, a live
 *       duplicate and a short wallet, and charges nothing; a retry returns the paid campaign.
 *  W-16 «جاسم روح بيع لي» picked from the Go Sell plan is paid from the same wallet once.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessProfiles, commercialAccounts, commercialLedger, db, listingPromotions, offers, pool, promotionCampaigns, promotionProducts, storePromotions } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { adWalletStatus, payCampaignFromWallet, readAdWallet } from "../src/lib/ads/ad-wallet";
// Store payment is read through the module, so the tests above still run where it does not exist.
import * as adWallet from "../src/lib/ads/ad-wallet";
import { servingStoreItems } from "../src/lib/promotion-campaigns";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { decideCreativeReview, loadCreativeReview } from "../src/lib/ads/ad-review-store";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;
const run = randomUUID().slice(0, 5);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.19.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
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
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ad-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsWallet ${label}`,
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

const promotionsOf = (listingId: string) => db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listingId));
const purchasesOf = (userId: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, "PROMOTION_PURCHASE")));
async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `wallet-test-${randomUUID()}` });
  const captured = await simulateTopupCapture({ userId, market, topupId: intent.id });
  assert.equal(captured.credited, true);
}
/** Opens a draft for the seller's single listing on the Product Boost slot for 7 days (4 JOD). */
async function boostDraft(seller: Actor, title: string) {
  const conv = await conversation(seller);
  // The seller has one published product, so «أروج بضاعتي» opens it with no re-entry.
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  assert.ok(first.raw.includes(title) || first.card?.subject?.id, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بدي بوست")).status, 200);
  const opened = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(opened.status, 200, opened.raw);
  return { conv, opened };
}

const seller = await account("seller");
const thief = await account("other");
const listing = await publish(seller, `مكيف سبليت ${run}`, "180.000");

test("W-01 the wallet reports its three states and runs in sandbox only", () => {
  assert.deepEqual(adWalletStatus(), {
    wallet: "WALLET_OPERATIONAL",
    provider: "PROVIDER_NOT_CONFIGURED",
    gateway: "GATEWAY_INTEGRATION_READY",
    mode: "SANDBOX",
  });
  // An environment variable alone never reports a provider: none is registered in this release.
  const saved = { payments: process.env.DINAR_JASSIM_ADS_PAYMENTS, provider: process.env.DINAR_ADS_WALLET_PROVIDER };
  try {
    process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
    process.env.DINAR_ADS_WALLET_PROVIDER = "any-provider";
    assert.equal(adWalletStatus().provider, "PROVIDER_NOT_CONFIGURED");
  } finally {
    if (saved.payments === undefined) delete process.env.DINAR_JASSIM_ADS_PAYMENTS;
    else process.env.DINAR_JASSIM_ADS_PAYMENTS = saved.payments;
    delete process.env.DINAR_ADS_WALLET_PROVIDER;
  }
});

test("W-02 with no credit the quote shows the shortfall and approval charges nothing", async () => {
  const before = await readAdWallet(seller.id, market);
  assert.deepEqual(before.status === "AVAILABLE" && [before.availableMinor, before.heldMinor], [0, 0]);
  const { conv, opened } = await boostDraft(seller, `مكيف سبليت ${run}`);
  assert.equal(opened.card?.subject?.id, listing, opened.raw);
  assert.equal(opened.card?.slot?.key, "BOOST", opened.raw);
  assert.equal(opened.card?.days, 7);
  assert.equal(opened.card?.price?.totalMinor, 4_000, "7 days of Product Boost is 4 JOD");
  assert.equal(opened.card?.budget?.status, "INSUFFICIENT", opened.raw);
  assert.equal(opened.card?.budget?.shortfallMinor, 4_000);
  assert.match(opened.body, /الرصيد لا يكفي: ينقص 4/);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.notEqual(approved.card?.payment?.state, "WALLET_CHARGED");
  assert.equal((await promotionsOf(listing)).length, 0, "no delivery row without payment");
  assert.equal((await purchasesOf(seller.id)).length, 0, "no charge");
});

let paidConv = "";
test("W-03 after a sandbox top-up, approval charges the catalog price once", async () => {
  await topUp(seller.id, 10_000);
  const { conv, opened } = await boostDraft(seller, `مكيف سبليت ${run}`);
  paidConv = conv;
  assert.equal(opened.card?.budget?.status, "SUFFICIENT", opened.raw);
  assert.notEqual(opened.card?.state, "ACTIVE", "a quote alone never activates");
  assert.equal((await promotionsOf(listing)).length, 0);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  assert.match(approved.body, /خصمتُ 4 JOD من رصيدك التجريبي/);
  assert.match(approved.body, /لا تنتقل أموال حقيقية/);
  assert.match(approved.body, /المتاح الآن 6 JOD/);
  const rows = await promotionsOf(listing);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.placementSnapshot, "PRODUCT_BOOST");
  assert.equal(rows[0]!.productTypeSnapshot, "PRODUCT_BOOST");
  assert.equal(rows[0]!.priceMinorSnapshot, 4_000);
  assert.equal(rows[0]!.paymentStatus, "BALANCE_CHARGED");
  assert.equal(rows[0]!.paymentSource, "COMMERCIAL_BALANCE");
  assert.equal(rows[0]!.paymentMode, "DEVELOPMENT_SIMULATED");
  const purchases = await purchasesOf(seller.id);
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0]!.amountMinor, 4_000);
  assert.equal(purchases[0]!.promotionId, rows[0]!.id);
  const wallet = await readAdWallet(seller.id, market);
  assert.deepEqual(wallet.status === "AVAILABLE" && [wallet.availableMinor, wallet.spentMinor], [6_000, 4_000]);
  const [acct] = await db.select().from(commercialAccounts).where(and(eq(commercialAccounts.userId, seller.id), eq(commercialAccounts.marketId, market.id)));
  assert.equal((await reconcileAccount(acct!.id)).matches, true, "the ledger sums equal the account");
});

test("W-04 a second approval of the same draft does not charge again", async () => {
  const again = await turn(seller, paidConv, "موافق");
  assert.equal(again.status, 200, again.raw);
  assert.equal(again.card?.payment?.state, "WALLET_CHARGED");
  assert.match(again.body, /مدفوعة من قبل/);
  assert.equal((await promotionsOf(listing)).length, 1);
  assert.equal((await purchasesOf(seller.id)).length, 1);
  const wallet = await readAdWallet(seller.id, market);
  assert.equal(wallet.status === "AVAILABLE" && wallet.availableMinor, 6_000);
});

test("W-05 a new draft for the same product and placement is refused as a duplicate", async () => {
  const { conv } = await boostDraft(seller, `مكيف سبليت ${run}`);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.notEqual(approved.card?.payment?.state, "WALLET_CHARGED");
  assert.match(approved.body, /حملة قائمة|مكررة/);
  assert.equal((await promotionsOf(listing)).length, 1);
  assert.equal((await purchasesOf(seller.id)).length, 1);
});

test("W-06 authorisation is not creative approval: search serves it only after a reviewer approves", async () => {
  const review = await loadCreativeReview(listing);
  assert.ok(review, "the creative was recorded for a reviewer before payment");
  assert.notEqual(review!.state, "APPROVED");
  const options = { search: `مكيف سبليت ${run}`, conversational: true };
  const waiting = await searchMarketplaceListingsSplit(market, options);
  assert.ok(!waiting.sponsored.some((row) => row.id === listing), "not served while under review");
  assert.ok(waiting.organic.some((row) => row.id === listing), "the organic result is untouched");
  if (review!.state === "SUBMITTED") assert.equal((await decideCreativeReview({ listingId: listing, event: { type: "START_REVIEW", actorId: "reviewer-1", actorRole: "REVIEWER" } })).ok, true);
  const decided = await decideCreativeReview({ listingId: listing, event: { type: "APPROVE", actorId: "reviewer-1", actorRole: "REVIEWER" } });
  assert.equal(decided.ok, true, JSON.stringify(decided));
  const served = await searchMarketplaceListingsSplit(market, options);
  const ad = served.sponsored.find((row) => row.id === listing);
  assert.ok(ad, "served in the labelled sponsored unit after approval");
  assert.equal(ad!.sponsoredPlacement, "PRODUCT_BOOST");
  assert.deepEqual(served.organic.map((row) => row.id), waiting.organic.map((row) => row.id), "organic order unchanged");
});

test("W-07 another seller cannot pay for this listing or read this wallet", async () => {
  await topUp(thief.id, 10_000);
  const paid = await payCampaignFromWallet({ actorId: thief.id, market, listingId: listing, productId: "dev-product_boost-14d-JO", idempotencyKey: `steal-${run}` });
  assert.equal(paid.status, "REFUSED");
  assert.equal(paid.status === "REFUSED" && paid.code, "NOT_ELIGIBLE");
  assert.equal((await purchasesOf(thief.id)).length, 0);
  const theirs = await readAdWallet(thief.id, market);
  assert.equal(theirs.status === "AVAILABLE" && theirs.availableMinor, 10_000, "each seller reads only their own wallet");
});

const BOOST_7D = "dev-product_boost-7d-JO";
const BOOST_14D = "dev-product_boost-14d-JO";

test("W-08 a price changed since the quote is not charged; the seller is asked again", async () => {
  const buyer = await account("price-change");
  const title = `غسالة أطباق ${run}`;
  const own = await publish(buyer, title, "150.000");
  await topUp(buyer.id, 10_000);
  const { conv, opened } = await boostDraft(buyer, title);
  assert.equal(opened.card?.price?.totalMinor, 4_000, opened.raw);
  const [product] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, BOOST_7D));
  await db.update(promotionProducts).set({ priceMinor: 5_000 }).where(eq(promotionProducts.id, BOOST_7D));
  try {
    const approved = await turn(buyer, conv, "موافق");
    assert.equal(approved.status, 200, approved.raw);
    assert.notEqual(approved.card?.payment?.state, "WALLET_CHARGED", approved.body);
    assert.match(approved.body, /تغيّر سعر هذا الموضع منذ عرضته عليك/, approved.body);
    assert.match(approved.body, /5 JOD/, approved.body);
    assert.equal((await purchasesOf(buyer.id)).length, 0, "nothing charged at a price the seller did not see");
    assert.equal((await promotionsOf(own)).length, 0);
    const again = await turn(buyer, conv, "موافق");
    assert.equal(again.card?.payment?.state, "WALLET_CHARGED", again.body);
    const purchases = await purchasesOf(buyer.id);
    assert.equal(purchases.length, 1);
    assert.equal(purchases[0]!.amountMinor, 5_000, "the price the seller saw before the second «موافق»");
  } finally {
    await db.update(promotionProducts).set({ priceMinor: product!.priceMinor }).where(eq(promotionProducts.id, BOOST_7D));
  }
});

let replayListing = "";
let replaySeller: Actor;
test("W-09 a retried authorisation returns its campaign even after the product was withdrawn", async () => {
  replaySeller = await account("replay");
  replayListing = await publish(replaySeller, `ثلاجة صغيرة ${run}`, "200.000");
  await topUp(replaySeller.id, 10_000);
  const key = `w09-${run}`;
  const first = await payCampaignFromWallet({ actorId: replaySeller.id, market, listingId: replayListing, productId: BOOST_14D, idempotencyKey: key });
  assert.equal(first.status, "PAID", JSON.stringify(first));
  await db.update(promotionProducts).set({ enabled: false }).where(eq(promotionProducts.id, BOOST_14D));
  try {
    const retried = await payCampaignFromWallet({ actorId: replaySeller.id, market, listingId: replayListing, productId: BOOST_14D, idempotencyKey: key });
    assert.equal(retried.status, "PAID", `a retry of a paid authorisation is not told that nothing was charged: ${JSON.stringify(retried)}`);
    assert.equal(retried.status === "PAID" && retried.created, false);
    assert.equal(retried.status === "PAID" && retried.promotionId, first.status === "PAID" && first.promotionId);
  } finally {
    await db.update(promotionProducts).set({ enabled: true }).where(eq(promotionProducts.id, BOOST_14D));
  }
  assert.equal((await purchasesOf(replaySeller.id)).length, 1, "one charge");
});

test("W-10 a paused campaign on the same listing and placement is refused as a duplicate", async () => {
  await db.update(listingPromotions).set({ status: "PAUSED", pausedAt: new Date() }).where(eq(listingPromotions.listingId, replayListing));
  const second = await payCampaignFromWallet({ actorId: replaySeller.id, market, listingId: replayListing, productId: BOOST_7D, idempotencyKey: `w10-${run}` }).catch((error) => ({
    status: "THREW" as const,
    message: String((error as Error)?.message ?? error),
  }));
  assert.equal(second.status, "REFUSED", JSON.stringify(second));
  assert.equal(second.status === "REFUSED" && second.code, "ALREADY_LIVE");
  assert.equal((await purchasesOf(replaySeller.id)).length, 1, "no second charge");
});

test("W-12 a retried authorisation reports the campaign as it is now: paused is not told it is live", async () => {
  // W-10 paused this listing's campaign; the W-09 authorisation is retried.
  const retried = await payCampaignFromWallet({ actorId: replaySeller.id, market, listingId: replayListing, productId: BOOST_14D, idempotencyKey: `w09-${run}` });
  assert.equal(retried.status, "PAID", JSON.stringify(retried));
  assert.equal((retried as any).created, false);
  assert.equal((retried as any).campaignStatus, "PAUSED", "the replay names the campaign's current state");
  assert.equal((await purchasesOf(replaySeller.id)).length, 1, "no second charge");
});

test("W-11 a catalog price outside its effective dates is not charged", async () => {
  const late = await account("late");
  const lateListing = await publish(late, `غسالة ${run}`, "150.000");
  await topUp(late.id, 10_000);
  const [before] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, BOOST_14D));
  const now = new Date();
  try {
    for (const [label, dates] of [
      ["expired", { effectiveFrom: null, effectiveTo: new Date(now.getTime() - 60_000) }],
      ["not yet", { effectiveFrom: new Date(now.getTime() + 60_000), effectiveTo: null }],
    ] as const) {
      await db.update(promotionProducts).set(dates).where(eq(promotionProducts.id, BOOST_14D));
      const paid = await payCampaignFromWallet({ actorId: late.id, market, listingId: lateListing, productId: BOOST_14D, idempotencyKey: `w11-${label}-${run}`, now });
      assert.equal(paid.status, "REFUSED", `${label}: ${JSON.stringify(paid)}`);
      assert.equal(paid.status === "REFUSED" && paid.code, "PRODUCT_CHANGED");
    }
  } finally {
    await db.update(promotionProducts).set({ effectiveFrom: before!.effectiveFrom, effectiveTo: before!.effectiveTo }).where(eq(promotionProducts.id, BOOST_14D));
  }
  assert.equal((await purchasesOf(late.id)).length, 0, "nothing charged");
  assert.equal((await promotionsOf(lateListing)).length, 0, "no campaign created");
});

// ─── Stores and «جاسم روح بيع لي» (2026-12-18) ──────────────────────────────────────────────────

const STORE_7D = "dev-store_boost-7d-JO";
const FEATURED_7D = "dev-featured_store-7d-JO";
let storeReviewer: Actor | undefined;
/** A published, verified store; its card shows the photo of one of its owner's products. */
async function openStore(owner: Actor, name: string) {
  await publish(owner, `منتج من ${name}`, "90.000");
  storeReviewer ??= await account("store-reviewer");
  const id = randomUUID();
  await db.insert(businessProfiles).values({
    id,
    ownerUserId: owner.id,
    marketId: "JO",
    displayName: name,
    normalizedName: `store-${id}`,
    categoryKey: "OTHER",
    legalName: "Synthetic Store",
    legalForm: "COMPANY",
    verificationStatus: "VERIFIED",
    verifiedAt: new Date(),
    verifiedBy: storeReviewer.id,
    publicationStatus: "PUBLISHED",
    idempotencyKey: randomUUID(),
  });
  return id;
}
const storeRowsOf = (businessId: string) => db.select().from(storePromotions).where(eq(storePromotions.businessId, businessId));

let storeOwner: Actor;
let storeId = "";
let storeConv = "";
test("W-13 a store owner's «موافق» pays a store boost from the wallet once, and the store card serves", async () => {
  storeOwner = await account("store");
  storeId = await openStore(storeOwner, `متجر الأمل ${run}`);
  await topUp(storeOwner.id, 20_000);
  storeConv = await conversation(storeOwner);
  assert.equal((await turn(storeOwner, storeConv, "أريد ترويج متجر")).status, 200);
  const opened = await turn(storeOwner, storeConv, "اجعل الحملة لمدة أسبوع");
  assert.equal(opened.status, 200, opened.raw);
  assert.equal(opened.card?.subject?.id, storeId, opened.raw);
  assert.equal(opened.card?.price?.totalMinor, 8_000, opened.raw);
  assert.equal((await storeRowsOf(storeId)).length, 0, "a quote alone writes nothing");
  const approved = await turn(storeOwner, storeConv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.body);
  assert.match(approved.body, /خصمتُ 8 JOD من رصيدك التجريبي/, approved.body);
  assert.match(approved.body, /لا تنتقل أموال حقيقية/);
  assert.match(approved.body, /المتاح الآن 12 JOD/, approved.body);
  const rows = await storeRowsOf(storeId);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0]!.productId, rows[0]!.placementSnapshot, rows[0]!.status, rows[0]!.paymentStatus, rows[0]!.priceMinorSnapshot, rows[0]!.durationDaysSnapshot, rows[0]!.sellerId],
    [STORE_7D, "STORE_BOOST", "ACTIVE", "PROVIDER_PAID", 8_000, 7, storeOwner.id],
  );
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, rows[0]!.campaignId));
  assert.deepEqual(
    [campaign!.subjectKind, campaign!.businessId, campaign!.listingId, campaign!.paymentProviderKey, campaign!.status, campaign!.totalMinor, campaign!.conversationId],
    ["STORE", storeId, null, "ADS_WALLET_SANDBOX", "ACTIVE", 8_000, storeConv],
  );
  const purchases = await purchasesOf(storeOwner.id);
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0]!.amountMinor, 8_000);
  assert.equal((purchases[0]!.metadata as { storePromotionId?: string })?.storePromotionId, rows[0]!.id, "the charge names the store placement it paid for");
  const wallet = await readAdWallet(storeOwner.id, market);
  assert.deepEqual(wallet.status === "AVAILABLE" && [wallet.availableMinor, wallet.spentMinor], [12_000, 8_000]);
  const [acct] = await db.select().from(commercialAccounts).where(and(eq(commercialAccounts.userId, storeOwner.id), eq(commercialAccounts.marketId, market.id)));
  assert.equal((await reconcileAccount(acct!.id)).matches, true, "the ledger sums equal the account");
  const viewer = await account("store-viewer");
  const served = await servingStoreItems("JO", "STORE_BOOST", new Date(), viewer.id);
  assert.ok(served.some((item) => item.row.id === rows[0]!.id), "the paid store card is served to another user");
});

test("W-14 a second «موافق» on the paid store draft does not charge again", async () => {
  const again = await turn(storeOwner, storeConv, "موافق");
  assert.equal(again.status, 200, again.raw);
  assert.equal(again.card?.payment?.state, "WALLET_CHARGED", again.body);
  assert.match(again.body, /مدفوعة من قبل/, again.body);
  assert.equal((await storeRowsOf(storeId)).length, 1);
  assert.equal((await purchasesOf(storeOwner.id)).length, 1);
});

test("W-15 a store payment is refused for another owner's store, a listing-only placement, a live duplicate and a short wallet", async () => {
  const other = await account("store-other");
  await topUp(other.id, 50_000);
  const stolen = await adWallet.payStoreCampaignFromWallet({ actorId: other.id, market, businessId: storeId, productId: FEATURED_7D, idempotencyKey: `w15-steal-${run}` });
  assert.equal(stolen.status === "REFUSED" && stolen.code, "NOT_ELIGIBLE", JSON.stringify(stolen));
  const own = await openStore(other, `متجر النخيل ${run}`);
  // D2: the promoted-products strip and Product Boost are for listings, never for a store.
  for (const productId of ["dev-top_bar-7d-JO", BOOST_7D]) {
    const wrong = await adWallet.payStoreCampaignFromWallet({ actorId: other.id, market, businessId: own, productId, idempotencyKey: `w15-${productId}-${run}` });
    assert.equal(wrong.status === "REFUSED" && wrong.code, "NOT_ELIGIBLE", `${productId}: ${JSON.stringify(wrong)}`);
  }
  assert.equal((await purchasesOf(other.id)).length, 0, "nothing charged for a refusal");
  const paid = await adWallet.payStoreCampaignFromWallet({ actorId: other.id, market, businessId: own, productId: FEATURED_7D, idempotencyKey: `w15-featured-${run}` });
  assert.equal(paid.status, "PAID", JSON.stringify(paid));
  assert.equal(paid.status === "PAID" && paid.amountMinor, 15_000);
  const duplicate = await adWallet.payStoreCampaignFromWallet({ actorId: other.id, market, businessId: own, productId: FEATURED_7D, idempotencyKey: `w15-featured-again-${run}` });
  assert.equal(duplicate.status === "REFUSED" && duplicate.code, "ALREADY_LIVE", JSON.stringify(duplicate));
  const retried = await adWallet.payStoreCampaignFromWallet({ actorId: other.id, market, businessId: own, productId: FEATURED_7D, idempotencyKey: `w15-featured-${run}` });
  assert.equal(retried.status, "PAID", JSON.stringify(retried));
  assert.equal(retried.status === "PAID" && retried.created, false);
  assert.equal(retried.status === "PAID" && retried.promotionId, paid.status === "PAID" && paid.promotionId);
  assert.equal((retried as { campaignStatus?: string }).campaignStatus, "ACTIVE");
  const charged = await purchasesOf(other.id);
  assert.deepEqual(charged.map((row) => row.amountMinor), [15_000], "one charge");
  const poor = await account("store-poor");
  const poorStore = await openStore(poor, `متجر الصغير ${run}`);
  await topUp(poor.id, 5_000);
  const short = await adWallet.payStoreCampaignFromWallet({ actorId: poor.id, market, businessId: poorStore, productId: STORE_7D, idempotencyKey: `w15-poor-${run}` });
  assert.equal(short.status === "REFUSED" && short.code, "INSUFFICIENT", JSON.stringify(short));
  assert.equal(short.status === "REFUSED" && short.shortfallMinor, 3_000);
  assert.equal((await purchasesOf(poor.id)).length, 0);
  assert.equal((await storeRowsOf(poorStore)).length, 0, "no campaign without payment");
});

test("W-16 «جاسم روح بيع لي» picked from the Go Sell plan is paid from the same wallet once", async () => {
  const goSeller = await account("go-sell");
  const title = `مكنسة روبوت ${run}`;
  const own = await publish(goSeller, title, "120.000");
  await topUp(goSeller.id, 10_000);
  const conv = await conversation(goSeller);
  const plan = await turn(goSeller, conv, "جاسم، أريد زبائن أكثر");
  assert.equal(plan.status, 200, plan.raw);
  assert.match(plan.body, /جاسم روح بيع لي/, plan.body);
  assert.equal((await turn(goSeller, conv, "روح بيع لي 7 أيام")).status, 200);
  // The packages are listed cheapest first: «الأول» is 7 days for 4 JOD.
  const review = await turn(goSeller, conv, "الأول");
  assert.equal(review.status, 200, review.raw);
  assert.match(review.body, /من رصيدك/, review.body);
  assert.match(review.body, /«تأكيد»/, review.body);
  assert.equal((await purchasesOf(goSeller.id)).length, 0, "the review charges nothing");
  const confirmed = await turn(goSeller, conv, "تأكيد");
  assert.equal(confirmed.status, 200, confirmed.raw);
  const purchases = await purchasesOf(goSeller.id);
  assert.equal(purchases.length, 1, confirmed.body);
  assert.equal(purchases[0]!.amountMinor, 4_000);
  const rows = await promotionsOf(own);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0]!.productId, rows[0]!.productTypeSnapshot, rows[0]!.status, rows[0]!.paymentStatus, rows[0]!.paymentSource, rows[0]!.priceMinorSnapshot],
    ["dev-demand-7d-JO", "DEMAND_CAPTURE", "ACTIVE", "BALANCE_CHARGED", "COMMERCIAL_BALANCE", 4_000],
  );
  assert.ok(rows[0]!.categoryIdSnapshot, "the listing's own category is kept on the campaign");
  assert.equal((await turn(goSeller, conv, "تأكيد")).status, 200);
  assert.equal((await purchasesOf(goSeller.id)).length, 1, "a second «تأكيد» charges nothing more");
  const wallet = await readAdWallet(goSeller.id, market);
  assert.equal(wallet.status === "AVAILABLE" && wallet.availableMinor, 6_000);
});
