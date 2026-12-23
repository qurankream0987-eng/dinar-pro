/**
 * Connect G3b: delivery requests the general router does not read. Disposable local PostgreSQL only;
 * no model, no live provider, no network.
 *
 *  G3b-01 pure: from, to, what and when are read by fixed code; questions and arrivals are not requests;
 *          the rewritten sentence is read by the general router with every slot.
 *  G3b-02 a business with its own system is offered before one on the manual link; the offered request
 *          runs the G3 path to a confirmation, a manual request after it, and the tracking card.
 *  G3b-03 what is missing is asked with an example; no courier is said plainly; a request the general
 *          router reads is left to it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectManualRequests, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { connectTracking } from "../src/connect/request-flow";
import { canonicalDelivery, deliveryRequestOf } from "../src/connect/delivery-fallback";
import { connectIntentOf } from "../src/connect/intent-router";
import { confirmToolCall } from "../src/connect/api-connector";
import { setConnectKindHint } from "../src/connect/capability-profile";
import { ConnectNetwork } from "../src/connect/network";
import { resolveMarket } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
// A throwaway key for this disposable run only: the stub business holds no sealed credential.
process.env.DINAR_CONNECT_VAULT_KEY = randomBytes(32).toString("base64");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", origin: new URL(base).origin, "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 55_760_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G3b ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}
async function turn(actor: Actor, message: string) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  const response = await fetch(`${base}/ai/conversations/${created.data.id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  return response.text();
}

/** A connected business, written directly (the Connect review flow itself is covered by connect-partners). */
async function business(owner: Actor, name: string, categoryKey: string) {
  const businessId = randomUUID();
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: owner.id, marketId: "JO", displayName: name, normalizedName: `${name}-${businessId}`, categoryKey, idempotencyKey: `g1-${businessId}` } as any);
  const partnerId = randomUUID();
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status: "APPROVED" } as any);
  const siteId = randomUUID();
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `g1-${partnerId.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  return { businessId, partnerId, siteId };
}
async function binding(b: { partnerId: string; siteId: string }, granted: string[], opts: { lifecycle?: string; kind?: string } = {}) {
  const id = randomUUID();
  await db.insert(connectIntegrations).values({
    id, partnerId: b.partnerId, siteId: b.siteId, name: `g1-${id.slice(0, 6)}`, kind: opts.kind ?? "API", mode: "LIVE", status: "APPROVED", lifecycle: opts.lifecycle ?? "VERIFIED",
    endpointUrl: `https://g3b-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
  } as any);
  return id;
}
async function tool(integrationId: string, name: string, capability: string, properties: string[], required: string[], open = true, protocol = "MANUAL") {
  const status = "AUTHORIZED";
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name, capability, access: ["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? "READ" : "WRITE", status, inputSchemaSha256: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), authorizedBy: owner.id, authorizedAt: new Date(), ...(open ? (["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? { publicRead: true } : { customerWrite: true }) : {}),
    operation: { protocol, ...(protocol === "OPENAPI" ? { method: "GET", path: "/quote", pathParams: [], queryParams: properties, body: false } : {}), inputSchema: { type: "object", properties: Object.fromEntries(properties.map((key) => [key, { type: "string" }])), required } },
  } as any);
}

app.locals.connectDns = { async lookup() { return [{ address: "1.1.1.1", family: 4 }]; }, async resolveTxt() { return []; } };
const sent: string[] = [];
const network = new ConnectNetwork({ dns: app.locals.connectDns, transport: async (request) => { sent.push(`${request.method} ${new URL(request.url).pathname}`); return Response.json({ price: "2.750", currency: "JOD", eta: "12 دقيقة" }); } });
const [jo] = await db.select().from(markets).where(eq(markets.id, "JO"));
const joMarket = (await resolveMarket(jo!)) as any;

const owner = await account("owner");
const rider = await account("rider");
const cook = await account("cook");
const customer = await account("customer");
const stranger = await account("stranger");
const reply = (raw: string) => {
  const line = raw.split(/\r?\n/).find((item) => item.includes('"type":"complete"'));
  return line ? String(JSON.parse(line.slice(5)).assistantMessage?.body ?? "") : raw;
};

const toolCourier = await business(rider, "مندوب السرعة", "DELIVERY");
const toolBinding = await binding(toolCourier, ["CREATE"], { kind: "WEBSITE" });
await tool(toolBinding, "createDelivery", "CREATE", ["pickup", "dropoff", "item"], ["pickup", "dropoff"], true, "OPENAPI");
await setConnectKindHint(rider.id, toolCourier.partnerId, "DELIVERY");
const manualCourier = await business(cook, "أبو سالم للتوصيل", "DELIVERY");
const manualBinding = await binding(manualCourier, ["CREATE"], { kind: "WEBSITE" });
await tool(manualBinding, "requestDelivery", "CREATE", ["details", "pickup", "dropoff"], ["details", "pickup", "dropoff"]);
await setConnectKindHint(cook.id, manualCourier.partnerId, "DELIVERY");

