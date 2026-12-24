/**
 * Phase 6 — two real accounts (and a stranger) take orders through their life over HTTP, and the
 * test reads who was notified of what. No push provider is configured: nothing leaves the test.
 */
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
const switches = { DINAR_PUSH: "true", DINAR_PUSH_ORDERS: "true", DINAR_CONNECT_ENABLED: "true" };
Object.assign(process.env, switches);

const { default: app } = await import("../src/app");
const { getRecentNotifyLogsForTests, resetNotifyStateForTests } = await import("../src/lib/notify");
const { announceConnectRequest, orderAnnouncementsSettled } = await import("../src/lib/order-events");
const { releaseExpiredReservations } = await import("../src/routes/marketplace");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.46.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw };
}
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 41) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Close-${randomUUID().slice(0, 10)}!`;
  const response = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.47.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` },
    body: JSON.stringify({ displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken }),
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, cookie)).status, 200);
  return { id: data.user.id as string, cookie };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, stranger] = await Promise.all(["بائع الإغلاق", "مشتري الإغلاق", "غريب الإغلاق"].map(register));

async function newOrder() {
  const listing = await request("/listings", "POST", {
    title: `مصباح ${randomUUID().slice(0, 4)}`, description: "مصباح مكتبي للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321",
  }, seller.cookie);
  assert.equal(listing.status, 201, listing.raw);
  resetNotifyStateForTests();
  const body = { listingId: listing.data.id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `life-${randomUUID()}` };
  const order = await request("/orders", "POST", body, buyer.cookie);
  assert.equal(order.status, 201, order.raw);
  return { orderId: order.data.id as string, body };
}
const act = async (orderId: string, action: string, who: { cookie: string }, body: unknown = {}) => {
  const answer = await request(`/orders/${orderId}/${action}`, "POST", body, who.cookie);
  assert.equal(answer.status, 200, `${action}: ${answer.raw}`);
  return answer;
};
const names = () => new Map([[seller.id, "seller"], [buyer.id, "buyer"], [stranger.id, "stranger"]]);
/** Who was addressed since the last call, as "event → person". The transport is absent, so nothing leaves the test. */
async function told() {
  await orderAnnouncementsSettled();
  const lines = getRecentNotifyLogsForTests().map((entry) => `${entry.event} → ${names().get(entry.recipientId) ?? "?"}`).sort();
  resetNotifyStateForTests();
  return lines;
}

await test("OL-1 a completed order: each side hears of the other's step, never of its own", async () => {
  const { orderId, body } = await newOrder();
  assert.deepEqual(await told(), ["order.created → seller"]);
  assert.equal((await request("/orders", "POST", body, buyer.cookie)).data.id, orderId, "the same checkout again");
  const again = await told();
  assert.ok(again.length <= 1, "at most a log line that says it was a duplicate");
  await act(orderId, "accept", seller);
  assert.deepEqual(await told(), ["order.accepted → buyer"]);
  await act(orderId, "sold-without-code", seller);
  assert.deepEqual(await told(), ["order.awaiting_receipt → buyer"]);
  await act(orderId, "confirm", buyer, { received: true });
  assert.deepEqual(await told(), ["delivery.delivered → seller"]);
  await act(orderId, "confirm", buyer, { received: true });
  assert.deepEqual(await told(), [], "a repeated confirmation tells nobody");
});

await test("OL-2 cancelled by the buyer, and by the clock", async () => {
  const first = await newOrder();
  await told();
  await act(first.orderId, "cancel", buyer, { reason: "غيرت رأيي" });
  assert.deepEqual(await told(), ["order.cancelled → seller"]);

  const second = await newOrder();
  await told();
  await db.update(orders).set({ reservationExpiresAt: new Date(Date.now() - 1_000) }).where(eq(orders.id, second.orderId));
  assert.equal(await releaseExpiredReservations(), 1);
  assert.deepEqual(await told(), ["order.cancelled → buyer", "order.cancelled → seller"]);
});

await test("OL-3 a problem reported by one side asks the other to answer; agreeing cancels", async () => {
  const { orderId } = await newOrder();
  await act(orderId, "accept", seller);
  await told();
  await act(orderId, "not-completed", buyer, { outcome: "NOT_COMPLETED" });
  assert.deepEqual(await told(), ["order.disputed → seller"]);
  await act(orderId, "not-completed", seller, { outcome: "NOT_COMPLETED" });
  assert.deepEqual(await told(), ["order.cancelled → buyer"]);
});

await test("OL-4 a refused step tells nobody", async () => {
  const { orderId } = await newOrder();
  await told();
  assert.equal((await request(`/orders/${orderId}/accept`, "POST", {}, buyer.cookie)).status, 403);
  assert.equal((await request(`/orders/${orderId}/cancel`, "POST", { reason: "تجربة" }, stranger.cookie)).status, 404);
  assert.deepEqual(await told(), []);
});

await test("OL-5 a business without an account answers through its link: the customer is told", async () => {
  const request = { id: randomUUID(), requesterId: buyer.id };
  for (const status of ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) announceConnectRequest(request, status);
  assert.deepEqual(await told(), ["delivery.delivered → buyer", "delivery.picked_up → buyer", "order.accepted → buyer"]);
});

await test("OL-6 with the switch off nothing is prepared", async () => {
  delete process.env.DINAR_PUSH_ORDERS;
  await newOrder();
  assert.deepEqual(await told(), []);
  process.env.DINAR_PUSH_ORDERS = "true";
});

server.close();
await pool.end();
