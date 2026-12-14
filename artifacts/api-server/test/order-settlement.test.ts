/** Contact after seller acceptance and the buyer's off-platform payment preference (information only). */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.44.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "", cache: response.headers.get("cache-control") ?? "" };
}
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 29) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Settle-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie, phone: `+965${phoneNumber}` };
}

await test("contact appears only after the seller accepts; payment preference is information only", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const [seller, buyer, stranger] = await Promise.all(["بائع التسوية", "مشتري التسوية", "غريب"].map(register));
  const listing = await request("/listings", "POST", {
    title: `ساعة ${randomUUID().slice(0, 4)}`, description: "ساعة للاختبار فقط لا تباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactPhone: "+962790000123",
    // P2: product-card consent; it does not release the number inside an order by itself.
    contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(listing.status, 201, listing.raw);
  const order = await request("/orders", "POST", { listingId: listing.data.id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `settle-${randomUUID()}` }, buyer.cookie);
  assert.equal(order.status, 201, order.raw);
  const orderId = order.data.id as string;
  const [before] = await db.select().from(orders).where(eq(orders.id, orderId));

  const pending = await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, buyer.cookie);
  assert.equal(pending.status, 200);
  assert.match(pending.cache, /no-store/);
  assert.equal(pending.data.available, false);
  assert.equal(pending.data.reason, "AWAITING_SELLER_ACCEPTANCE");
  assert.equal(pending.data.counterpart, null);
  assert.ok(!pending.raw.includes(seller.phone) && !pending.raw.includes("+962790000123"), "no phone before acceptance");
  assert.deepEqual(pending.data.settlementMethods.map((m: any) => m.method), ["CASH", "BANK_TRANSFER", "CLIQ"], "Jordan offers CliQ");
  assert.equal((await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, stranger.cookie)).status, 404);

  // The buyer can state a preference before acceptance; it is information only.
  assert.equal((await request(`/orders/${orderId}/settlement-preference`, "PUT", { method: "KNET" }, buyer.cookie)).status, 400, "KNET is not a Jordan method");
  assert.equal((await request(`/orders/${orderId}/settlement-preference`, "PUT", { method: "CLIQ" }, seller.cookie)).status, 404, "only the buyer states it");
  assert.equal((await request(`/orders/${orderId}/settlement-preference`, "PUT", { method: "CLIQ" }, stranger.cookie)).status, 404);
  assert.equal((await request(`/orders/${orderId}/settlement-preference`, "PUT", { method: "CLIQ", paid: true }, buyer.cookie)).status, 400, "strict body");
  const set = await request(`/orders/${orderId}/settlement-preference`, "PUT", { method: "CLIQ" }, buyer.cookie);
  assert.equal(set.status, 200, set.raw);
  assert.equal(set.data.settlementPreference.label, "كليك (CliQ)");

  assert.equal((await request(`/orders/${orderId}/accept`, "POST", {}, seller.cookie)).status, 200);
  // The product-card consent is separate: the seller consents for this order too (owner decision 2026-12-04).
  assert.equal((await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, buyer.cookie)).data.counterpart.phone, null);
  assert.equal((await request(`/orders/${orderId}/contact-sharing`, "PUT", { phone: true, whatsapp: false, confirmed: true }, seller.cookie)).status, 200);
  const forBuyer = await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, buyer.cookie);
  assert.equal(forBuyer.data.available, true);
  assert.equal(forBuyer.data.counterpart.role, "SELLER");
  assert.equal(forBuyer.data.counterpart.phone, "+962790000123", "the listing's contact number wins");
  assert.equal(forBuyer.data.counterpart.phoneVerified, false, "a listing-specific number is never called verified");
  assert.equal(forBuyer.data.settlementPreference.method, "CLIQ");
  assert.match(forBuyer.data.notice, /خارج جاسم/);
  const forSeller = await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, seller.cookie);
  assert.equal(forSeller.data.counterpart.role, "BUYER");
  // P2.1b: accepting the order is not the buyer's consent; the buyer's number stays hidden.
  assert.equal(forSeller.data.counterpart.phone, null);
  assert.equal(forSeller.data.counterpart.whatsapp, null);
  assert.ok(!forSeller.raw.includes(buyer.phone), "no buyer number without the buyer's consent");
  assert.equal(forSeller.data.settlementPreference.method, "CLIQ", "the seller sees how the buyer prefers to pay");
  assert.equal((await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, stranger.cookie)).status, 404);

  // Nothing financial changed: status, totals, payment fields and the fee snapshot are untouched.
  const [after] = await db.select().from(orders).where(eq(orders.id, orderId));
  assert.equal(after!.subtotalMinor, before!.subtotalMinor);
  for (const key of ["selectedPaymentMethod", "paymentStatus", "payment", "commission", "items", "paymentMode"])
    assert.deepEqual((after!.data as any)[key], (before!.data as any)[key], key);
  assert.equal(after!.status, "ACCEPTED");
});

await test("P2: without the seller's consent, accepting an order shares no seller number", async () => {
  const [seller, buyer] = await Promise.all(["بائع بلا موافقة", "مشتري بلا موافقة"].map(register));
  const listing = await request("/listings", "POST", {
    title: `قلم ${randomUUID().slice(0, 4)}`, description: "قلم للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "2.000", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(listing.status, 201, listing.raw);
  const order = await request("/orders", "POST", { listingId: listing.data.id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `settle-${randomUUID()}` }, buyer.cookie);
  assert.equal(order.status, 201, order.raw);
  assert.equal((await request(`/orders/${order.data.id}/accept`, "POST", {}, seller.cookie)).status, 200);
  const forBuyer = await request(`/orders/${order.data.id}/counterpart-contact`, "GET", undefined, buyer.cookie);
  assert.equal(forBuyer.data.available, true);
  assert.equal(forBuyer.data.counterpart.phone, null);
  assert.ok(!forBuyer.raw.includes(seller.phone), "the seller's account number is not released");
});

await test("teardown", async () => {
  server.close();
  await pool.end();
});
