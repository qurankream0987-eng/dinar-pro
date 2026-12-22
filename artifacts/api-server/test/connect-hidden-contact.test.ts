/**
 * Connect G6: hidden contact between a customer and the business serving them. Disposable local
 * PostgreSQL only; no model, no live provider, no network.
 *
 *  G6-01 pure: phone-like numbers and emails are masked in any script; times, counts and prices stay.
 *  G6-02 relay through the request: the customer writes in the chat, the business reads and answers on
 *        its link, the answer appears in the customer's conversation; numbers are masked both ways;
 *        nothing identifies the customer; a stranger has nothing to relay; a closed request ends it;
 *        a voice call is said to be off.
 *  G6-03 a business with its own contact channel (MESSAGE tool) gets the message through a confirmation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectManualRequests, messages, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { maskContact } from "../src/connect/hidden-contact";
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
const phoneBase = 55_820_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G6 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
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
    endpointUrl: `https://g6-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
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


const taxi = await business(rider, "تكسي النخبة", "TRANSPORT");
const taxiBinding = await binding(taxi, ["BOOK", "CREATE"], { kind: "WEBSITE" });
await tool(taxiBinding, "bookRequest", "BOOK", ["details", "pickup", "dropoff"], ["details"]);
await setConnectKindHint(rider.id, taxi.partnerId, "RIDE");
const shop = await business(cook, "حلويات الصباح", "RESTAURANT");
const shopBinding = await binding(shop, ["MESSAGE"], { kind: "WEBSITE" });
await tool(shopBinding, "sendMessage", "MESSAGE", ["message"], ["message"]);

await test("G6-01 pure: numbers and emails are masked; times, counts and prices stay", () => {
  for (const raw of ["رقمي 0791234567", "كلمني +962 79 123 4567", "٠٧٩١٢٣٤٥٦٧ هذا رقمي", "00962-79-1234567"]) assert.match(maskContact(raw).text, /\[رقم مخفي\]/u, raw);
  assert.equal(maskContact("راسلني على a.b+1@mail.example.com").text, "راسلني على [بريد مخفي]");
  for (const raw of ["الساعة 5", "2 برجر", "السعر 3.500", "بعد 15 دقيقة"]) assert.deepEqual(maskContact(raw), { text: raw, masked: false }, raw);
});

await test("G6-02 relay through the request, masked both ways, closed with it", async () => {
  process.env.DINAR_CONNECT_LIVE_CALLS = "true";
  const created = await request("/ai/conversations", "POST", {}, customer.cookie);
  const say = async (message: string) => {
    const response = await fetch(`${base}/ai/conversations/${created.data.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: customer.cookie, origin: new URL(base).origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    return response.text();
  };
  const card = await say("اطلب من تكسي النخبة: وصلني من الجامعة إلى المطار");
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(card)![1]!;
  const done = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(done.data.status, "EXECUTED", done.raw);
  const requestId = done.data.result.data.requestId as string;
  const link = String((await pool.query("select m.metadata->>'link' as link from messages m where m.metadata->>'kind'='CONNECT_MANUAL_REQUEST_LINK' and m.metadata->>'requestId'=$1", [requestId])).rows[0].link).replace(/^\/connect\/manual\//, "");
  assert.match(reply(await say("اتصل بالسائق")), /الاتصال الصوتي داخل التطبيق غير مفعّل بعد/u);
  const sent = reply(await say("رسالة للنشاط: أنا عند البوابة الشمالية، رقمي 0791234567"));
  assert.match(sent, /أرسلت رسالتك إلى «تكسي النخبة» دون رقمك، وأخفيت ما يشبه رقمًا/u, sent);
  const thread = await request(`/connect/manual/${link}/messages`);
  assert.deepEqual(thread.data.messages.map((item: any) => [item.from, item.text]), [["CUSTOMER", "أنا عند البوابة الشمالية، رقمي [رقم مخفي]"]]);
  assert.ok(!thread.raw.includes(customer.id) && !thread.raw.includes(created.data.id) && !thread.raw.includes("0791234567"), "nothing identifies the customer");
  const answered = await request(`/connect/manual/${link}/messages`, "POST", { text: "وصلت، كلمني على +962 79 999 9999 أو driver@mail.example.com" });
  assert.equal(answered.status, 201, answered.raw);
  assert.equal(answered.data.masked, true);
  const said = (await db.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, created.data.id))).map((row) => row.body);
  assert.ok(said.includes("رسالة من «تكسي النخبة»: وصلت، كلمني على [رقم مخفي] أو [بريد مخفي]"), JSON.stringify(said.slice(-4)));
  assert.match(reply(await say("رسالة لتكسي النخبة: تمام، أنا قادم")), /أرسلت رسالتك إلى «تكسي النخبة»/u, "by name too");
  assert.equal((await request(`/connect/manual/${link}/messages`)).data.messages.length, 3);
  assert.match(reply(await turn(stranger, "رسالة للنشاط: مرحبا")), /لا يوجد لديك طلب مفتوح لدى نشاط مربوط/u, "a stranger has nothing to relay");
  assert.equal((await request(`/connect/manual/${link}/messages`, "POST", { text: "" })).status, 400);
  for (const status of ["ACCEPTED", "OUT_FOR_DELIVERY", "DELIVERED"]) assert.equal((await request(`/connect/manual/${link}/status`, "POST", { status })).status, 200, status);
  assert.equal((await request(`/connect/manual/${link}/messages`)).status, 410, "closed with the request");
  assert.equal((await request(`/connect/manual/${link}/messages`, "POST", { text: "مرحبا" })).status, 410);
  assert.match(reply(await say("رسالة للنشاط: شكرا")), /لا يوجد لديك طلب مفتوح/u, "a closed request carries no more messages");
});

await test("G6-03 a business with its own contact channel gets the message through a confirmation", async () => {
  const card = await turn(customer, "رسالة لحلويات الصباح: هل الكنافة جاهزة؟");
  assert.match(card, /CONFIRMATION_REQUIRED/u, card.slice(0, 600));
  assert.match(card, /sendMessage/u);
  assert.match(reply(card), /لن تُرسل قبل أن تؤكد، ولن يُرسل رقمك/u);
});

server.close();
await pool.end();