await test("G3b-01 pure: from, to, what and when by fixed code; questions are not requests", () => {
  assert.deepEqual(deliveryRequestOf("ابي احد يجيب لي غرض من البقالة للبيت"), { slots: { ORIGIN: "البقاله", DESTINATION: "البيت", ITEM: "غرض" }, missing: [] });
  assert.deepEqual(deliveryRequestOf("ودّي هالكيس لأمي في الزرقاء"), { slots: { DESTINATION: "امي في الزرقاء", ITEM: "الكيس" }, missing: ["ORIGIN"] });
  assert.deepEqual(deliveryRequestOf("جيب لي قهوة من ستاربكس للمكتب الساعة 5")?.slots, { ORIGIN: "ستاربكس", DESTINATION: "المكتب", TIME: "الساعه 5", ITEM: "قهوه" });
  assert.deepEqual(deliveryRequestOf("دليفري من الصيدلية للبيت")?.missing, ["ITEM"]);
  // «أريد أحد …» alone names no courier: what they do decides.
  for (const service of ["أريد أحد ينظف بيتي الخميس", "ابي شخص يصلح المكيف اليوم", "بدي حدا يدرس ابني"]) assert.equal(deliveryRequestOf(service), undefined, service);
  assert.deepEqual(deliveryRequestOf("أريد مندوب")?.missing, ["ORIGIN", "DESTINATION", "ITEM"]);
  assert.ok(deliveryRequestOf("أريد أحد يوصل"), "a delivery verb keeps it a delivery request");
  for (const other of ["هل فيه توصيل؟", "وصلني الطلب", "خلص وصلني الغرض؟", "وصل لي الطلب من المتجر؟", "ابي ايفون 15", "ارسل لي الصور", "متى توصلون للزرقاء؟", "دينار أبي مندوب يوصل طلبي", "أبي مندوب غيره"])
    assert.equal(deliveryRequestOf(other), undefined, other);
  for (const own of ["دينار أبي مندوب يوصل طلبي", "أبي مندوب غيره"]) assert.equal(connectIntentOf(own), undefined, `the marketplace courier flow keeps «${own}»`);
  const canonical = canonicalDelivery(deliveryRequestOf("ارسل مفتاح من عبدون الى الجبيهة بكرة")!);
  assert.equal(canonical, "ابي توصيل مفتاح من عبدون الى الجبيهه بكره");
  assert.deepEqual(connectIntentOf(canonical)?.slots, { ORIGIN: "عبدون", DESTINATION: "الجبيهه", TIME: "بكره" });
  assert.equal(connectIntentOf(canonical)?.kind, "DELIVERY");
});

await test("G3b-02 system first, manual link next; the offered request runs to confirmation and tracking", async () => {
  process.env.DINAR_CONNECT_LIVE_CALLS = "true";
  const raw = await turn(customer, "ابي احد يجيب لي غرض من البقالة للبيت");
  const card = reply(raw);
  assert.match(card, /فهمت طلب التوصيل: مكان الانطلاق: البقاله، الوجهة: البيت، الغرض: غرض/u, card);
  assert.ok(card.indexOf("مندوب السرعة (عبر نظامه)") > -1 && card.indexOf("مندوب السرعة") < card.indexOf("أبو سالم للتوصيل (برابط الطلب اليدوي)"), card);
  assert.match(raw, /اطلب من أبو سالم للتوصيل: ابي توصيل غرض من البقاله الى البيت/u);
  const before = (await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, manualCourier.partnerId))).length;
  const confirm = await turn(customer, "اطلب من أبو سالم للتوصيل: ابي توصيل غرض من البقاله الى البيت");
  assert.match(confirm, /CONFIRMATION_REQUIRED/u, confirm.slice(0, 800));
  assert.equal((await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, manualCourier.partnerId))).length, before, "nothing sent before confirmation");
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(confirm)?.[1];
  assert.ok(confirmationId, "the card carries the confirmation");
  const confirmed = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(confirmed.status, 200, confirmed.raw);
  assert.equal(confirmed.data.status, "EXECUTED");
  assert.equal((await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, manualCourier.partnerId))).length, before + 1);
  const stranger2 = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, stranger.cookie);
  assert.equal(stranger2.status, 404, "a stranger cannot see or confirm it");
  const tracking = reply(await turn(customer, "وين طلبي من النشاطات"));
  assert.match(tracking, /أبو سالم للتوصيل: أُرسل طلبك/u, tracking);
});

await test("G3b-03 missing input asked with an example; no courier said plainly; G2 requests left to G2", async () => {
  const ask = reply(await turn(customer, "ودّي هالكيس لأمي في الزرقاء"));
  assert.match(ask, /من أين أستلمه؟/u, ask);
  assert.match(ask, /وصّل الكيس من <مكان الاستلام> الى امي في الزرقاء/u);
  assert.match(ask, /لم أرسل شيئًا/u);
  const general = reply(await turn(customer, "ابي توصيل طرد من عبدون الى الجبيهة"));
  assert.match(general, /هذه نشاطات مربوطة في سوقك تقدّم/u, "the general router answers what it reads");
  await db.update(connectPartners).set({ status: "SUSPENDED" } as any).where(eq(connectPartners.id, toolCourier.partnerId));
  await db.update(connectPartners).set({ status: "SUSPENDED" } as any).where(eq(connectPartners.id, manualCourier.partnerId));
  const none = reply(await turn(customer, "جيب لي قهوة من ستاربكس للمكتب"));
  assert.match(none, /لا يوجد في سوقك الآن نشاط مربوط أو سائق متاح يقدّمه/u, none);
  process.env.DINAR_CONNECT_ENABLED = "false";
  assert.doesNotMatch(reply(await turn(customer, "جيب لي قهوة من ستاربكس للمكتب")), /فهمت طلب التوصيل/u, "Connect hidden answers nothing");
});

server.close();
await pool.end();
