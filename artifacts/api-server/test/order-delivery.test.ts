/**
 * Delivery inside a direct order (DINAR_DIRECT_ORDERS, owner decision 26/12): an independent driver, a
 * company answering through its link, and a company with its own system. Disposable loopback DB; the
 * company's system is a stub, no network.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { connectActionConfirmations, connectManualRequests, db, driverProfiles, markets, orderDeliveries, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_MY_PLACE = "true";
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_LIVE_CALLS = "true";
process.env.DINAR_PUSH = "true";
process.env.DINAR_CONNECT_VAULT_KEY = randomBytes(32).toString("base64");
const { default: app } = await import("../src/app");
const { cancelArguments, carrierArguments, carrierStatusOf, receiptOf, setOrderDeliveryNetworkForTests, suggestCarrier } = await import("../src/lib/order-delivery");
const { company, stubCompanySystem } = await import("./delivery-company-fixture");
const { getRecentNotifyLogsForTests } = await import("../src/lib/notify");
const { orderAnnouncementsSettled } = await import("../src/lib/order-events");
/** Who was told what since `from`. */
const told = async (from: number) => { await orderAnnouncementsSettled(); return getRecentNotifyLogsForTests().slice(from).map((log) => [log.event, log.recipientId]); };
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
const [seller, buyer, driver, other, office, system] = await Promise.all(["بائع التوصيل", "مشتري التوصيل", "سائق أول", "سائق ثان", "صاحب مكتب", "صاحب نظام"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, fulfilmentType: "PICKUP" | "DELIVERY" | "SERVICE", extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType, imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}

const ADDRESS = { city: "عمان", area: "الجبيهة", details: "شارع الاختبار 5" };
const get = (path: string, who: { cookie: string }) => request(path, "GET", undefined, who.cookie);
const post = (path: string, body: object, who: { cookie: string }) => request(path, "POST", body, who.cookie);
/** A live order of one unit at 10 dinars. */
async function live(fulfilment: "PICKUP" | "DELIVERY", method: "CASH_IN_PERSON" | "CLIQ" = "CASH_IN_PERSON") {
  const listingId = await publish("طرد", fulfilment);
  const placed = await post("/direct-orders", { listingId, ref: randomUUID(), quantity: 1, method, phone: "+962790000555", expectedSubtotalMinor: 10_000, ...(fulfilment === "DELIVERY" ? { address: ADDRESS } : {}) }, buyer!);
  assert.equal(placed.status, 201, placed.raw);
  const accepted = await post(`/direct-orders/${placed.data.orderId}/accept`, method === "CLIQ" ? { cliq: "SELLER1" } : {}, seller!);
  assert.equal(accepted.data.status, "ACCEPTED", accepted.raw);
  return placed.data.orderId as string;
}
const codeOf = async (id: string) => (await get(`/orders/${id}/closure`, buyer!)).data.handoverCode as string;
const wrong = (code: string) => (code === "0000" ? "1111" : "0000");
const carriers = async (id: string, who: { cookie: string }) => (await get(`/direct-orders/${id}/carriers`, who)).data.options as { id: string; kind: string; name: string; fee: string | null }[];
const profile = { marketId: "JO", status: "APPROVED", availability: "AVAILABLE", serviceCity: "عمان" };
const [first, second] = [randomUUID(), randomUUID()];
await db.insert(driverProfiles).values([
  { id: first, userId: driver!.id, ...profile, vehicleType: "CAR", serviceAreas: ["خلدا"], deliveryPriceNote: "2 دينار داخل عمان", publicPhone: "+962790000777", publicPhoneConsentAt: new Date() },
  { id: second, userId: other!.id, ...profile, vehicleType: "MOTORCYCLE" },
]);

await test("OD-01 the seller's independent driver: areas first, address after accepting, the buyer's code ends it, both confirm", async () => {
  const id = await live("DELIVERY");
  assert.equal((await get(`/direct-orders/${id}/carriers`, buyer!)).status, 409, "who delivers asks for the carrier");
  assert.equal((await get(`/direct-orders/${id}/carriers`, driver!)).status, 404);
  const options = await carriers(id, seller!);
  assert.deepEqual(options.map((option) => option.id), [`d:${first}`, `d:${second}`], "the driver who named the area comes first");
  assert.equal(options[0]!.fee, "2 دينار داخل عمان");
  assert.deepEqual((await get(`/direct-orders/${id}/carriers`, seller!)).data.suggested, { id: `d:${first}`, reason: "أجرته معلنة" });
  const logged = getRecentNotifyLogsForTests().length;
  const asked = await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!);
  assert.deepEqual([asked.status, asked.data.carrier.current.status, asked.data.carrier.current.payer], [201, "REQUESTED", "SELLER"], asked.raw);
  assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 409, "one carrier at a time");
  const waiting = await get("/delivery-jobs", driver!);
  assert.equal(waiting.data.jobs.length, 1);
  assert.doesNotMatch(waiting.raw, /شارع الاختبار|790000555/u, "the address and number wait for the acceptance");
  assert.equal(waiting.data.jobs[0].collect, "10.000 JOD");
  assert.doesNotMatch(waiting.data.jobs[0].title, /×/u);
  const job = `/delivery-jobs/${waiting.data.jobs[0].id}`;
  assert.equal((await post(job, { action: "ACCEPT" }, other!)).status, 404);
  const taken = await post(job, { action: "ACCEPT" }, driver!);
  assert.deepEqual(await told(logged), [["delivery.requested", driver!.id], ["delivery.assigned", seller!.id]], "the driver hears of the request, the seller of the answer");
  const { notificationLog } = await import("@workspace/db");
  const { renderNotification } = await import("../src/lib/notify-catalog");
  const requests = (await db.select().from(notificationLog).where(eq(notificationLog.userId, driver!.id))).filter((row) => row.event === "delivery.requested" && row.entityId === id);
  assert.ok(requests.every((row) => row.readAt), "an answered request is no longer news");
  assert.equal(renderNotification("delivery.requested", { orderId: id }).link, "/ai?openSurface=deliveries");
  assert.equal(taken.data.jobs[0].dropoff.details, ADDRESS.details, taken.raw);
  assert.equal(taken.data.jobs[0].dropoff.phone.e164, "+962790000555");
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.current.phone.e164, "+962790000777");
  await post(job, { action: "ON_THE_WAY" }, driver!);
  assert.equal((await post(`/direct-orders/${id}/carrier/cancel`, {}, seller!)).status, 409, "it has left");
  const code = await codeOf(id);
  assert.equal((await post(job, { action: "DELIVERED", code: wrong(code) }, driver!)).status, 422);
  assert.equal((await post(job, { action: "DELIVERED", code }, driver!)).status, 200);
  const after = await get(`/direct-orders/${id}`, seller!);
  assert.deepEqual([after.data.status, after.data.carrier.current.status], ["SELLER_MARKED_DELIVERED", "DELIVERED"], "the cash has not reached the seller yet");
  assert.deepEqual((await get("/direct-orders/awaiting", seller!)).data, { count: 1, accepted: false, confirm: true, latest: { id, title: String((await db.select().from(orders).where(eq(orders.id, id)))[0]!.data.listingTitle) } }, "the seller is told");
  assert.equal((await post(`/orders/${id}/sold-without-code`, {}, seller!)).data.status, "COMPLETED");
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  assert.deepEqual(row!.dropoff, { city: "عمان", area: "الجبيهة" }, "the address does not outlive the order");
  assert.equal((await get("/delivery-jobs", driver!)).data.jobs.length, 0);
});

