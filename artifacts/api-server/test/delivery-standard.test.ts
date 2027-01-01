/**
 * Jassim's one delivery standard (delivery phase 1, DINAR_DELIVERY_STANDARD): every carrier's word in one
 * vocabulary, logged append-only beside order_deliveries. Same harness as order-delivery.test.ts: disposable
 * loopback DB, the company's system is a stub, no network.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { connectIntegrations, db, deliveryEvents, driverProfiles, markets, orderDeliveries, orders, partnerRegistryEntries, pool, rideRequests, users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_DELIVERY_STANDARD = "true";
process.env.DINAR_DELIVERY_WEBHOOK_STATUS = "true";
process.env.DINAR_DELIVERY_CARD = "true";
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
const std = await import("../src/lib/delivery-standard");
const { deliveryTimelines } = await import("../src/lib/delivery-events");
const { paymentOf } = await import("../src/lib/order-delivery");
const logOf = async (orderId: string) => (await db.select().from(deliveryEvents).where(eq(deliveryEvents.orderId, orderId))).sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());

await test("DS-01 pure: one vocabulary, forward only, every old word read, unknown words change nothing", () => {
  assert.equal(std.canAdvance("REQUESTED", "ACCEPTED"), true);
  assert.equal(std.canAdvance("IN_TRANSIT", "ACCEPTED"), false, "never backwards");
  assert.equal(std.canAdvance("DELIVERED", "FAILED"), false, "an end is final");
  assert.equal(std.canAdvance("ACCEPTED", "EXPIRED"), false, "only an unanswered request expires");
  assert.equal(std.canAdvance("REQUESTED", "DELIVERED"), false, "nobody delivers what nobody accepted");
  assert.equal(std.canAdvance("PICKED_UP", "FAILED"), true);
  assert.deepEqual(["picked_up", "Out for delivery", "Delivery failed - customer no answer", "Returned to sender", "canceled", "Delivered", "rejected", "تم الاستلام", "???", ""].map(std.carrierWordOf), ["PICKED_UP", "IN_TRANSIT", "FAILED", "FAILED", "CANCELLED", "DELIVERED", "DECLINED", "PICKED_UP", null, null]);
  assert.equal(std.failureReasonOf("customer no answer"), "BUYER_UNAVAILABLE");
  assert.equal(std.failureReasonOf("wrong address"), "ADDRESS_UNREACHABLE");
  assert.deepEqual(["ON_THE_WAY", "SENT", "READY_FOR_PICKUP", "HANDED_OFF"].map((word, i) => [std.fromOrderDelivery, std.fromManualRequest, std.fromFulfillment, std.fromProgressEvent][i]!(word)), ["IN_TRANSIT", "REQUESTED", "ACCEPTED", "DELIVERED"]);
  assert.equal(std.fromOrderDelivery("SOMETHING"), null);
  assert.equal(std.rowStatusOf("FAILED"), "CANCELLED", "a failure frees the order for another carrier");
  assert.equal(std.rowStatusOf("PICKED_UP"), "ON_THE_WAY");
  assert.equal(std.standardStatusOf("ON_THE_WAY", [{ status: "REQUESTED" }, { status: "ACCEPTED" }, { status: "PICKED_UP" }]), "PICKED_UP", "the row's coarser word does not undo a logged pick-up");
  assert.equal(std.standardStatusOf("CANCELLED", [{ status: "REQUESTED" }, { status: "FAILED" }]), "FAILED");
  assert.equal(std.standardStatusOf("ACCEPTED", []), "ACCEPTED", "a step taken before the log existed still shows");
  assert.equal(std.standardStatusOf("ACCEPTED", [{ status: "DELIVERED" }, { status: "ACCEPTED" }]), "ACCEPTED", "an out-of-order word is ignored");
  assert.deepEqual(std.trackingSteps("PICKED_UP").map((step) => step.state), ["done", "done", "current", "ahead", "ahead"]);
  assert.equal(std.deliveryStandardOn({}), false, "off unless the owner turns it on");
});

await test("DS-02 an independent driver: each step logged once, by who said it, and the log cannot be changed", async () => {
  const id = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
  const job = `/delivery-jobs/${(await get("/delivery-jobs", driver!)).data.jobs[0].id}`;
  await post(job, { action: "ACCEPT" }, driver!);
  await post(job, { action: "ON_THE_WAY" }, driver!);
  await post(job, { action: "ON_THE_WAY" }, driver!);
  assert.equal((await post(job, { action: "DELIVERED", code: await codeOf(id) }, driver!)).status, 200);
  const log = await logOf(id);
  assert.deepEqual(log.map((row) => [row.status, row.source]), [["REQUESTED", "REQUEST"], ["ACCEPTED", "DRIVER"], ["IN_TRANSIT", "DRIVER"], ["DELIVERED", "BUYER_CODE"]]);
  assert.doesNotMatch(JSON.stringify(log), /شارع الاختبار|790000555/u, "the log holds no address or number");
  await assert.rejects(db.update(deliveryEvents).set({ status: "FAILED" }).where(eq(deliveryEvents.orderId, id)), (error: any) => /append-only/u.test(String(error?.cause?.message ?? error?.message)));
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  const timeline = (await deliveryTimelines([row!.id])).get(row!.id)!;
  assert.equal(std.standardStatusOf(row!.status, timeline), "DELIVERED");
});

await test("DS-03 a company's system: picked up kept apart from on the road, a failure logged with its reason and the order freed", async () => {
  let state = "accepted";
  const { network } = stubCompanySystem((path) => (path.endsWith("/track") ? { status: state, reason: "customer no answer" } : { trackingNumber: "TRK-S1" }));
  setOrderDeliveryNetworkForTests(network);
  const read = (path: string, queryParams: string[]) => ({ protocol: "OPENAPI", method: "GET", path, pathParams: [], queryParams, body: false });
  const partnerId = await company(system!, "شحن المعيار", [
    { name: "createShipment", capability: "CREATE", properties: ["pickupAddress", "deliveryAddress", "customerPhone", "description"], required: ["pickupAddress", "deliveryAddress", "customerPhone", "description"], operation: { protocol: "OPENAPI", method: "POST", path: "/shipments", pathParams: [], queryParams: [], body: true } },
    { name: "track", capability: "TRACK", properties: ["trackingNumber"], required: ["trackingNumber"], operation: read("/track", ["trackingNumber"]) },
  ]);
  const id = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `c:${partnerId}` }, seller!)).status, 201);
  const look = async () => {
    await db.update(orderDeliveries).set({ syncedAt: null }).where(eq(orderDeliveries.orderId, id));
    return (await get(`/direct-orders/${id}`, buyer!)).data.carrier;
  };
  assert.equal((await look()).current.status, "ACCEPTED");
  state = "picked_up";
  assert.equal((await look()).current.status, "ON_THE_WAY", "the row's own word is unchanged for the cards of today");
  state = "picked_up";
  await look();
  state = "delivery_failed";
  await look();
  const log = await logOf(id);
  assert.deepEqual(log.map((row) => [row.status, row.source, row.providerStatus]), [["REQUESTED", "REQUEST", null], ["ACCEPTED", "CARRIER_API", "accepted"], ["PICKED_UP", "CARRIER_API", "picked_up"], ["FAILED", "CARRIER_API", "delivery_failed"]]);
  assert.equal(log.at(-1)!.reason, "BUYER_UNAVAILABLE");
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  assert.equal(row!.status, "CANCELLED", "the order can ask another carrier");
  assert.equal((row!.receipt as Record<string, unknown>).jassimCancellationNotice, undefined, "the company is not told to cancel what it reported failed");
  assert.equal(std.standardStatusOf(row!.status, (await deliveryTimelines([row!.id])).get(row!.id)!), "FAILED");
  assert.ok((await carriers(id, seller!)).some((option) => option.id === `d:${first}`), "another carrier may be asked");
});

await test("DS-04 off: nothing is logged and the company's word is read as before", async () => {
  process.env.DINAR_DELIVERY_STANDARD = "false";
  try {
    const id = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
    assert.equal((await logOf(id)).length, 0);
  } finally {
    process.env.DINAR_DELIVERY_STANDARD = "true";
  }
});

await test("DS-05 a company's signed webhook moves its own delivery forward once; another reference, another company or a replay changes nothing", async () => {
  const { network } = stubCompanySystem(() => ({ shipment_id: "SHP-501" }));
  setOrderDeliveryNetworkForTests(network);
  const tools = [{ name: "createShipment", capability: "CREATE", properties: ["pickupAddress", "deliveryAddress", "customerPhone", "description"], required: ["pickupAddress", "deliveryAddress", "customerPhone", "description"], operation: { protocol: "OPENAPI", method: "POST", path: "/shipments", pathParams: [], queryParams: [], body: true } }];
  const partnerId = await company(system!, "شحن الإشعارات", tools);
  const strangerPartner = await company(office!, "شركة أخرى", tools);
  const integrationOf = async (partner: string) => (await db.select({ id: connectIntegrations.id }).from(connectIntegrations).where(eq(connectIntegrations.partnerId, partner)))[0]!.id;
  const [mine, theirs] = [await integrationOf(partnerId), await integrationOf(strangerPartner)];
  const secretOf = async (integration: string, who: { cookie: string }) => { const issued = await post(`/connect/integrations/${integration}/webhook-secret`, {}, who); assert.equal(issued.status, 201, issued.raw); return issued.data.secret as string; };
  const [secret, strangerSecret] = [await secretOf(mine, system!), await secretOf(theirs, office!)];
  const send = async (integration: string, key: string, body: object) => {
    const raw = JSON.stringify({ occurredAt: new Date().toISOString(), ...body });
    const at = Date.now();
    const response = await fetch(`${base}/connect/integrations/${integration}/webhooks`, { method: "POST", headers: { "content-type": "application/json", "x-dinar-timestamp": String(at), "x-dinar-signature": createHmac("sha256", key).update(`${at}.${raw}`, "utf8").digest("hex") }, body: raw });
    return { status: response.status, data: await response.json() as any };
  };
  const id = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `c:${partnerId}` }, seller!)).status, 201);
  const statusNow = async () => (await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id)))[0]!.status;
  assert.equal((await send(mine, secret, { eventId: "e-1", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-999", status: "PICKED_UP" })).status, 200);
  assert.equal((await send(theirs, strangerSecret, { eventId: "e-2", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "DELIVERED" })).status, 200);
  assert.equal(await statusNow(), "REQUESTED", "an unknown reference or another company's word changes nothing");
  const pickedUp = { eventId: "e-3", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "PICKED_UP", occurredAt: new Date().toISOString() };
  assert.equal((await send(mine, secret, pickedUp)).data.duplicate, false);
  assert.equal(await statusNow(), "ON_THE_WAY");
  assert.equal((await send(mine, secret, pickedUp)).data.duplicate, true, "a replay is acknowledged and changes nothing");
  assert.equal((await send(mine, secret, { eventId: "e-4", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "ACCEPTED" })).status, 200);
  assert.equal(await statusNow(), "ON_THE_WAY", "never backwards");
  assert.equal((await send(mine, secret, { eventId: "e-5", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "FAILED", reason: "ADDRESS_UNREACHABLE", amount: 5 })).status, 422, "no money field is accepted");
  assert.equal((await send(mine, secret, { eventId: "e-6", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "FAILED", reason: "ADDRESS_UNREACHABLE" })).status, 200);
  assert.equal(await statusNow(), "CANCELLED");
  const log = await logOf(id);
  assert.deepEqual(log.map((row) => [row.status, row.source]), [["REQUESTED", "REQUEST"], ["PICKED_UP", "CARRIER_WEBHOOK"], ["ACCEPTED", "CARRIER_WEBHOOK"], ["FAILED", "CARRIER_WEBHOOK"]], "what the company said is kept as said, the late ACCEPTED included");
  assert.equal(log.at(-1)!.reason, "ADDRESS_UNREACHABLE");
  const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
  assert.equal(std.standardStatusOf(row!.status, (await deliveryTimelines([row!.id])).get(row!.id)!), "FAILED");
  process.env.DINAR_DELIVERY_WEBHOOK_STATUS = "false";
  try {
    const next = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${next}/carrier`, { option: `c:${partnerId}` }, seller!)).status, 201);
    assert.equal((await send(mine, secret, { eventId: "e-7", type: "DELIVERY_STATUS_CHANGED", shipmentRef: "SHP-501", status: "IN_TRANSIT" })).status, 200);
    assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, next)))[0]!.status, "REQUESTED", "off: recorded for the owner only, as before");
  } finally {
    process.env.DINAR_DELIVERY_WEBHOOK_STATUS = "true";
  }
});

await test("DS-06 one tracking card: the same steps and payment words for the seller, the buyer and the driver", async () => {
  const cash = await live("DELIVERY");
  const before = await get(`/direct-orders/${cash}`, seller!);
  assert.match(before.data.carrier.selfDelivery, /وصّله بنفسك/u, "the seller may carry it themselves");
  assert.equal((await post(`/direct-orders/${cash}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
  const job = (await get("/delivery-jobs", other!)).data.jobs[0];
  assert.deepEqual([job.payment.state, job.payment.collect, job.collect], ["COLLECT", "10.000 JOD", "10.000 JOD"]);
  assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, other!)).status, 200);
  const [forSeller, forBuyer] = [(await get(`/direct-orders/${cash}`, seller!)).data.carrier.current, (await get(`/direct-orders/${cash}`, buyer!)).data.carrier.current];
  assert.deepEqual(forSeller.standard.steps, forBuyer.standard.steps, "both parties see the same steps");
  assert.deepEqual(forSeller.standard.steps.map((step: any) => step.state), ["done", "current", "ahead", "ahead", "ahead"]);
  assert.equal(forBuyer.standard.timeline.at(-1).by, "السائق");
  assert.equal(forSeller.payment.label, forBuyer.payment.label);
  assert.equal(forSeller.fee, forBuyer.fee, "the same fee for both");
  assert.equal(forSeller.fee, (await get("/delivery-jobs", other!)).data.jobs[0].fee, "and for the driver");
  const transfer = await live("DELIVERY", "CLIQ");
  assert.equal((await post(`/direct-orders/${transfer}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
  const pending = (await get("/delivery-jobs", driver!)).data.jobs.find((row: any) => row.payment.state !== "COLLECT");
  assert.deepEqual([pending.payment.state, pending.collect], ["TRANSFER_UNCONFIRMED", null], "an unconfirmed transfer is not cash to collect");
  const order = { data: { direct: { method: "CASH_IN_PERSON" } }, subtotalMinor: 10_000, minorUnitScale: 3, currencyCode: "JOD" };
  assert.deepEqual([paymentOf(order, "SELLER_CONFIRMED_RECEIPT").state, paymentOf(order, "SELLER_CONFIRMED_RECEIPT").collect], ["PAID", null], "once the seller has the money, the driver collects nothing");
  process.env.DINAR_DELIVERY_CARD = "false";
  try {
    const plain = (await get(`/direct-orders/${cash}`, seller!)).data.carrier;
    assert.deepEqual([plain.current.standard, plain.current.payment, plain.selfDelivery], [undefined, undefined, undefined], "off: the card is as before");
  } finally {
    process.env.DINAR_DELIVERY_CARD = "true";
  }
});

await test("DS-07 the driver's price per order: offered, changed, accepted in one tap by whoever asked, or refused", async () => {
  const { fareMinorOf } = await import("../src/lib/order-delivery");
  assert.deepEqual([fareMinorOf("٣٫٢٥", 3), fareMinorOf("2", 3), fareMinorOf("1.2345", 3), fareMinorOf("0", 3), fareMinorOf("abc", 3)], [3250, 2000, null, null, null]);
  process.env.DINAR_DELIVERY_FARE = "true";
  try {
    const id = await live("DELIVERY");
    const option = (await carriers(id, seller!)).find((row) => row.id === `d:${second}`)!;
    assert.match(String(option.fee), /يعرض أجرته/u, "the option says the price comes per order");
    const logged = getRecentNotifyLogsForTests().length;
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const mine = async () => (await get("/delivery-jobs", other!)).data.jobs.find((row: any) => row.status === "REQUESTED" || row.fare?.state === "ACCEPTED");
    let job = await mine();
    assert.deepEqual([job.fare, job.fee], [null, null], "no price yet");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, other!)).data.code, "FARE_FIRST", "the driver offers a price first");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "QUOTE", fare: "abc" }, other!)).status, 422);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "QUOTE", fare: "2.5" }, other!)).status, 200);
    job = await mine();
    assert.deepEqual([job.fare.amount, job.fare.state], ["2.500 JOD", "PROPOSED"]);
    const forBuyer = (await get(`/direct-orders/${id}`, buyer!)).data.carrier.current;
    assert.deepEqual([forBuyer.fare.amount, forBuyer.canAnswerFare], ["2.500 JOD", false], "the other party sees the price, the asker answers it");
    assert.equal((await get(`/direct-orders/${id}`, seller!)).data.carrier.current.canAnswerFare, true);
    assert.equal((await post(`/direct-orders/${id}/carrier/fare`, { accept: true, fare: 2500 }, buyer!)).status, 409, "only whoever asked answers");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "QUOTE", fare: "3" }, other!)).status, 200);
    assert.equal((await post(`/direct-orders/${id}/carrier/fare`, { accept: true, fare: 2500 }, seller!)).data.code, "FARE_CHANGED", "an old price is not accepted");
    const card = await post(`/direct-orders/${id}/carrier/fare`, { accept: true, fare: 3000 }, seller!);
    assert.equal(card.status, 200, card.raw);
    assert.deepEqual([card.data.carrier.current.status, card.data.carrier.current.fee], ["ACCEPTED", "3.000 JOD"]);
    job = await mine();
    assert.deepEqual([job.status, job.fee, job.fare.state], ["ACCEPTED", "3.000 JOD", "ACCEPTED"]);
    assert.equal((await get(`/direct-orders/${id}`, buyer!)).data.carrier.current.fee, "3.000 JOD", "the same fee for the three of them");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "QUOTE", fare: "9" }, other!)).status, 409, "no new price after the yes");
    const last = (await logOf(id)).at(-1)!;
    assert.deepEqual([last.status, last.source], ["ACCEPTED", "PARTY"]);
    const heard = await told(logged);
    assert.deepEqual(heard, [["delivery.requested", other!.id], ["delivery.fare_offered", seller!.id], ["delivery.fare_offered", seller!.id], ["delivery.fare_accepted", other!.id]]);
    const refused = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${refused}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
    // The newest waiting job is this order's (an earlier test left one of its own).
    const offer = (await get("/delivery-jobs", driver!)).data.jobs.filter((row: any) => row.status === "REQUESTED" && row.fare === null).at(-1);
    assert.equal((await post(`/delivery-jobs/${offer.id}`, { action: "QUOTE", fare: "7" }, driver!)).status, 200);
    const after = await post(`/direct-orders/${refused}/carrier/fare`, { accept: false }, seller!);
    assert.deepEqual([after.status, after.data.carrier.current, after.data.carrier.missed.fareDeclined], [200, null, true], "a refused price ends the request so another can be chosen");
    assert.deepEqual([(await logOf(refused)).at(-1)!.status, (await logOf(refused)).at(-1)!.source], ["DECLINED", "PARTY"]);
  } finally {
    process.env.DINAR_DELIVERY_FARE = "false";
  }
  const off = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${off}/carrier/fare`, { accept: false }, seller!)).status, 404, "off: no fare step");
  assert.equal((await post(`/direct-orders/${off}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
  const plain = (await get("/delivery-jobs", other!)).data.jobs.find((row: any) => row.status === "REQUESTED");
  assert.equal("fare" in plain, false, "off: the job is as before");
  assert.equal((await post(`/delivery-jobs/${plain.id}`, { action: "ACCEPT" }, other!)).status, 200, "off: the driver accepts as before");
});

await test("DS-08 a company's driver: the price comes from the company's own table, the same for the three of them, with no offer to make", async () => {
  const { pricesOf } = await import("../src/connect/partner-registry");
  const { partnerIntentOf } = await import("../src/ai/partner-registry-turn");
  const { tablePriceOf } = await import("../src/lib/order-delivery");
  const table = pricesOf("الجبيهة 3، عمان ٢٫٥، باقي المناطق 5 دينار")!;
  assert.deepEqual(table, [{ area: "الجبيهة", amount: "3" }, { area: "عمان", amount: "2.5" }, { area: "*", amount: "5" }]);
  assert.equal(pricesOf("عمان غالي"), null, "nothing half-read is saved");
  assert.deepEqual(partnerIntentOf("أسعار التوصيل: عمان 2، باقي المناطق 3"), { kind: "PRICES", text: "عمان 2، باقي المناطق 3" });
  assert.deepEqual([tablePriceOf(table, { city: "عمان", area: "الجبيهة" }), tablePriceOf(table, { city: "عمان", area: "خلدا" }), tablePriceOf(table, { city: "إربد", area: "الحصن" })], ["3", "2.5", "5"]);
  await db.insert(partnerRegistryEntries).values({ id: randomUUID(), marketId: "JO", driverProfileId: second, createdBy: other!.id, policies: { prices: table } });
  Object.assign(process.env, { DINAR_DELIVERY_FARE: "true", DINAR_PARTNER_REGISTRY: "true", DINAR_DELIVERY_COMPANY_PRICES: "true" });
  try {
    const id = await live("DELIVERY");
    const options = await carriers(id, seller!);
    assert.match(String(options.find((row) => row.id === `d:${second}`)!.fee), /^3\.000 JOD من أسعار /u, "the table's price for the buyer's area");
    assert.match(String(options.find((row) => row.id === `d:${first}`)!.fee), /يعرض أجرته/u, "a driver without a table still offers per order");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const job = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.match(job.fee, /^3\.000 JOD/u);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "QUOTE", fare: "9" }, other!)).data.code, "FARE_FROM_TABLE");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, other!)).status, 200, "one tap, no price to offer");
    const [forSeller, forBuyer] = [(await get(`/direct-orders/${id}`, seller!)).data.carrier.current, (await get(`/direct-orders/${id}`, buyer!)).data.carrier.current];
    assert.deepEqual([forSeller.status, forSeller.fee, forBuyer.fee], ["ACCEPTED", job.fee, job.fee], "the same fee for the three of them");
    process.env.DINAR_DELIVERY_COMPANY_PRICES = "false";
    assert.match(String((await carriers(await live("DELIVERY"), seller!)).find((row) => row.id === `d:${second}`)!.fee), /يعرض أجرته/u, "off: no table price");
  } finally {
    Object.assign(process.env, { DINAR_DELIVERY_FARE: "false", DINAR_PARTNER_REGISTRY: "false", DINAR_DELIVERY_COMPANY_PRICES: "false" });
  }
});

await test("DS-09 the store carries its own order: one tap to start, one to leave, the buyer's code ends it, and the buyer follows the same steps", async () => {
  process.env.DINAR_DELIVERY_OWN = "true";
  try {
    const id = await live("DELIVERY");
    assert.equal((await get(`/direct-orders/${id}`, seller!)).data.carrier.canDeliverOwn, true);
    assert.equal((await post(`/direct-orders/${id}/carrier/own`, { step: "START" }, buyer!)).status, 409, "only the seller carries it");
    const started = await post(`/direct-orders/${id}/carrier/own`, { step: "START" }, seller!);
    assert.deepEqual([started.status, started.data.carrier.current.own, started.data.carrier.current.status, started.data.carrier.current.canSetOff], [200, true, "ACCEPTED", true], started.raw);
    const forBuyer = (await get(`/direct-orders/${id}`, buyer!)).data.carrier.current;
    assert.deepEqual([forBuyer.own, forBuyer.canSetOff, forBuyer.standard.steps.map((step: any) => step.state)], [true, false, ["done", "current", "ahead", "ahead", "ahead"]], "the buyer follows the same steps");
    assert.equal((await post(`/direct-orders/${id}/carrier/own`, { step: "START" }, seller!)).status, 409, "once");
    assert.equal(((await get("/delivery-jobs", seller!)).data.jobs as any[]).length, 0, "not a driver's job: it stays in the order card");
    assert.equal((await post(`/direct-orders/${id}/carrier/own`, { step: "ON_THE_WAY" }, seller!)).data.carrier.current.status, "ON_THE_WAY");
    assert.equal((await post(`/orders/${id}/handover-code`, { code: await codeOf(id) }, seller!)).status, 200);
    const last = (await logOf(id)).at(-1)!;
    assert.deepEqual([last.status, last.source], ["DELIVERED", "BUYER_CODE"], "the order's own code ends the delivery");
    assert.deepEqual((await logOf(id)).map((event) => event.source), ["PARTY", "PARTY", "BUYER_CODE"]);
  } finally {
    process.env.DINAR_DELIVERY_OWN = "false";
  }
  const off = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${off}/carrier/own`, { step: "START" }, seller!)).status, 404, "off: no own delivery");
  assert.equal((await get(`/direct-orders/${off}`, seller!)).data.carrier.canDeliverOwn, undefined);
});

await test("DS-10 every delivery step by words, the same path as the card: each reviewed with its carrier and amount, then «نعم»", async () => {
  const { deliveryIntentOf } = await import("../src/ai/delivery-control-turn");
  const { normalizeControlText } = await import("../src/ai/product-control-turn");
  const intent = (words: string) => deliveryIntentOf(normalizeControlText(words), words);
  assert.deepEqual([intent("ابعتلي سائق")?.kind, intent("اقبل أجرة السائق")?.kind, intent("أجرتي 2.5")?.amount, intent("سلمت الطلب برمز 1234")?.code, intent("سأوصّله بنفسي")?.kind, intent("أنا في الطريق")?.kind, intent("اعتذر عن التوصيل")?.kind, intent("كم سعر الكرسي")],
    ["REQUEST", "FARE_YES", "2.5", "1234", "OWN_START", "WAY", "DRIVER_DECLINE", undefined]);
  const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
  async function say(who: { cookie: string }, conv: string, message: string) {
    const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
    return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[]; options?: { message: string }[] };
  }
  Object.assign(process.env, { DINAR_DELIVERY_CHAT: "true", DINAR_CHAT_FULL_CONTROL: "true", DINAR_DELIVERY_FARE: "true", DINAR_DELIVERY_OWN: "true" });
  try {
    const id = await live("DELIVERY");
    const ref = id.slice(0, 8);
    const sellerChat = await conversation(seller!);
    const asked = await say(seller!, sellerChat, `ابعتلي سائق #${ref}`);
    assert.match(String(asked.title), /طلب التوصيل/u, JSON.stringify(asked));
    assert.ok(asked.lines?.some((line) => /سأطلب التوصيل من /u.test(line)), "the review names the carrier before anything happens");
    assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id))).length, 0, "nothing before «نعم»");
    assert.match(String((await say(seller!, sellerChat, "نعم")).title), /^تم طلب التوصيل/u);
    const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
    const carrier = row!.driverId === driver!.id ? driver! : other!;
    const carrierChat = await conversation(carrier);
    const quoted = await say(carrier, carrierChat, `أجرتي 2.5 #${ref}`);
    assert.ok(quoted.lines?.some((line) => /2\.5/u.test(line)), JSON.stringify(quoted));
    await say(carrier, carrierChat, "نعم");
    assert.deepEqual([(await db.select().from(orderDeliveries).where(eq(orderDeliveries.id, row!.id)))[0]!.fareMinor], [2500]);
    const yes = await say(seller!, sellerChat, "اقبل أجرة السائق");
    assert.ok(yes.lines?.some((line) => /2\.500 JOD/u.test(line)), "the amount is read out before the yes");
    await say(seller!, sellerChat, "نعم");
    await say(carrier, carrierChat, `أنا في الطريق #${ref}`);
    await say(carrier, carrierChat, "نعم");
    assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.id, row!.id)))[0]!.status, "ON_THE_WAY");
    await say(carrier, carrierChat, `سلمت الطلب برمز ${await codeOf(id)} #${ref}`);
    assert.match(String((await say(carrier, carrierChat, "نعم")).title), /^تم تسجيل التسليم/u);
    assert.deepEqual((await logOf(id)).map((event) => [event.status, event.source]), [["REQUESTED", "REQUEST"], ["ACCEPTED", "PARTY"], ["IN_TRANSIT", "DRIVER"], ["DELIVERED", "BUYER_CODE"]]);
    const mine = await live("DELIVERY");
    await say(seller!, sellerChat, `سأوصله بنفسي #${mine.slice(0, 8)}`);
    await say(seller!, sellerChat, "نعم");
    await say(seller!, sellerChat, "خرجت للتوصيل");
    await say(seller!, sellerChat, "نعم");
    assert.deepEqual((await db.select({ kind: orderDeliveries.kind, status: orderDeliveries.status }).from(orderDeliveries).where(eq(orderDeliveries.orderId, mine))), [{ kind: "OWN", status: "ON_THE_WAY" }]);
    process.env.DINAR_DELIVERY_CHAT = "false";
    const off = await live("DELIVERY");
    const plain = await say(seller!, sellerChat, `ابعتلي سائق #${off.slice(0, 8)}`);
    assert.doesNotMatch(String(plain.title ?? ""), /طلب التوصيل/u, "off: the words are not a delivery step");
  } finally {
    Object.assign(process.env, { DINAR_DELIVERY_CHAT: "false", DINAR_CHAT_FULL_CONTROL: "false", DINAR_DELIVERY_FARE: "false", DINAR_DELIVERY_OWN: "false" });
  }
});

await test("DS-11 the driver at the door: both parties hear it at once, the seller decides, and the driver's day is told from agreed fares only", async () => {
  const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
  async function say(who: { cookie: string }, conv: string, message: string) {
    const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
    return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
  }
  Object.assign(process.env, { DINAR_DELIVERY_PROBLEMS: "true", DINAR_DELIVERY_CHAT: "true", DINAR_CHAT_FULL_CONTROL: "true" });
  try {
    const first = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${first}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const fresh = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.ok(fresh.carrying >= 1, "a new request says the driver still carries another");
    assert.equal((await post(`/delivery-jobs/${fresh.id}`, { action: "ACCEPT" }, other!)).status, 200);
    await orderAnnouncementsSettled();
    const logged = getRecentNotifyLogsForTests().length;
    assert.equal((await post(`/delivery-jobs/${fresh.id}`, { action: "PROBLEM", problem: "BUYER_UNAVAILABLE" }, other!)).status, 200);
    assert.deepEqual((await told(logged)).map(String).sort(), [["delivery.problem", buyer!.id], ["delivery.problem", seller!.id]].map(String).sort(), "both parties at once");
    const [forSeller, forBuyer] = [(await get(`/direct-orders/${first}`, seller!)).data.carrier.current, (await get(`/direct-orders/${first}`, buyer!)).data.carrier.current];
    assert.deepEqual([forSeller.problem.kind, forSeller.canAnswerProblem, forBuyer.canAnswerProblem], ["BUYER_UNAVAILABLE", true, false]);
    assert.equal((await post(`/direct-orders/${first}/carrier/problem`, { decision: "RETURN" }, buyer!)).status, 403, "the seller decides");
    assert.equal((await post(`/direct-orders/${first}/carrier/problem`, { decision: "RETRY" }, seller!)).data.carrier.current.problem, undefined, "try again: the driver keeps it");
    assert.equal((await post(`/delivery-jobs/${fresh.id}`, { action: "ON_THE_WAY" }, other!)).status, 200);
    assert.equal((await post(`/delivery-jobs/${fresh.id}`, { action: "DELIVERED", code: await codeOf(first) }, other!)).status, 200);
    const next = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${next}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const job = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, other!)).status, 200);
    const driverChat = await conversation(other!);
    const reported = await say(other!, driverChat, `المشتري مش موجود #${next.slice(0, 8)}`);
    assert.match(String(reported.title), /إبلاغ الطرفين/u, JSON.stringify(reported));
    await say(other!, driverChat, "نعم");
    const sellerChat = await conversation(seller!);
    assert.match(String((await say(seller!, sellerChat, "رجعه لي")).title), /إرجاع الطلب/u);
    await say(seller!, sellerChat, "نعم");
    assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, next)))[0]!.status, "CANCELLED");
    const last = (await logOf(next)).at(-1)!;
    assert.deepEqual([last.status, last.source, last.reason], ["FAILED", "PARTY", "BUYER_UNAVAILABLE"]);
    const day = await say(other!, driverChat, "دخلي اليوم");
    assert.match(String(day.title), /توصيلاتك في آخر 24 ساعة/u);
    assert.ok(day.lines?.some((line) => /سلّمت \d+/u.test(line)), JSON.stringify(day));
  } finally {
    Object.assign(process.env, { DINAR_DELIVERY_PROBLEMS: "false", DINAR_DELIVERY_CHAT: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
  const off = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${off}/carrier/problem`, { decision: "RETRY" }, seller!)).status, 404, "off: no problem step");
});

await test("DS-12 the driver's finer steps: a refusal with its reason, arrived to collect, a photo when collecting, arrived at the buyer", async () => {
  const { photoRequired } = await import("../src/lib/order-delivery");
  const { deliveryIntentOf } = await import("../src/ai/delivery-control-turn");
  const { normalizeControlText } = await import("../src/ai/product-control-turn");
  assert.deepEqual([photoRequired({ data: { listingTitle: "هاتف مستعمل نظيف" } }), photoRequired({ data: { listingTitle: "كرتونة تفاح" } })], [true, false]);
  assert.deepEqual([deliveryIntentOf(normalizeControlText("اعتذر عن التوصيل المكان بعيد"))?.reason, deliveryIntentOf(normalizeControlText("وصلت للاستلام"))?.kind, deliveryIntentOf(normalizeControlText("أنا عند الباب"))?.kind], ["FAR", "AT_PICKUP", "AT_DROPOFF"]);
  process.env.DINAR_DRIVER_STEPS = "true";
  try {
    const id = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const refused = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal((await post(`/delivery-jobs/${refused.id}`, { action: "DECLINE", reason: "FAR" }, other!)).status, 200);
    assert.equal((await get(`/direct-orders/${id}`, seller!)).data.carrier.missed.reason, "المكان بعيد عنه", "the reason reaches whoever asked");
    assert.equal((await carriers(id, seller!)).some((row) => row.id === `d:${second}`), false, "the same driver is not asked again for this order");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
    const job = (await get("/delivery-jobs", driver!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, driver!)).status, 200);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "AT_DROPOFF" }, driver!)).status, 409, "not at the buyer before setting off");
    await orderAnnouncementsSettled();
    const logged = getRecentNotifyLogsForTests().length;
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "AT_PICKUP" }, driver!)).status, 200);
    assert.deepEqual(await told(logged), [["delivery.at_pickup", seller!.id]], "the seller hears the driver is there");
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ON_THE_WAY", photo: UPLOADED_PHOTO }, driver!)).status, 200);
    const after = (await get("/delivery-jobs", driver!)).data.jobs.find((row: any) => row.id === job.id);
    assert.deepEqual([Boolean(after.steps.atPickup), after.steps.photo], [true, true]);
    const logged2 = getRecentNotifyLogsForTests().length;
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "AT_DROPOFF" }, driver!)).status, 200);
    assert.deepEqual((await told(logged2)).filter(([event]) => event === "delivery.arriving"), [["delivery.arriving", buyer!.id]]);
    const forBuyer = (await get(`/direct-orders/${id}`, buyer!)).data.carrier.current;
    assert.deepEqual([Boolean(forBuyer.steps.atPickup), Boolean(forBuyer.steps.atDropoff), forBuyer.steps.photo], [true, true, true], "both parties see the same marks");
  } finally {
    process.env.DINAR_DRIVER_STEPS = "false";
  }
  const off = await live("DELIVERY");
  assert.equal((await post(`/direct-orders/${off}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
  const plain = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
  assert.equal((await post(`/delivery-jobs/${plain.id}`, { action: "AT_PICKUP" }, other!)).status, 404, "off: no arrival steps");
  assert.equal("steps" in plain, false);
});

await test("DS-13 how a driver works, in their own words: areas and only them, hours, goods, heading back, the licence statement before review", async () => {
  const { driverWorkIntentOf } = await import("../src/ai/delivery-control-turn");
  const { missingDriverFields } = await import("../src/lib/driver");
  assert.deepEqual([driverWorkIntentOf("مناطق عملي: خلدا، وادي السير")?.kind, driverWorkIntentOf("أوقات عملي: من 4 إلى 10 مساءً")?.kind, driverWorkIntentOf("أنواع الشحنات: طعام، طرود")?.kind, driverWorkIntentOf("أشتغل فقط في مناطقي")?.kind, driverWorkIntentOf("راجع إلى الزرقاء")?.text, driverWorkIntentOf("أملك الرخصة والتأمين")?.kind, driverWorkIntentOf("كم سعر الكرسي")],
    ["AREAS", "HOURS", "TYPES", "ZONE_ON", "الزرقاء", "DOCUMENTS", undefined]);
  const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
  async function say(who: { cookie: string }, conv: string, message: string) {
    const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
    return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
  }
  process.env.DINAR_DRIVER_WORK = "true";
  try {
    assert.deepEqual(missingDriverFields({ vehicleType: "CAR", serviceCity: "عمان", companyName: null, documentsDeclaredAt: null }, { id: "JO" }), ["documentsDeclaredAt"], "an individual states the licence and insurance before review");
    assert.deepEqual(missingDriverFields({ vehicleType: null, serviceCity: "عمان", companyName: "شركة", documentsDeclaredAt: null }, { id: "JO" }), [], "a company gave its licence number");
    const chat = await conversation(other!);
    const saved = await say(other!, chat, "مناطق عملي: الجبيهة، صويلح");
    assert.match(String(saved.title), /ملف عملك/u, JSON.stringify(saved));
    await say(other!, chat, "أشتغل فقط في مناطقي");
    await say(other!, chat, "أوقات عملي: من 4 إلى 10 مساءً");
    const [row] = await db.select().from(driverProfiles).where(eq(driverProfiles.id, second));
    assert.deepEqual([row!.serviceAreas, row!.zoneOnly, row!.workingHoursNote], [["الجبيهة", "صويلح"], true, "من 4 إلى 10 مساء"]);
    const id = await live("DELIVERY");
    assert.equal((await carriers(id, seller!)).some((option) => option.id === `d:${second}`), false, "zone only: the pickup in خلدا is not one of the driver's areas");
    await say(other!, chat, "أقبل من كل المدينة");
    assert.equal((await carriers(id, seller!)).some((option) => option.id === `d:${second}`), true, "the whole city again");
    await db.update(driverProfiles).set({ serviceCity: "إربد", serviceAreas: [] }).where(eq(driverProfiles.id, second));
    assert.equal((await carriers(id, seller!)).some((option) => option.id === `d:${second}`), false, "another city: not offered");
    const heading = await say(other!, chat, "راجع إلى الجبيهة");
    assert.ok(heading.lines?.some((line) => /طريق عودتك إلى الجبيهة/u.test(line)), JSON.stringify(heading));
    const back = (await carriers(id, seller!)).find((option) => option.id === `d:${second}`);
    assert.ok(back, "heading back to the buyer's area: offered from outside the city");
    assert.match(String((back as any).note ?? ""), /في طريق عودته إلى الجبيهة/u);
    await say(other!, chat, "الغ طريق العودة");
    assert.equal((await carriers(id, seller!)).some((option) => option.id === `d:${second}`), false);
  } finally {
    process.env.DINAR_DRIVER_WORK = "false";
    await db.update(driverProfiles).set({ serviceCity: "عمان", serviceAreas: [], zoneOnly: false, workingHoursNote: null, headingArea: null, headingUntil: null }).where(eq(driverProfiles.id, second));
  }
});

await test("DS-14 the merchant's deliveries at once: grouped by the buyer's area, one carrier proposed per group, sent after «نعم», and the day told by its own times", async () => {
  const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
  async function say(who: { cookie: string }, conv: string, message: string) {
    const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
    return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
  }
  const fresh = [await live("DELIVERY"), await live("DELIVERY"), await live("DELIVERY")];
  const chat = await conversation(seller!);
  process.env.DINAR_MERCHANT_DISPATCH = "false";
  assert.doesNotMatch(String((await say(seller!, chat, "وزع طلباتي")).title ?? ""), /^توزيع/u, "off: not a dispatch");
  process.env.DINAR_MERCHANT_DISPATCH = "true";
  try {
    const review = await say(seller!, chat, "وزع طلباتي");
    assert.match(String(review.title), /^توزيع \d+ طلبات على/u, JSON.stringify(review));
    assert.ok(review.lines?.some((line) => /الجبيهة: \d+ طلبات ← /u.test(line)), "one carrier proposed for the area's orders");
    for (const id of fresh) assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id))).length, 0, "nothing before «نعم»");
    const done = await say(seller!, chat, "نعم");
    assert.match(String(done.title), /^أُرسل \d+/u, JSON.stringify(done));
    for (const id of fresh) assert.equal((await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id)))[0]?.status, "REQUESTED", "each order is a request the carrier answers");
    await db.update(orderDeliveries).set({ updatedAt: new Date(Date.now() - 25 * 60_000) }).where(eq(orderDeliveries.orderId, fresh[0]!));
    const day = await say(seller!, chat, "ملخص التوصيل اليوم");
    assert.match(String(day.title), /توصيل طلباتك اليوم/u);
    assert.ok(day.lines?.some((line) => /بانتظار رد الموصّل: \d+/u.test(line)));
    assert.ok(day.lines?.some((line) => /بلا رد منذ 2\d دقيقة/u.test(line)), "late by Jassim's own clock: " + JSON.stringify(day.lines));
  } finally {
    process.env.DINAR_MERCHANT_DISPATCH = "false";
  }
});

await test("DS-15 another driver after a breakdown with the goods' custody on record, and a pickup order waits for the seller's «جاهز»", async () => {
  Object.assign(process.env, { DINAR_DELIVERY_PROBLEMS: "true", DINAR_MERCHANT_HANDOFF: "true" });
  try {
    const id = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const job = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal(job.canBreakdown, true);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ACCEPT" }, other!)).status, 200);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "ON_THE_WAY" }, other!)).status, 200);
    assert.equal((await post(`/delivery-jobs/${job.id}`, { action: "PROBLEM", problem: "VEHICLE_BREAKDOWN" }, other!)).status, 200);
    assert.equal((await get(`/direct-orders/${id}`, seller!)).data.carrier.current.problem.kind, "VEHICLE_BREAKDOWN");
    const freed = await post(`/direct-orders/${id}/carrier/problem`, { decision: "REASSIGN" }, seller!);
    assert.deepEqual([freed.status, freed.data.carrier.current, freed.data.carrier.canRequest], [200, null, true], freed.raw);
    assert.deepEqual([(await logOf(id)).at(-1)!.status, (await logOf(id)).at(-1)!.reason], ["FAILED", "CARRIER_UNABLE"]);
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${first}` }, seller!)).status, 201);
    const next = (await get("/delivery-jobs", driver!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal(next.pickup.details, null, "where to collect shows only after accepting");
    assert.equal((await post(`/delivery-jobs/${next.id}`, { action: "ACCEPT" }, driver!)).status, 200);
    const taken = (await get("/delivery-jobs", driver!)).data.jobs.find((row: any) => row.id === next.id);
    assert.match(String(taken.pickup.details), /استلمه من .*تعطلت مركبته/u, "collect from the first driver, not the seller");
    assert.match(String((await get(`/direct-orders/${id}`, buyer!)).data.carrier.current.custody), /^يستلم /u);
    assert.equal((await post(`/delivery-jobs/${next.id}`, { action: "ON_THE_WAY" }, driver!)).status, 200);
    assert.match(String((await get(`/direct-orders/${id}`, seller!)).data.carrier.current.custody), /^استلم /u);
    const rows = await db.select().from(orderDeliveries).where(eq(orderDeliveries.orderId, id));
    assert.match(String(rows.find((row) => row.id === job.id)!.receipt.jassimCustody), /^HANDED\|/u, "the first driver's row records the hand-over");
    Object.assign(process.env, { DINAR_DELIVERY_CHAT: "true", DINAR_CHAT_FULL_CONTROL: "true" });
    const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
    const say = async (who: { cookie: string }, conv: string, message: string) => {
      const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
      const raw = await response.text();
      const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
      assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
      return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
    };
    const spoken = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${spoken}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const ride = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    assert.equal((await post(`/delivery-jobs/${ride.id}`, { action: "ACCEPT" }, other!)).status, 200);
    const driverChat = await conversation(other!);
    const card = await say(other!, driverChat, `تعطلت سيارتي #${spoken.slice(0, 8)}`);
    assert.match(JSON.stringify(card), /تعطلت مركبتك/u, JSON.stringify(card));
    await say(other!, driverChat, "نعم");
    assert.equal((await get(`/direct-orders/${spoken}`, seller!)).data.carrier.current.problem.kind, "VEHICLE_BREAKDOWN");
    const sellerChat = await conversation(seller!);
    const ask = await say(seller!, sellerChat, `ابعتلي سائق بديل #${spoken.slice(0, 8)}`);
    assert.match(JSON.stringify(ask), /سائق بديل|موصّلًا بديلًا/u, JSON.stringify(ask));
    await say(seller!, sellerChat, "نعم");
    assert.deepEqual([(await get(`/direct-orders/${spoken}`, seller!)).data.carrier.current, (await logOf(spoken)).at(-1)!.reason], [null, "CARRIER_UNABLE"], "said by typing or voice, same as the card");
    const pickup = await live("PICKUP");
    const waiting = (await get(`/direct-orders/${pickup}`, buyer!)).data.carrier;
    assert.deepEqual([waiting.canRequest, typeof waiting.waitingReady], [false, "string"], "asked only once the seller said it is ready");
    await orderAnnouncementsSettled();
    const before = getRecentNotifyLogsForTests().length;
    assert.equal((await post(`/direct-orders/${pickup}/steps`, { step: "READY" }, seller!)).status, 200);
    assert.deepEqual((await told(before)).filter(([event]) => event === "delivery.ready"), [["delivery.ready", buyer!.id]], "the buyer hears it is ready");
    assert.equal((await get(`/direct-orders/${pickup}`, buyer!)).data.carrier.canRequest, true);
  } finally {
    Object.assign(process.env, { DINAR_DELIVERY_PROBLEMS: "false", DINAR_MERCHANT_HANDOFF: "false", DINAR_DELIVERY_CHAT: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
});

await test("DS-16 a store's fixed driver for set hours, by typing or voice: suggested first in those hours only", async () => {
  const { fixedHoursOf } = await import("../src/ai/delivery-control-turn");
  assert.deepEqual(fixedHoursOf("سائقي الثابت سامر من 4 إلى 10 مساءً"), { name: "سامر", from: 16 * 60, to: 22 * 60 });
  assert.deepEqual(fixedHoursOf("سائقي الثابت أبو علي من 9 صباحاً إلى 5 مساءً"), { name: "ابو علي", from: 9 * 60, to: 17 * 60 });
  assert.deepEqual(fixedHoursOf("سائقي الثابت سامر من 8 مساء الى 2 بالليل"), { name: "سامر", from: 20 * 60, to: 2 * 60 }, "past midnight");
  assert.equal(fixedHoursOf("سائقي الثابت سامر"), null);
  Object.assign(process.env, { DINAR_FIXED_DRIVER: "true", DINAR_CHAT_FULL_CONTROL: "true" });
  try {
    const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
    const say = async (who: { cookie: string }, conv: string, message: string) => {
      const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
      const raw = await response.text();
      const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
      assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
      return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
    };
    const [{ name }] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, other!.id));
    const chat = await conversation(seller!);
    const unknown = await say(seller!, chat, "سائقي الثابت شخص غريب من 0 إلى 23:59");
    assert.match(String(unknown.title), /لم أحفظ/u, "only a driver who delivered for the seller");
    const saved = await say(seller!, chat, `سائقي الثابت ${name} من 0 إلى 23:59`);
    assert.match(String(saved.title), /سائقك الثابت/u, JSON.stringify(saved));
    const id = await live("DELIVERY");
    const inHours = (await get(`/direct-orders/${id}/carriers`, seller!)).data;
    assert.deepEqual([inHours.suggested?.id, inHours.options[0].id], [`d:${second}`, `d:${second}`], "in the hours the fixed driver goes first");
    assert.match(String(inHours.suggested.reason), /سائقك الثابت/u);
    const shown = await say(seller!, chat, "مين سائقي الثابت؟");
    assert.match(String(shown.title), new RegExp(name!), JSON.stringify(shown));
    await say(seller!, chat, "ألغِ السائق الثابت");
    assert.notEqual(String((await get(`/direct-orders/${id}/carriers`, seller!)).data.suggested?.reason ?? ""), String(inHours.suggested.reason), "cancelled: back to the best for the order");
  } finally {
    Object.assign(process.env, { DINAR_FIXED_DRIVER: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
});

await test("DS-17 bulk price comparison across suppliers: tier price at the quantity, totals, stock and minimum, by typing or voice", async () => {
  const { quoteAt, rankQuotes } = await import("../src/lib/bulk-compare");
  const { bulkIntentOf } = await import("../src/ai/bulk-compare-turn");
  assert.deepEqual([bulkIntentOf("قارن أسعار الجملة لـ 50 كرسي"), bulkIntentOf("أرخص مورد لـ ١٠٠ كوب"), bulkIntentOf("كم سعر 30 طاولة جملة؟"), bulkIntentOf("كم سعر الكرسي")],
    [{ quantity: 50, query: "كرسي" }, { quantity: 100, query: "كوب" }, { quantity: 30, query: "طاوله" }, null]);
  const row = { title: "كرسي", area: "خلدا", city: "عمان", currency: "JOD", inventoryMode: "UNLIMITED" as const, availableQuantity: null, reservedQuantity: 0, fulfilmentType: "DELIVERY" as const };
  const tiered = quoteAt({ ...row, id: "a", sellerName: "متجر أ", unitPrice: "25.000", offerSummary: { wholesaleTiers: [{ minQuantity: 10, unitPrice: "22.000", unitPriceMinor: 22000 }, { minQuantity: 50, unitPrice: "20.000", unitPriceMinor: 20000 }], minOrderQuantity: 5, temporaryOffer: null, expired: false } as any }, 50)!;
  assert.deepEqual([tiered.unit, tiered.total, tiered.tier, tiered.minimum], ["20.000", "1000.000", true, 5], "the seller's own tier for 50");
  const few = quoteAt({ ...row, id: "b", sellerName: "متجر ب", unitPrice: "18.000", inventoryMode: "LIMITED", availableQuantity: 20, reservedQuantity: 2, offerSummary: undefined }, 50)!;
  assert.equal(few.short, 18, "stock does not cover 50");
  const plain = quoteAt({ ...row, id: "c", sellerName: "متجر ج", unitPrice: "21.000", offerSummary: undefined }, 50)!;
  const ranked = rankQuotes([few, plain, tiered], new Map([["a", "s1"], ["b", "s2"], ["c", "s3"]]), 50);
  assert.deepEqual(ranked.map((quote) => quote.listingId), ["a", "c", "b"], "who can supply it first, then the cheapest total");
  process.env.DINAR_BULK_COMPARE = "true";
  try {
    const made = (await request("/ai/conversations", "POST", {}, buyer!.cookie)).data;
    const response = await fetch(`${base}/ai/conversations/${made.id ?? made.conversation?.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: buyer!.cookie }, body: JSON.stringify({ message: "قارن أسعار الجملة لـ 20 طرد", clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    const control = (done?.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean);
    assert.match(String(control?.title), /طرد/u, raw.slice(0, 400));
    assert.match(String(control?.lines?.[0]), /للكل/u, JSON.stringify(control));
  } finally {
    process.env.DINAR_BULK_COMPARE = "false";
  }
});

await test("DS-18 compound tasks: several pickup orders in one trip or each on its own, and a trip between two towns reaches only drivers who go there", async () => {
  const { saveOrderDetails } = await import("../src/lib/order-preferences");
  Object.assign(process.env, { DINAR_COMPOUND_TASKS: "true", DINAR_CHAT_FULL_CONTROL: "true" });
  try {
    const one = await live("PICKUP");
    const two = await live("PICKUP");
    const irbid = (await get(`/direct-orders/${one}/carriers?city=${encodeURIComponent("إربد")}&area=${encodeURIComponent("الحصن")}`, buyer!)).data;
    assert.equal(irbid.route, "عمان ← إربد");
    assert.equal(irbid.options.some((option: any) => option.kind === "DRIVER"), false, "nobody in Amman said they go to Irbid");
    await db.update(driverProfiles).set({ serviceAreas: ["خلدا", "إربد"] }).where(eq(driverProfiles.id, first));
    const reaches = (await get(`/direct-orders/${one}/carriers?city=${encodeURIComponent("إربد")}&area=${encodeURIComponent("الحصن")}`, buyer!)).data;
    assert.deepEqual(reaches.options.filter((option: any) => option.kind === "DRIVER").map((option: any) => option.id), [`d:${first}`], "the driver who named Irbid");
    await db.update(driverProfiles).set({ serviceAreas: ["خلدا"] }).where(eq(driverProfiles.id, first));
    await saveOrderDetails(buyer!.id, { phone: "+962790000555", method: "CASH_IN_PERSON", ...ADDRESS });
    const made = (await request("/ai/conversations", "POST", {}, buyer!.cookie)).data;
    const say = async (message: string) => {
      const response = await fetch(`${base}/ai/conversations/${made.id ?? made.conversation?.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: buyer!.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
      const raw = await response.text();
      const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
      assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
      return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
    };
    const plan = await say("اجمع طلباتي في مشوار واحد");
    assert.match(String(plan.title), /مشوار واحد/u, JSON.stringify(plan));
    assert.match(JSON.stringify(plan.lines), /عنوانك المحفوظ/u, "the saved address is shown before anything is sent");
    const apart = await say("كل طلب وحده");
    assert.match(String(apart.title), /كل طلب مع موصّله/u, JSON.stringify(apart));
    await say("اجمع طلباتي في مشوار واحد");
    await say("نعم");
    const asked = await db.select().from(orderDeliveries).where(inArray(orderDeliveries.orderId, [one, two]));
    assert.deepEqual(asked.map((row) => [row.status, row.driverId]).sort(), [["REQUESTED", asked[0]!.driverId], ["REQUESTED", asked[0]!.driverId]], "both orders asked of the same driver, each its own request");
  } finally {
    Object.assign(process.env, { DINAR_COMPOUND_TASKS: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
});

await test("DS-19 Jassim Ride inside Connect: a trip asked of a verified passenger driver, fare accepted before it starts, every step by typing or voice", async () => {
  const { rideIntentOf } = await import("../src/ai/ride-turn");
  assert.deepEqual(rideIntentOf("وصلني من خلدا إلى الجبيهة"), { from: "خلدا", to: "الجبيهه", seats: 1, driver: null, errand: null });
  assert.deepEqual(rideIntentOf("بدي مشوار من الصويفية لعبدون 3 ركاب"), { from: "الصويفيه", to: "عبدون", seats: 3, driver: null, errand: null });
  Object.assign(process.env, { DINAR_JASSIM_RIDE: "true", DINAR_PARTNER_REGISTRY: "true", DINAR_CHAT_FULL_CONTROL: "true" });
  try {
    const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
    const say = async (who: { cookie: string }, conv: string, message: string) => {
      const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
      const raw = await response.text();
      const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
      assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
      return ((done.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean) ?? {}) as { title?: string; lines?: string[] };
    };
    const rider = await conversation(buyer!);
    const none = await say(buyer!, rider, "وصلني من خلدا إلى الجبيهة");
    assert.match(String(none.title), /لا سائق نقل ركاب/u, "nobody is verified for passengers yet");
    await db.update(partnerRegistryEntries).set({ rideStatus: "VERIFIED", rideLicenceRef: "TEST-LIC", rideInsuranceRef: "TEST-INS", rideReviewedBy: seller!.id, rideReviewedAt: new Date() }).where(eq(partnerRegistryEntries.driverProfileId, second));
    const card = await say(buyer!, rider, "وصلني من خلدا إلى الجبيهة");
    assert.match(String(card.title), /سائق معتمد/u, JSON.stringify(card));
    await say(buyer!, rider, "نعم");
    const [ride] = await db.select().from(rideRequests).where(eq(rideRequests.passengerId, buyer!.id));
    assert.deepEqual([ride!.status, ride!.driverProfileId, ride!.pickup.area, ride!.dropoff.area], ["REQUESTED", second, "خلدا", "الجبيهة"], "asked of the verified driver only");
    const driverChat = await conversation(other!);
    await say(other!, driverChat, "أقبل المشوار"); await say(other!, driverChat, "نعم");
    assert.equal((await post(`/ride-jobs/${ride!.id}`, { action: "START" }, other!)).status, 409, "no start before the passenger accepts a fare");
    await say(other!, driverChat, "أجرتي للمشوار 3"); await say(other!, driverChat, "نعم");
    const shown = (await get("/rides/mine", buyer!)).data.ride;
    assert.deepEqual([shown.status, shown.fare.amount, shown.fare.state, typeof shown.driver.name], ["ACCEPTED", "3.000 JOD", "PROPOSED", "string"]);
    await say(buyer!, rider, "أقبل الأجرة"); await say(buyer!, rider, "نعم");
    for (const words of ["وصلت للراكب", "بدأ المشوار", "انتهى المشوار"]) { await say(other!, driverChat, words); await say(other!, driverChat, "نعم"); }
    const [done] = await db.select().from(rideRequests).where(eq(rideRequests.id, ride!.id));
    assert.deepEqual([done!.status, done!.fareState, Object.keys(done!.marks).sort()], ["COMPLETED", "ACCEPTED", ["ACCEPTED", "ARRIVED", "COMPLETED", "STARTED"]]);
    assert.equal((await get("/rides/mine", buyer!)).data.ride, null, "a finished trip is no longer open");
  } finally {
    Object.assign(process.env, { DINAR_JASSIM_RIDE: "false", DINAR_PARTNER_REGISTRY: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
});

await test("DS-20 review fixes: words read right, a late decline refused, an own handover logged once", async () => {
  const { deliveryIntentOf, fixedHoursOf, splitAreas } = await import("../src/ai/delivery-control-turn");
  assert.equal(deliveryIntentOf("المشتري مش بالبيت")?.problem, "BUYER_UNAVAILABLE", "not at home is the buyer, not the address");
  assert.equal(deliveryIntentOf("العنوان غلط")?.problem, "ADDRESS_UNREACHABLE");
  assert.equal(deliveryIntentOf("حوله لسائق ثاني #abcdef12")?.ref, "abcdef12", "the reference of the second wording is kept");
  assert.deepEqual(fixedHoursOf("سائقي الثابت سامر من 8 مساء الى 12 بالليل"), { name: "سامر", from: 20 * 60, to: 0 }, "12 at night is midnight");
  assert.equal(fixedHoursOf("سائقي الثابت سامر من 1:99 الى 5 مساء"), null, "no minute above 59");
  assert.deepEqual(splitAreas("خلدا وصويلح، وادي السير", "JO"), ["خلدا", "صويلح", "وادي السير"], "«و» joins two areas, a name that starts with it stays whole");
  assert.deepEqual(splitAreas("خلدا ووادي السير", "JO"), ["خلدا", "وادي السير"]);
  Object.assign(process.env, { DINAR_DRIVER_STEPS: "true" });
  try {
    const id = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${id}/carrier`, { option: `d:${second}` }, seller!)).status, 201);
    const job = (await get("/delivery-jobs", other!)).data.jobs.filter((row: any) => row.status === "REQUESTED").at(-1);
    await db.update(orderDeliveries).set({ createdAt: new Date(Date.now() - 31 * 60_000) }).where(eq(orderDeliveries.id, job.id));
    const late = await post(`/delivery-jobs/${job.id}`, { action: "DECLINE", reason: "BUSY" }, other!);
    assert.equal(late.status, 409, "a request past its time cannot be declined either");
    const [row] = await db.select().from(orderDeliveries).where(eq(orderDeliveries.id, job.id));
    assert.equal(row!.receipt.jassimDeclineReason, undefined, "nothing is kept from a refused step");
  } finally {
    process.env.DINAR_DRIVER_STEPS = "false";
  }
  Object.assign(process.env, { DINAR_DELIVERY_OWN: "true" });
  try {
    const { ownDeliveryHandedOver } = await import("../src/lib/order-delivery");
    const id = await live("DELIVERY");
    assert.equal((await post(`/direct-orders/${id}/carrier/own`, { step: "START" }, seller!)).status, 200);
    await ownDeliveryHandedOver(id);
    await ownDeliveryHandedOver(id);
    assert.equal((await logOf(id)).filter((step) => step.status === "DELIVERED").length, 1, "logged once however often the code arrives");
  } finally {
    process.env.DINAR_DELIVERY_OWN = "false";
  }
});

await test("DS-21 a trip with an errand is two tasks: the trip reviewed, the errand its own search", async () => {
  const { rideIntentOf } = await import("../src/ai/ride-turn");
  assert.deepEqual(rideIntentOf("وصلني من خلدا إلى الجبيهة وجيب لي أكل من المطعم"), { from: "خلدا", to: "الجبيهه", seats: 1, driver: null, errand: "اكل من المطعم" });
  Object.assign(process.env, { DINAR_JASSIM_RIDE: "true", DINAR_PARTNER_REGISTRY: "true", DINAR_CHAT_FULL_CONTROL: "true" });
  try {
    const made = (await request("/ai/conversations", "POST", {}, buyer!.cookie)).data;
    const response = await fetch(`${base}/ai/conversations/${made.id ?? made.conversation?.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: buyer!.cookie }, body: JSON.stringify({ message: "وصلني من خلدا إلى الجبيهة وجيب لي أكل من المطعم", clientMessageId: randomUUID() }) });
    const raw = await response.text();
    const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
    const control = (done?.assistantMessage?.blocks ?? []).map((block: any) => block.payload?.control).find(Boolean);
    assert.match(JSON.stringify(control?.lines), /مهمتك الثانية/u, raw.slice(0, 400));
    assert.ok(control.options.some((option: any) => /^ابحث عن /u.test(option.message)), "the errand is offered as its own search");
    assert.equal((await db.select().from(rideRequests).where(and(eq(rideRequests.passengerId, buyer!.id), eq(rideRequests.status, "REQUESTED")))).length, 0, "nothing sent before «نعم»");
  } finally {
    Object.assign(process.env, { DINAR_JASSIM_RIDE: "false", DINAR_PARTNER_REGISTRY: "false", DINAR_CHAT_FULL_CONTROL: "false" });
  }
});

setOrderDeliveryNetworkForTests(undefined);
server.close();
await pool.end();
