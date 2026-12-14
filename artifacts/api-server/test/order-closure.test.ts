/**
 * Deal closure (owner-approved 2026-11-07, answers 2026-11-15): buyer-only handover code, five-attempt
 * lock, «تم البيع بدون رمز» with a 48 h buyer window, one 24 h reminder, «لم يتم / أُلغي» (one side:
 * review; both: cancel without commission), buyer confirmation from acceptance, audit and replay safety.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, disputes, markets, messages, offers, orderClosureEvents, orderFulfillments, orderHandoverCodes, orders, pool, sellerDues } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const { default: app } = await import("../src/app");
const { remindPendingConfirmations, sendClosureReminders, deriveHandoverCode } = await import("../src/lib/order-closure");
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

async function acceptedOrder(available = 5) {
  const listing = await request("/listings", "POST", {
    title: `مصباح ${randomUUID().slice(0, 4)}`, description: "مصباح مكتبي للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: available, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321",
  }, seller.cookie);
  assert.equal(listing.status, 201, listing.raw);
  const order = await request("/orders", "POST", { listingId: listing.data.id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `close-${randomUUID()}` }, buyer.cookie);
  assert.equal(order.status, 201, order.raw);
  const accepted = await request(`/orders/${order.data.id}/accept`, "POST", {}, seller.cookie);
  assert.equal(accepted.status, 200, accepted.raw);
  return { orderId: order.data.id as string, offerId: listing.data.id as string };
}
const status = async (orderId: string) => (await db.select().from(orders).where(eq(orders.id, orderId)))[0]!;
const events = async (orderId: string) => (await db.select().from(orderClosureEvents).where(eq(orderClosureEvents.orderId, orderId))).map((e) => e.type);
const dues = async (orderId: string) => db.select().from(sellerDues).where(eq(sellerDues.orderId, orderId));
const buyerCode = async (orderId: string) => (await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie)).data.handoverCode as string;

await test("only the buyer sees the code; strangers get 404; the seller enters it and the deal closes with commission", async () => {
  const { orderId, offerId } = await acceptedOrder();
  const forBuyer = await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie);
  assert.equal(forBuyer.status, 200);
  assert.match(forBuyer.data.handoverCode, /^\d{4}$/);
  assert.equal(forBuyer.data.canConfirmReceipt, true);
  const forSeller = await request(`/orders/${orderId}/closure`, "GET", undefined, seller.cookie);
  assert.equal(forSeller.data.handoverCode, null, "the seller never receives the code");
  assert.ok(!forSeller.raw.includes(`"${forBuyer.data.handoverCode}"`), "the code string never reaches the seller");
  assert.equal(forSeller.data.attemptsRemaining, 5);
  assert.equal((await request(`/orders/${orderId}/closure`, "GET", undefined, stranger.cookie)).status, 404);
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: "1234" }, stranger.cookie)).status, 404);
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: forBuyer.data.handoverCode }, buyer.cookie)).status, 403, "the buyer cannot close with their own code");
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: "12a4" }, seller.cookie)).status, 400);
  // The code is derived, never stored.
  const [row] = await db.select().from(orderHandoverCodes).where(eq(orderHandoverCodes.orderId, orderId));
  assert.ok(row && !JSON.stringify(row).includes(`"${forBuyer.data.handoverCode}"`));
  assert.equal(deriveHandoverCode(orderId, row!.nonce), forBuyer.data.handoverCode);

  const before = (await db.select().from(offers).where(eq(offers.id, offerId)))[0]!;
  const closed = await request(`/orders/${orderId}/handover-code`, "POST", { code: forBuyer.data.handoverCode }, seller.cookie);
  assert.equal(closed.status, 200, closed.raw);
  assert.equal(closed.data.status, "COMPLETED");
  const after = (await db.select().from(offers).where(eq(offers.id, offerId)))[0]!;
  assert.equal(after.availableQuantity, before.availableQuantity! - 1, "stock leaves on completion");
  assert.equal((await dues(orderId)).length, 1, "commission recorded once");
  // Replays (a second tab, a retry) are harmless.
  const replay = await request(`/orders/${orderId}/handover-code`, "POST", { code: forBuyer.data.handoverCode }, seller.cookie);
  assert.equal(replay.status, 200);
  assert.equal((await dues(orderId)).length, 1, "no double commission");
  assert.deepEqual(await events(orderId), ["CODE_ISSUED", "CODE_ACCEPTED"]);
  assert.equal((await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie)).data.handoverCode, null, "no code after closing");
});

await test("five wrong entries lock the code; the count survives retries; the order stays open", async () => {
  const { orderId } = await acceptedOrder();
  const right = await buyerCode(orderId);
  const wrong = right === "0000" ? "1111" : "0000";
  for (let i = 4; i >= 1; i -= 1) {
    const r = await request(`/orders/${orderId}/handover-code`, "POST", { code: wrong }, seller.cookie);
    assert.equal(r.status, 422, r.raw);
    assert.equal(r.data.attemptsRemaining, i);
  }
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: wrong }, seller.cookie)).status, 423);
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: right }, seller.cookie)).status, 423, "even the right code is refused once locked");
  assert.equal((await status(orderId)).status, "ACCEPTED");
  const view = await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie);
  assert.equal(view.data.codeLocked, true);
  assert.equal(view.data.handoverCode, null);
  assert.equal(view.data.canConfirmReceipt, true, "the buyer can still close by confirming");
  const types = await events(orderId);
  assert.equal(types.filter((t) => t === "CODE_REJECTED").length, 4);
  assert.equal(types.filter((t) => t === "CODE_LOCKED").length, 1);
});

await test("owner decision 2026-12-04: the buyer's «استلمت» alone never completes; the seller's «تم البيع» completes it", async () => {
  const { orderId } = await acceptedOrder();
  const r = await request(`/orders/${orderId}/confirm`, "POST", { received: true }, buyer.cookie);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.data.status, "ACCEPTED", "one party's confirmation leaves the deal open");
  assert.equal((await dues(orderId)).length, 0, "no commission before both confirm");
  assert.ok((await events(orderId)).includes("BUYER_CONFIRMED"));
  const waiting = await request(`/orders/${orderId}/closure`, "GET", undefined, seller.cookie);
  assert.ok(waiting.data.confirmations.buyer);
  assert.equal(waiting.data.confirmations.seller, null);
  assert.equal(waiting.data.awaiting, "SELLER");
  assert.equal(waiting.data.canSellWithoutCode, true);
  const forBuyer = await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie);
  assert.equal(forBuyer.data.canConfirmReceipt, false, "already confirmed");
  // Replays and the wrong party change nothing.
  assert.equal((await request(`/orders/${orderId}/confirm`, "POST", { received: true }, buyer.cookie)).data.status, "ACCEPTED");
  assert.equal((await request(`/orders/${orderId}/confirm`, "POST", { received: true }, seller.cookie)).status, 403, "the seller cannot confirm for the buyer");
  assert.equal((await request(`/orders/${orderId}/sold-without-code`, "POST", {}, buyer.cookie)).status, 403, "the buyer cannot confirm for the seller");
  // Silence never completes it.
  await remindPendingConfirmations(new Date(Date.now() + 30 * 24 * 3600_000));
  assert.equal((await status(orderId)).status, "ACCEPTED");
  const done = await request(`/orders/${orderId}/sold-without-code`, "POST", {}, seller.cookie);
  assert.equal(done.status, 200, done.raw);
  assert.equal(done.data.status, "COMPLETED", "both confirmed");
  assert.equal((await dues(orderId)).length, 1);
});

await test("«تم البيع بدون رمز» is the seller's confirmation only: the deal waits for the buyer, silence is never consent", async () => {
  const a = await acceptedOrder();
  assert.equal((await request(`/orders/${a.orderId}/sold-without-code`, "POST", {}, buyer.cookie)).status, 403);
  const sold = await request(`/orders/${a.orderId}/sold-without-code`, "POST", {}, seller.cookie);
  assert.equal(sold.status, 200, sold.raw);
  assert.equal(sold.data.status, "SELLER_MARKED_DELIVERED");
  const window = await request(`/orders/${a.orderId}/closure`, "GET", undefined, buyer.cookie);
  assert.equal(window.data.soldWithoutCode, true);
  assert.equal(window.data.awaiting, "BUYER");
  assert.ok(window.data.confirmations.seller);
  assert.equal(window.data.buyerWindowEndsAt, undefined, "no closing deadline exists");
  assert.equal((await request(`/orders/${a.orderId}/sold-without-code`, "POST", {}, seller.cookie)).status, 200, "replay is harmless");
  assert.equal((await dues(a.orderId)).length, 0);
  assert.equal((await request(`/orders/${a.orderId}/confirm`, "POST", { received: true }, buyer.cookie)).data.status, "COMPLETED");
  assert.equal((await dues(a.orderId)).length, 1);

  const b = await acceptedOrder();
  await request(`/orders/${b.orderId}/sold-without-code`, "POST", {}, seller.cookie);
  const disputed = await request(`/orders/${b.orderId}/confirm`, "POST", { received: false, issue: "لم أستلم المنتج أبدًا ولم ألتق البائع" }, buyer.cookie);
  assert.equal(disputed.data.status, "DISPUTED");
  assert.equal((await dues(b.orderId)).length, 0, "commission pending while disputed");

  // No reply for days: one gentle reminder to the buyer, once, and the deal stays open.
  const c = await acceptedOrder();
  await request(`/orders/${c.orderId}/sold-without-code`, "POST", {}, seller.cookie);
  await remindPendingConfirmations(new Date(Date.now() + 47 * 3600_000));
  assert.ok(!(await events(c.orderId)).includes("REMINDER_SENT"), "not before 48 hours");
  await remindPendingConfirmations(new Date(Date.now() + 49 * 3600_000));
  await remindPendingConfirmations(new Date(Date.now() + 30 * 24 * 3600_000));
  assert.equal((await events(c.orderId)).filter((t) => t === "REMINDER_SENT").length, 1, "one reminder, no nagging");
  const still = await status(c.orderId);
  assert.equal(still.status, "SELLER_MARKED_DELIVERED", "silence is never a confirmation");
  assert.notEqual((still.data as any).closure.closedWithoutCode, true);
  assert.equal((await dues(c.orderId)).length, 0);
  const chat = await db.select().from(messages).where(eq(messages.conversationId, c.orderId));
  assert.ok(chat.some((m) => m.body.includes("تذكير للمشتري")));
  assert.ok(!(await events(c.orderId)).includes("BUYER_WINDOW_CLOSED"));
});

await test("one reminder, 24 hours after acceptance, to both parties in the order chat", async () => {
  const { orderId } = await acceptedOrder();
  const remindedEarly = await sendClosureReminders(new Date(Date.now() + 23 * 3600_000));
  assert.ok(!(await events(orderId)).includes("REMINDER_SENT"), `not before 24 hours (${remindedEarly})`);
  await sendClosureReminders(new Date(Date.now() + 25 * 3600_000));
  await sendClosureReminders(new Date(Date.now() + 26 * 3600_000));
  assert.equal((await events(orderId)).filter((t) => t === "REMINDER_SENT").length, 1, "sent once");
  const chat = await db.select().from(messages).where(eq(messages.conversationId, orderId));
  assert.ok(chat.some((m) => m.body.includes("هل تمت الصفقة؟")));
});

await test("«لم يتم»: one side opens a review; both sides cancel, release stock and record no commission", async () => {
  const { orderId, offerId } = await acceptedOrder();
  const before = (await db.select().from(offers).where(eq(offers.id, offerId)))[0]!;
  assert.equal((await request(`/orders/${orderId}/not-completed`, "POST", { outcome: "NOT_COMPLETED" }, stranger.cookie)).status, 404);
  const first = await request(`/orders/${orderId}/not-completed`, "POST", { outcome: "NOT_COMPLETED" }, buyer.cookie);
  assert.equal(first.status, 200, first.raw);
  assert.equal(first.data.status, "DISPUTED");
  assert.equal((await db.select().from(disputes).where(eq(disputes.orderId, orderId))).length, 1);
  assert.equal((await request(`/orders/${orderId}/not-completed`, "POST", { outcome: "NOT_COMPLETED" }, buyer.cookie)).data.status, "DISPUTED", "the same side again changes nothing");
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: "0000" }, seller.cookie)).status, 409, "no code closure under review");
  const second = await request(`/orders/${orderId}/not-completed`, "POST", { outcome: "CANCELLED" }, seller.cookie);
  assert.equal(second.status, 200, second.raw);
  assert.equal(second.data.status, "CANCELLED");
  const after = (await db.select().from(offers).where(eq(offers.id, offerId)))[0]!;
  assert.equal(after.reservedQuantity, before.reservedQuantity - 1, "reservation released");
  assert.equal(after.availableQuantity, before.availableQuantity, "stock not consumed");
  assert.equal((await dues(orderId)).length, 0, "no commission");
  const [dispute] = await db.select().from(disputes).where(eq(disputes.orderId, orderId));
  assert.equal(dispute!.status, "RESOLVED");
  assert.deepEqual((await events(orderId)).filter((t) => t !== "CODE_ISSUED"), ["NOT_COMPLETED_CLAIMED", "NOT_COMPLETED_CLAIMED", "MUTUAL_CANCELLED"]);
});

await test("the audit trail is append-only", async () => {
  const [row] = await db.select().from(orderClosureEvents).limit(1);
  assert.ok(row);
  const appendOnly = (error: any) => /append-only/.test(String(error?.cause?.message ?? error?.message));
  await assert.rejects(db.update(orderClosureEvents).set({ type: "CODE_ACCEPTED" }).where(eq(orderClosureEvents.id, row!.id)), appendOnly);
  await assert.rejects(db.delete(orderClosureEvents).where(and(eq(orderClosureEvents.id, row!.id))), appendOnly);
});

await test("two tabs entering the right code at once close the deal exactly once", async () => {
  const { orderId } = await acceptedOrder();
  const code = await buyerCode(orderId);
  const results = await Promise.all([1, 2].map(() => request(`/orders/${orderId}/handover-code`, "POST", { code }, seller.cookie)));
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.equal((await dues(orderId)).length, 1);
  assert.equal((await events(orderId)).filter((t) => t === "CODE_ACCEPTED").length, 1);
});

await test("courier orders: the seller is not offered code entry or «بدون رمز» while a courier carries it; the buyer alone still cannot complete", async () => {
  const { orderId } = await acceptedOrder();
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  await db.insert(orderFulfillments).values({ orderId, marketId: o!.marketId, method: "COURIER", status: "OUT_FOR_DELIVERY", selectedBy: buyer.id });
  const forSeller = await request(`/orders/${orderId}/closure`, "GET", undefined, seller.cookie);
  assert.equal(forSeller.data.courierHandoff, true);
  assert.equal(forSeller.data.canEnterCode, false);
  assert.equal(forSeller.data.canSellWithoutCode, false);
  assert.equal(forSeller.data.canReportNotCompleted, true, "«لم يتم» stays available");
  const forBuyer = await request(`/orders/${orderId}/closure`, "GET", undefined, buyer.cookie);
  assert.equal(forBuyer.data.canConfirmReceipt, true);
  assert.match(forBuyer.data.handoverCode, /^\d{4}$/);
  // The existing authorization is untouched: the server still refuses the seller's handoff.
  assert.equal((await request(`/orders/${orderId}/handover-code`, "POST", { code: forBuyer.data.handoverCode }, seller.cookie)).status, 403);
  assert.equal((await request(`/orders/${orderId}/sold-without-code`, "POST", {}, seller.cookie)).status, 403);
  const confirmed = await request(`/orders/${orderId}/confirm`, "POST", { received: true }, buyer.cookie);
  assert.equal(confirmed.data.status, "ACCEPTED", "the buyer's confirmation alone never completes, courier or not");
  assert.equal((await dues(orderId)).length, 0);
});

await test("teardown", async () => {
  server.close();
  await pool.end();
});
