/**
 * Direct orders (DINAR_DIRECT_ORDERS, owner decision 26/12): one card from «شراء» to the handover,
 * paid between the parties. Real HTTP, disposable loopback DB.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, negotiations, offers, orders, paymentIntents, pool, sellerDues, transactionLocations } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
const { default: app } = await import("../src/app");
const { autoAcceptOn } = await import("../src/lib/order-preferences");
const { releaseExpiredReservations } = await import("../src/routes/marketplace");
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.49.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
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
  const password = `Direct-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, stranger] = await Promise.all(["بائع مباشر", "مشتري مباشر", "غريب مباشر"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, fulfilmentType: "PICKUP" | "DELIVERY" | "SERVICE", extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType, imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const place = (listingId: string, extra: object = {}) => ({ listingId, ref: randomUUID(), quantity: 2, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: 20_000, ...extra });
const ADDRESS = { city: "عمان", area: "الجبيهة", details: "شارع الاختبار 5" };
const reserved = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!.reservedQuantity;

await test("DO-01 «شراء» in the chat opens the order card; words alone order nothing", async () => {
  const id = await publish("فانوس", "PICKUP");
  const started = await request("/ai/conversations", "POST", {}, buyer!.cookie);
  const say = async (message: string) => {
    const turn = await request(`/ai/conversations/${started.data.id}/turns`, "POST", { message }, buyer!.cookie);
    const complete = turn.raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
    assert.ok(complete, turn.raw.slice(0, 400));
    return complete.assistantMessage;
  };
  await say(`ابحث عن فانوس ${TOKEN}`);
  const answer = await say("اشتري العرض 1");
  const block = answer.blocks.find((item: any) => item.type === "SURFACE");
  assert.equal(block.payload.surface, "CHECKOUT", JSON.stringify(answer).slice(0, 500));
  assert.equal(block.payload.resourceId, id);
  const form = await request(`/direct-orders/form?listingId=${id}&ref=${block.payload.resultSetId}`, "GET", undefined, buyer!.cookie);
  assert.equal(form.data.kind, "FORM", form.raw);
  assert.deepEqual(form.data.payments.map((p: any) => p.code), ["CASH_IN_PERSON", "CLIQ"]);
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).length, 0);
  assert.equal((await request("/auth/me", "GET", undefined, buyer!.cookie)).data.directOrders, true);
});

await test("DO-02 cash with the seller's delivery: private until accepted, no commission, both follow, code closes", async () => {
  const id = await publish("مصباح", "DELIVERY");
  const body = place(id, { address: ADDRESS });
  assert.equal((await request("/direct-orders", "POST", { ...body, address: undefined }, buyer!.cookie)).status, 400);
  assert.equal((await request("/direct-orders", "POST", { ...body, expectedSubtotalMinor: 1 }, buyer!.cookie)).status, 409, "the server's price decides");
  const [first, again] = await Promise.all([request("/direct-orders", "POST", body, buyer!.cookie), request("/direct-orders", "POST", body, buyer!.cookie)]);
  assert.equal(first!.status, 201, first!.raw);
  assert.equal(again!.data.orderId, first!.data.orderId, "a double tap places one order");
  assert.equal(await reserved(id), 2);
  const orderId = first!.data.orderId as string;
  const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
  assert.equal(row!.platformFeeMinor, 0);
  assert.equal(row!.sellerAmountMinor, 20_000);

  const waiting = await request("/direct-orders/awaiting", "GET", undefined, seller!.cookie);
  assert.equal(waiting.data.count, 1);
  const before = await request(`/direct-orders/${orderId}`, "GET", undefined, seller!.cookie);
  assert.equal(before.data.delivery.place.area, "الجبيهة");
  assert.equal(before.data.delivery.place.details, null);
  assert.deepEqual(before.data.phones, []);
  assert.equal((await request(`/orders/${orderId}/fulfillment`, "GET", undefined, seller!.cookie)).data.destination.area, "الجبيهة");
  for (const path of ["/orders", `/orders/${orderId}`, `/orders/${orderId}/fulfillment`]) assert.ok(!(await request(path, "GET", undefined, seller!.cookie)).raw.includes(ADDRESS.details), "the address waits for acceptance");
  for (const path of ["/orders", `/orders/${orderId}`]) assert.ok(!(await request(path, "GET", undefined, seller!.cookie)).raw.includes("790000555"), "the typed number never leaks");
  assert.equal((await request(`/direct-orders/${orderId}`, "GET", undefined, stranger!.cookie)).status, 404);
  assert.equal((await request(`/direct-orders/${orderId}/accept`, "POST", {}, buyer!.cookie)).status, 403);

  const accepted = await request(`/direct-orders/${orderId}/accept`, "POST", {}, seller!.cookie);
  assert.equal(accepted.status, 200, accepted.raw);
  assert.equal(accepted.data.status, "ACCEPTED");
  assert.equal(accepted.data.phones[0].e164, "+962790000555");
  assert.equal(accepted.data.delivery.place.details, ADDRESS.details);
  assert.equal(accepted.data.delivery.status, "ACCEPTED");
  assert.equal((await request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, seller!.cookie)).data.counterpart.phone, null, "only the number typed for this order is shared, not the account's");
  assert.equal(accepted.data.payment.state, "AWAITING_PAYMENT");
  assert.equal((await request("/direct-orders/awaiting", "GET", undefined, seller!.cookie)).data.count, 0);
  const out = await request(`/direct-orders/${orderId}/steps`, "POST", { step: "OUT" }, seller!.cookie);
  assert.equal(out.data.delivery.status, "OUT_FOR_DELIVERY", out.raw);
  const mine = await request(`/direct-orders/${orderId}`, "GET", undefined, buyer!.cookie);
  assert.equal(mine.data.delivery.status, "OUT_FOR_DELIVERY");
  assert.ok(mine.data.phones.length > 0, "the buyer sees the seller's consented number");
  const code = (await request(`/orders/${orderId}/closure`, "GET", undefined, buyer!.cookie)).data.handoverCode;
  const closed = await request(`/orders/${orderId}/handover-code`, "POST", { code }, seller!.cookie);
  assert.equal(closed.data.status, "COMPLETED", closed.raw);
  assert.equal((await db.select().from(sellerDues).where(eq(sellerDues.orderId, orderId))).reduce((sum, due) => sum + due.amountMinor, 0), 0);
  const [location] = await db.select().from(transactionLocations).where(eq(transactionLocations.orderId, orderId));
  assert.equal(location!.addressText, null, "the address is cleared when the order ends");
  await releaseExpiredReservations();
  assert.equal((await db.select().from(orders).where(eq(orders.id, orderId)))[0]!.data.direct.buyerPhone, undefined);
  assert.equal((await request(`/direct-orders/${orderId}`, "GET", undefined, seller!.cookie)).data.status, "COMPLETED");
  assert.equal((await db.select().from(paymentIntents).where(eq(paymentIntents.orderId, orderId))).length, 0, "no money moves through Jassim");
});

await test("DO-03 CliQ: the seller must give it, only the buyer of an accepted order reads it, both report", async () => {
  const id = await publish("كرسي", "PICKUP");
  const placed = await request("/direct-orders", "POST", place(id, { method: "CLIQ" }), buyer!.cookie);
  assert.equal(placed.status, 201, placed.raw);
  const orderId = placed.data.orderId as string;
  assert.equal((await request(`/direct-orders/${orderId}/cliq`, "GET", undefined, buyer!.cookie)).status, 404);
  assert.equal((await request(`/direct-orders/${orderId}/accept`, "POST", {}, seller!.cookie)).status, 400);
  assert.equal((await db.select().from(orders).where(eq(orders.id, orderId)))[0]!.status, "CREATED", "a refused accept changes nothing");
  const accepted = await request(`/direct-orders/${orderId}/accept`, "POST", { cliq: "SELLER1" }, seller!.cookie);
  assert.equal(accepted.data?.payment?.cliqReady, true, accepted.raw);
  assert.equal((await request(`/direct-orders/${orderId}/cliq`, "GET", undefined, buyer!.cookie)).data.cliq, "SELLER1");
  assert.equal((await request(`/direct-orders/${orderId}/cliq`, "GET", undefined, stranger!.cookie)).status, 404);
  assert.equal((await request(`/direct-orders/${orderId}/steps`, "POST", { step: "PAID" }, seller!.cookie)).status, 403);
  assert.equal((await request(`/direct-orders/${orderId}/steps`, "POST", { step: "PAID" }, buyer!.cookie)).data.payment.state, "BUYER_REPORTED_PAID");
  assert.equal((await request(`/direct-orders/${orderId}/steps`, "POST", { step: "RECEIVED" }, seller!.cookie)).data.payment.state, "SELLER_CONFIRMED_RECEIPT");
  assert.equal((await request(`/direct-orders/${orderId}/steps`, "POST", { step: "READY" }, seller!.cookie)).data.delivery.status, "READY_FOR_PICKUP");
  // The next CliQ order offers the seller their own stored name, never the buyer.
  const next = await request("/direct-orders", "POST", place(id, { method: "CLIQ", another: true }), buyer!.cookie);
  assert.equal(next.status, 201, next.raw);
  assert.equal(next.data.payment.storedCliq, null);
  assert.equal((await request(`/direct-orders/${next.data.orderId}`, "GET", undefined, seller!.cookie)).data.payment.storedCliq, "SELLER1");
  // Declining returns the stock.
  const held = await reserved(id);
  assert.equal((await request(`/orders/${next.data.orderId}/cancel`, "POST", { reason: "المنتج لم يعد متوفرًا" }, seller!.cookie)).status, 200);
  assert.equal(await reserved(id), held - 2);
  assert.equal((await request(`/direct-orders/${next.data.orderId}`, "GET", undefined, buyer!.cookie)).data.closedReason, "المنتج لم يعد متوفرًا");
});

await test("DO-06 fewer steps: saved details, automatic acceptance, a code without a delivery step", async () => {
  const id = await publish("مروحة", "DELIVERY");
  const form = (more = "") => request(`/direct-orders/form?listingId=${id}&ref=${randomUUID()}${more}`, "GET", undefined, buyer!.cookie);
  assert.equal((await form()).data.saved, false, "nothing is kept without the buyer's choice");
  // CliQ was given once in DO-03; the seller now accepts automatically.
  assert.equal((await request("/direct-orders/auto-accept", "PUT", { on: true }, seller!.cookie)).data.on, true);
  const placed = await request("/direct-orders", "POST", place(id, { method: "CLIQ", address: ADDRESS, remember: true }), buyer!.cookie);
  assert.equal(placed.data.status, "ACCEPTED", placed.raw);
  assert.equal(placed.data.automatic, "SETTING");
  assert.equal(placed.data.payment.cliqReady, true, "the stored CliQ is shared without another tap");
  const saved = (await form("&another=1")).data;
  assert.deepEqual([saved.saved, saved.phone, saved.method, saved.place.details], [true, "+962790000555", "CLIQ", ADDRESS.details]);
  const strip = () => request("/direct-orders/awaiting", "GET", undefined, seller!.cookie);
  assert.equal((await strip()).data.accepted, true);
  assert.equal((await request(`/direct-orders/${placed.data.orderId}`, "GET", undefined, seller!.cookie)).data.autoAccept, true);
  assert.equal((await strip()).data.count, 0, "opened once, it is no longer new");
  const code = (await request(`/orders/${placed.data.orderId}/closure`, "GET", undefined, buyer!.cookie)).data.handoverCode;
  assert.equal((await request(`/orders/${placed.data.orderId}/handover-code`, "POST", { code }, seller!.cookie)).data.status, "COMPLETED", "the code alone records the handover");
  assert.equal((await request("/direct-orders/auto-accept", "PUT", { on: false }, seller!.cookie)).data.on, false);
  const asked = await request("/direct-orders", "POST", place(id, { address: ADDRESS, remember: false }), buyer!.cookie);
  assert.equal(asked.data.status, "CREATED");
  assert.equal((await form("&another=1")).data.saved, false, "the buyer can forget what was saved");
});

await test("DO-07 a service and a digital product use the same card", async () => {
  const service = await publish("تنظيف", "SERVICE");
  assert.equal((await request("/direct-orders", "POST", place(service), buyer!.cookie)).status, 400, "a service needs its place");
  const booked = await request("/direct-orders", "POST", place(service, { address: ADDRESS, when: "السبت عصرًا" }), buyer!.cookie);
  assert.equal(booked.status, 201, booked.raw);
  assert.deepEqual([booked.data.delivery.method, booked.data.delivery.when], ["SERVICE", "السبت عصرًا"]);
  assert.equal((await request(`/direct-orders/${booked.data.orderId}`, "GET", undefined, seller!.cookie)).data.delivery.place.details, null);
  const digital = await request("/direct-orders", "POST", place(await publish("قالب", "DIGITAL")), buyer!.cookie);
  assert.equal(digital.data?.delivery?.method, "DIGITAL", digital.raw);
  for (const { data } of [booked, digital]) {
    assert.equal((await request(`/direct-orders/${data.orderId}/accept`, "POST", {}, seller!.cookie)).data.status, "ACCEPTED");
    const code = (await request(`/orders/${data.orderId}/closure`, "GET", undefined, buyer!.cookie)).data.handoverCode;
    assert.equal((await request(`/orders/${data.orderId}/handover-code`, "POST", { code }, seller!.cookie)).data.status, "COMPLETED");
  }
});

await test("DO-08 a price both agreed on is ordered at that price and needs no second acceptance", async () => {
  const id = await publish("خزانة", "PICKUP");
  const now = new Date();
  await db.insert(negotiations).values({ id: randomUUID(), listingId: id, buyerId: buyer!.id, sellerId: seller!.id, marketId: "JO", currencyCode: "JOD", status: "ACCEPTED", lastActor: "SELLER", minorUnitScale: 3, quantity: 2, offerAmountMinor: 8_000, agreedAmountMinor: 8_000, expiresAt: new Date(now.getTime() + 86_400_000) });
  const form = await request(`/direct-orders/form?listingId=${id}&ref=${randomUUID()}`, "GET", undefined, buyer!.cookie);
  assert.deepEqual([form.data.listing.unitPriceMinor, form.data.listing.agreedPrice, form.data.listing.available], [8_000, true, 2], form.raw);
  const placed = await request("/direct-orders", "POST", place(id, { expectedSubtotalMinor: 16_000 }), buyer!.cookie);
  assert.deepEqual([placed.data.status, placed.data.automatic, placed.data.total], ["ACCEPTED", "AGREED", "16.000"], placed.raw);
});

await test("DO-11 the same product sent again from another card is the same order, until the buyer asks for one more", async () => {
  const id = await publish("مزهرية", "PICKUP");
  const mine = async () => (await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).filter((row) => row.data.listingId === id);
  const both = await Promise.all([1, 2].map(() => request("/direct-orders", "POST", place(id), buyer!.cookie)));
  assert.deepEqual(both.map((row) => row.status), [201, 201], both.map((row) => row.raw).join("\n"));
  assert.equal(both[0]!.data.orderId, both[1]!.data.orderId, "two cards at once");
  const first = both[0]!.data.orderId;
  const form = async (cookie: string, more = "") => (await request(`/direct-orders/form?listingId=${id}&ref=${randomUUID()}${more}`, "GET", undefined, cookie)).data;
  assert.deepEqual(await form(buyer!.cookie), { kind: "ORDER", orderId: first, another: true }, "a new card shows the order");
  assert.equal((await form(stranger!.cookie)).kind, "FORM", "another buyer orders as usual");
  assert.equal((await request(`/direct-orders/${first}/accept`, "POST", {}, seller!.cookie)).data.status, "ACCEPTED");
  assert.equal((await request("/direct-orders", "POST", place(id), buyer!.cookie)).data.orderId, first, "still open once accepted");
  assert.deepEqual([(await mine()).length, await reserved(id)], [1, 2]);
  assert.equal((await form(buyer!.cookie, "&another=1")).kind, "FORM");
  const second = await request("/direct-orders", "POST", place(id, { another: true }), buyer!.cookie);
  assert.notEqual(second.data.orderId, first, second.raw);
  assert.deepEqual([(await mine()).length, await reserved(id)], [2, 4]);
});

await test("DO-12 a lower price agreed while the order waits: the dearer order ends and is sent again at the agreed price", async () => {
  const { decideNegotiation, openNegotiation } = await import("../src/lib/negotiations");
  const [market] = await db.select().from(markets).where(eq(markets.id, "JO"));
  const id = await publish("مكتبة", "PICKUP");
  await db.update(offers).set({ availableQuantity: 2 }).where(eq(offers.id, id));
  const offer = await openNegotiation({ buyerId: buyer!.id, listingId: id, amountMinor: 8_000, quantity: 2, market: market as any });
  const waiting = await request("/direct-orders", "POST", place(id), buyer!.cookie);
  assert.deepEqual([waiting.data.status, waiting.data.total, waiting.data.reorder], ["CREATED", "20.000", null], waiting.raw);
  await decideNegotiation({ actorId: seller!.id, negotiationId: offer.id, decision: "ACCEPT", market: market as any });
  const card = (cookie: string) => request(`/direct-orders/${waiting.data.orderId}`, "GET", undefined, cookie);
  const ended = (await card(buyer!.cookie)).data;
  assert.deepEqual([ended.status, ended.reorder, await reserved(id)], ["CANCELLED", { listingId: id, price: "8.000" }, 0]);
  assert.match(ended.closedReason, /اتفقتما على سعر أقل/u);
  assert.equal((await card(seller!.cookie)).data.reorder, null, "the buyer's step only");
  assert.equal((await request(`/direct-orders/${waiting.data.orderId}/accept`, "POST", {}, seller!.cookie)).data.status, "CANCELLED", "the old price cannot be accepted");
  const again = await request("/direct-orders", "POST", place(id, { ref: `re-${waiting.data.orderId}`, expectedSubtotalMinor: 16_000 }), buyer!.cookie);
  assert.deepEqual([again.data.status, again.data.total], ["ACCEPTED", "16.000"], again.raw);
  assert.equal((await card(buyer!.cookie)).data.reorder, null, "used once");
});

await test("DO-13 a running temporary offer is the price of the order, and the listed price returns when it ends", async () => {
  const id = await publish("مدفأة", "PICKUP");
  const [row] = await db.select().from(offers).where(eq(offers.id, id));
  const until = (endsAt: number) => db.update(offers).set({ data: { ...row!.data, temporaryOffer: { priceMinor: 7_500, endsAt: new Date(endsAt).toISOString(), startedAt: new Date().toISOString() } } }).where(eq(offers.id, id));
  await until(Date.now() + 86_400_000);
  const form = () => request(`/direct-orders/form?listingId=${id}&ref=${randomUUID()}&another=1`, "GET", undefined, buyer!.cookie);
  assert.equal((await form()).data.listing.unitPriceMinor, 7_500);
  assert.equal((await request("/direct-orders", "POST", place(id), buyer!.cookie)).status, 409, "the full price is no longer the total");
  const placed = await request("/direct-orders", "POST", place(id, { expectedSubtotalMinor: 15_000 }), buyer!.cookie);
  assert.deepEqual([placed.status, placed.data.total], [201, "15.000"], placed.raw);
  await until(Date.now() - 1_000);
  assert.equal((await form()).data.listing.unitPriceMinor, 10_000);
});

await test("DO-09 a connected store's required questions are answered from the saved details only", async () => {
  const schema = { properties: { phone: { type: "string" }, delivery_address: { type: "string" }, customer_name: { type: "string" }, product: { type: "string" }, email: { type: "string" }, notes: { type: "string" } }, required: ["phone", "delivery_address", "customer_name", "product", "email"] };
  const { savedArguments } = await import("../src/connect/pick");
  assert.deepEqual(savedArguments(schema, null), {});
  assert.deepEqual(savedArguments(schema, { name: "سارة", city: "عمان", area: "خلدا", details: "شارع 5", phone: "+962790000555", method: null }), { phone: "+962790000555", delivery_address: "عمان، خلدا، شارع 5", customer_name: "سارة" });
});

await test("DO-10 the seller switches automatic acceptance in words", async () => {
  const started = await request("/ai/conversations", "POST", {}, seller!.cookie);
  const say = (message: string) => request(`/ai/conversations/${started.data.id}/turns`, "POST", { message }, seller!.cookie);
  await say("فعّل القبول التلقائي");
  assert.equal(await autoAcceptOn(seller!.id), true);
  await say("أوقف القبول التلقائي");
  assert.equal(await autoAcceptOn(seller!.id), false);
});

await test("DO-04 what the seller declares limits the payment; own and expired orders", async () => {
  const cashOnly = await publish("طاولة", "PICKUP", { acceptedPayments: { methods: ["CASH"] } });
  assert.equal((await request("/direct-orders", "POST", place(cashOnly, { method: "CLIQ" }), buyer!.cookie)).status, 409);
  assert.equal((await request("/direct-orders", "POST", place(cashOnly), seller!.cookie)).status, 409);
  assert.equal((await request("/direct-orders", "POST", place(cashOnly, { phone: "12345678901234567" }), buyer!.cookie)).status, 400);
  const placed = await request("/direct-orders", "POST", place(cashOnly), buyer!.cookie);
  assert.equal(placed.status, 201, placed.raw);
  await releaseExpiredReservations(new Date(Date.now() + 23 * 3_600_000));
  assert.equal(await reserved(cashOnly), 2);
  await releaseExpiredReservations(new Date(Date.now() + 25 * 3_600_000));
  assert.equal(await reserved(cashOnly), 0);
});

await test("DO-05 off: no route, no order, the old contact answer; the dormant checkout stays closed", async () => {
  const id = await publish("ساعة", "PICKUP");
  assert.equal((await request("/orders", "POST", { listingId: id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `x-${randomUUID()}` }, buyer!.cookie)).status, 409, "only the order card places orders");
  process.env.DINAR_DIRECT_ORDERS = "false";
  try {
    assert.equal((await request("/direct-orders", "POST", place(id), buyer!.cookie)).status, 404);
    assert.equal((await request("/auth/me", "GET", undefined, buyer!.cookie)).data.directOrders, false);
  } finally {
    process.env.DINAR_DIRECT_ORDERS = "true";
  }
});

await test("DO-13 quick buy: the card opens filled with the number said; «نعم» orders nothing", async () => {
  process.env.DINAR_QUICK_BUY = "true";
  try {
    const id = await publish("مروحة", "PICKUP");
    const started = await request("/ai/conversations", "POST", {}, buyer!.cookie);
    const say = async (message: string) => {
      const turn = await request(`/ai/conversations/${started.data.id}/turns`, "POST", { message }, buyer!.cookie);
      const reply = turn.raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete")?.assistantMessage;
      assert.ok(reply, turn.raw.slice(0, 400));
      return { body: reply.body as string, payload: reply.blocks.find((item: any) => item.type === "SURFACE")?.payload };
    };
    const count = async () => (await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).length;
    const form = async (ref: string, who = buyer!) => (await request(`/direct-orders/form?listingId=${id}&ref=${ref}`, "GET", undefined, who.cookie)).data;
    const before = await count();
    await say(`ابحث عن مروحة ${TOKEN}`);
    const card = await say("اشتري حبتين من الأول");
    assert.equal(card.payload.surface, "CHECKOUT", card.body);
    assert.equal(card.payload.resourceId, id);
    const filled = await form(card.payload.resultSetId);
    assert.equal(filled.quick, true);
    assert.equal(filled.quantity, 2);
    assert.ok(filled.phone, "the account's own number");
    assert.equal((await form(card.payload.resultSetId, stranger!)).quantity, 1, "another account reads nothing of this card");
    const more = await say("خليهم 3");
    assert.equal(more.payload.surface, "CHECKOUT", more.body);
    assert.equal((await form(more.payload.resultSetId)).quantity, 3);
    assert.match((await say("نعم")).body, /أرسل الطلب إلى البائع/u);
    assert.match((await say("ألغِ")).body, /لم أرسل أي طلب/u, "the card is still the open one after «نعم»");
    assert.equal(await count(), before, "words order nothing");
    await say(`ابحث عن مروحة ${TOKEN}`);
    const ref = (await say("اشتري الأول")).payload.resultSetId;
    assert.equal((await request("/direct-orders", "POST", { ...place(id), ref }, buyer!.cookie)).status, 201);
    await say(`ابحث عن مروحة ${TOKEN}`);
    assert.match((await say("اشتري الأول")).body, /لديك طلب مفتوح/u);
    assert.match((await say("نعم")).body, /مرسل من قبل/u);
  } finally {
    delete process.env.DINAR_QUICK_BUY;
  }
  const off = await publish("سجادة", "PICKUP");
  const plain = await request(`/direct-orders/form?listingId=${off}&ref=${randomUUID()}`, "GET", undefined, buyer!.cookie);
  assert.equal(plain.data.quick, undefined);
});

server.close();
await pool.end();
