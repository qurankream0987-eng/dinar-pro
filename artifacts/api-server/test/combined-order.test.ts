/**
 * Wholesale network, step 5 (DINAR_COMBINED_ORDER): a shop's list across suppliers, each product its own
 * direct order to its own supplier. Real HTTP, loopback DB, no model.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { businessProfiles, db, markets, offers, orders, pool, users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_WHOLESALE_ORDERS = "true";
process.env.DINAR_BULK_COMPARE = "true";
process.env.DINAR_SUPPLIER_COMPARE = "true";
process.env.DINAR_COMBINED_ORDER = "true";
delete process.env.DINAR_TRADER_PRICES;
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.48.6.${(ip++ % 250) + 1}` } : {}) },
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
const [seller, second, stranger, buyer] = await Promise.all(["مورد أول", "مورد ثان", "زائر آخر", "محل تجريبي"].map(register));
const TIERS = [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 50, unitPrice: "3.5" }];
async function publish(who: { cookie: string }, title: string, extra: object = {}, barcode?: string) {
  const made = await request("/listings", "POST", { title: `${title} ${randomUUID().slice(0, 5)}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "5.000", inventoryMode: "LIMITED", availableQuantity: 200, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", wholesaleTiers: TIERS, minOrderQuantity: 5, ...extra }, who.cookie);
  assert.equal(made.status, 201, made.raw);
  if (barcode) await db.update(offers).set({ data: sql`${offers.data} || ${JSON.stringify({ catalogImport: { barcode } })}::jsonb` }).where(eq(offers.id, made.data.id));
  return made.data.id as string;
}
const { supplyListOf } = await import("../src/ai/supply-order-turn");
const { unitPriceAt } = await import("../src/lib/wholesale-orders");
const list = (message: string) => supplyListOf(message)?.items.map((item) => [item.quantity, item.name]);

await test("CO-01 a list is read as written; an ordinary sentence is not a list", () => {
  assert.deepEqual(list("طلبية للمحل: 20 كرتونة ماء، 10 كراتين عصير و5 شاي"), [[20, "ماء"], [10, "عصير"], [5, "شاي"]]);
  assert.deepEqual(list("جهز لي طلبية:\n٢٠ كرتونة ماء\nأرز بسمتي 15 كيس"), [[20, "ماء"], [15, "ارز بسمتي"]]);
  assert.deepEqual(list("أحتاج للسوبرماركت كرتونتين حليب و 3 شوالات سكر"), [[2, "حليب"], [3, "سكر"]]);
  assert.deepEqual(list("بدي 20 كرتونة ماء و10 كراتين عصير"), [[20, "ماء"], [10, "عصير"]]);
  assert.deepEqual(supplyListOf("طلبية: 20 كرتونة ماء، شاي")!.unclear, ["شاي"], "no quantity is assumed");
  for (const ordinary of ["بدي شقة 3 غرف و2 حمام", "أريد سيارة", "اشتري العرض 3", "طلباتي", "بدي 2 كرسي", "ابحث عن ماء", "وين طلبيتي", "قارن أسعار الجملة لـ 50 كرتونة ماء"]) assert.equal(supplyListOf(ordinary), null, ordinary);
});

const tag = randomUUID().slice(0, 4);
const [WATER, JUICE, TEA] = [`ماءمجمع${tag}`, `عصيرمجمع${tag}`, `شايمجمع${tag}`];
const water = await publish(seller!, WATER);
const waterDear = await publish(second!, WATER, { unitPrice: "6.000", wholesaleTiers: undefined, minOrderQuantity: undefined });
const juice = await publish(second!, JUICE, { unitPrice: "2.000", wholesaleTiers: undefined, minOrderQuantity: undefined, fulfilmentType: "DELIVERY", inventoryMode: "UNLIMITED", availableQuantity: undefined });
await publish(seller!, TEA, { unitPrice: "1.000", wholesaleTiers: undefined, minOrderQuantity: 30 });
const conversation = (await request("/ai/conversations", "POST", {}, buyer!.cookie)).data.id as string;
const ADDRESS = { city: "عمان", area: "خلدا", details: "شارع تجريبي 1" };
let planId = "";
const view = (cookie = buyer!.cookie) => request(`/supply-orders/${planId}`, "GET", undefined, cookie);
const send = (line: any, choice: any, quantity: number, extra: object = {}) =>
  request("/direct-orders", "POST", { listingId: choice.listingId, ref: line.ref, quantity, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: unitPriceAt(choice.unitPriceMinor, choice.tiers, quantity) * quantity, another: true, ...(choice.fulfilment === "DELIVERY" ? { address: ADDRESS } : {}), ...extra }, buyer!.cookie);

await test("CO-02 one message plans the whole list, orders nothing, and says what nobody can supply", async () => {
  const said = await request(`/ai/conversations/${conversation}/turns`, "POST", { message: `طلبية للمحل: 50 كرتونة ${WATER}، 10 ${JUICE}، 5 ${TEA}` }, buyer!.cookie);
  assert.equal(said.status, 200, said.raw);
  planId = /"supplyOrder":"([0-9a-f-]{36})"/.exec(said.raw)?.[1] ?? "";
  assert.ok(planId, said.raw.slice(0, 1500));
  assert.match(said.raw, new RegExp(`لا مورد يستطيع توفيره الآن بهذه الكمية: 5 ${TEA}`), "its minimum is 30");
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).length, 0);
  const { data } = await view();
  assert.deepEqual(data.lines.map((line: any) => [line.state, line.choices?.map((choice: any) => choice.listingId)]), [["READY", [water, waterDear]], ["READY", [juice]], ["NONE", undefined]], "cheapest first");
  assert.equal(data.lines[1].choices[0].stockStated, false);
});

await test("CO-03 only the buyer's own card opens; nobody else, nor another kind of record", async () => {
  assert.equal((await view(stranger!.cookie)).status, 404);
  assert.equal((await view("")).status, 401);
  assert.equal((await request(`/supply-orders/${randomUUID()}`, "GET", undefined, buyer!.cookie)).status, 404);
});

await test("CO-04 each supplier gets its own order at its own price, no commission; one failure leaves the other; a repeat changes nothing", async () => {
  const { lines } = (await view()).data;
  const refused = await send(lines[1], lines[1].choices[0], 10, { expectedSubtotalMinor: 1 });
  assert.equal(refused.status, 409, refused.raw);
  const placed = await send(lines[0], lines[0].choices[0], 50);
  assert.equal(placed.status, 201, placed.raw);
  const again = await send(lines[0], lines[0].choices[0], 50);
  assert.equal(again.data.orderId, placed.data.orderId);
  let now = (await view()).data.lines;
  assert.deepEqual(now.map((line: any) => line.state), ["SENT", "READY", "NONE"]);
  assert.equal(now[0].order.totalMinor, 175_000);
  assert.equal((await send(lines[1], lines[1].choices[0], 10)).status, 201);
  now = (await view()).data.lines;
  assert.deepEqual(now.map((line: any) => line.state), ["SENT", "SENT", "NONE"]);
  const rows = await db.select().from(orders).where(eq(orders.buyerId, buyer!.id));
  assert.deepEqual(rows.map((row) => [row.sellerId, row.subtotalMinor, row.platformFeeMinor]).sort(), [[seller!.id, 175_000, 0], [second!.id, 20_000, 0]].sort());
});

await test("CO-05 the card reads today's price and stock, and an old plan offers nothing", async () => {
  await request(`/ai/conversations/${conversation}/turns`, "POST", { message: `طلبية: 50 ${WATER}` }, buyer!.cookie).then((said) => { planId = /"supplyOrder":"([0-9a-f-]{36})"/.exec(said.raw)![1]!; });
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, water));
  assert.deepEqual((await view()).data.lines[0].choices.map((choice: any) => choice.listingId), [waterDear]);
  const { aiResultSets } = await import("@workspace/db");
  await db.update(aiResultSets).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(aiResultSets.id, planId));
  const old = (await view()).data;
  assert.deepEqual([old.expired, old.lines[0].state], [true, "NONE"]);
});

await test("CO-06 off: no list is read and no card opens", async () => {
  process.env.DINAR_COMBINED_ORDER = "false";
  try {
    assert.equal((await view()).data.code, "COMBINED_ORDER_OFF");
    const { executeSupplyOrderTurn } = await import("../src/ai/supply-order-turn");
    assert.equal(await executeSupplyOrderTurn({ conversationId: conversation, message: `طلبية: 50 ${WATER}`, market: {} as never, actorId: buyer!.id }), null);
  } finally {
    process.env.DINAR_COMBINED_ORDER = "true";
  }
});

await test("CO-07 an unverified phone holds two open orders; with a business profile, a whole list", async () => {
  const before = process.env.DINAR_PHONE_VERIFICATION_MODE;
  process.env.DINAR_PHONE_VERIFICATION_MODE = "DEFERRED_WITH_VERIFIED_EMAIL";
  try {
    await db.update(users).set({ phoneVerified: false, email: `co7-${tag}@example.test`, emailVerifiedAt: new Date() }).where(eq(users.id, stranger!.id));
    const order = (cookie = stranger!.cookie) => request("/direct-orders", "POST", { listingId: juice, ref: randomUUID(), quantity: 1, method: "CASH_IN_PERSON", phone: "+962790000556", expectedSubtotalMinor: 2_000, another: true, address: ADDRESS }, cookie);
    assert.deepEqual([(await order()).status, (await order()).status], [201, 201]);
    const third = await order();
    assert.equal(third.status, 409, third.raw);
    assert.match(third.raw, /2 طلبات مفتوحة/u);
    await db.insert(businessProfiles).values({ id: randomUUID(), ownerUserId: stranger!.id, marketId: "JO", displayName: "محل تجريبي", normalizedName: `co7-${tag}`, categoryKey: "RETAIL", idempotencyKey: `bp-${randomUUID()}` });
    assert.equal((await order()).status, 201);
    process.env.DINAR_COMBINED_ORDER = "false";
    assert.equal((await order()).status, 409, "off: the limit is as it was");
  } finally {
    process.env.DINAR_COMBINED_ORDER = "true";
    if (before === undefined) delete process.env.DINAR_PHONE_VERIFICATION_MODE; else process.env.DINAR_PHONE_VERIFICATION_MODE = before;
  }
});

await test("CO-08 a visitor's wholesale question or shop list gets the sign-up card, never an estimate; other words pass by", async () => {
  const calls: string[] = [];
  (app as any).locals.conversationModelGateway = { async proposeToolCall() { calls.push("model"); throw new Error("no model"); } };
  const { guestWholesaleAsk } = await import("../src/lib/guest-asks");
  for (const message of ["قارن أسعار الجملة لـ 20 كرتونة ماء", "طلبية للمحل: 20 كرتونة ماء، 10 كراتين عصير"]) {
    const said = await fetch(`${base}/ai/preview`, { method: "POST", headers: { "content-type": "application/json", cookie: "bdinar_guest_market=JO" }, body: JSON.stringify({ message, marketId: "JO" }) });
    const raw = await said.text();
    assert.equal(said.status, 200, raw);
    assert.match(raw, /لا أعطيك أسعارًا تقديرية/u, message);
    assert.match(raw, /"authMode":"REGISTER"/u);
  }
  assert.deepEqual(calls, []);
  for (const ordinary of ["ابحث عن ماء", "اشرح لي ما هو سعر الجملة", "بدي 2 كرسي", "كم سعر التوصيل"]) assert.equal(guestWholesaleAsk(ordinary), false, ordinary);
});

server.close();
await pool.end();
