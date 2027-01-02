/**
 * Subscriber promotion price (owner decision 2026-12-21): Go/Pro subscribers pay 20% less for
 * fixed-price paid promotion; everyone else pays the base price. The percentage lives in the market's
 * commercial policy (`subscriberPromotionDiscountBps`, 0 by default) and is applied by the server
 * from the live subscription only. The discounted price is what the order snapshots; a later policy
 * change never rewrites it. Prepaid budgets are not discounted.
 *
 * Disposable local PostgreSQL only; the SANDBOX wallet moves no money; no model, no provider.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessSubscriptions, commercialLedger, commercialPolicies, db, listingPromotions, offers, pool, promotionProducts } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { getCommercialPolicy } from "../src/lib/commercial-policy";
import { marketFor } from "../src/lib/markets";
import { discountedMinor, subscriberPromotionPrice } from "../src/lib/premium-ads-gate";
import { purchaseCommercialProduct, reviewCommercialPurchase } from "../src/lib/promotions";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;
delete process.env.DINAR_PREMIUM_ADS_GATE;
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
const phoneBase = 51_790_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Sd-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `Discount ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password,
    acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function publish(seller: Actor, title: string) {
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة مع العلبة`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "مستعمل" }, unitPrice: "60.000", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP",
    imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `sd-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const versions: number[] = [];
async function setDiscount(bps: number) {
  const { version: _version, ...current } = await getCommercialPolicy("JO");
  const version = 90_000 + versions.length;
  versions.push(version);
  await db.insert(commercialPolicies).values({ id: randomUUID(), marketId: "JO", version, effectiveFrom: new Date(Date.now() - 1_000), policy: { ...current, subscriberPromotionDiscountBps: bps } });
}
const goPlanId = `sd-go-${run}`;
await db.insert(promotionProducts).values({
  id: goPlanId, marketId: "JO", name: "Discount test Go", productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION",
  priceMinor: 5_000, currencyCode: "JOD", durationDays: 30, businessEntitlements: ["AI_USAGE_BUSINESS_GO"], enabled: false,
});
async function subscribeGo(userId: string) {
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId, marketId: "JO", planId: goPlanId, planNameSnapshot: "Go", priceMinorSnapshot: 5_000, currencyCodeSnapshot: "JOD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1,
    entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: `sd-${randomUUID()}`, currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
}
const [fixed] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, "dev-demand-7d-JO"));
const [budget] = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.chargingMode, "PREPAID_BUDGET"), eq(promotionProducts.enabled, true))).limit(1);

after(async () => {
  for (const version of versions) await db.delete(commercialPolicies).where(and(eq(commercialPolicies.marketId, "JO"), eq(commercialPolicies.version, version)));
  server.close();
  await pool.end();
});

test("SD-01 arithmetic: 20% off, half up to the smallest unit, once; 0 changes nothing", () => {
  assert.equal(discountedMinor(4_000, 2_000), 3_200);
  assert.equal(discountedMinor(1_003, 2_000), 802, "802.4 → 802");
  assert.equal(discountedMinor(1_007, 2_000), 806, "805.6 → 806");
  assert.equal(discountedMinor(4_000, 0), 4_000);
});

test("SD-02 default policy (0): Go pays the base price; nothing changes until the owner sets it", async () => {
  assert.equal((await getCommercialPolicy("JO")).subscriberPromotionDiscountBps, 0);
  const go = await account("go-default");
  await subscribeGo(go.id);
  const listing = await publish(go, `سماعة ${run}`);
  assert.equal((await reviewCommercialPurchase({ actorId: go.id, market, productId: fixed!.id, listingId: listing })).amountMinor, fixed!.priceMinor);
});

test("SD-03 20%: Free pays the base price, Go pays 20% less; the discounted price is charged and snapshotted, never rewritten", async () => {
  await setDiscount(2_000);
  const free = await account("free");
  const go = await account("go");
  await subscribeGo(go.id);
  const freeListing = await publish(free, `طابعة ${run}`);
  const goListing = await publish(go, `شاشة ${run}`);
  const freeReview = await reviewCommercialPurchase({ actorId: free.id, market, productId: fixed!.id, listingId: freeListing });
  assert.equal(freeReview.amountMinor, fixed!.priceMinor, "no subscription: base price");
  assert.equal(freeReview.subscriberDiscountNote, undefined);
  const goReview = await reviewCommercialPurchase({ actorId: go.id, market, productId: fixed!.id, listingId: goListing });
  const discounted = discountedMinor(fixed!.priceMinor, 2_000);
  assert.equal(goReview.amountMinor, discounted);
  assert.match(goReview.subscriberDiscountNote ?? "", /سعر المشترك: خصم 20% من/u);

  // The list where the period is chosen says the same price as the review.
  process.env.DINAR_JASSIM_ADS = "false"; // the plain promotion list, without the campaign builder
  for (const [who, price, note] of [[go, goReview.amountLabel, true], [free, freeReview.amountLabel, false]] as const) {
    const conversation = await request("/ai/conversations", "POST", {}, who.cookie);
    const turn = await request(`/ai/conversations/${conversation.data.id}/turns`, "POST", { message: "جاسم روح بيع لي" }, who.cookie);
    assert.ok(turn.raw.includes(price), `${price}: ${turn.raw.slice(0, 1500)}`);
    assert.equal(turn.raw.includes("سعر المشترك: خصم 20%"), note);
  }
  process.env.DINAR_JASSIM_ADS = "true";

  await topUp(go.id, 10_000);
  const bought = await purchaseCommercialProduct({ actorId: go.id, market, productId: fixed!.id, listingId: goListing, idempotencyKey: `sd03-${run}` });
  const promotionId = (bought as { promotion?: { id: string } }).promotion?.id ?? (bought as { promotionId?: string }).promotionId;
  assert.ok(promotionId, JSON.stringify(bought));
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId!));
  assert.equal(row!.priceMinorSnapshot, discounted, "the order keeps the price it was sold at");
  const charges = await db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, go.id), eq(commercialLedger.productId, fixed!.id)));
  assert.equal(charges.reduce((sum, entry) => sum + Math.abs(entry.amountMinor), 0), discounted, "the wallet is charged the subscriber price");

  await setDiscount(0);
  const [after0] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId!));
  assert.equal(after0!.priceMinorSnapshot, discounted, "a later policy change never rewrites a sold price");
});

test("SD-04 prepaid budgets and the subscription itself are not discounted", async () => {
  await setDiscount(2_000);
  const go = await account("go-budget");
  await subscribeGo(go.id);
  if (budget) {
    const same = await subscriberPromotionPrice(budget, go.id, market, 2_000);
    assert.equal(same.priceMinor, budget.priceMinor, "a budget is the seller's own spend");
  }
  const [plan] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, goPlanId));
  assert.equal((await subscriberPromotionPrice(plan!, go.id, market, 2_000)).priceMinor, plan!.priceMinor, "the plan price is not discounted");
  assert.equal((await subscriberPromotionPrice(fixed!, go.id, market, 2_000)).priceMinor, discountedMinor(fixed!.priceMinor, 2_000));
});
