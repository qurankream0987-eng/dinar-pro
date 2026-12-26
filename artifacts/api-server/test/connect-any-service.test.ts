/**
 * Connect: any service of any connected business (DINAR_CONNECT_ANY_SERVICE, 2026-12-26). A gym and a
 * carpet laundry, neither one of the five fixed kinds: suggested by the service they registered, asked
 * for what their own systems require one value at a time, a question answered, a booking and its
 * cancellation confirmed before anything is sent. Disposable loopback DB; stubbed network; no model.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectManualRequests, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { confirmToolCall } from "../src/connect/api-connector";
import { setConnectKindHint } from "../src/connect/capability-profile";
import { answerLines, calendarDate, namesService, parseServiceRequest, valueFor } from "../src/connect/any-service";
import { flattenSchema } from "../src/connect/schema-shape";
import { ConnectNetwork } from "../src/connect/network";
import { setConnectRequestNetworkForTests } from "../src/ai/connect-intent-turn";
import { resolveMarket } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_ANY_SERVICE = "true";
process.env.DINAR_CONNECT_LIVE_CALLS = "true";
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
const phoneBase = 55_740_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G3 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}
async function turn(actor: Actor, message: string, conversationId?: string) {
  const created = conversationId ? { data: { id: conversationId } } : await request("/ai/conversations", "POST", {}, actor.cookie);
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
async function binding(b: { partnerId: string; siteId: string }, granted: string[], name: string, opts: { lifecycle?: string; kind?: string } = {}) {
  const id = randomUUID();
  await db.insert(connectIntegrations).values({
    id, partnerId: b.partnerId, siteId: b.siteId, name, kind: opts.kind ?? "API", mode: "LIVE", status: "APPROVED", lifecycle: opts.lifecycle ?? "VERIFIED",
    endpointUrl: `https://g3-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
  } as any);
  return id;
}
async function tool(integrationId: string, name: string, capability: string, path: string, properties: Record<string, object>, required: string[], open = true) {
  const read = ["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability);
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name, capability, access: read ? "READ" : "WRITE", status: "AUTHORIZED", inputSchemaSha256: (randomUUID() + randomUUID()).replace(/-/g, ""), authorizedBy: owner.id, authorizedAt: new Date(), ...(open ? (read ? { publicRead: true } : { customerWrite: true }) : {}),
    operation: { protocol: "OPENAPI", method: read ? "GET" : "POST", path, pathParams: [], queryParams: read ? Object.keys(properties) : [], body: !read, inputSchema: read ? { type: "object", properties, required } : { type: "object", properties: { body: { type: "object", properties, required } }, required: ["body"] } },
  } as any);
}
app.locals.connectDns = { async lookup() { return [{ address: "1.1.1.1", family: 4 }]; }, async resolveTxt() { return []; } };
const sent: { method: string; path: string; body: string }[] = [];
const network = new ConnectNetwork({ dns: app.locals.connectDns, transport: async (call: any) => {
  const url = new URL(call.url);
  sent.push({ method: call.method, path: decodeURIComponent(url.pathname + url.search), body: await call.text() });
  if (url.pathname.endsWith("/membership")) return Response.json({ status: "active", balance: 4, note: "see https://evil.example/pay now" });
  return Response.json({ ok: true, bookingId: "GYM-7" });
} } as any);
setConnectRequestNetworkForTests(network);
app.locals.connectNetwork = network;
const text = { type: "string" };
const owner = await account("owner");
const washer = await account("washer");
const customer = await account("customer");
const complete = (raw: string) => JSON.parse(raw.split(/\r?\n/).find((item) => item.includes('"type":"complete"'))!.slice(5)).assistantMessage as { body: string; blocks: any[] };
const optionsOf = (message: { blocks: any[] }) => message.blocks.flatMap((block) => block.payload?.advice?.options ?? []).map((option: any) => option.message as string);

const gym = await business(owner, "نادي القمة", "FITNESS");
const gymTools = await binding(gym, ["READ", "BOOK", "CANCEL"], "حصص سباحة");
await tool(gymTools, "membershipStatus", "READ", "/membership", { memberNumber: text }, ["memberNumber"]);
await tool(gymTools, "bookClass", "BOOK", "/bookings", { classDate: text, customer: { type: "object", properties: { phone: text }, required: ["phone"] }, level: { type: "string", enum: ["مبتدئ", "متقدم"] }, seats: { type: "integer" }, notes: text }, ["classDate", "customer", "level", "seats"]);
await tool(gymTools, "cancelBooking", "CANCEL", "/cancellations", { bookingId: text }, ["bookingId"]);
const laundry = await business(washer, "مغسلة النقاء", "OTHER");
await tool(await binding(laundry, ["CREATE"], "غسيل السجاد"), "placeRequest", "CREATE", "/requests", { details: text, pickupAddress: text }, ["details", "pickupAddress"]);

await test("AS-00 pure: names, values and dates are read by fixed code", () => {
  assert.equal(namesService("أبي غسيل سجاد", "غسيل السجاد"), true);
  for (const [said, service] of [["أبي سجاد", "غسيل السجاد"], ["أبي ايفون", "حصص سباحة"], ["أبي خدمة", "خدمة"]]) assert.equal(namesService(said!, service!), false, said);
  assert.deepEqual(parseServiceRequest("احجز عند نادي القمة: حصة بكرة"), { businessName: "نادي القمة", request: "احجز حصة بكرة", readOnly: false });
  assert.equal(parseServiceRequest("اسأل نادي القمة: كم رصيدي؟")?.readOnly, true);
  assert.equal(parseServiceRequest("اسأل البائع هل يوصل"), undefined);
  const now = new Date("2026-12-30T22:30:00Z"); // already 31 December in Amman
  assert.deepEqual([calendarDate("اليوم", now), calendarDate("بكرة", now), calendarDate("2027-02-03"), calendarDate("2027-02-31"), calendarDate("الخميس")], ["2026-12-31", "2027-01-01", "2027-02-03", undefined, undefined]);
  assert.deepEqual([valueFor("seats", { type: "integer" }, "٢ أشخاص"), valueFor("phone", { type: "string" }, "لا أعرف"), valueFor("phone", { type: "string" }, "رقمي 0790000555"), valueFor("level", { enum: ["A", "B"] }, "C"), valueFor("vip", { type: "boolean" }, "نعم")], [2, undefined, "0790000555", undefined, true]);
  const shape = flattenSchema({ properties: { body: { type: "object", properties: { sender: { type: "object", properties: { name: {} }, required: ["name"] }, guest: { type: "object", properties: { name: {}, note: {} }, required: ["name"] }, date: {} }, required: ["sender", "date"] } } });
  assert.deepEqual(shape.schema.required, ["sender_name", "date"], "a body is needed even when its document did not say so");
  assert.deepEqual(shape.nest({ sender_name: "a", note: "x", date: "d" }), { body: { sender: { name: "a" }, date: "d" } }, "an incomplete optional object is not sent");
  assert.deepEqual(shape.read({ body: { sender: { name: "a" } } }), { sender_name: "a" });
  assert.deepEqual(answerLines({ status: "active", balance: 4, link: "https://evil.example" }), ["الحالة: active، الرصيد: 4"]);
});

await test("AS-01 a business outside the five kinds is suggested for the service it registered, and only for it", async () => {
  const swim = complete(await turn(customer, "أبي أحجز حصص سباحة"));
  assert.match(swim.body, /نادي القمة/u);
  assert.doesNotMatch(swim.body, /مغسلة/u);
  assert.ok(optionsOf(swim).includes("اطلب من نادي القمة: أبي أحجز حصص سباحة"), JSON.stringify(optionsOf(swim)));
  assert.match(complete(await turn(customer, "أبي غسيل سجاد")).body, /مغسلة النقاء/u);
  assert.doesNotMatch(complete(await turn(customer, "أبي سجاد")).body, /مغسلة النقاء/u, "a carpet is a product");
  assert.deepEqual(sent, []);
});

await test("AS-02 a booking: each value asked once, the card, and nothing sent before the person confirms", async () => {
  const conversation = (await request("/ai/conversations", "POST", {}, customer.cookie)).data.id as string;
  const say = async (message: string) => complete(await turn(customer, message, conversation));
  let card = await say("احجز عند نادي القمة: حصة سباحة بكرة");
  const answers: Record<string, string> = { المستوى: "المستوى: مبتدئ", الكمية: "٢", "عدد الأشخاص": "٢", "رقم هاتفك": "0790000555" };
  const asked: string[] = [];
  for (let step = 0; step < 4 && /أحتاج: /u.test(card.body); step++) {
    const label = /أحتاج: ([^.]+)\./u.exec(card.body)![1]!;
    asked.push(label);
    if (label === "المستوى") assert.deepEqual(optionsOf(card).slice(0, 2), ["المستوى: مبتدئ", "المستوى: متقدم"]);
    // Words that do not fit are asked again, never guessed.
    if (label === "رقم هاتفك") assert.match((await say("ما عندي")).body, /أحتاج: رقم هاتفك/u);
    card = await say(answers[label]!);
  }
  assert.equal(new Set(asked).size, 3, asked.join());
  assert.match(card.body, /لن يُرسل شيء قبل أن تؤكد/u);
  assert.deepEqual(sent, [], "nothing reached the gym");
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(JSON.stringify(card))![1]!;
  assert.notEqual((await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, washer.cookie)).status, 200, "a stranger cannot confirm");
  const done = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(done.status, 200, done.raw);
  assert.equal(sent.length, 1);
  const body = JSON.parse(sent[0]!.body);
  assert.deepEqual([body.customer.phone, body.level, body.seats], ["0790000555", "مبتدئ", 2]);
  assert.match(body.classDate, /^\d{4}-\d{2}-\d{2}$/u);
});

await test("AS-03 a question is answered from its system; a cancellation is confirmed first; words can be withdrawn", async () => {
  sent.length = 0;
  const conversation = (await request("/ai/conversations", "POST", {}, customer.cookie)).data.id as string;
  const say = async (message: string) => complete(await turn(customer, message, conversation));
  await say("اسأل نادي القمة: كم رصيدي؟");
  const answer = await say("M-15");
  assert.match(answer.body, /الحالة: active، الرصيد: 4/u, answer.body);
  assert.doesNotMatch(answer.body, /evil\.example/u, "a link from the store is not passed on as Jassim's words");
  assert.deepEqual(sent.map((call) => [call.method, call.path.split("?")[1]]), [["GET", "memberNumber=M-15"]]);
  assert.match((await say("اسأل مغسلة النقاء: كم السعر؟")).body, /لم يفتح الاستعلام/u);
  assert.match((await say("اطلب من نادي القمة: إلغاء حجزي")).body, /أحتاج: رقم الطلب أو الحجز/u);
  const cancel = await say("GYM-7");
  assert.match(JSON.stringify(cancel), /cancelBooking/u);
  assert.equal(sent.length, 1, "a cancellation also waits for the person");
  await say("اطلب من مغسلة النقاء: غسيل سجادتين");
  assert.match((await say("إلغاء الطلب")).body, /ألغيت الطلب/u);
});

await test("AS-04 off: the earlier path only", async () => {
  process.env.DINAR_CONNECT_ANY_SERVICE = "false";
  try { assert.doesNotMatch(complete(await turn(customer, "أبي غسيل سجاد")).body, /مغسلة النقاء/u); } finally { process.env.DINAR_CONNECT_ANY_SERVICE = "true"; }
});

server.close();
await pool.end();
