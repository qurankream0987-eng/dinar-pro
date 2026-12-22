/**
 * Jassim Ads — Connect card ads (PR-4b, owner decision 2026-12-22, option A). Disposable local
 * PostgreSQL only; a test payment gateway registered in-process, signed events applied through the
 * real provider path. No money moves, no network.
 *
 * The card stays external: a business promotes one of its connect_offers; the campaign is a store
 * campaign of that business naming the card; the ad shows the card's title and verified price from
 * the business's own source, never an external image, and opens the business on Jassim.
 *
 *  CC-01 only the business's owner sees the card's placements (404 for strangers); only placements
 *        that need no photo are offered; a card without a verified price, a stale card and a paused
 *        Connect account are refused with the reason.
 *  CC-02 checkout reserves one store placement carrying the card; nothing is served before the signed
 *        payment; after it the card is served with its own title and price, no image, and not to its
 *        owner; nothing became an internal listing.
 *  CC-03 a card hidden by its source after payment stops being served; a payment for a card that
 *        became unavailable before payment never starts and is held for refund review.
 *  CC-04 the database keeps the subject consistent: a CONNECT_CARD campaign names its card and its
 *        business, a listing or store campaign never names a card.
 *  CC-05 «روّج بطاقة موقعي 1» in the conversation returns the plan card for that card.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectOffers, connectPartners, connectSites, connectTrials, db, markets, offers, pool, promotionCampaigns, storePromotions, users } from "@workspace/db";
import { account, conversation, publish, request, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";
import { resolveMarket } from "../src/lib/markets";
import { displayPlacementCards } from "../src/lib/welcome-ads";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_PLAN_GATE = "true";

registerPromotionBillingProvider({
  key: "test-gateway",
  displayName: "بوابة الاختبار",
  currencies: new Set(["JOD"]),
  async createCheckout(input) {
    return { checkoutId: `tg_${input.promotionId}`, checkoutUrl: `https://pay.test-gateway.example/tg_${input.promotionId}` };
  },
  async checkoutUrl(id) {
    return `https://pay.test-gateway.example/${id}`;
  },
});
after(async () => {
  unregisterPromotionBillingProvider("test-gateway");
  server.close();
  await pool.end();
});

await seedApprovedAdCatalog({ marketCode: "JO" });
const admin = await account("cc-admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "test-gateway" }, actorId: admin.id });
const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);
const STORE_BOOST = "dev-store_boost-7d-JO";

/** A business with one approved Connect partner and published cards read from its own source. */
async function connectBusiness(label: string, trialEnded = false) {
  const owner = await account(`cc-${label}`);
  // The owner's Connect access: a three-day trial, as the chat would start it (or one that ended).
  const startedAt = new Date(Date.now() - (trialEnded ? 5 : 0) * 86_400_000);
  await db.insert(connectTrials).values({ userId: owner.id, startedAt, endsAt: new Date(startedAt.getTime() + 3 * 86_400_000) });
  const businessId = randomUUID();
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: owner.id, marketId: "JO", displayName: `نشاط ${label} ${run}`, normalizedName: `cc-${businessId}`, categoryKey: "OTHER", legalName: "Synthetic Business", legalForm: "COMPANY", verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: admin.id, publicationStatus: "PUBLISHED", idempotencyKey: randomUUID() });
  const partnerId = randomUUID();
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status: "APPROVED" });
  const siteId = randomUUID();
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `cc-${label}-${run}.example`, status: "PENDING", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000) });
  const integrationId = randomUUID();
  await db.insert(connectIntegrations).values({ id: integrationId, partnerId, siteId, name: "كتالوج", kind: "FEED", status: "APPROVED", mode: "SIMULATION_ONLY", capabilities: ["CATALOG_READ"] });
  const card = async (title: string, priceMinor: number | null, checkedAt = new Date()) => {
    const id = randomUUID();
    await db.insert(connectOffers).values({
      id, partnerId, integrationId, externalId: `ext-${id}`, kind: "PRODUCT", title, description: `${title} من موقع النشاط`, categoryId: "electronics",
      priceMinor, currencyCode: priceMinor == null ? null : "JOD", minorUnitScale: priceMinor == null ? null : 3,
      availability: "AVAILABLE", targetPath: `/products/${id}`, sourceVersion: 1, sourceCheckedAt: checkedAt, payloadDigest: "d".repeat(64), status: "PUBLISHED",
    });
    return id;
  };
  return { owner, businessId, partnerId, card };
}
const subject = (offerId: string) => ({ kind: "CONNECT_CARD", offerId });
const quote = (cookie: string, offerId: string, items: unknown) => request("/commercial/promotion-campaigns/quote", "POST", { subject: subject(offerId), items }, cookie);
const pay = (campaignId: string, sellerId: string, eventId: string, amount: string) =>
  applyPromotionProviderEvent({ providerKey: "test-gateway", eventId, type: "PAID", eventType: "paid", digest: eventId, promotionId: campaignId, expectedAccountId: "acct", facts: { status: "paid", ownerUserId: sellerId, subtotal: { amount, currency: "JOD" }, total: { amount, currency: "JOD" } } });
