/**
 * Connect G5: Jassim's own orders use connected businesses for what Jassim does not do itself.
 * Disposable local PostgreSQL only; no model, no live provider, no network.
 *
 *  G5-01 pure: a service for the person's own purchase is read by fixed code; a courier for the order
 *        stays with the marketplace delivery flow.
 *  G5-02 the buyer's own open order is offered to the connected installer; the business receives the
 *        item's title and the person's words only (no price, order id, seller or address); confirmation,
 *        request and tracking follow the G3 path; someone with no order gets nothing sent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectManualRequests, offers, orderItems, orders, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { orderServiceOf } from "../src/connect/order-services";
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
const phoneBase = 55_800_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G5 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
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
    endpointUrl: `https://g5-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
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


const installer = await business(cook, "مركب الأجهزة", "HOME_SERVICES");
const installerBinding = await binding(installer, ["CREATE", "BOOK"], { kind: "WEBSITE" });
await tool(installerBinding, "bookRequest", "BOOK", ["details", "time"], ["details"]);
await setConnectKindHint(cook.id, installer.partnerId, "SERVICE");
const orderId = randomUUID();
// One seeded offer of the market, as a real order line (the header must reconcile with its items).
const [seeded] = await db.select({ id: offers.id, sellerId: offers.sellerId }).from(offers).where(eq(offers.marketId, "JO")).limit(1);
assert.ok(seeded, "the fixtures seed a JO offer");
await db.transaction(async (tx) => {
  await tx.insert(orders).values({
    id: orderId, buyerId: customer.id, sellerId: seeded!.sellerId, marketId: "JO", countryCode: "JO", currencyCode: "JOD", minorUnitScale: 3,
    unitPriceMinor: 289_000, quantity: 1, subtotalMinor: 289_000, platformFeeMinor: 0, sellerAmountMinor: 289_000, orderLineIntegrityVersion: 1,
    status: "ACCEPTED", data: { listingTitle: "غسالة LG 9 كيلو" },
  } as any);
  await tx.insert(orderItems).values({ id: randomUUID(), orderId, offerId: seeded!.id, quantity: 1, unitPriceMinor: 289_000, subtotalMinor: 289_000, data: {} } as any);
});

await test("G5-01 pure: a service for one's own purchase; the order's courier stays with the marketplace", () => {
  assert.equal(orderServiceOf("ابي احد يركب الغسالة اللي اشتريتها"), "INSTALL");
  assert.equal(orderServiceOf("ابي صيانة لطلبي"), undefined, "«لطلبي» is not «طلبي»: asked plainly below");
  assert.equal(orderServiceOf("ابي صيانة طلبي"), "REPAIR");
  assert.equal(orderServiceOf("ابي احد ينقل الكنبة اللي اشتريتها"), "MOVE");
  for (const other of ["دينار أبي مندوب يوصل طلبي", "ابي غسالة", "ابي احد يركب مكيف", "وين طلبي"]) assert.equal(orderServiceOf(other), undefined, other);
});

await test("G5-02 the buyer's own order goes to the connected installer, with the title only", async () => {
  process.env.DINAR_CONNECT_LIVE_CALLS = "true";
  const offer = await turn(customer, "ابي احد يركب الغسالة اللي اشتريتها");
  const text = reply(offer);
  assert.match(text, /طلبك «غسالة LG 9 كيلو» يحتاج تركيب/u, text);
  assert.match(text, /مركب الأجهزة/u);
  assert.match(offer, /اطلب من مركب الأجهزة: ابي تركيب غسالة LG 9 كيلو/u);
  assert.doesNotMatch(text, /289|JOD|دينار/u, "no price from the order");
  const card = await turn(customer, "اطلب من مركب الأجهزة: ابي تركيب غسالة LG 9 كيلو بكرة");
  assert.match(card, /CONFIRMATION_REQUIRED/u, card.slice(0, 600));
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(card)![1]!;
  const done = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(done.data.status, "EXECUTED", done.raw);
  const [sent] = await db.select().from(connectManualRequests).where(eq(connectManualRequests.id, done.data.result.data.requestId));
  assert.deepEqual(sent!.details, { details: "ابي تركيب غسالة LG 9 كيلو بكرة", time: "بكره", type: "BOOKING" });
  assert.ok(!JSON.stringify(sent).includes(orderId) && !JSON.stringify(sent).includes(seeded!.sellerId), "nothing from the order record");
  assert.match(reply(await turn(customer, "وين طلبي من النشاطات")), /مركب الأجهزة: أُرسل طلبك/u);
  const none = reply(await turn(stranger, "ابي احد يركب الغسالة اللي اشتريتها"));
  assert.match(none, /لا يوجد لديك طلب مفتوح في هذا السوق أطلب له تركيب/u, none);
});

server.close();
await pool.end();