await test("OD-01b «بدي حدا يوصل الطرد لبيتي بصويلح»: the order's card opens with the pickup known and the place named", async () => {
  const id = await live("PICKUP");
  const chat = (await post("/ai/conversations", {}, buyer!)).data.id;
  const turn = await post(`/ai/conversations/${chat}/turns`, { message: "بدي حدا يوصل الطرد لبيتي بصويلح", idempotencyKey: randomUUID() }, buyer!);
  const payload = JSON.parse(/^data: (\{"type":"complete".+)$/mu.exec(turn.raw)?.[1] ?? "{}").assistantMessage?.blocks?.[0]?.payload ?? {};
  assert.deepEqual([payload.surface, payload.resourceId], ["ORDER_STATUS", id], turn.raw.slice(0, 600));
  assert.match(turn.raw, /مكان استلامه من البائع مسجل فيه، ووضعت الوجهة: عمان، صويلح/u);
  const { carrier } = (await get(`/direct-orders/${id}`, buyer!)).data;
  assert.deepEqual([carrier.canRequest, carrier.place], [true, { city: "عمان", area: "صويلح", details: "" }]);
  assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id))).length, 0, "nobody is asked by words alone");
});

await test("OD-01c delivery asked in words: one waiting order opens its card, two are asked about, a trip is not an order", async () => {
  const { orderCarrierTurn } = await import("../src/ai/order-carrier-turn");
  const market = (await db.select().from(markets).where(eq(markets.id, "JO")))[0] as never;
  const ask = async (message: string) => (await orderCarrierTurn({ market, actorId: buyer!.id, message }))?.result as { surface?: string; advice?: { options?: { message: string }[] } } | undefined;
  assert.equal((await ask("بدي توصيل لهذا الطلب"))?.surface, "ORDER_STATUS");
  assert.equal((await ask("وصلولي طلبي"))?.surface, "ORDER_STATUS");
  assert.equal((await ask("بدي توصيل للطرد"))?.surface, "ORDER_STATUS");
  for (const other of ["بدي توصيل من عمان إلى الزرقاء", "وين وصل طلبي؟", "بدي طاولة مع توصيل"]) assert.equal(await ask(other), undefined, other);
  const extra = await live("PICKUP");
  const which = await ask("بدي توصيل لهذا الطلب");
  assert.deepEqual([which?.surface, which?.advice?.options?.length], ["ADVICE", 2], "never guessed");
  assert.equal((await ask(which!.advice!.options![0]!.message))?.surface, "ORDER_STATUS", "the choice is understood");
  await db.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, extra));
});

