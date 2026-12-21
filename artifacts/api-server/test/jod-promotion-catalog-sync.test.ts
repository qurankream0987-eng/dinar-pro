/**
 * PR-6: promotion prices in JOD for every market (owner decision 2026-12-21). The owner prices once in
 * JO (JOD); the admin converts that catalog into another market's currency with the rate in that
 * market's commercial policy (the Jassim Bird mechanism). The rows written are ordinary market
 * products, so the purchase engine reads and snapshots them unchanged.
 *
 * Disposable local PostgreSQL only; the SANDBOX wallet moves no money; no model, no provider, no
 * external rate service.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { commercialPolicies, db, listingPromotions, marketAudit, markets, offers, pool, promotionProducts, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { convertJodMinor } from "../src/lib/ads/bird-fx";
import { syncJodPromotionCatalog } from "../src/lib/ads/jod-catalog-sync";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { getCommercialPolicy } from "../src/lib/commercial-policy";
import { marketFor } from "../src/lib/markets";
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
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string, marketId = "JO"): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Jf-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `Jod ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password,
    acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId }, c.cookie)).status, 200);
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

await seedApprovedAdCatalog({ marketCode: "JO" });
const [kwBefore] = await db.select().from(markets).where(eq(markets.id, "KW"));
// KW opens for this run only (restored in after()); its currency is KWD (3 decimals).
await db.update(markets).set({ isActive: true, status: "ACTIVE", unitPriceMinor: kwBefore!.unitPriceMinor ?? 1 }).where(eq(markets.id, "KW"));
const policyVersions: [string, number][] = [];
async function setRates(marketId: string, rates: { currencyCode: string; perJod: string }[]) {
  const { version: _version, ...current } = await getCommercialPolicy(marketId);
  const version = 91_000 + policyVersions.length;
  policyVersions.push([marketId, version]);
  await db.insert(commercialPolicies).values({ id: randomUUID(), marketId, version, effectiveFrom: new Date(Date.now() - 1_000), policy: { ...current, birdExchangeRates: rates } });
}
const sourceId = `jf-src-${run}`;
await db.insert(promotionProducts).values({
  id: sourceId, marketId: "JO", name: `JOD source ${run}`, productType: "FEATURED_LISTING", placement: "FEATURED", chargingMode: "FIXED",
  priceMinor: 3_500, currencyCode: "JOD", durationDays: 7, enabled: true,
});
const kwSources = async () => (await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.enabled, true))))
  .filter((row) => row.currencyCode === "JOD" && !["DINAR_BUSINESS", "EXTRA_LISTING_QUOTA", "SPONSORED_SURFACE", "STANDARD_PROMOTION"].includes(row.productType));
const kwGenerated = () => db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "KW"), like(promotionProducts.id, "jod-KW-%")));
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));

after(async () => {
  await db.update(promotionProducts).set({ enabled: false }).where(eq(promotionProducts.id, sourceId));
  await db.update(promotionProducts).set({ enabled: false }).where(and(eq(promotionProducts.marketId, "KW"), like(promotionProducts.id, "jod-KW-%")));
  for (const [marketId, version] of policyVersions) await db.delete(commercialPolicies).where(and(eq(commercialPolicies.marketId, marketId), eq(commercialPolicies.version, version)));
  await db.update(markets).set({ isActive: kwBefore!.isActive, status: kwBefore!.status, unitPriceMinor: kwBefore!.unitPriceMinor }).where(eq(markets.id, "KW"));
  server.close();
  await pool.end();
});

test("JF-01 no rate for the market currency: NO_RATE, nothing written, nothing guessed", async () => {
  await setRates("KW", []);
  const result = await syncJodPromotionCatalog({ marketId: "KW", apply: true, actorId: admin.id });
  assert.equal(result.status, "NO_RATE");
  assert.equal(result.applied, false);
  assert.equal((await kwGenerated()).length, 0);
});

test("JF-02 preview writes nothing; apply converts every JOD product half up, once, and audits it", async () => {
  await setRates("KW", [{ currencyCode: "KWD", perJod: "0.4337" }]);
  const preview = await syncJodPromotionCatalog({ marketId: "KW", apply: false, actorId: admin.id });
  assert.equal(preview.status, "OK");
  assert.equal(preview.applied, false);
  assert.equal((await kwGenerated()).length, 0, "a preview writes nothing");
  const sources = await kwSources();
  assert.equal(preview.counts.CREATE, sources.length);

  const applied = await syncJodPromotionCatalog({ marketId: "KW", apply: true, actorId: admin.id });
  assert.equal(applied.applied, true);
  const rows = await kwGenerated();
  assert.equal(rows.length, sources.length);
  for (const src of sources) {
    const row = rows.find((item) => item.name === src.name && item.productType === src.productType && item.durationDays === src.durationDays && item.chargingMode === src.chargingMode && (item.categoryId ?? null) === (src.categoryId ?? null))!;
    assert.ok(row, src.id);
    assert.equal(row.currencyCode, "KWD");
    assert.equal(row.priceMinor, convertJodMinor(src.priceMinor, "0.4337", "KWD"));
    if (src.unitChargeMinor) assert.equal(row.unitChargeMinor, convertJodMinor(src.unitChargeMinor, "0.4337", "KWD"));
    assert.ok(row.id.length <= 80);
  }
  const mine = rows.find((row) => row.name === `JOD source ${run}`)!;
  assert.equal(mine.priceMinor, 1_518, "3.500 JOD × 0.4337 = 1.51795 KWD → 1.518 (half up)");
  const [audit] = await db.select().from(marketAudit).where(and(eq(marketAudit.marketId, "KW"), eq(marketAudit.action, "COMMERCIAL_PRODUCTS_JOD_SYNC")));
  assert.ok(audit, "the sync is audited");

  const again = await syncJodPromotionCatalog({ marketId: "KW", apply: true, actorId: admin.id });
  assert.equal(again.counts.CREATE + again.counts.REPRICE, 0, "a second run changes nothing");
  assert.equal(again.applied, false);
  assert.equal((await kwGenerated()).length, sources.length);
});

test("JF-03 a converted product sells through the unchanged engine, in KWD, and keeps its snapshot", async () => {
  const kw = await marketFor({ actor: { activeMarketId: "KW" } });
  const seller = await account("seller", "KW");
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request("/listings", "POST", {
    title: `ساعة ${run}`, description: `ساعة ${run} بحالة ممتازة مع العلبة`, category: "إلكترونيات", categoryId: "electronics", area: "السالمية", city: "حولي",
    attributes: { condition: "مستعمل" }, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP",
    imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  const product = (await kwGenerated()).find((row) => row.name === `JOD source ${run}` && row.enabled)!;
  const review = await reviewCommercialPurchase({ actorId: seller.id, market: kw, productId: product.id, listingId: created.data.id });
  assert.equal(review.amountMinor, 1_518);
  assert.equal((review.product as { currencyCode?: string }).currencyCode, "KWD");
  assert.match(review.amountLabel, /1\.518/u);
  const intent = await createTopupIntent({ userId: seller.id, market: kw, amountMinor: 5_000, idempotencyKey: `jf-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId: seller.id, market: kw, topupId: intent.id })).credited, true);
  const bought = await purchaseCommercialProduct({ actorId: seller.id, market: kw, productId: product.id, listingId: created.data.id, idempotencyKey: `jf03-${run}` });
  const promotionId = (bought as { promotion?: { id: string } }).promotion?.id ?? (bought as { promotionId?: string }).promotionId;
  assert.ok(promotionId, JSON.stringify(bought));
  const [sold] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId!));
  assert.equal(sold!.priceMinorSnapshot, 1_518);

  // A new rate is a new product version: the old row is disabled, the sold snapshot is untouched.
  await setRates("KW", [{ currencyCode: "KWD", perJod: "0.5" }]);
  const repriced = await syncJodPromotionCatalog({ marketId: "KW", apply: true, actorId: admin.id });
  assert.ok(repriced.counts.REPRICE >= 1);
  const [old] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, product.id));
  assert.equal(old!.enabled, false);
  assert.equal(old!.priceMinor, 1_518, "the old version is never rewritten");
  const next = (await kwGenerated()).find((row) => row.name === `JOD source ${run}` && row.enabled)!;
  assert.equal(next.priceMinor, 1_750);
  assert.equal(next.pricingVersion, old!.pricingVersion + 1);
  assert.match(next.id, /-v2$/u);
  const [still] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, promotionId!));
  assert.equal(still!.priceMinorSnapshot, 1_518, "a sold promotion keeps its price");
});

test("JF-04 the market's own price wins; a withdrawn JOD source retires its converted row", async () => {
  const src = (await db.select().from(promotionProducts).where(eq(promotionProducts.id, sourceId)))[0]!;
  const ownId = `jf-own-${run}`;
  await db.insert(promotionProducts).values({
    id: ownId, marketId: "KW", name: "KW own price", productType: src.productType, placement: src.placement, chargingMode: src.chargingMode,
    pricingUnit: src.pricingUnit, priceMinor: 999, currencyCode: "KWD", durationDays: src.durationDays, categoryId: src.categoryId, enabled: true,
  });
  const preview = await syncJodPromotionCatalog({ marketId: "KW", apply: false, actorId: admin.id });
  assert.equal(preview.items.find((item) => item.sourceProductId === sourceId)?.action, "MARKET_OWN");
  await db.update(promotionProducts).set({ enabled: false }).where(eq(promotionProducts.id, ownId));

  await db.update(promotionProducts).set({ enabled: false }).where(eq(promotionProducts.id, sourceId));
  const retired = await syncJodPromotionCatalog({ marketId: "KW", apply: true, actorId: admin.id });
  assert.ok(retired.counts.RETIRE >= 1);
  assert.equal((await kwGenerated()).filter((row) => row.name === `JOD source ${run}` && row.enabled).length, 0);
});

test("JF-05 admin routes: preview and apply are admin only; JO itself is the source and is refused", async () => {
  const seller = await account("plain");
  assert.equal((await request("/admin/markets/KW/commercial-products/jod-sync", "POST", { apply: false }, seller.cookie)).status, 403);
  const preview = await request("/admin/markets/KW/commercial-products/jod-sync", "POST", { apply: false }, admin.cookie);
  assert.equal(preview.status, 200, preview.raw);
  assert.equal(preview.data.status, "OK");
  assert.equal(preview.data.applied, false);
  assert.equal((await request("/admin/markets/JO/commercial-products/jod-sync", "POST", { apply: false }, admin.cookie)).status, 400);
  assert.equal((await request("/admin/markets/KW/commercial-products/jod-sync", "POST", { apply: false, priceMinor: 1 }, admin.cookie)).status, 400, "strict body");
  const all = await request("/admin/commercial-products/jod-sync", "POST", { apply: false }, admin.cookie);
  assert.equal(all.status, 200, all.raw);
  assert.ok(all.data.results.some((result: { marketId: string }) => result.marketId === "KW"), "KW is open for this run");
  assert.ok(!all.data.results.some((result: { marketId: string }) => result.marketId === "JO"));
});
