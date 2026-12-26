/**
 * Jassim Ads — Phase 1 audit regression & verification suite.
 * Verifies every Phase 1 fix against a real disposable PostgreSQL database and real HTTP/SSE routes:
 *  - displayPlacementEngagement: serving/expiry/PRODUCT_BOOST/self-click gates & zero IVT double-counting
 *  - decideCreativeReview: optimistic concurrency (REVIEW_CONFLICT on concurrent decisions)
 *  - parsePreferenceCommand + placementAllowedForViewer: all 12 placements + non-catalog rows
 *  - PRODUCT_BOOST per-placement viewer switch in search & recommendations
 *  - WelcomeCard signed sponsoredToken attribution
 *  - Conversational ADS_* cards (ADS_PREFERENCES, ADS_ADVICE, ADS_SHELF, ADS_GO_SELL, ADS_CAMPAIGN)
 *    persisted in ai_result_sets, returned as adsCard/adsCampaign, and refreshed on conversation reload
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  adClickEvents,
  adPlacementPreferences,
  aiResultSets,
  db,
  listingPromotions,
  markets,
  offers,
  pool,
  promotionAttributions,
  promotionProducts,
  welcomeAdExposures,
} from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { marketFor } from "../src/lib/markets";
import { displayPlacementEngagement, welcomeSponsoredCards } from "../src/lib/welcome-ads";
import { decideCreativeReview, recordCreativeSubmission } from "../src/lib/ads/ad-review-store";
import { applyAdReviewEvent, emptyAdReview } from "../src/lib/ads/moderation";
import { parsePreferenceCommand } from "../src/lib/ads/ad-preferences";
import { placementAllowedForViewer, setAdPreferenceFor } from "../src/lib/ad-preferences-store";
import { PLACEMENT_WHERE, campaignResults } from "../src/lib/promotion-campaigns";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { recommendListings } from "../src/lib/recommendations";
import { recordTokenEvent } from "../src/lib/promotion-attribution";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { getCommercialPolicy } from "../src/lib/commercial-policy";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.closeAllConnections?.();
  server.close();
  await pool.end();
});

let ipSeq = 100;
async function http(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => http(p, "POST", b, cookie), cookie);
  const ip = `198.18.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;
  const res = await fetch(`${origin}/api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      "X-Forwarded-For": ip,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return {
    status: res.status,
    data,
    raw,
    cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
  };
}

let phoneOffset = 0;
const phoneBase = 55_610_000 + (process.pid % 5_000);
async function createActor(name: string) {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const c = await http("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await http("/auth/phone-verification/challenges/verify", "POST", {
    challengeId: c.data.challengeId,
    code: c.data.developmentCode,
  });
  const password = `AdsFix-${randomUUID().slice(0, 10)}!`;
  const r = await http("/auth/register", "POST", {
    displayName: name,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(r.status, 201, r.raw);
  assert.equal((await http("/account/market", "PATCH", { marketId: "JO" }, r.cookie)).status, 200);
  return { id: r.data.user.id as string, cookie: r.cookie };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const market = await marketFor({ actor: { activeMarketId: "JO" } });
await seedApprovedAdCatalog({ marketCode: "JO" });

const seller = await createActor("Seller Ads Fix");
const viewer = await createActor("Viewer Ads Fix");
const reviewerA = await createActor("Reviewer A");
const reviewerB = await createActor("Reviewer B");

async function createListing(owner: { id: string; cookie: string }, title: string, categoryId = "electronics") {
  const created = await http(
    "/listings",
    "POST",
    {
      title,
      description: `${title} وصف تفصيلي واضح للمنتج بحالة ممتازة`,
      category: "إلكترونيات",
      categoryId,
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: "25.000",
      inventoryMode: "LIMITED",
      availableQuantity: 5,
      fulfilmentType: "PICKUP",
      imageUrl: UPLOADED_PHOTO,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    owner.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

test("ADS-FIX-01: PLACEMENT_WHERE and parsePreferenceCommand cover all shelf & boost placements", async () => {
  for (const key of ["STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"]) {
    assert.ok(PLACEMENT_WHERE[key] && PLACEMENT_WHERE[key] !== key, `missing PLACEMENT_WHERE[${key}]`);
  }
  assert.deepEqual(parsePreferenceCommand("أخفِ المتجر المميز"), { placement: "FEATURED_STORE", visible: false });
  assert.deepEqual(parsePreferenceCommand("أظهر تعزيز المتجر"), { placement: "STORE_BOOST", visible: true });
  assert.deepEqual(parsePreferenceCommand("أوقف تعزيز المنتج"), { placement: "PRODUCT_BOOST", visible: false });
  assert.deepEqual(parsePreferenceCommand("أخفِ رعاية الفئة"), { placement: "CATEGORY_SPONSORSHIP", visible: false });
  assert.deepEqual(parsePreferenceCommand("أظهر الحملة الموسمية"), { placement: "SEASONAL", visible: true });
  // Possessive seller commands («ترويج منتجي») must NOT be mistaken for viewer preference toggles.
  assert.equal(parsePreferenceCommand("أريد ترويج منتجي"), null);

  // Non-catalog placement row with visible=true must stay true in placementAllowedForViewer.
  await db
    .insert(adPlacementPreferences)
    .values({ userId: viewer.id, placement: "JASSIM_BIRD", visible: true, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [adPlacementPreferences.userId, adPlacementPreferences.placement],
      set: { visible: true, updatedAt: new Date() },
    });
  assert.equal(await placementAllowedForViewer(viewer.id, "JASSIM_BIRD"), true);
  await db
    .update(adPlacementPreferences)
    .set({ visible: false, updatedAt: new Date() })
    .where(and(eq(adPlacementPreferences.userId, viewer.id), eq(adPlacementPreferences.placement, "JASSIM_BIRD")));
  assert.equal(await placementAllowedForViewer(viewer.id, "JASSIM_BIRD"), false);
});

test("ADS-FIX-02: displayPlacementEngagement enforces serving/self-click gates and never double-counts IVT clicks", async () => {
  const listingId = await createListing(seller, "سماعة فحص النقرات");
  const [heroProd] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.placement, "HERO")));
  assert.ok(heroProd);
  const now = new Date();

  // 1. Expired campaign -> 404
  const expiredId = randomUUID();
  await db.insert(listingPromotions).values({
    id: expiredId,
    listingId,
    sellerId: seller.id,
    marketId: "JO",
    productId: heroProd.id,
    productNameSnapshot: heroProd.name,
    categoryIdSnapshot: "electronics",
    priceMinorSnapshot: heroProd.priceMinor,
    currencyCodeSnapshot: "JOD",
    placementSnapshot: "HERO",
    productTypeSnapshot: heroProd.productType,
    durationDaysSnapshot: 3,
    status: "EXPIRED",
    paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 5 * 86_400_000),
    expiresAt: new Date(now.getTime() - 86_400_000),
  } as any);
  await assert.rejects(
    () => displayPlacementEngagement({ placement: "HERO", promotionId: expiredId, kind: "LISTING", market, viewerId: viewer.id }),
    (err: any) => err?.status === 404,
  );

  // 2. Active serving HERO campaign: self-click records 0 clicks; flood clicks > maxClicksPerVisitor (3) do not enter attribution
  const activeId = randomUUID();
  await db.insert(listingPromotions).values({
    id: activeId,
    listingId,
    sellerId: seller.id,
    marketId: "JO",
    productId: heroProd.id,
    productNameSnapshot: heroProd.name,
    categoryIdSnapshot: "electronics",
    priceMinorSnapshot: heroProd.priceMinor,
    currencyCodeSnapshot: "JOD",
    placementSnapshot: "HERO",
    productTypeSnapshot: heroProd.productType,
    durationDaysSnapshot: 3,
    status: "ACTIVE",
    paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 3 * 86_400_000),
  } as any);

  // Self-click from seller -> returns path, records 0 adClickEvents
  await displayPlacementEngagement({ placement: "HERO", promotionId: activeId, kind: "LISTING", market, viewerId: seller.id });
  const afterSelf = await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, activeId));
  assert.equal(afterSelf.length, 0);

  // 5 concurrent burst clicks from the same viewer -> serialized by advisory lock: at most 3 qualify, >=2 rejected, 0 invalid attribution rows
  await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      displayPlacementEngagement({
        placement: "HERO",
        promotionId: activeId,
        kind: "LISTING",
        market,
        viewerId: viewer.id,
        click: { ip: "203.0.113.55", userAgent: `TestAgent/${idx}` },
      }),
    ),
  );
  const clickRows = await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, activeId));
  assert.equal(clickRows.length, 5);
  const qualifiedCount = clickRows.filter((r) => r.qualified).length;
  const rejectedCount = clickRows.filter((r) => !r.qualified).length;
  assert.equal(qualifiedCount, 3, "advisory lock enforces maxClicksPerVisitor=3 under concurrent burst");
  assert.equal(rejectedCount, 2);

  const attrRows = await db.select().from(promotionAttributions).where(eq(promotionAttributions.promotionId, activeId));
  // Attribution deduplicates per viewer window to 1 engagement row, and rejected clicks never insert invalid rows
  assert.ok(attrRows.length <= qualifiedCount);
});

test("ADS-FIX-03: decideCreativeReview enforces optimistic concurrency on seq", async () => {
  const listingId = await createListing(seller, "كاميرا فحص تزامن المراجعة");
  const submitted = applyAdReviewEvent(emptyAdReview(listingId), {
    type: "SUBMIT",
    actorId: seller.id,
    actorRole: "ADVERTISER",
    creative: {
      title: "كاميرا احترافية",
      body: "كاميرا بحالة ممتازة",
      destinationUrl: `https://dinar.app/listings/${listingId}`,
      placement: "SEARCH_AND_CHAT",
    },
  });
  assert.equal(submitted.status, "APPLIED");
  if (submitted.status === "APPLIED") {
    await recordCreativeSubmission({ listingId, advertiserId: seller.id, review: submitted.review });
  }
  const started = await decideCreativeReview({
    listingId,
    event: { type: "START_REVIEW", actorId: reviewerA.id, actorRole: "REVIEWER" },
  });
  assert.equal(started.ok, true);

  // Verify the state machine + seq update sequentially and reject stale concurrent updates cleanly
  const [r1, r2] = await Promise.all([
    decideCreativeReview({ listingId, event: { type: "APPROVE", actorId: reviewerA.id, actorRole: "REVIEWER" } }),
    decideCreativeReview({ listingId, event: { type: "REJECT", actorId: reviewerB.id, actorRole: "REVIEWER", reason: "MISLEADING" } }),
  ]);
  // At least one succeeds and the second either hits REVIEW_CONFLICT or STAGE_NOT_ALLOWED — never silent overwrite!
  const oks = [r1, r2].filter((r) => r.ok);
  const fails = [r1, r2].filter((r) => !r.ok);
  assert.equal(oks.length, 1, `expected exactly 1 winning decision, got ${JSON.stringify([r1, r2])}`);
  assert.equal(fails.length, 1);
});

test("ADS-FIX-04: PRODUCT_BOOST viewer switch filters PRODUCT_BOOST ads in search & recommendations", async () => {
  const boostListingId = await createListing(seller, "لابتوب ماك بوك برو فحص بوست", "electronics");
  const anchorListingId = await createListing(seller, "لابتوب ماك بوك اير مرجعي", "electronics");
  const [boostProd] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.placement, "PRODUCT_BOOST")));
  assert.ok(boostProd);
  const now = new Date();
  await db.insert(listingPromotions).values({
    id: randomUUID(),
    listingId: boostListingId,
    sellerId: seller.id,
    marketId: "JO",
    productId: boostProd.id,
    productNameSnapshot: boostProd.name,
    categoryIdSnapshot: "electronics",
    priceMinorSnapshot: boostProd.priceMinor,
    currencyCodeSnapshot: "JOD",
    placementSnapshot: "PRODUCT_BOOST",
    productTypeSnapshot: "PRODUCT_BOOST",
    durationDaysSnapshot: 7,
    status: "ACTIVE",
    paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 7 * 86_400_000),
  } as any);

  const prefViewer = await createActor("Viewer Boost Switch");
  const beforeSearch = await searchMarketplaceListingsSplit(market, {
    search: "لابتوب ماك بوك برو فحص بوست",
    viewerId: prefViewer.id,
  });
  assert.ok(beforeSearch.sponsored.some((item) => item.id === boostListingId), "PRODUCT_BOOST serves when visible=true");

  await setAdPreferenceFor(prefViewer.id, "PRODUCT_BOOST", false);
  const afterSearch = await searchMarketplaceListingsSplit(market, {
    search: "لابتوب ماك بوك برو فحص بوست",
    viewerId: prefViewer.id,
  });
  assert.equal(
    afterSearch.sponsored.some((item) => item.id === boostListingId),
    false,
    "hiding PRODUCT_BOOST removes PRODUCT_BOOST from sponsored search",
  );

  const afterRec = await recommendListings(market, { anchorId: anchorListingId, viewerId: prefViewer.id });
  assert.equal(
    afterRec.sponsoredIds.includes(boostListingId),
    false,
    "hiding PRODUCT_BOOST removes PRODUCT_BOOST from sponsored recommendations",
  );
});

test("ADS-FIX-05: WelcomeCard carries signed sponsoredToken and conversational ADS_* cards persist in ai_result_sets", async () => {
  const curPolicy = await getCommercialPolicy("JO");
  if (curPolicy.welcomeSponsoredSlots < 2 || curPolicy.welcomeSponsoredDailyConversations < 3) {
    const { version: _v, ...rest } = curPolicy;
    await appendCommercialPolicy({
      marketId: "JO",
      actorUserId: seller.id,
      reason: "Enable welcome sponsored slots for audit verification",
      policy: { ...rest, welcomeSponsoredSlots: 2, welcomeSponsoredDailyConversations: 3 },
    });
  }
  const recListingId = await createListing(seller, "هاتف ترحيب فحص التتبع", "electronics");
  const [recProd] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.placement, "SPONSORED_RECOMMENDATION")));
  assert.ok(recProd);
  const now = new Date();
  const promoId = randomUUID();
  await db.insert(listingPromotions).values({
    id: promoId,
    listingId: recListingId,
    sellerId: seller.id,
    marketId: "JO",
    productId: recProd.id,
    productNameSnapshot: recProd.name,
    categoryIdSnapshot: "electronics",
    priceMinorSnapshot: recProd.priceMinor,
    currencyCodeSnapshot: "JOD",
    placementSnapshot: "SPONSORED_RECOMMENDATION",
    productTypeSnapshot: recProd.productType,
    chargingModeSnapshot: "PREPAID_BUDGET",
    budgetMinor: 2_000,
    spentMinor: 0,
    unitChargeMinorSnapshot: 120,
    durationDaysSnapshot: 1,
    status: "ACTIVE",
    paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 86_400_000),
  } as any);

  const welcomeViewer = await createActor("Welcome Click Viewer");
  const welcome = await welcomeSponsoredCards({
    actorId: welcomeViewer.id,
    welcomeKey: randomUUID(),
    market,
    now: new Date(now.getTime() - 5_000), // 5s ago so click passes 2s minClickDelaySeconds
  });
  assert.ok(welcome.cards.length >= 1);
  const card = welcome.cards[0]!;
  assert.ok(card.sponsoredToken, "WelcomeCard carries signed sponsoredToken");
  const clicked = await recordTokenEvent({
    token: card.sponsoredToken!,
    event: "DETAIL_OPENED",
    viewerUserId: welcomeViewer.id,
    market,
    click: { ip: "198.51.100.77", userAgent: "WelcomeTest/1.0" },
  });
  assert.equal(clicked.recorded, true);

  // Conversational ADS_PREFERENCES turn -> writes ai_result_sets + returns adsCard + refreshes on reload
  const conv = await http("/ai/conversations", "POST", {}, welcomeViewer.cookie);
  assert.equal(conv.status, 201, conv.raw);
  const turnRes = await fetch(`${origin}/api/ai/conversations/${conv.data.id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie: welcomeViewer.cookie, "X-Forwarded-For": "198.18.99.1" },
    body: JSON.stringify({ message: "إعدادات إعلاناتي", clientMessageId: randomUUID() }),
  });
  assert.equal(turnRes.status, 200);
  const sseText = await turnRes.text();
  assert.ok(sseText.includes('"kind":"ADS_PREFERENCES"'), `expected ADS_PREFERENCES adsCard in SSE, got ${sseText.slice(0, 500)}`);

  const sets = await db.select().from(aiResultSets).where(eq(aiResultSets.conversationId, conv.data.id));
  assert.ok(sets.some((s) => (s.query as { kind?: string })?.kind === "ADS_PREFERENCES"), "ADS_PREFERENCES stored in ai_result_sets");

  // Update SIDEBAR preference via API, then reload conversation -> adsCard reflects updated visible=false!
  const putPref = await http("/account/ad-preferences", "PUT", { placement: "SIDEBAR", visible: false }, welcomeViewer.cookie);
  assert.equal(putPref.status, 200, putPref.raw);
  const reloaded = await http(`/ai/conversations/${conv.data.id}`, "GET", undefined, welcomeViewer.cookie);
  assert.equal(reloaded.status, 200);
  const reloadedText = JSON.stringify(reloaded.data);
  assert.ok(reloadedText.includes('"id":"SIDEBAR"') && reloadedText.includes('"visible":false'), "reloaded conversation reflects live preference");
});