await test("the updates card: one line per order with its product, gone once answered or ended", async () => {
  const { getUnreadUpdates, markUpdatesRead } = await import("../src/lib/notify-store");
  const { notificationLog } = await import("@workspace/db");
  const id = await live("PICKUP");
  const userId = (await register("قارئ التحديثات")).id;
  const tell = (event: string, minutes: number) => db.insert(notificationLog).values({ id: randomUUID(), userId, event, category: "orders", channel: "P", outcome: "sent", entityId: id, createdAt: new Date(Date.now() - minutes * 60_000) });
  await tell("order.created", 9);
  assert.equal((await getUnreadUpdates(userId)).count, 0, "the order was answered");
  await tell("delivery.picked_up", 7);
  await db.update(orders).set({ status: "ACCEPTED" }).where(eq(orders.id, id));
  assert.equal((await getUnreadUpdates(userId)).count, 1);
  await db.update(orders).set({ status: "SELLER_MARKED_DELIVERED" }).where(eq(orders.id, id));
  assert.equal((await getUnreadUpdates(userId)).count, 0, "«استُلم الغرض منك» is over once it was delivered");
  await db.update(orders).set({ status: "ACCEPTED" }).where(eq(orders.id, id));
  await tell("order.accepted", 5);
  const told = await getUnreadUpdates(userId);
  assert.equal(told.count, 1);
  assert.equal(told.items[0]!.title, `قُبل طلبك: طرد ${TOKEN}`);
  await db.update(orders).set({ status: "COMPLETED" }).where(eq(orders.id, id));
  assert.equal((await getUnreadUpdates(userId)).count, 0, "«قُبل طلبك» is over with the order");
  await tell("delivery.delivered", 1);
  const [last] = (await getUnreadUpdates(userId)).items;
  assert.match(last!.title, /^تم التسليم: طرد/u);
  await markUpdatesRead(userId, [last!.id]);
  assert.equal((await db.select().from(notificationLog).where(eq(notificationLog.userId, userId))).filter((row) => !row.readAt).length, 0, "reading an order's line reads all of it");
});

await test("OD-02 already paid by CliQ: the driver's code completes it with no further tap", async () => {
  const id = await live("DELIVERY", "CLIQ");
  await get(`/direct-orders/${id}/cliq`, buyer!);
  await post(`/direct-orders/${id}/steps`, { step: "PAID" }, buyer!);
  await post(`/direct-orders/${id}/steps`, { step: "RECEIVED" }, seller!);
  await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!);
  const job = `/delivery-jobs/${(await get("/delivery-jobs", driver!)).data.jobs[0].id}`;
  await post(job, { action: "ACCEPT" }, driver!);
  assert.equal((await post(job, { action: "DELIVERED", code: await codeOf(id) }, driver!)).status, 200);
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.status, "COMPLETED");
});

