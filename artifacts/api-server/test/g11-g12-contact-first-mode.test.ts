/**
 * G-11/G-12 in the CONTACT_FIRST default (no BDINAR_COMMERCE_MODE): what works and what is unreachable.
 * Real API, disposable loopback database, no network, no money.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, db, markets, offers, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE; // the 1.0 default
process.env.DINAR_MERCHANT_POLICIES = "true";

const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.53.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_330_000 + ((Date.now() + process.pid + 43) % 140_000);
let offset = 0;
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `G12CF-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const owner = await register("صاحب متجر السياسات");
const buyer = await register("مشتري السياسات");
async function shopWithListing(stock = 20) {
  const shop = randomUUID();
  await db.insert(businessProfiles).values({ id: shop, ownerUserId: owner.id, marketId: "JO", displayName: "متجر", normalizedName: `g12-${shop.slice(0, 8)}`, categoryKey: "RETAIL", idempotencyKey: `bp-${shop}`, verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: buyer.id, publicationStatus: "PUBLISHED" } as any);
  const created = await request("/listings", "POST", {
    title: `مصباح مكتب ${randomUUID().slice(0, 4)}`, description: "منتج للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: stock, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
  }, owner.cookie);
  assert.equal(created.status, 201, created.raw);
  // Attach the listing to the business (as the business catalog does).
  await db.update(offers).set({ businessProfileId: shop }).where(eq(offers.id, created.data.id));
  return { shop, listingId: created.data.id as string };
}
async function activate(shop: string, kind: string, rule: Record<string, unknown>) {
  const p = await request(`/businesses/${shop}/merchant-policies/proposals`, "POST", { kind, rule }, owner.cookie);
  assert.equal(p.status, 201, p.raw);
  const c = await request(`/merchant-policies/${p.data.policy.id}/confirm`, "POST", { expectedVersion: p.data.policy.version }, owner.cookie);
  assert.equal(c.status, 200, c.raw);
  return c.data.id as string;
}
const order = (listingId: string, quantity = 1) => request("/orders", "POST", { listingId, quantity, fulfilmentType: "PICKUP", idempotencyKey: `g12-${randomUUID()}` }, buyer.cookie);
const detail = (listingId: string) => request(`/listings/${listingId}`, "GET", undefined, buyer.cookie);

const reveal = (listingId: string) => request(`/listings/${listingId}/contact`, "POST", {}, buyer.cookie);

test("CF-0 the mode really is CONTACT_FIRST: /auth/me says so and creating an order is refused (409 CONTACT_FIRST)", async () => {
  assert.equal((await request("/auth/me", "GET", undefined, buyer.cookie)).data.commerceMode, "CONTACT_FIRST");
  const { listingId } = await shopWithListing();
  const refused = await order(listingId);
  assert.equal(refused.status, 409, refused.raw);
  assert.equal(refused.data.code, "CONTACT_FIRST");
});

test("CF-1 G-12 paused store: the offer page and the conversation's contact action both withhold the number", async () => {
  const { shop, listingId } = await shopWithListing();
  assert.equal((await reveal(listingId)).status, 200, "before the pause the contact is revealed");
  await activate(shop, "ORDERING_PAUSED", { paused: true, reason: "جرد سنوي" });
  const view = await detail(listingId);
  assert.equal(view.data.sellerContact, undefined);
  assert.equal(view.data.contactBlocked?.code, "STORE_PAUSED");
  const viaChat = await reveal(listingId);
  assert.equal(viaChat.status, 409, `contact action must also be withheld: ${viaChat.raw}`);
  assert.equal(viaChat.data.code, "STORE_PAUSED");
  assert.doesNotMatch(viaChat.raw, /\+\d{7,}/, "no number in the refusal");
});

test("CF-2 G-12 out of stock (quantity 0 set by the seller): both contact paths show the merchant's message instead of the number", async () => {
  const { shop, listingId } = await shopWithListing(1);
  await activate(shop, "OUT_OF_STOCK", { action: "TELL_ONLY", message: "نفدت الكمية، تصلنا دفعة جديدة", promiseDate: null });
  await db.update(offers).set({ availableQuantity: 0 }).where(eq(offers.id, listingId));
  const view = await detail(listingId);
  assert.equal(view.data.contactBlocked?.code, "OUT_OF_STOCK", view.raw);
  const viaChat = await reveal(listingId);
  assert.equal(viaChat.status, 409, viaChat.raw);
  assert.equal(viaChat.data.code, "OUT_OF_STOCK");
});

test("CF-3 G-12 MIN_ORDER and G-11 deal terms are order-bound: unreachable in CONTACT_FIRST (no order exists to check or attach terms to)", async () => {
  const { shop, listingId } = await shopWithListing();
  await activate(shop, "MIN_ORDER", { minQuantity: 3 });
  const refused = await order(listingId, 1);
  assert.equal(refused.data.code, "CONTACT_FIRST", "refused by the mode, not by the policy");
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0, "no order rows in contact-first");
  assert.equal((await request(`/orders/${randomUUID()}/deal-card`, "GET", undefined, buyer.cookie)).status, 404);
});
