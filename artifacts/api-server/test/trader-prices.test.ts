/**
 * Wholesale network, step 3 (DINAR_TRADER_PRICES): quantity prices are for accounts with a business
 * profile, on the card, in the comparison and on the order alike. Real HTTP, loopback DB, no model.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, db, markets, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_WHOLESALE_ORDERS = "true";
process.env.DINAR_BULK_COMPARE = "true";
process.env.DINAR_TRADER_PRICES = "true";
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.48.4.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_001 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Whole-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, shop] = await Promise.all(["مورد تجريبي", "زبون تجريبي", "محل تجريبي"].map(register));
const TIERS = [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 50, unitPrice: "3.5" }];
async function publish(title: string, extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${randomUUID().slice(0, 5)}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "5.000", inventoryMode: "LIMITED", availableQuantity: 200, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", wholesaleTiers: TIERS, minOrderQuantity: 5, ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const WORD = `كرسيتاجر${randomUUID().slice(0, 4)}`;
const listingId = await publish(WORD);
const GUEST = "bdinar_guest_market=JO";
const shown = async (cookie: string) => (await request(`/listings/${listingId}`, "GET", undefined, cookie)).data.offerSummary;
const form = async (cookie: string) => (await request(`/direct-orders/form?listingId=${listingId}&ref=${randomUUID()}&another=1`, "GET", undefined, cookie)).data;
const order = (cookie: string, expectedSubtotalMinor: number) =>
  request("/direct-orders", "POST", { listingId, ref: randomUUID(), quantity: 50, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor, another: true }, cookie);
async function say(cookie: string, message: string) {
  const conversation = (await request("/ai/conversations", "POST", {}, cookie)).data.id as string;
  const sent = await request(`/ai/conversations/${conversation}/turns`, "POST", { message }, cookie);
  assert.ok(sent.status < 300, sent.raw);
  return sent.raw;
}

await test("TP-01 a guest and an ordinary account learn that quantity prices exist, never the numbers; the seller sees their own", async () => {
  for (const cookie of [GUEST, buyer!.cookie]) {
    const summary = await shown(cookie);
    assert.deepEqual([summary.wholesaleTiers, summary.tradersOnly, summary.minOrderQuantity], [[], true, 5]);
    const listed = await request(`/listings?search=${encodeURIComponent(WORD)}`, "GET", undefined, cookie);
    assert.ok(listed.raw.includes(listingId) && !listed.raw.includes('"unitPriceMinor":3500'), "the list does not leak them either");
  }
  const own = await shown(seller!.cookie);
  assert.equal(own.wholesaleTiers.length, 2);
  assert.equal(own.tradersOnly, undefined);
});

await test("TP-02 an ordinary account pays the listed price at any quantity", async () => {
  assert.equal((await form(buyer!.cookie)).listing.tiers, undefined);
  const refused = await order(buyer!.cookie, 175_000);
  assert.equal(refused.status, 409, refused.raw);
  const placed = await order(buyer!.cookie, 250_000);
  assert.equal(placed.status, 201, placed.raw);
});

await test("TP-03 the comparison uses the price the account can buy at and says how to see the other", async () => {
  const raw = await say(buyer!.cookie, `قارن أسعار الجملة لـ 50 ${WORD}`);
  assert.match(raw, /250\.000/);
  assert.match(raw, /لأصحاب ملف نشاط تجاري/);
  assert.ok(!raw.includes("175.000"));
});

await test("TP-04 a profile opened in the conversation is enough, unverified: card, comparison and order", async () => {
  await say(shop!.cookie, "عندي سوبرماركت");
  const [profile] = await db.select().from(businessProfiles).where(eq(businessProfiles.ownerUserId, shop!.id));
  assert.equal(profile?.verificationStatus, "DRAFT");
  assert.equal((await shown(shop!.cookie)).wholesaleTiers.length, 2);
  assert.match(await say(shop!.cookie, `قارن أسعار الجملة لـ 50 ${WORD}`), /175\.000/);
  assert.equal((await form(shop!.cookie)).listing.tiers.length, 2);
  const placed = await order(shop!.cookie, 175_000);
  assert.equal(placed.status, 201, placed.raw);
  const [row] = await db.select().from(orders).where(eq(orders.buyerId, shop!.id));
  assert.equal(row!.subtotalMinor, 175_000);
});

await test("TP-05 a suspended profile loses them; off, everyone sees them as before", async () => {
  await db.update(businessProfiles).set({ verificationStatus: "SUSPENDED", suspendedAt: new Date(), verifiedAt: new Date(), verifiedBy: seller!.id }).where(eq(businessProfiles.ownerUserId, shop!.id));
  assert.equal((await shown(shop!.cookie)).tradersOnly, true);
  process.env.DINAR_TRADER_PRICES = "false";
  try {
    const summary = await shown(GUEST);
    assert.deepEqual([summary.wholesaleTiers.length, summary.tradersOnly], [2, undefined]);
  } finally {
    process.env.DINAR_TRADER_PRICES = "true";
  }
});

server.close();
await pool.end();