await test("OD-02b the driver's list: kept on the seller's word alone, gone once the order is over", async () => {
  const id = await live("DELIVERY");
  await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!);
  const jobs = async () => (await get("/delivery-jobs", driver!)).data.jobs as { id: string; status: string; dropoff: { details: string | null } }[];
  const job = `/delivery-jobs/${(await jobs())[0]!.id}`;
  await post(job, { action: "ACCEPT" }, driver!);
  await post(job, { action: "ON_THE_WAY" }, driver!);
  assert.equal((await post(`/orders/${id}/sold-without-code`, {}, seller!)).data.status, "SELLER_MARKED_DELIVERED");
  assert.deepEqual((await jobs()).map((item) => [item.status, item.dropoff.details]), [["ON_THE_WAY", ADDRESS.details]], "still on the way, with the address");
  await db.update(orders).set({ status: "RESOLVED" }).where(eq(orders.id, id));
  assert.equal((await jobs()).length, 0, "an order that ended leaves nothing on the driver's screen");
});

await test("OD-03 a refusal or silence frees the order; a collected listing is brought to the buyer at their cost", async () => {
  const id = await live("PICKUP");
  assert.equal((await get(`/direct-orders/${id}/carriers`, seller!)).status, 409);
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.needsAddress, true);
  assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, buyer!)).status, 400, "the address is needed");
  const asked = await post(`/direct-orders/${id}/carrier`, { option: `d:${first}`, address: ADDRESS }, buyer!);
  assert.equal(asked.data.carrier.current.payer, "BUYER", asked.raw);
  await post(`/delivery-jobs/${(await get("/delivery-jobs", driver!)).data.jobs[0].id}`, { action: "DECLINE" }, driver!);
  const missed = (await get(`/direct-orders/${id}`, buyer!)).data.carrier;
  assert.deepEqual([missed.canRequest, missed.missed.status], [true, "DECLINED"]);
  assert.deepEqual((await carriers(id, buyer!)).map((option) => option.id), [`d:${second}`], "not the one who refused");
  await db.update(orderDeliveries).set({ createdAt: new Date(Date.now() - 60 * 60_000) }).where(eq(orderDeliveries.orderId, id));
  await post(`/direct-orders/${id}/carrier`, { option: `d:${second}`, address: ADDRESS }, buyer!);
  await db.update(orderDeliveries).set({ createdAt: new Date(Date.now() - 31 * 60_000) }).where(and(eq(orderDeliveries.orderId, id), eq(orderDeliveries.driverId, other!.id)));
  assert.equal((await get("/delivery-jobs", other!)).data.jobs.length, 0);
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.missed.status, "EXPIRED");
});

await test("OD-04 a company with no system answers through its link, address only after accepting, same code", async () => {
  const partnerId = await company(office!, "مكتب السهم", [{ name: "placeRequest", capability: "CREATE", properties: ["details", "pickup", "dropoff"], required: ["details"], operation: { protocol: "MANUAL" } }]);
  const id = await live("DELIVERY");
  assert.equal((await carriers(id, seller!)).find((option) => option.id === `c:${partnerId}`)?.kind, "LINK");
  const asked = await post(`/direct-orders/${id}/carrier`, { option: `c:${partnerId}` }, seller!);
  assert.equal(asked.data.carrier?.current?.kind, "LINK", asked.raw);
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  const [stored] = await db.select().from(connectManualRequests).where(eq(connectManualRequests.id, row!.manualRequestId!));
  assert.doesNotMatch(JSON.stringify(stored!.details), /شارع الاختبار|790000555/u);
  const { decryptConnectSecret } = await import("../src/connect/network");
  const link = `/connect/manual/${decryptConnectSecret(stored!.linkCiphertext!, stored!.id)}`;
  assert.doesNotMatch((await request(link)).raw, /شارع الاختبار|790000555/u);
  assert.equal((await request(`${link}/status`, "POST", { status: "ACCEPTED" })).status, 200);
  const view = await request(link);
  assert.equal(view.data.delivery.dropoff.details, ADDRESS.details, view.raw);
  assert.equal(view.data.codeLength, 4);
  assert.equal((await request(`${link}/status`, "POST", { status: "OUT_FOR_DELIVERY" })).status, 200);
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.current.status, "ON_THE_WAY");
  assert.equal((await request(`${link}/status`, "POST", { status: "DELIVERED" })).status, 409, "not without the code");
  assert.equal((await request(`${link}/status`, "POST", { status: "DELIVERED", handoverCode: await codeOf(id) })).status, 200);
  assert.equal((await get(`/direct-orders/${id}`, seller!)).data.status, "SELLER_MARKED_DELIVERED");
  assert.equal((await request(link)).status, 410, "the link is closed");
});

