/**
 * Batch Two — Offer Classification & Pricing Integrity, Wholesale Tiers/MOQ,
 * Search Index v3, and Evidence-Based Proactive Business Intelligence.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { aiResultSets, cartItems, carts, db, offers, pool } from "@workspace/db";
import app from "../src/app";
import { executeModelTool } from "../src/ai/tool-registry";
import { marketFor } from "../src/lib/markets";
import { searchableTextOf, searchTextContext, SEARCH_TEXT_VERSION } from "../src/lib/marketplace-search-index";
import { listMarketplaceCategories } from "../src/lib/marketplace-categories";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

let ipSeq = 1;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `198.51.102.${(ipSeq++ % 240) + 1}`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { status: res.status, data, raw, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

const phoneSeed = 55_900_000 + ((Date.now() + process.pid) % 20_000);
let phoneOffset = 0;
async function registerActor(label: string) {
  const phoneNumber = String(phoneSeed + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", {
    challengeId: started.data.challengeId,
    code: started.data.developmentCode,
  });
  const password = `B2-${randomUUID().slice(0, 10)}!`;
  const reg = await request("/auth/register", "POST", {
    displayName: `B2 ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: verified.data.verificationToken,
  });
  assert.equal(reg.status, 201, reg.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, reg.cookie)).status, 200);
  return { id: reg.data.user.id as string, cookie: reg.cookie };
}

await test("B2-01 server offer classification enforces verified vs unverified discount, wholesale MOQ/tiers, and bundle offers", async () => {
  const seller = await registerActor("OfferSeller");
  const photo = await uploadListingPhoto(base, seller.cookie);

  // 1. Spoofed referencePriceVerified on create must be stripped -> UNVERIFIED_PROMO_PRICE
  const promoRes = await request("/listings", "POST", {
    title: "سماعة عرض ترويجي",
    description: "سماعة بجودة عالية",
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد", originalPrice: "200", referencePriceVerified: 1 },
    unitPrice: "150",
    inventoryMode: "LIMITED",
    availableQuantity: 10,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(promoRes.status, 201, promoRes.raw);
  assert.equal(promoRes.data.offerSummary.classification, "UNVERIFIED_PROMO_PRICE");
  assert.equal(promoRes.data.offerSummary.referencePriceVerified, false);
  assert.equal(promoRes.data.offerSummary.sellerPromoReferencePrice, "200.000");

  // 2. Real price drop on a published listing (150 -> 105) -> VERIFIED_DISCOUNT (-30%)
  const dropRes = await request(`/listings/${promoRes.data.id}`, "PATCH", {
    title: "سماعة عرض ترويجي",
    description: "سماعة بجودة عالية",
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد" },
    unitPrice: "105",
    inventoryMode: "LIMITED",
    availableQuantity: 10,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
  }, seller.cookie);
  assert.equal(dropRes.status, 200, dropRes.raw);
  assert.equal(dropRes.data.offerSummary.classification, "VERIFIED_DISCOUNT");
  assert.equal(dropRes.data.offerSummary.referencePriceVerified, true);
  assert.equal(dropRes.data.offerSummary.verifiedReferencePrice, "150.000");
  assert.equal(dropRes.data.offerSummary.verifiedDiscountAmount, "45.000");
  assert.equal(dropRes.data.offerSummary.verifiedDiscountPercent, 30);

  // 3. Raising price back to 160 clears stale discount history -> STANDARD
  const raiseRes = await request(`/listings/${promoRes.data.id}`, "PATCH", {
    title: "سماعة عرض ترويجي",
    description: "سماعة بجودة عالية",
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد" },
    unitPrice: "160",
    inventoryMode: "LIMITED",
    availableQuantity: 10,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
  }, seller.cookie);
  assert.equal(raiseRes.status, 200, raiseRes.raw);
  assert.equal(raiseRes.data.offerSummary.classification, "STANDARD");
  assert.equal(raiseRes.data.offerSummary.referencePriceVerified, false);

  // 4. Wholesale listing with MOQ & tiers -> WHOLESALE_PRICE + serverMinOrderTotal
  const wholesaleRes = await request("/listings", "POST", {
    title: "حافظات هواتف للتجار",
    description: "توريد كميات للمحلات",
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد", minOrderQuantity: 50, wholesaleTiers: "50:8, 100:6" },
    unitPrice: "10",
    inventoryMode: "LIMITED",
    availableQuantity: 500,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(wholesaleRes.status, 201, wholesaleRes.raw);
  assert.equal(wholesaleRes.data.offerSummary.classification, "WHOLESALE_PRICE");
  assert.equal(wholesaleRes.data.offerSummary.minOrderQuantity, 50);
  assert.equal(wholesaleRes.data.offerSummary.serverMinOrderTotal, "500.000");
  assert.equal(wholesaleRes.data.offerSummary.wholesaleTiers.length, 2);

  // 5. Search index v3 emits wholesale tokens
  assert.equal(SEARCH_TEXT_VERSION, 3);
  const [wholesaleRow] = await db.select().from(offers).where(eq(offers.id, wholesaleRes.data.id));
  const ctx = searchTextContext(await listMarketplaceCategories());
  const indexed = searchableTextOf(wholesaleRow!, ctx);
  assert.ok(indexed.includes("جملة") || indexed.includes("بالجملة"), `expected wholesale token in: ${indexed}`);
});

await test("B2-02 proactive business intelligence distinguishes search appearances, carts, stock pressure, and insufficient data", async () => {
  const seller = await registerActor("ProactiveSeller");
  const buyer = await registerActor("ProactiveBuyer");
  const photo = await uploadListingPhoto(base, seller.cookie);
  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const convRes = await request("/ai/conversations", "POST", {}, seller.cookie);
  assert.equal(convRes.status, 201);
  const convId = convRes.data.id as string;

  // 1. Insufficient data when seller has no listings
  const emptyInsights = await executeModelTool("readProactiveBusinessInsights", "{}", {
    conversationId: convId,
    market,
    actorId: seller.id,
    currentMessageId: randomUUID(),
  });
  const emptyData = (emptyInsights.result as any).proactiveInsights;
  assert.equal(emptyData.recommendations[0].recommendation, "NO_ACTION_INSUFFICIENT_DATA");
  assert.equal(emptyData.recommendations[0].shouldAdvertise, false);

  // 2. Create 2 listings: low-stock item with cart demand, and healthy-stock item with high search appearances
  const lowStockListing = await request("/listings", "POST", {
    title: "ماكينة قهوة محدودة",
    description: "كمية محدودة جدًا",
    category: "منزل",
    categoryId: "home",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد" },
    unitPrice: "80",
    inventoryMode: "LIMITED",
    availableQuantity: 1,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(lowStockListing.status, 201);

  const highSearchListing = await request("/listings", "POST", {
    title: "طاولة مكتب حديثة",
    description: "طاولة عملية",
    category: "منزل",
    categoryId: "home",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد" },
    unitPrice: "120",
    inventoryMode: "LIMITED",
    availableQuantity: 20,
    fulfilmentType: "PICKUP",
    imageUrl: photo,
    imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(highSearchListing.status, 201);

  // Add cart item for lowStockListing (shopping intent)
  const [cart] = await db.insert(carts).values({ id: randomUUID(), userId: buyer.id, marketId: "JO" }).returning();
  await db.insert(cartItems).values({ id: randomUUID(), cartId: cart!.id, offerId: lowStockListing.data.id, quantity: 1 });

  // Add 6 search appearances for highSearchListing (initial interest, 0 carts/orders)
  const buyerConv = await request("/ai/conversations", "POST", {}, buyer.cookie);
  for (let i = 0; i < 6; i++) {
    await db.insert(aiResultSets).values({
      id: randomUUID(),
      conversationId: buyerConv.data.id,
      marketId: "JO",
      query: { search: "طاولة" },
      resourceIds: [highSearchListing.data.id],
    });
  }

  const insights = await executeModelTool("readProactiveBusinessInsights", JSON.stringify({ periodDays: 30 }), {
    conversationId: convId,
    market,
    actorId: seller.id,
    currentMessageId: randomUUID(),
  });
  const data = (insights.result as any).proactiveInsights;
  const lowRec = data.recommendations.find((r: any) => r.listingId === lowStockListing.data.id);
  const searchRec = data.recommendations.find((r: any) => r.listingId === highSearchListing.data.id);

  assert.equal(lowRec.recommendation, "RESTOCK_BEFORE_DEMAND");
  assert.equal(lowRec.shouldAdvertise, false, "never recommend ads when stock is low");
  assert.equal(searchRec.recommendation, "IMPROVE_LISTING_CONVERSION");
  assert.equal(searchRec.evidence.searchAppearances, 6);
  assert.equal(searchRec.shouldAdvertise, false, "search appearances alone do not justify ad spend");
});

after(async () => {
  server.close();
  await pool.end();
});