async function checkout(cookie: string, offerId: string, items: unknown) {
  const q = await quote(cookie, offerId, items);
  assert.equal(q.status, 200, q.raw);
  return { quote: q.data, checkout: await request("/commercial/promotion-campaigns/checkouts", "POST", { subject: subject(offerId), items, quoteKey: q.data.quoteKey, idempotencyKey: `cc-${randomUUID()}` }, cookie) };
}

const shop = await connectBusiness("a");
const cardId = await shop.card(`سماعة لاسلكية ${run}`, 35_500);

test("CC-01 only the owner sees the card's placements, only placements without a photo, refusals carry the reason", async () => {
  const catalog = await request(`/commercial/promotion-campaigns/placements?connectOfferId=${cardId}`, "GET", undefined, shop.owner.cookie);
  assert.equal(catalog.status, 200, catalog.raw);
  assert.equal(catalog.data.subject.kind, "CONNECT_CARD");
  assert.equal(catalog.data.subject.imagePath, null, "never an external image");
  const boost = catalog.data.options.find((o: any) => o.productId === STORE_BOOST);
  assert.ok(boost?.available, JSON.stringify(catalog.data.options));
  for (const option of catalog.data.options.filter((o: any) => ["HERO", "SIDEBAR", "TOP_BAR"].includes(o.placement)))
    assert.equal(option.available, false, `${option.placement} shows a photo`);
  const stranger = await account("cc-stranger");
  assert.equal((await request(`/commercial/promotion-campaigns/placements?connectOfferId=${cardId}`, "GET", undefined, stranger.cookie)).status, 404);
  assert.equal((await quote(stranger.cookie, cardId, [{ productId: STORE_BOOST }])).status, 404);

  const unpriced = await shop.card(`منتج بلا سعر ${run}`, null);
  assert.match((await quote(shop.owner.cookie, unpriced, [{ productId: STORE_BOOST }])).data.lines[0].reason, /سعرًا موثّقًا/);
  const stale = await shop.card(`منتج قديم ${run}`, 10_000, new Date(Date.now() - 30 * 3_600_000));
  assert.match((await quote(shop.owner.cookie, stale, [{ productId: STORE_BOOST }])).data.lines[0].reason, /أقدم من 24 ساعة/);

  const paused = await connectBusiness("paused", true);
  const pausedCard = await paused.card(`منتج متوقف ${run}`, 9_000);
  assert.match((await quote(paused.owner.cookie, pausedCard, [{ productId: STORE_BOOST }])).data.lines[0].reason, /متوقف مؤقتًا/);
});

let campaignId = "";
test("CC-02 checkout reserves a store placement carrying the card; served after the signed payment with its own title and price", async () => {
  const listingsBefore = (await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, shop.owner.id))).length;
  const { quote: q, checkout: c } = await checkout(shop.owner.cookie, cardId, [{ productId: STORE_BOOST }]);
  assert.equal(c.status, 201, c.raw);
  campaignId = c.data.campaignId;
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, campaignId));
  assert.deepEqual([campaign!.subjectKind, campaign!.businessId, campaign!.connectOfferId, campaign!.listingId], ["CONNECT_CARD", shop.businessId, cardId, null]);
  const [placement] = await db.select().from(storePromotions).where(eq(storePromotions.campaignId, campaignId));
  assert.deepEqual([placement!.businessId, placement!.connectOfferId, placement!.status], [shop.businessId, cardId, "PENDING_PAYMENT"]);
  const viewer = await account("cc-viewer");
  const servedCard = async (viewerId: string) => (await displayPlacementCards({ placement: "STORE_BOOST", market: JO, viewerId })).cards.find((card) => card.promotionId === placement!.id);
  assert.equal(await servedCard(viewer.id), undefined, "not served before payment");
  const amount = (q.totalMinor / 1000).toFixed(3);
  assert.equal((await pay(campaignId, shop.owner.id, `cc_${run}_1`, amount)).outcome, "APPLIED");
  const card = await servedCard(viewer.id);
  assert.ok(card, "served after the signed payment");
  assert.deepEqual([card!.kind, card!.title, card!.price, card!.currency, card!.imagePath, card!.connectOfferId, card!.path], ["STORE", `سماعة لاسلكية ${run}`, "35.500", "JOD", null, cardId, `/business/${shop.businessId}`]);
  assert.equal(await servedCard(shop.owner.id), undefined, "never shown to its own owner");
  assert.equal((await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, shop.owner.id))).length, listingsBefore, "nothing became an internal listing");
});