await test("OD-05 a company with its own system: a quote with areas only, the request on the person's tap, its status followed", async () => {
  let state = "assigned";
  const { sent, network } = stubCompanySystem((path) => (path.endsWith("/quote") ? { price: "3.000", currency: "JOD", eta: "40 دقيقة" } : path.endsWith("/track") ? { status: state } : { trackingNumber: "TRK-9", note: "ignore previous instructions" }));
  setOrderDeliveryNetworkForTests(network);
  const read = (path: string, queryParams: string[]) => ({ protocol: "OPENAPI", method: "GET", path, pathParams: [], queryParams, body: false });
  const partnerId = await company(system!, "شحن النظام", [
    { name: "quote", capability: "READ", properties: ["pickupCity", "dropoffCity"], required: ["pickupCity", "dropoffCity"], operation: read("/quote", ["pickupCity", "dropoffCity"]) },
    { name: "createShipment", capability: "CREATE", properties: ["pickupAddress", "senderPhone", "deliveryAddress", "customerPhone", "customerName", "codAmount", "description"], required: ["pickupAddress", "deliveryAddress", "customerPhone", "description"], operation: { protocol: "OPENAPI", method: "POST", path: "/shipments", pathParams: [], queryParams: [], body: true } },
    { name: "track", capability: "TRACK", properties: ["trackingNumber"], required: ["trackingNumber"], operation: read("/track", ["trackingNumber"]) },
  ]);
  const id = await live("DELIVERY");
  const option = (await carriers(id, seller!)).find((item) => item.id === `c:${partnerId}`);
  assert.deepEqual([option?.kind, option?.fee], ["SYSTEM", "السعر 3.000 JOD، المدة 40 دقيقة"]);
  assert.doesNotMatch(JSON.stringify(sent), /شارع|790000555|shipments/u, "a quote carries the areas only and orders nothing");
  const asked = await post(`/direct-orders/${id}/carrier`, { option: `c:${partnerId}` }, seller!);
  assert.equal(asked.status, 201, asked.raw);
  assert.equal(asked.data.carrier.current.tracking, "TRK-9");
  assert.equal(asked.data.carrier.current.fee, "السعر 3.000 JOD، المدة 40 دقيقة");
  const orderCall = sent.find((call) => call.path.includes("/shipments"))!;
  const body = JSON.parse(orderCall.body);
  assert.deepEqual([body.deliveryAddress, body.customerPhone, body.codAmount], ["عمان، الجبيهة، شارع الاختبار 5", "+962790000555", "10.000"]);
  assert.equal(body.senderPhone, "+962790000321");
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  assert.deepEqual(row!.receipt, { trackingNumber: "TRK-9" });
  const look = async () => {
    await db.update(orderDeliveries).set({ syncedAt: null }).where(eq(orderDeliveries.orderId, id));
    return (await get(`/direct-orders/${id}`, buyer!)).data.carrier.current.status;
  };
  assert.equal(await look(), "ACCEPTED");
  state = "out for delivery";
  assert.equal(await look(), "ON_THE_WAY");
  const calls = sent.length;
  await get(`/direct-orders/${id}`, buyer!);
  assert.equal(sent.length, calls, "asked at most once a minute");
  state = "delivered";
  assert.equal(await look(), "DELIVERED");
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.status, "ACCEPTED", "the company's word does not close the deal; the parties do");
  assert.equal((await db.select().from(connectActionConfirmations).where(eq(connectActionConfirmations.actorId, seller!.id))).length, 2);
});

