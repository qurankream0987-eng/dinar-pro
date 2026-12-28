/**
 * The seller's path with the approved price table of 2026-12-21 (featured, VIP, refresh, «روح بيع لي»):
 * one sentence opens a priced offer that can be paid, never a card that only asks for a placement.
 * A fake collection provider: no network, no money.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { and, eq as eq2 } from "drizzle-orm";
import { billingWebhookEvents, businessProfiles, businessSubscriptions, db, listingPromotions, markets, offers, pool, users } from "@workspace/db";
import { executeAdsAssistantTurn } from "../src/ai/ads-assistant-turn";
import app from "../src/app";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { promotionProducts } from "@workspace/db";
import { businessPlans } from "../src/lib/business";
import { allMarkets } from "../src/lib/markets";
import { displayPlacementCards } from "../src/lib/welcome-ads";
import { ensureSandboxAdPrices } from "../src/lib/ads/sandbox-ad-prices";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
const run = randomUUID().slice(0, 5);
const checkouts = new Map<string, string>();
registerPromotionBillingProvider({
  key: "test-gateway",
  displayName: "بوابة الاختبار",
  currencies: new Set(["JOD"]),
  async createCheckout(input) {
    const id = `tg_${checkouts.size + 1}_${run}`;
    checkouts.set(id, input.promotionId);
    return { checkoutId: id, checkoutUrl: `https://pay.test-gateway.example/${id}` };
  },
  async checkoutUrl(id) {
    return `https://pay.test-gateway.example/${id}`;
  },
});
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => {
  unregisterPromotionBillingProvider("test-gateway");
  for (const key of ["DINAR_JASSIM_ADS", "DINAR_JASSIM_ADS_PAYMENTS"]) delete process.env[key];
  server.close();
  await pool.end();
});
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.62.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text();
  let data: any;
  try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_210_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pl-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `PL ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id as string, cookie: c.cookie };
}
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "test-gateway" }, actorId: admin.id });
async function publish(seller: { cookie: string }, title: string) {
  const r = await request("/listings", "POST", {
    title, description: `${title} — جديدة بالكرتونة`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "جديد" }, unitPrice: "40.000", inventoryMode: "LIMITED", availableQuantity: 100, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(r.status, 201, r.raw);
  return r.data.id as string;
}
async function conversation(who: { cookie: string }) {
  const created = await request("/ai/conversations", "POST", {}, who.cookie);
  const conversationId = created.data.conversation?.id ?? created.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 300)}`);
    const blocks = complete.assistantMessage.blocks ?? [];
    return {
      body: complete.assistantMessage.body as string,
      commerce: blocks[0]?.payload?.commerce ?? {},
      card: blocks.map((block: any) => block?.payload?.adsCampaign).find(Boolean) ?? null,
    };
  };
}
const promotion = async (id: string) => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, id)))[0]!;
const pay = (promotionId: string, sellerId: string, eventId: string, amount = "5.000") =>
  applyPromotionProviderEvent({ providerKey: "test-gateway", eventId, type: "PAID", eventType: "payment", digest: eventId, promotionId, expectedAccountId: "acct", facts: { status: "paid", ownerUserId: sellerId, subtotal: { amount, currency: "JOD" }, total: { amount, currency: "JOD" } } });



const sold = await db.select({ id: promotionProducts.id, enabled: promotionProducts.enabled }).from(promotionProducts).where(eq(promotionProducts.marketId, "JO"));
Object.assign(process.env, { DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox" });
await db.update(promotionProducts).set({ enabled: false }).where(eq(promotionProducts.marketId, "JO"));
await ensureSandboxAdPrices("JO");
for (const key of ["DINAR_SANDBOX_PAYMENTS", "DINAR_DEPLOYMENT_ENV", "DINAR_WHOP_ENVIRONMENT"]) delete process.env[key];
after(async () => { for (const row of sold) await db.update(promotionProducts).set({ enabled: row.enabled }).where(eq(promotionProducts.id, row.id)); });

test("ARO-01 «روّج لهذا المنتج» opens the priced offer; another duration or type is one sentence away", async () => {
  const seller = await account("ready");
  const listing = await publish(seller, `سماعة ${run}`);
  const turn = await conversation(seller);
  const offer = await turn("روّج لهذا المنتج");
  assert.equal(offer.commerce.view, "FEATURED_REVIEW", offer.body);
  assert.deepEqual([offer.commerce.review.listing.id, offer.commerce.review.amountLabel, offer.commerce.review.durationDays], [listing, "1.500 JOD", 3]);
  assert.ok(offer.commerce.providerPayment, "one confirmation from the payment form");
  const week = await turn("اجعلها أسبوع");
  assert.deepEqual([week.commerce.view, week.commerce.review?.amountLabel], ["FEATURED_REVIEW", "3.000 JOD"], week.body);
  const options = await turn("اعرض خيارات الترويج");
  assert.equal(options.commerce.view, "PROMOTION_TYPE_OPTIONS", options.body);
  assert.ok(options.commerce.products.some((item: any) => item.productType === "VIP_LISTING"), options.body);
  assert.ok(options.commerce.promotionPlan.campaign.options.filter((item: any) => item.placement === "VIP").every((item: any) => item.available), "VIP is shown to buyers, so it can be bought here too");
  // A listing the model read by name (command-reader.ts) opens its own offer among several, only for its owner.
  const second = await publish(seller, `خلاط ${run}`);
  const market = (await db.select().from(markets).where(eq(markets.id, "JO")))[0]!;
  const named = async (who: { cookie: string; id: string }) => {
    const conversationId = (await request("/ai/conversations", "POST", {}, who.cookie)).data.id as string;
    return JSON.stringify(await executeAdsAssistantTurn({ conversationId, message: "روّج لهذا المنتج", market, actorId: who.id, focusListingId: second })) ?? "";
  };
  assert.match(await named(seller), new RegExp(`خلاط ${run}`, "u"));
  assert.doesNotMatch(await named(await account("stranger")), new RegExp(`خلاط ${run}`, "u"));
  assert.equal((await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing))).length, 0, "nothing is bought by looking");
});

test("ARO-05 quick promote: «روّج منتجي» proposes one product with its price; «غيّر» and «منتج آخر» change it, and nothing is bought", async () => {
  const seller = await account("quick");
  const older = await publish(seller, `مكنسة ${run}`);
  const newest = await publish(seller, `غسالة ${run}`);
  const plain = await (await conversation(seller))("روّج منتجي");
  assert.match(plain.body, /أي إعلان تريد ترويجه/u, "without the switch the list is asked as before");
  process.env.DINAR_QUICK_PROMOTE = "true";
  try {
    const turn = await conversation(seller);
    const offer = await turn("روّج منتجي");
    assert.equal(offer.commerce.view, "FEATURED_REVIEW", offer.body);
    assert.deepEqual([offer.commerce.review.listing.id, offer.commerce.review.amountLabel, offer.commerce.quickPromote], [newest, "1.500 JOD", { chosen: true }]);
    assert.match(offer.body, /اقتراحي.*لمدة 3 أيام بسعر 1\.500 JOD.*«روّج».*«غيّر»/u);
    const listed = await turn("منتج آخر");
    assert.match(listed.body, /مكنسة/u, listed.body);
    const second = await turn("الثاني");
    assert.equal(second.commerce.review?.listing?.id, older, second.body);
    assert.deepEqual(second.commerce.quickPromote, { chosen: false });
    assert.equal((await turn("غيّر")).commerce.view, "PROMOTION_TYPE_OPTIONS");
    assert.match((await turn("منتج آخر")).body, /أي إعلان تريد ترويجه|غسالة/u, "from the options too, never a search");
    // Another wording of the same request opens the same offer, not a spot nobody asked for.
    const worded = await (await conversation(seller))(`بدي اعمل دعاية ل${"مكنسة"} ${run}`);
    assert.equal(worded.commerce.review?.listing?.id, older, worded.body);
    // A spot that was named keeps its own card.
    assert.equal((await (await conversation(seller))("روّج لهذا المنتج في الواجهة الرئيسية")).commerce.view, undefined);
  } finally {
    delete process.env.DINAR_QUICK_PROMOTE;
  }
  for (const id of [older, newest]) assert.equal((await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, id))).length, 0);
});

test("ARO-02 a product named by its name opens its own prices, and «روح بيع لي» quotes the market's", async () => {
  const seller = await account("named");
  await publish(seller, `حقيبة ${run}`);
  const turn = await conversation(seller);
  assert.equal((await turn("روج منتجي بإعلان مميز")).commerce.productType, "FEATURED_LISTING");
  assert.equal((await turn("روّج منتجي بنظام روح بيع لي")).commerce.productType, "DEMAND_CAPTURE");
  const grow = await turn("أريد زبائن أكثر");
  assert.match(grow.body, /7 أيام 4\.000 JOD، 30 يومًا 12\.000 JOD/u);
});

test("ARO-04 the spots approved on 2026-12-26: named in a sentence, priced from the table, and first in their own place", async () => {
  const seller = await account("spots");
  const listing = await publish(seller, `دراجة ${run}`);
  const turn = await conversation(seller);
  for (const [message, amount, days] of [
    ["روّج لهذا المنتج في الواجهة الرئيسية", 5_000, 3],
    ["روّج لهذا المنتج في الواجهة الرئيسية لمدة أسبوع", 10_000, 7],
    ["اجعلها 14 يومًا", 18_000, 14],
    ["في الشريط الجانبي", 4_000, 7],
    ["اجعلها شهر", 12_000, 30],
  ] as const) {
    const { card, body } = await turn(message);
    assert.equal(card?.price?.totalMinor ?? null, amount, `${message}: ${body}`);
    assert.equal(card.durationDays ?? card.days ?? days, days, message);
  }
  assert.equal((await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing))).length, 0, "looking buys nothing");

  // A store's own spots.
  const storeId = randomUUID();
  await db.insert(businessProfiles).values({ id: storeId, ownerUserId: seller.id, marketId: "JO", displayName: `متجر ${run}`, normalizedName: `store-${storeId}`, categoryKey: "OTHER", legalName: "Synthetic Store", legalForm: "COMPANY", verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: admin.id, publicationStatus: "PUBLISHED", idempotencyKey: randomUUID() });
  const store = await conversation(seller);
  for (const [message, amount] of [["أريد متجر مميز", 10_000], ["أعلن عن متجري في الواجهة الرئيسية", 10_000], ["تعزيز المتجر", 6_000], ["المتجر المميز لمدة شهر", 30_000]] as const) {
    const { card, body } = await store(message);
    assert.equal(card?.price?.totalMinor, amount, `${message}: ${body}`);
  }

  // A live Go subscription pays 20% less on them, like the other ads.
  await appendCommercialPolicy({ marketId: "JO", policy: { subscriberPromotionDiscountBps: 2_000 }, actorId: admin.id });
  const go = (await businessPlans((await allMarkets()).find((row) => row.id === "JO")! as any)).find((plan) => plan.planCode === "DINAR_GO");
  const hero = `sandbox-ad-hero-7d-jo`;
  const quote = async () => (await request("/commercial/promotion-campaigns/quote", "POST", { subject: { kind: "LISTING", listingId: listing }, items: [{ productId: hero }] }, seller.cookie)).data;
  const plain = await quote();
  assert.equal(plain.totalMinor ?? plain.quote?.totalMinor, 10_000, JSON.stringify(plain));
  if (go) {
    await db.insert(businessSubscriptions).values({ id: randomUUID(), userId: seller.id, marketId: "JO", planId: go.id, planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: randomUUID(), currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 864e5) } as any);
    assert.equal((await quote()).totalMinor ?? (await quote()).quote?.totalMinor, 8_000);
  }

  // In HERO the seller who bought HERO comes before VIP, even with VIP bought later and weighing more.
  const vipListing = await publish(seller, `خيمة ${run}`);
  const live = (listingId: string, productId: string, type: string, placement: string, weight: number) => db.insert(listingPromotions).values({
    id: randomUUID(), listingId, sellerId: seller.id, marketId: "JO", productId, productNameSnapshot: type, categoryIdSnapshot: "electronics", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "JOD",
    placementSnapshot: placement, durationDaysSnapshot: 7, productTypeSnapshot: type, priorityWeightSnapshot: weight, status: "ACTIVE", paymentMode: "PROVIDER_LIVE", paymentSource: "PROVIDER_DIRECT",
    paymentProviderKey: "test-gateway", paymentReference: `aro-${randomUUID()}`, paymentStatus: "PROVIDER_PAID", startsAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 864e5),
  });
  await live(listing, hero, "HERO_BANNER", "HERO", 100);
  await live(vipListing, "sandbox-ad-vip-7d-jo-electronics", "VIP_LISTING", "VIP", 300);
  const cards = (await displayPlacementCards({ placement: "HERO", market: (await allMarkets()).find((row) => row.id === "JO")! as any })).cards;
  assert.deepEqual(cards.map((card) => card.title).filter((title) => title.includes(run)), [`دراجة ${run}`, `خيمة ${run}`]);
});

test("ARO-03 a campaign placement is paid from its card, and a paid one is never asked for again", async () => {
  await seedApprovedAdCatalog({ marketCode: "JO" });
  const seller = await account("card");
  const listing = await publish(seller, `كاميرا ${run}`);
  const turn = await conversation(seller);
  const card = (await turn("روّج لهذا المنتج في الواجهة الرئيسية")).card;
  assert.ok(card?.price?.totalMinor > 0 && card.allowedActions.includes("PAY_PROVIDER"), JSON.stringify(card));
  const page = await turn("ادفع بالبطاقة");
  assert.equal(page.card?.payment?.state, "AWAITING_PROVIDER", page.body);
  assert.doesNotMatch(page.body, /https?:/u, "the form is in the card, not a bare address");
  const [row] = await db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listing));
  assert.equal(row!.status, "PENDING_PAYMENT");
  assert.equal((await pay(row!.campaignId!, seller.id, `aro_${run}`, (Number(card.price.totalMinor) / 1000).toFixed(3))).outcome, "APPLIED");
  const again = await turn("كمل الحملة");
  assert.deepEqual([again.card?.payment?.state, again.card?.allowedActions.includes("PAY_PROVIDER")], ["VERIFIED", false], again.body);
});
