/**
 * Connect shopping P1 (DINAR_CONNECT_PICK): «اختر هذا» / «أريد الثاني» on Connect cards starts the order
 * with that product. Disposable local PostgreSQL only; the store is an in-process stub; no model.
 *
 *  P1-01 pure: the words that pick a card, and what the offer itself fills in the store's order tool.
 *  P1-02 a verified store with an order tool: the missing input is asked for and kept; then the
 *        confirmation card with the offer's own id; nothing reaches the store before confirm.
 *  P1-03 a store without an order tool keeps its own checkout; «إلغاء» drops a pending pick; only a
 *        Connect result set is picked from; the flag off changes nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiResultSets, businessProfiles, connectActionConfirmations, connectIntegrations, connectManualRequests, connectOffers, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { offerArguments, parsePick } from "../src/connect/pick";
import { confirmToolCall } from "../src/connect/api-connector";
import { ConnectNetwork } from "../src/connect/network";
import { resolveMarket } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_PICK = "true";
process.env.DINAR_CONNECT_LIVE_CALLS = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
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
type Actor = { id: string; cookie: string };
const phoneBase = 55_760_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pk-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `P1 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function conversation(actor: Actor) {
  return (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
}
async function say(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  const raw = await response.text();
  const line = raw.split(/\r?\n/).find((item) => item.includes('"type":"complete"'));
  return { raw, body: line ? String(JSON.parse(line.slice(5)).assistantMessage?.body ?? "") : raw };
}

/** A verified store with one published offer, written directly (the review flow is covered elsewhere). */
async function store(owner: Actor, name: string, offer: { externalId: string; title: string; priceMinor: number }) {
  const businessId = randomUUID();
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: owner.id, marketId: "JO", displayName: name, normalizedName: `${name}-${businessId}`, categoryKey: "RETAIL", idempotencyKey: `p1-${businessId}` } as any);
  const partnerId = randomUUID();
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status: "APPROVED" } as any);
  const siteId = randomUUID();
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `p1-${partnerId.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  const integrationId = randomUUID();
  await db.insert(connectIntegrations).values({
    id: integrationId, partnerId, siteId, name: `p1-${integrationId.slice(0, 6)}`, kind: "WEBSITE", mode: "LIVE", status: "APPROVED", lifecycle: "VERIFIED",
    endpointUrl: `https://p1-${integrationId.slice(0, 6)}.example/api`, capabilities: ["CATALOG_READ", "EXTERNAL_REFERRAL", "CREATE"], grantedCapabilities: ["CATALOG_READ", "EXTERNAL_REFERRAL", "CREATE"], revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: ["CREATE"] },
  } as any);
  const offerId = randomUUID();
  await db.insert(connectOffers).values({
    id: offerId, partnerId, integrationId, externalId: offer.externalId, kind: "PRODUCT", title: offer.title, description: "", categoryId: "other", priceMinor: offer.priceMinor, currencyCode: "JOD", minorUnitScale: 3,
    availability: "AVAILABLE", targetPath: `/products/${offer.externalId}`, attributes: [], sourceVersion: 1, sourceCheckedAt: new Date(), payloadDigest: "a".repeat(64), status: "PUBLISHED",
  } as any);
  return { partnerId, integrationId, offerId };
}
async function orderTool(integrationId: string, owner: Actor) {
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name: "placeOrder", capability: "CREATE", access: "WRITE", status: "AUTHORIZED", inputSchemaSha256: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), authorizedBy: owner.id, authorizedAt: new Date(), customerWrite: true,
    operation: { protocol: "MANUAL", inputSchema: { type: "object", properties: { product_id: { type: "string" }, quantity: { type: "integer" }, address: { type: "string" } }, required: ["product_id", "quantity", "address"] } },
  } as any);
}
const card = (offerId: string, partnerId: string, title: string) => ({
  version: 1, id: offerId, kind: "EXTERNAL_PRODUCT", commerceMode: "EXTERNAL_REFERRAL", title, providerId: partnerId, sourceLabel: "متجر — بيانات الصفحة", facts: [],
  price: { amountMinor: 12_500, currency: "JOD", minorUnitScale: 3 }, availability: "AVAILABLE", checkedAt: new Date().toISOString(),
  externalActions: [{ kind: "EXTERNAL_LINK", providerId: partnerId, targetId: offerId, intent: "VIEW_ON_PROVIDER", label: `افتح ${title}` }], disclosure: "الشراء والدفع خارج جاسم.",
});
/** The Connect results the person was shown, as the chat stores them. */
async function shown(conversationId: string, cards: unknown[]) {
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId, marketId: "JO", query: { kind: "CONNECT", universalCards: { version: 1, cards, note: "نتائج" } }, resourceIds: [], expiresAt: new Date(Date.now() + 86_400_000) } as any);
  return id;
}

const network = new ConnectNetwork({ dns: { async lookup() { return [{ address: "1.1.1.1", family: 4 }]; }, async resolveTxt() { return []; } } as any, transport: async () => Response.json({}) });
const [jo] = await db.select().from(markets).where(eq(markets.id, "JO"));
const joMarket = (await resolveMarket(jo!)) as any;
const seller = await account("seller");
const other = await account("other");
const buyer = await account("buyer");
const shoes = await store(seller, "أحذية الشمال", { externalId: "sku-7", title: "حذاء جري", priceMinor: 12_500 });
await orderTool(shoes.integrationId, seller);
const bags = await store(other, "حقائب الدار", { externalId: "bag-1", title: "حقيبة ظهر", priceMinor: 9_000 });
const cards = [card(shoes.offerId, shoes.partnerId, "حذاء جري"), card(bags.offerId, bags.partnerId, "حقيبة ظهر")];