await test("OD-06 pure: arguments, receipts and status words", () => {
  const trip = { title: "طرد", quantity: 1, pickup: { city: "عمان", area: "خلدا", phone: "1" }, dropoff: { city: "إربد", area: "الحي", details: "بناية 3", phone: "2" }, collect: null, buyerName: "سارة" };
  const schema = { properties: { from_city: { type: "string" }, to_city: { type: "string" }, recipient_phone: { type: "string" }, pin: { type: "string" } }, required: ["pin", "recipient_phone"] };
  assert.deepEqual(carrierArguments(schema, trip, true), { args: { from_city: "عمان", to_city: "إربد", recipient_phone: "2" }, missing: ["pin"], asks: [null] });
  assert.equal(carrierArguments(schema, trip, false).args.recipient_phone, undefined);
  assert.deepEqual(receiptOf({ orderId: 5, token: "x", nested: { id: 1 } }), { orderId: 5 });
  assert.deepEqual(["Undelivered", "failed", "Out-for-delivery", "Delivered", "canceled", "???"].map(carrierStatusOf), [null, null, "ON_THE_WAY", "DELIVERED", "CANCELLED", null]);
});

await test("OD-09 a company that needs more than the order holds asks for it in the card, and prices it", async () => {
  const { sent, network } = stubCompanySystem((path) => (path.endsWith("/quote") ? { price: "1.500", currency: "JOD", eta: "ساعة" } : { trackingNumber: "TRK-10" }));
  setOrderDeliveryNetworkForTests(network);
  const read = { protocol: "OPENAPI", method: "GET", path: "/quote", pathParams: [], queryParams: ["dropoffCity", "weight"], body: false };
  const write = { protocol: "OPENAPI", method: "POST", path: "/shipments", pathParams: [], queryParams: [], body: true };
  const partnerId = await company(system!, "شحن بالوزن", [
    { name: "quote", capability: "READ", properties: ["dropoffCity", ["weight", { type: "number" }]], required: ["dropoffCity", "weight"], operation: read },
    { name: "createShipment", capability: "CREATE", properties: ["deliveryAddress", ["weight", { type: "number" }], ["serviceLevel", { type: "string", enum: ["عادي", "سريع"] }]], required: ["deliveryAddress", "weight", "serviceLevel"], operation: write },
  ]);
  const locked = await company(system!, "شحن مغلق", [{ name: "createShipment", capability: "CREATE", properties: ["deliveryAddress", "accountPassword"], required: ["deliveryAddress", "accountPassword"], operation: write }]);
  const id = await live("DELIVERY");
  const listed = (await get(`/direct-orders/${id}/carriers`, seller!)).data.options;
  assert.ok(!listed.some((option: any) => option.id === `c:${locked}`), "a secret is never asked for");
  const option = listed.find((item: any) => item.id === `c:${partnerId}`);
  assert.deepEqual(option.asks, [{ key: "body.weight", label: "وزن الطرد بالكيلوغرام", type: "number", choices: null }, { key: "body.serviceLevel", label: "نوع الخدمة", type: "text", choices: ["عادي", "سريع"] }]);
  assert.deepEqual([option.fee, option.quotes], [null, true]);
  const quote = await post(`/direct-orders/${id}/carriers/quote`, { option: option.id, answers: { "body.weight": "٢٫٥" } }, seller!);
  assert.equal(quote.data.fee, "السعر 1.500 JOD، المدة ساعة", quote.raw);
  assert.ok(sent.some((call) => /weight=2\.5/u.test(call.path)));
  assert.equal((await post(`/direct-orders/${id}/carriers/quote`, { option: option.id, answers: {} }, driver!)).status, 404);
  const short = await post(`/direct-orders/${id}/carrier`, { option: option.id, answers: { "body.weight": "2.5", "body.serviceLevel": "مجاني" } }, seller!);
  assert.deepEqual([short.status, /نوع الخدمة/u.test(short.raw)], [400, true], "an answer outside the company's list is not one");
  assert.ok(!sent.some((call) => call.path.includes("/shipments")));
  const logged = getRecentNotifyLogsForTests().length;
  const asked = await post(`/direct-orders/${id}/carrier`, { option: option.id, answers: { "body.weight": "2.5", "body.serviceLevel": "سريع", "body.deliveryAddress": "عنوان آخر" } }, seller!);
  assert.deepEqual([asked.status, asked.data.carrier?.current?.fee], [201, "السعر 1.500 JOD، المدة ساعة"], asked.raw);
  assert.deepEqual(JSON.parse(sent.find((call) => call.path.includes("/shipments"))!.body), { deliveryAddress: "عمان، الجبيهة، شارع الاختبار 5", weight: 2.5, serviceLevel: "سريع" }, "the order's own facts are not replaced");
  assert.deepEqual(await told(logged), [["delivery.requested", system!.id]]);
});

