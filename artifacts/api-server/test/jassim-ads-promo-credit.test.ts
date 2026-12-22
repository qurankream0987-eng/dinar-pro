/**
 * PR-A6: the ads wallet as non-cash promotional credit an admin grants. Disposable local PostgreSQL
 * only; no provider, no network, no money. The process runs as development for its fixtures and is
 * switched to a non-development NODE_ENV only around the wallet calls under test.
 *
 *  PC-01 development is unchanged: the wallet is SANDBOX and spends test credit as before.
 *  PC-02 outside development the wallet is off unless DINAR_AD_WALLET_MODE=promo_credit.
 *  PC-03 a grant needs an admin and a reason, and every grant is one ledger entry with its reason.
 *  PC-04 PROMO_CREDIT spends only granted credit: paid credit is never counted or charged; top-ups
 *        stay refused; a campaign is bought with no payment page; the ledger reconciles.
 *  PC-05 promotional credit never becomes money: a refund returns to the promotional bucket only,
 *        and the seller is told it is promotional credit that is not withdrawn.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { commercialAccounts, commercialLedger, db, pool, promotionProducts, users } from "@workspace/db";
import { account, publish, request, server } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { adWalletStatus, payCampaignFromWallet, readAdWallet, walletCopy } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { refundShares } from "../src/lib/ads/unused-days-refund";
import { marketFor } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_AD_WALLET_MODE;
after(async () => {
  server.close();
  await pool.end();
});

const DEV_ENV = process.env.NODE_ENV;
async function outsideDevelopment<T>(walletMode: string | undefined, fn: () => Promise<T>): Promise<T> {
  process.env.NODE_ENV = "production";
  if (walletMode) process.env.DINAR_AD_WALLET_MODE = walletMode;
  else delete process.env.DINAR_AD_WALLET_MODE;
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = DEV_ENV;
    delete process.env.DINAR_AD_WALLET_MODE;
  }
}

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const BOOST_14D = "dev-product_boost-14d-JO";
const BOOST_7D = "dev-product_boost-7d-JO";
const price = async (id: string) => (await db.select().from(promotionProducts).where(eq(promotionProducts.id, id)))[0]!.priceMinor;
const accountRow = async (userId: string) => (await db.select().from(commercialAccounts).where(and(eq(commercialAccounts.userId, userId), eq(commercialAccounts.marketId, "JO"))))[0]!;
async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `pc-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}

const admin = await account("pc-admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
const seller = await account("pc-seller");
const listing = await publish(seller, `مكيف ${randomUUID().slice(0, 4)}`, "300.000");
const grant = (actor: { cookie: string }, body: Record<string, unknown>) =>
  request("/admin/commercial-credits", "POST", { userId: seller.id, marketId: "JO", idempotencyKey: `g-${randomUUID()}`, ...body }, actor.cookie);

test("PC-01 development is unchanged: SANDBOX wallet and its wording", async () => {
  assert.equal(adWalletStatus().mode, "SANDBOX");
  const text = "بموافقتك خصمتُ 5 من رصيدك التجريبي (لا تنتقل أموال حقيقية).";
  assert.equal(walletCopy(text), text);
});

test("PC-02 outside development the wallet is off unless promo_credit is set", async () => {
  await outsideDevelopment(undefined, async () => {
    assert.equal(adWalletStatus().mode, "DISABLED");
    const paid = await payCampaignFromWallet({ actorId: seller.id, market, listingId: listing, productId: BOOST_7D, idempotencyKey: `pc02-${randomUUID()}` });
    assert.equal(paid.status === "REFUSED" && paid.code, "WALLET_SANDBOX_DISABLED");
  });
  await outsideDevelopment("cash", async () => assert.equal(adWalletStatus().mode, "DISABLED", "only the exact value turns it on"));
  await outsideDevelopment("promo_credit", async () => assert.equal(adWalletStatus().mode, "PROMO_CREDIT"));
});

test("PC-03 a grant needs an admin and a reason; each grant is one ledger entry with its reason", async () => {
  assert.equal((await grant(seller, { amountMajor: 50, reason: "هدية إطلاق" })).status, 403, "a seller cannot grant themself credit");
  assert.equal((await grant(admin, { amountMajor: 50 })).status, 400, "no reason, no grant");
  assert.equal((await grant(admin, { amountMajor: 50, reason: " " })).status, 400);
  const key = `g-${randomUUID()}`;
  const first = await grant(admin, { amountMajor: 5, reason: "هدية إطلاق", idempotencyKey: key });
  assert.equal(first.status, 201, first.raw);
  const again = await grant(admin, { amountMajor: 5, reason: "هدية إطلاق", idempotencyKey: key });
  assert.equal(again.data.replayed, true, "a repeated grant is not granted twice");
  const grants = await db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, seller.id), eq(commercialLedger.entryType, "CREDIT_GRANTED")));
  assert.equal(grants.length, 1);
  assert.deepEqual([grants[0]!.promoDeltaMinor, grants[0]!.paidDeltaMinor, (grants[0]!.metadata as any).reason, (grants[0]!.metadata as any).grantedBy], [5000, 0, "هدية إطلاق", "ADMIN"]);
});

test("PC-04 PROMO_CREDIT spends only granted credit, with no payment page", async () => {
  const cost = await price(BOOST_14D);
  await topUp(seller.id, cost * 3); // paid test credit from development: never spendable as promo credit
  const before = await accountRow(seller.id);
  assert.ok(before.promoAvailableMinor < cost, "the 5 JOD grant is not enough for the 14-day boost");
  await outsideDevelopment("promo_credit", async () => {
    const wallet = await readAdWallet(seller.id, market);
    assert.equal(wallet.status === "AVAILABLE" && wallet.availableMinor, before.promoAvailableMinor, "only the promotional bucket is shown");
    const short = await payCampaignFromWallet({ actorId: seller.id, market, listingId: listing, productId: BOOST_14D, idempotencyKey: `pc04a-${randomUUID()}` }).catch((e) => ({ status: "THREW", code: (e as any).code }) as const);
    assert.notEqual(short.status, "PAID", "paid credit never covers the gap");
    await assert.rejects(createTopupIntent({ userId: seller.id, market, amountMinor: 1000, idempotencyKey: `pc04t-${randomUUID()}` }), "no top-up outside development");
  });
  assert.equal((await accountRow(seller.id)).paidAvailableMinor, before.paidAvailableMinor);

  assert.equal((await grant(admin, { amountMajor: cost / 1000, reason: "تعويض" })).status, 201);
  const funded = await accountRow(seller.id);
  const paid = await outsideDevelopment("promo_credit", () =>
    payCampaignFromWallet({ actorId: seller.id, market, listingId: listing, productId: BOOST_14D, idempotencyKey: `pc04b-${randomUUID()}` }),
  );
  assert.equal(paid.status, "PAID", JSON.stringify(paid));
  const after = await accountRow(seller.id);
  assert.equal(after.paidAvailableMinor, funded.paidAvailableMinor, "paid credit untouched");
  assert.equal(after.promoAvailableMinor, funded.promoAvailableMinor - cost);
  assert.ok((await reconcileAccount(after.id)).ok !== false);
});

test("PC-05 promotional credit never becomes money; the wording says so", async () => {
  const [charge] = await db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, seller.id), eq(commercialLedger.productId, BOOST_14D)));
  assert.ok(charge && charge.promoDeltaMinor < 0 && charge.paidDeltaMinor === 0, JSON.stringify(charge));
  // The ads refund path (unused days on stop) returns each bucket's share of the purchase.
  const shares = refundShares({ paidMinor: -charge!.paidDeltaMinor, promoMinor: -charge!.promoDeltaMinor }, -charge!.promoDeltaMinor);
  assert.deepEqual(shares, { paid: 0, promo: -charge!.promoDeltaMinor }, "a refund never turns promotional credit into paid credit");
  assert.equal(charge!.entryType, "PROMOTION_PURCHASE");
  await outsideDevelopment("promo_credit", async () => {
    const said = walletCopy("بموافقتك خصمتُ 5 من رصيدك التجريبي (لا تنتقل أموال حقيقية).");
    assert.equal(said, "بموافقتك خصمتُ 5 من رصيدك الترويجي (رصيد ترويجي من جاسم، لا يُسحب نقدًا).");
  });
});
