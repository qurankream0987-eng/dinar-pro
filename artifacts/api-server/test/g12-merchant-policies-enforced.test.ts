/**
 * G-12: merchant policies enforced by the server, behind the DINAR_MERCHANT_POLICIES kill switch.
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
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT"; // orders exist only in the dormant checkout module (contact-first is the 1.0 default)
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
const phoneBase = 51_300_000 + ((Date.now() + process.pid + 41) % 140_000);
let offset = 0;
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `G12-${randomUUID().slice(0, 10)}!`;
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

test("G12-1 paused store: contact withheld with a clear message; new order is a typed 409; old orders untouched", async () => {
  const { shop, listingId } = await shopWithListing();
  const before = await order(listingId);
  assert.equal(before.status, 201, before.raw);
  await activate(shop, "ORDERING_PAUSED", { paused: true, reason: "جرد سنوي" });
  const view = await detail(listingId);
  assert.equal(view.status, 200, view.raw);
  assert.equal(view.data.sellerContact, undefined);
  assert.equal(view.data.contactBlocked.code, "STORE_PAUSED");
  assert.match(view.data.contactBlocked.message, /أوقف استقبال الطلبات.*جرد سنوي/u);
  const refused = await order(listingId);
  assert.equal(refused.status, 409, refused.raw);
  assert.equal(refused.data.code, "STORE_PAUSED");
  const [old] = await db.select().from(orders).where(eq(orders.id, before.data.id));
  assert.equal(old!.status, "CREATED", "the earlier order is unchanged");
  assert.equal((await request(`/orders/${before.data.id}`, "GET", undefined, buyer.cookie)).status, 200);
});

test("G12-2 out of stock with the merchant's message replaces the contact", async () => {
  const { shop, listingId } = await shopWithListing(1);
  await activate(shop, "OUT_OF_STOCK", { action: "TELL_ONLY", message: "نفدت الكمية، تصلنا دفعة جديدة الأسبوع القادم", promiseDate: null });
  assert.ok((await detail(listingId)).data.sellerContact, "in stock: contact shown");
  assert.equal((await order(listingId)).status, 201);
  const view = await detail(listingId);
  assert.equal(view.data.contactBlocked?.code, "OUT_OF_STOCK", view.raw);
  assert.match(view.data.contactBlocked.message, /نفدت الكمية/u);
  assert.equal(view.data.sellerContact, undefined);
});

test("G12-3 minimum order enforced inside order creation", async () => {
  const { shop, listingId } = await shopWithListing();
  await activate(shop, "MIN_ORDER", { minQuantity: 3 });
  const small = await order(listingId, 2);
  assert.equal(small.status, 409, small.raw);
  assert.equal(small.data.code, "MIN_ORDER_NOT_MET");
  assert.equal((await order(listingId, 3)).status, 201);
});

test("G12-4 concurrency: a pause confirmed while orders are placed is never half-applied", async () => {
  const { shop, listingId } = await shopWithListing(50);
  const p = await request(`/businesses/${shop}/merchant-policies/proposals`, "POST", { kind: "ORDERING_PAUSED", rule: { paused: true } }, owner.cookie);
  const results = await Promise.all([
    ...Array.from({ length: 6 }, () => order(listingId)),
    request(`/merchant-policies/${p.data.policy.id}/confirm`, "POST", { expectedVersion: p.data.policy.version }, owner.cookie),
    ...Array.from({ length: 6 }, () => order(listingId)),
  ]);
  const confirmed = results[6]!;
  assert.equal(confirmed.status, 200, confirmed.raw);
  const orderResults = results.filter((_, i) => i !== 6);
  assert.ok(orderResults.every((r) => r.status === 201 || (r.status === 409 && r.data.code === "STORE_PAUSED")), orderResults.map((r) => r.status).join(","));
  // After the pause commits, every new attempt is refused.
  assert.equal((await order(listingId)).data.code, "STORE_PAUSED");
});

test("G12-5 kill switch OFF: policy routes 404, nothing enforced, nothing displayed", async () => {
  const { shop, listingId } = await shopWithListing();
  await activate(shop, "ORDERING_PAUSED", { paused: true });
  process.env.DINAR_MERCHANT_POLICIES = "false";
  try {
    assert.equal((await request(`/businesses/${shop}/merchant-policies`, "GET", undefined, owner.cookie)).status, 404);
    assert.equal((await request(`/businesses/${shop}/merchant-policies/proposals`, "POST", { kind: "MIN_ORDER", rule: { minQuantity: 2 } }, owner.cookie)).status, 404);
    const view = await detail(listingId);
    assert.equal(view.data.contactBlocked, undefined);
    assert.ok(view.data.sellerContact);
    assert.equal((await order(listingId)).status, 201, "no enforcement the switch says is off");
  } finally {
    process.env.DINAR_MERCHANT_POLICIES = "true";
  }
});

test("G12-6 payment-related policy kinds are refused while payments are off", async () => {
  const { shop } = await shopWithListing();
  process.env.DINAR_DEAL_PAYMENTS = "false";
  try {
    const r = await request(`/businesses/${shop}/merchant-policies/proposals`, "POST", { kind: "PAYMENT_GATEWAY", rule: { enabled: true } }, owner.cookie);
    assert.equal(r.status, 409, r.raw);
    assert.equal(r.data.code, "POLICY_KIND_DISABLED");
  } finally {
    delete process.env.DINAR_DEAL_PAYMENTS;
  }
});