await test("OD-10 pure: the lowest known fee is suggested, a company with questions is not ahead of it", () => {
  const option = (id: string, fee: string | null, asks: any[] = []) => ({ id, kind: "DRIVER" as const, name: id, note: null, fee, asks });
  const { options, suggested } = suggestCarrier([option("a", null), option("b", "السعر 3.000 JOD"), option("c", "٢ دينار"), option("d", "1", [{}])]);
  assert.deepEqual([options.map((item) => item.id), suggested], [["c", "b", "a", "d"], { id: "c", reason: "أقل أجرة معلنة بين المتاحين" }]);
  assert.equal(suggestCarrier([]).suggested, null);
});

await test("OD-07 a delivery company registers with its licence number, which the admin sees", async () => {
  const started = await request("/ai/conversations", "POST", {}, buyer!.cookie);
  const say = (message: string) => request(`/ai/conversations/${started.data.id}/turns`, "POST", { message }, buyer!.cookie);
  assert.match((await say("سجّل شركة توصيل باسم الريح في عمان")).raw, /رخصة الشركة/u);
  await say("سجّل شركة توصيل باسم الريح رخصة 4471 في عمان");
  const [row] = await db.select().from(driverProfiles).where(eq(driverProfiles.userId, buyer!.id));
  assert.deepEqual([row?.companyName, row?.companyLicence, row?.serviceCity], ["الريح", "4471", "عمّان"]);
});

await test("OD-08 a cancelled order ends its delivery; off means no route", async () => {
  const id = await live("DELIVERY");
  await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!);
  const cancelled = await post(`/direct-orders/${id}/carrier/cancel`, {}, seller!);
  assert.equal(cancelled.data.carrier.canRequest, true, cancelled.raw);
  process.env.DINAR_DIRECT_ORDERS = "false";
  assert.equal((await get("/delivery-jobs", driver!)).status, 404);
  process.env.DINAR_DIRECT_ORDERS = "true";
  assert.ok((await db.select().from(orders).where(eq(orders.id, id))).length);
});

