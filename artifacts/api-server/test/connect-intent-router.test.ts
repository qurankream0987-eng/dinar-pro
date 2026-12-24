/**
 * Connect G2: one general intent router over the market's connected businesses. Disposable local
 * PostgreSQL only; no provider, no network, no model.
 *
 *  G2-01 pure: requests are read by fixed code; marketplace phrasings are left alone.
 *  G2-02 a ride request names only the ride business, with what it still needs; a restaurant's tool is
 *        never offered for a ride; a tool the owner did not open to customers routes nothing.
 *  G2-03 food goes to the restaurant; a delivery with no business is said plainly; a product falls
 *        through to the marketplace; Connect hidden answers nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { aiUiBlocks, businessProfiles, connectIntegrations, connectPartners, connectSites, connectTools, db, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { connectIntentOf, routeConnectIntent } from "../src/connect/intent-router";
import { executeConnectIntentTurn } from "../src/ai/connect-intent-turn";
import { setConnectKindHint } from "../src/connect/capability-profile";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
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
const phoneBase = 55_720_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G2 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}
async function turn(actor: Actor, message: string) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  return turnIn(actor, created.data.id, message);
}

async function turnIn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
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
    capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
  } as any);
  return id;
}
async function tool(integrationId: string, name: string, capability: string, properties: string[], required: string[], open = true, protocol = "HTTP") {
  const status = "AUTHORIZED";
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name, capability, access: ["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? "READ" : "WRITE", status, inputSchemaSha256: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), authorizedBy: owner.id, authorizedAt: new Date(), ...(open ? (["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? { publicRead: true } : { customerWrite: true }) : {}),
    operation: { protocol, inputSchema: { type: "object", properties: Object.fromEntries(properties.map((key) => [key, { type: "string" }])), required } },
  } as any);
}

const owner = await account("owner");
const rider = await account("rider");
const cook = await account("cook");
const customer = await account("customer");
const reply = (raw: string) => {
  const line = raw.split(/\r?\n/).find((item) => item.includes('"type":"complete"'));
  return line ? String(JSON.parse(line.slice(5)).assistantMessage?.body ?? "") : raw;
};

const rides = await business(rider, "نقليات الأمانة", "TRANSPORT");
const rideBinding = await binding(rides, ["READ", "BOOK"]);
await tool(rideBinding, "quoteRide", "READ", ["pickup", "dropoff"], ["pickup", "dropoff"]);
await tool(rideBinding, "requestRide", "BOOK", ["pickup", "dropoff", "time", "passengers"], ["pickup", "dropoff"]);
const food = await business(cook, "برجر الحي", "RESTAURANT");
const foodBinding = await binding(food, ["CREATE", "BOOK"]);
await tool(foodBinding, "placeOrder", "CREATE", ["item", "quantity", "address"], ["item", "address"]);
await tool(foodBinding, "bookTable", "BOOK", ["time", "guests"], ["time"]);
const hidden = await business(owner, "توصيلات خاصة", "DELIVERY");
const hiddenBinding = await binding(hidden, ["CREATE"]);
await tool(hiddenBinding, "createShipment", "CREATE", ["from", "to"], ["from", "to"], false);

await test("G2-01 pure: requests are read by fixed code; marketplace phrasings are left alone", () => {
  const ride = connectIntentOf("وصّلني من الجامعة إلى الدوار السابع الساعة 5")!;
  assert.equal(ride.kind, "RIDE");
  assert.deepEqual([ride.slots.ORIGIN, ride.slots.DESTINATION, ride.slots.TIME], ["الجامعه", "الدوار السابع", "الساعه 5"]);
  assert.equal(connectIntentOf("أبغى برجر")?.kind, "FOOD");
  assert.equal(connectIntentOf("أبغى 2 برجر")?.slots.QUANTITY, "2");
  assert.equal(connectIntentOf("احجز لي موعد بكرة")?.slots.TIME, "بكره");
  assert.equal(connectIntentOf("ابي توصيل طرد")?.kind, "DELIVERY");
  assert.equal(connectIntentOf("كم سعر المشوار، وصلني الى المطار")?.quoteOnly, true);
  assert.equal(connectIntentOf("ابي تاكسي الحين")?.kind, "RIDE");
  for (const marketplace of ["خلص وصلني الغرض؟", "وصلني الطلب", "هل فيه توصيل؟", "احجز لي الغسالة", "ابي ايفون 15", "ابحث عن سيارة", "كم سعر الثلاجة"])
    assert.equal(connectIntentOf(marketplace), undefined, marketplace);
});

await test("G2-01b furniture is a product; a table for people, a time or a place is a booking", () => {
  for (const message of ["أريد طاولة طعام", "أبغى غرفة نوم مستعملة", "بدي طاولة", "أريد طاولة مكتب خشب"])
    assert.notEqual(connectIntentOf(message)?.kind, "BOOKING", message);
  for (const message of ["احجز طاولة لشخصين", "أريد طاولة لشخصين الليلة", "أبغى غرفة في فندق", "أريد موعد", "بدي طاولة في مطعم اليوم"])
    assert.equal(connectIntentOf(message)?.kind, "BOOKING", message);
});

await test("G2-02 a ride goes only to the ride business, with what it still needs", async () => {
  await setConnectKindHint(rider.id, rides.partnerId, "RIDE");
  const routed = await routeConnectIntent({ marketId: "JO", message: "وصلني من الجامعة إلى الدوار السابع" });
  assert.equal(routed?.status, "MATCHED");
  const names = routed!.status === "MATCHED" ? routed!.matches.map((match) => match.businessName) : [];
  assert.ok(names.includes("نقليات الأمانة"), JSON.stringify(routed));
  assert.ok(!names.includes("برجر الحي"), "a restaurant's booking tool is never a ride");
  const full = await turn(customer, "وصلني من الجامعة إلى الدوار السابع");
  assert.match(reply(full), /نقليات الأمانة/u);
  assert.match(reply(full), /المعلومات كاملة/u);
  assert.match(reply(full), /لن أرسل شيئًا لأي نشاط قبل تأكيدك/u);
  const bare = reply(await turn(customer, "وصلني"));
  assert.match(bare, /ينقص: مكان الانطلاق، الوجهة/u, bare);
  assert.match(bare, /من أين؟ إلى أين؟/u);
  const shipment = reply(await turn(customer, "ابي توصيل طرد"));
  assert.doesNotMatch(shipment, /توصيلات خاصة/u, "a tool the owner did not open to customers routes nothing");
  assert.match(shipment, /لا يوجد في سوقك الآن نشاط مربوط/u, shipment);
});

await test("G2-03 food to the restaurant; a product falls through; Connect hidden answers nothing", async () => {
  await setConnectKindHint(cook.id, food.partnerId, "FOOD");
  const burger = reply(await turn(customer, "ابغى برجر"));
  assert.match(burger, /برجر الحي/u, burger);
  assert.match(burger, /ينقص: الموقع/u, burger);
  assert.doesNotMatch(reply(await turn(customer, "ابي ايفون 15")), /نشاطات مربوطة/u);
  process.env.DINAR_CONNECT_ENABLED = "false";
  try {
    assert.doesNotMatch(reply(await turn(customer, "وصلني من الجامعة إلى الدوار السابع")), /نقليات الأمانة/u);
  } finally {
    process.env.DINAR_CONNECT_ENABLED = "true";
  }
});

await test("G2-04 a word about delivery that belongs to a seller, a place or the purchase on screen is not a parcel", async () => {
  const JO = { id: "JO" } as never;
  const ask = (message: string, conversationId?: string) => executeConnectIntentTurn({ marketId: "JO", market: JO, actorId: customer.id, message, conversationId });
  for (const message of ["اسأل البائع هل يوصل إلى إربد", "أرسل موقعي للسائق المسؤول عن طلبي", "أرسل موقع مطعمي إلى العميل الذي طلب زيارته"])
    assert.equal(await ask(message), null, message);
  // «كيف تستلم؟» is on screen: its own button must reach the purchase, not Connect.
  const created = await request("/ai/conversations", "POST", {}, customer.cookie);
  const conversationId = (created.data.conversation?.id ?? created.data.id) as string;
  assert.ok(await ask("توصيل من البائع", conversationId), "with nothing on screen it is an ordinary delivery question");
  await turnIn(customer, conversationId, "ابي ايفون 15");
  const [block] = await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  assert.ok(block, "the search answered with a card");
  await db.update(aiUiBlocks).set({ payload: { ...(block.payload as object), surface: "PURCHASE_REVIEW" } }).where(eq(aiUiBlocks.id, block.id));
  assert.equal(await ask("توصيل من البائع", conversationId), null);
});

server.close();
await pool.end();