await test("P1-01 pure: the words that pick a card, and what the offer fills", () => {
  assert.deepEqual(parsePick("اختر رقم 2"), { ordinal: 2, quantity: 1 });
  assert.deepEqual(parsePick("أريد الثاني"), { ordinal: 2, quantity: 1 });
  assert.deepEqual(parsePick("ابي قطعتين من الأول"), { ordinal: 1, quantity: 2 });
  assert.equal(parsePick("أضف الثاني للسلة"), undefined, "the marketplace cart keeps its words");
  assert.equal(parsePick("أريد سيارة"), undefined, "no position, no pick");
  assert.equal(parsePick("غير سعر الإعلان الثاني إلى 5"), undefined);
  assert.deepEqual(offerArguments({ product_id: {}, item: {}, quantity: {}, address: {} }, { externalId: "sku-7", title: "حذاء جري" }, 3), { product_id: "sku-7", item: "حذاء جري", quantity: 3 });
});

await test("P1-02 verified store: missing input asked and kept, then the confirmation; nothing sent before confirm", async () => {
  const chat = await conversation(buyer);
  await shown(chat, cards);
  const before = (await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, shoes.partnerId))).length;
  const ask = await say(buyer, chat, "اختر رقم 1");
  assert.match(ask.body, /أحتاج: الموقع/u, ask.body);
  assert.match(ask.body, /حذاء جري/u);
  const confirm = await say(buyer, chat, "عمّان، شارع الجامعة، بناية 4");
  assert.match(confirm.raw, /CONFIRMATION_REQUIRED/u, confirm.raw.slice(0, 600));
  assert.match(confirm.body, /لن يُرسل شيء قبل أن تؤكد/u, confirm.body);
  const [row] = await db.select().from(connectActionConfirmations).where(and(eq(connectActionConfirmations.actorId, buyer.id), eq(connectActionConfirmations.status, "PENDING")));
  assert.ok(row, "one pending confirmation");
  assert.deepEqual((row as any).arguments, { product_id: "sku-7", quantity: 1, address: "عمّان، شارع الجامعة، بناية 4" }, "the offer's own id; the person's own words");
  assert.equal((await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, shoes.partnerId))).length, before, "nothing reached the store before confirmation");
  await assert.rejects(confirmToolCall({ actorId: other.id, market: joMarket, confirmationId: row!.id, network }), (error: any) => error.status === 404 || error.statusCode === 404);
  const done = await confirmToolCall({ actorId: buyer.id, market: joMarket, confirmationId: row!.id, network });
  assert.equal(done.status, "EXECUTED", JSON.stringify(done));
  assert.equal((await db.select().from(connectManualRequests).where(eq(connectManualRequests.partnerId, shoes.partnerId))).length, before + 1, "one request reached the store, after confirm");
  // «ابي قطعتين من الأول» carries its quantity into the order.
  const two = await say(buyer, chat, "ابي قطعتين من الأول");
  assert.match(two.body, /أحتاج: الموقع/u, two.body);
  await say(buyer, chat, "الزرقاء");
  const [second] = await db.select().from(connectActionConfirmations).where(and(eq(connectActionConfirmations.actorId, buyer.id), eq(connectActionConfirmations.status, "PENDING")));
  assert.equal((second as any)?.arguments?.quantity, 2);
});

await test("P1-03 store checkout, cancel, Connect-only, flag off", async () => {
  const chat = await conversation(buyer);
  await shown(chat, cards);
  const external = await say(buyer, chat, "أريد الثاني");
  assert.match(external.body, /«حقائب الدار» يستقبل الطلبات في موقعه/u, external.body);
  assert.match(external.raw, /connect-results|CONNECT_RESULTS/u);
  assert.match(external.body, /الدفع لدى المتجر، لا لدى جاسم/u);
  const missing = await say(buyer, chat, "أريد رقم 9");
  assert.match(missing.body, /لا يوجد عرض رقم 9/u, missing.body);
  const pending = await conversation(buyer);
  await shown(pending, cards);
  assert.match((await say(buyer, pending, "اختر رقم 1")).body, /أحتاج: الموقع/u);
  const pendingBefore = (await db.select().from(connectActionConfirmations).where(eq(connectActionConfirmations.actorId, buyer.id))).length;
  assert.match((await say(buyer, pending, "إلغاء الطلب")).body, /ألغيت الطلب/u);
  const after = await say(buyer, pending, "عمّان");
  assert.doesNotMatch(after.body, /جهّزت طلب/u, "a cancelled pick takes no more answers");
  assert.equal((await db.select().from(connectActionConfirmations).where(eq(connectActionConfirmations.actorId, buyer.id))).length, pendingBefore);
  // A marketplace result set after the Connect one: ordinals keep their marketplace meaning.
  const market = await conversation(buyer);
  await shown(market, cards);
  await db.insert(aiResultSets).values({ id: randomUUID(), conversationId: market, marketId: "JO", query: { kind: "SEARCH" }, resourceIds: [], createdAt: new Date(Date.now() + 1000), expiresAt: new Date(Date.now() + 86_400_000) } as any);
  assert.doesNotMatch((await say(buyer, market, "اختر رقم 1")).body, /أحتاج: الموقع|يستقبل الطلبات في موقعه/u);
  process.env.DINAR_CONNECT_PICK = "false";
  const off = await conversation(buyer);
  await shown(off, cards);
  assert.doesNotMatch((await say(buyer, off, "اختر رقم 1")).body, /أحتاج: الموقع/u, "flag off: nothing picks");
  process.env.DINAR_CONNECT_PICK = "true";
});

server.close();
await pool.end();