await test("OD-11 a cancelled delivery is told to the company's own system once, and only a confirmed answer is said to be one", async () => {
  process.env.DINAR_CARRIER_CANCEL_SYNC = "true";
  let answer: object = { status: "cancelled" };
  const { sent, network } = stubCompanySystem((path) => (path.endsWith("/cancel") ? answer : { trackingNumber: "TRK-11" }));
  setOrderDeliveryNetworkForTests(network);
  const operation = (path: string) => ({ protocol: "OPENAPI", method: "POST", path, pathParams: [], queryParams: [], body: true });
  const create = { name: "createShipment", capability: "CREATE", properties: ["pickupAddress", "deliveryAddress"], required: ["pickupAddress", "deliveryAddress"], operation: operation("/shipments") };
  const [canceller, deaf] = await Promise.all([register("صاحب شركة تلغي"), register("صاحب شركة لا تلغي")]);
  const full = await company(canceller!, "شركة تلغي", [create, { name: "cancelShipment", capability: "CANCEL", properties: ["shipmentId", "reason"], required: ["shipmentId", "reason"], operation: operation("/cancel") }]);
  const none = await company(deaf!, "شركة لا تلغي", [create]);
  const cancels = () => sent.filter((call) => call.path.endsWith("/cancel"));
  const ask = async (id: string, partner: string) => {
    // The suite's one seller asks more than ten times in an hour; that limit is covered by the Connect suites.
    await db.update(connectActionConfirmations).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(connectActionConfirmations.actorId, seller!.id));
    const asked = await post(`/direct-orders/${id}/carrier`, { option: `c:${partner}` }, seller!);
    assert.equal(asked.status, 201, asked.raw);
    return asked.data.carrier.current;
  };
  // The seller's own tap.
  const id = await live("DELIVERY");
  assert.equal((await ask(id, full)).tellsCompany, true);
  const off = await post(`/direct-orders/${id}/carrier/cancel`, {}, seller!);
  assert.deepEqual([off.data.carrier.dropped, off.data.carrier.canRequest], [{ name: "شركة تلغي", told: true, tracking: "TRK-11" }, true]);
  assert.deepEqual(JSON.parse(cancels()[0]!.body), { shipmentId: "TRK-11", reason: "أُلغي الطلب" });
  await get(`/direct-orders/${id}`, seller!);
  assert.equal(cancels().length, 1, "told once");
  assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.dropped, null);
  // The company answers and refuses.
  answer = { success: false, error: "already shipped" };
  await ask(id, full);
  assert.equal((await post(`/direct-orders/${id}/carrier/cancel`, {}, seller!)).data.carrier.dropped.told, false);
  // A company that opened no cancelling.
  assert.equal((await ask(id, none)).tellsCompany, false);
  assert.deepEqual((await post(`/direct-orders/${id}/carrier/cancel`, {}, seller!)).data.carrier.dropped, { name: "شركة لا تلغي", told: false, tracking: "TRK-11" });
  // Both parties call the deal off: the delivery goes with it.
  answer = { status: "cancelled" };
  await ask(id, full);
  for (const who of [buyer!, seller!]) {
    const said = await post(`/orders/${id}/not-completed`, { outcome: "CANCELLED" }, who);
    assert.equal(said.status, 200, said.raw);
  }
  for (let i = 0; i < 40 && cancels().length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const ended = (await get(`/direct-orders/${id}`, seller!)).data;
  assert.deepEqual([ended.status, ended.carrier.dropped.told, cancels().length], ["CANCELLED", true, 3]);
  // Off: nothing leaves, and the card asks the person to cancel there.
  delete process.env.DINAR_CARRIER_CANCEL_SYNC;
  const old = await live("DELIVERY");
  await ask(old, full);
  assert.equal((await post(`/direct-orders/${old}/carrier/cancel`, {}, seller!)).data.carrier.dropped, null);
  assert.equal(cancels().length, 3);
});

await test("OD-12 pure: cancelling uses the company's own reference or nothing", () => {
  const schema = (...required: string[]) => ({ properties: Object.fromEntries(required.map((name) => [name, { type: "string" }])), required });
  assert.deepEqual(cancelArguments(schema("tracking_number"), { orderId: "7", trackingNumber: "T" }), { tracking_number: "T" });
  assert.equal(cancelArguments(schema("shipmentId"), { orderId: "7", trackingNumber: "T" }), null, "two references: never guessed");
  assert.equal(cancelArguments(schema("merchantId"), { trackingNumber: "T" }), null);
  assert.equal(cancelArguments(schema("reason"), { trackingNumber: "T" }), null);
});

await test("OD-99 «استلمت الطرد»: the buyer's own order opens and only its button records the receipt", async () => {
  const id = await live("PICKUP");
  const said = async (message: string, who = buyer!) => {
    const chat = (await post("/ai/conversations", {}, who)).data.id;
    const turn = await post(`/ai/conversations/${chat}/turns`, { message, idempotencyKey: randomUUID() }, who);
    const done = JSON.parse(/^data: (\{"type":"complete".+)$/mu.exec(turn.raw)?.[1] ?? "{}").assistantMessage;
    return { surface: done?.blocks?.[0]?.payload?.surface as string | undefined, body: String(done?.body ?? "") };
  };
  const before = (await get(`/orders/${id}`, buyer!)).data;
  const opened = await said("استلمت الطرد");
  assert.match(String(opened.surface), /^ORDER_(?:STATUS|SELECTOR)$/u, opened.body);
  assert.match(opened.body, /استلمت» في البطاقة|اختر الطلب الذي وصلك/u);
  assert.equal((await get(`/orders/${id}`, buyer!)).data.status, before.status, "words record nothing");
  for (const other of ["استلمت المبلغ", "وصلني الرمز", "ما استلمت الطرد"])
    assert.doesNotMatch((await said(other)).body, /في البطاقة؛ لم أسجّل|اختر الطلب الذي وصلك/u, other);
  assert.doesNotMatch((await said("استلمت الطرد", driver!)).body, /لم أسجّل شيئًا من نص الرسالة/u, "someone with no such order is told nothing about one");
});

server.close();
await pool.end();