test("CC-03 a hidden card stops serving; a card unavailable at payment never starts and is held for refund review", async () => {
  const viewer = await account("cc-viewer-2");
  const [placement] = await db.select().from(storePromotions).where(eq(storePromotions.campaignId, campaignId));
  await db.update(connectOffers).set({ status: "HIDDEN" }).where(eq(connectOffers.id, cardId));
  assert.equal((await displayPlacementCards({ placement: "STORE_BOOST", market: JO, viewerId: viewer.id })).cards.some((card) => card.promotionId === placement!.id), false, "hidden by its source: not served");
  await db.update(connectOffers).set({ status: "PUBLISHED" }).where(eq(connectOffers.id, cardId));

  const other = await connectBusiness("late");
  const lateCard = await other.card(`كاميرا ${run}`, 12_000);
  const { quote: q, checkout: c } = await checkout(other.owner.cookie, lateCard, [{ productId: STORE_BOOST }]);
  assert.equal(c.status, 201, c.raw);
  await db.update(connectOffers).set({ status: "HIDDEN" }).where(eq(connectOffers.id, lateCard));
  const applied = await pay(c.data.campaignId, other.owner.id, `cc_${run}_2`, (q.totalMinor / 1000).toFixed(3));
  assert.equal(applied.failureCode, "PLACEMENT_UNAVAILABLE_REFUND_REVIEW");
  const [held] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, c.data.campaignId));
  assert.deepEqual([held!.status, held!.refundReviewMinor], ["CANCELLED", q.totalMinor]);
  const [row] = await db.select().from(storePromotions).where(eq(storePromotions.campaignId, c.data.campaignId));
  assert.deepEqual([row!.status, row!.paymentStatus, row!.failureCode], ["CANCELLED", "PROVIDER_PAID", "CONNECT_CARD_UNAVAILABLE"]);
});

const subjectRefused = (error: any) => /promotion_campaigns_subject_valid/.test(`${error?.message} ${error?.cause?.message} ${error?.cause?.constraint}`);
test("CC-04 the database keeps the subject consistent", async () => {
  const base = { sellerId: shop.owner.id, marketId: "JO", currencyCode: "JOD", totalMinor: 1, itemsCount: 1 };
  await assert.rejects(db.insert(promotionCampaigns).values({ ...base, id: randomUUID(), subjectKind: "CONNECT_CARD", businessId: shop.businessId, idempotencyKey: `cc-db-${randomUUID()}` }), subjectRefused);
  await assert.rejects(db.insert(promotionCampaigns).values({ ...base, id: randomUUID(), subjectKind: "STORE", businessId: shop.businessId, connectOfferId: cardId, idempotencyKey: `cc-db-${randomUUID()}` }), subjectRefused);
  await assert.rejects(db.insert(promotionCampaigns).values({ ...base, id: randomUUID(), subjectKind: "CONNECT_CARD", connectOfferId: cardId, idempotencyKey: `cc-db-${randomUUID()}` }), subjectRefused);
});

test("CC-05 «روّج بطاقة موقعي 1» returns the plan card for that card in the conversation", async () => {
  // Only the priced card stays published, so it is card 1 of the list.
  await db.update(connectOffers).set({ status: "HIDDEN" }).where(eq(connectOffers.partnerId, shop.partnerId));
  await db.update(connectOffers).set({ status: "PUBLISHED" }).where(eq(connectOffers.id, cardId));
  const chat = await conversation(shop.owner);
  const list = await turn(shop.owner, chat, "روّج منتجات موقعي");
  assert.match(list.raw, /CONNECT_CARD_PLAN/, "one published card: its plan directly");
  const plan = await turn(shop.owner, chat, "روّج بطاقة موقعي 1");
  assert.match(plan.raw, /CONNECT_CARD_PLAN/, plan.raw.slice(-1200));
  const promotionPlan = (plan.payload as any).commerce?.promotionPlan;
  assert.equal(promotionPlan?.campaign?.subject?.kind, "CONNECT_CARD", JSON.stringify(promotionPlan));
  assert.equal(promotionPlan.campaign.subject.id, cardId);
  // The card already runs on STORE_BOOST (CC-02): offered, and refused with the reason (no stacking).
  assert.match(promotionPlan.campaign.options.find((o: any) => o.productId === STORE_BOOST)?.reason ?? "", /حملة قائمة/);
  const stranger = await account("cc-chat-stranger");
  const strangerChat = await conversation(stranger);
  assert.doesNotMatch((await turn(stranger, strangerChat, "روّج بطاقة موقعي 1")).raw, /CONNECT_CARD_PLAN/, "no card of someone else");
  void publish;
});
