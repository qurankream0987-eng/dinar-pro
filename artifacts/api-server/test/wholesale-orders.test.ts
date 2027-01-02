/**
 * Wholesale network, step 1 (DINAR_WHOLESALE_ORDERS): a direct order is charged by the seller's own
 * quantity tiers and refused below the seller's own minimum. Real HTTP, disposable loopback DB.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, negotiations, offers, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_WHOLESALE_ORDERS = "true";
const { default: app } = await import("../src/app");
const { unitPriceAt, wholesaleTermsOf } = await import("../src/lib/wholesale-orders");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.48.3.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_000 + ((Date.now() + process.pid) % 90_000);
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
const [seller, buyer] = await Promise.all(["مورد تجريبي", "محل تجريبي"].map(register));
const TIERS = [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 50, unitPrice: "3.5" }];
async function publish(title: string, extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${randomUUID().slice(0, 5)}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "5.000", inventoryMode: "LIMITED", availableQuantity: 200, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", wholesaleTiers: TIERS, minOrderQuantity: 5, ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const order = (listingId: string, quantity: number, expectedSubtotalMinor: number, extra: object = {}) =>
  request("/direct-orders", "POST", { listingId, ref: randomUUID(), quantity, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor, another: true, ...extra }, buyer!.cookie);
const form = (id: string) => request(`/direct-orders/form?listingId=${id}&ref=${randomUUID()}&another=1`, "GET", undefined, buyer!.cookie);

await test("WO-01 each quantity is charged at the tier it reaches, and the order keeps that price", async () => {
  const id = await publish("كرتون مناديل");
  const shown = (await form(id)).data.listing;
  assert.deepEqual([shown.minQuantity, shown.unitPriceMinor, shown.tiers], [5, 5_000, [{ minQuantity: 10, unitPriceMinor: 4_000 }, { minQuantity: 50, unitPriceMinor: 3_500 }]]);
  for (const [quantity, unit] of [[5, 5_000], [9, 5_000], [10, 4_000], [50, 3_500]] as const) {
    const placed = await order(id, quantity, quantity * unit);
    assert.equal(placed.status, 201, placed.raw);
    const [row] = await db.select().from(orders).where(eq(orders.id, placed.data.orderId));
    assert.deepEqual([row!.unitPriceMinor, row!.subtotalMinor, row!.platformFeeMinor], [unit, quantity * unit, 0]);
  }
  await db.update(offers).set({ unitPriceMinor: 9_000 }).where(eq(offers.id, id));
  const rows = await db.select().from(orders).where(eq(orders.buyerId, buyer!.id));
  assert.ok(rows.every((row) => row.unitPriceMinor <= 5_000), "a later price change does not touch placed orders");
});

await test("WO-02 the client's total never sets the price, and below the minimum nothing is ordered or reserved", async () => {
  const id = await publish("كرتون مياه");
  const wrong = await order(id, 10, 50_000);
  assert.deepEqual([wrong.status, wrong.data.code], [409, "CHECKOUT_TOTAL_CHANGED"], wrong.raw);
  assert.equal((await order(id, 9, 36_000)).status, 409, "a tier that is not reached");
  const few = await order(id, 4, 20_000);
  assert.deepEqual([few.status, few.data.code], [409, "MIN_ORDER_NOT_MET"], few.raw);
  assert.equal((await db.select().from(offers).where(eq(offers.id, id)))[0]!.reservedQuantity, 0);
  await db.update(offers).set({ availableQuantity: 4 }).where(eq(offers.id, id));
  assert.equal((await form(id)).data.kind, "UNAVAILABLE", "less stock than the seller's minimum");
});

await test("WO-03 a price agreed for this buyer wins over the tiers and the minimum", async () => {
  const id = await publish("كرتون عصير");
  await db.insert(negotiations).values({ id: randomUUID(), listingId: id, buyerId: buyer!.id, sellerId: seller!.id, marketId: "JO", currencyCode: "JOD", status: "ACCEPTED", lastActor: "SELLER", minorUnitScale: 3, quantity: 3, offerAmountMinor: 4_500, agreedAmountMinor: 4_500, expiresAt: new Date(Date.now() + 86_400_000) });
  const shown = (await form(id)).data.listing;
  assert.deepEqual([shown.minQuantity, shown.tiers, shown.unitPriceMinor], [1, undefined, 4_500]);
  assert.equal((await order(id, 3, 13_500)).status, 201);
});

await test("WO-04 ended or unpriced terms give no tier; off, orders are as before", async () => {
  const offer = { unitPriceMinor: 5_000, pricingMode: "FIXED", data: { wholesaleTiers: TIERS, minOrderQuantity: 5 } } as any;
  assert.equal(unitPriceAt(5_000, wholesaleTermsOf(offer, 3).tiers, 60), 3_500);
  assert.deepEqual(wholesaleTermsOf({ ...offer, data: { ...offer.data, offerExpiresAt: "2020-01-01T00:00:00Z" } }, 3).tiers, []);
  assert.deepEqual(wholesaleTermsOf({ ...offer, pricingMode: "OPEN_TO_OFFERS", unitPriceMinor: null }, 3).tiers, []);
  const id = await publish("كرتون شاي");
  process.env.DINAR_WHOLESALE_ORDERS = "false";
  try {
    const shown = (await form(id)).data.listing;
    assert.deepEqual([shown.minQuantity, shown.tiers], [1, undefined]);
    assert.equal((await order(id, 10, 50_000)).status, 201);
  } finally {
    process.env.DINAR_WHOLESALE_ORDERS = "true";
  }
});

server.close();
await pool.end();
