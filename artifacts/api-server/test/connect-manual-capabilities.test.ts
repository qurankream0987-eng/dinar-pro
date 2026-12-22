/**
 * Connect G4: a business with no system takes any request it offers through the manual link. Disposable
 * local PostgreSQL only; no model, no live provider, no network.
 *
 *  G4-01 pure: what a manual business offers follows what it does (a ride or a restaurant also books).
 *  G4-02 end to end: the owner sets up the manual link from the conversation's G1 kind, the business
 *        verifies by answering, the owner authorizes and opens the tools; a customer's ride request in
 *        the chat reaches the business as a booking with from/to/when and nothing about who asked; the
 *        business accepts, sets out and shares its location; the customer's tracking card and own
 *        conversation follow every step; a stranger sees none of it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectManualRequests, messages, connectPartners, connectSites, connectTools, db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { manualProposedTools } from "../src/connect/manual-link";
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
const phoneBase = 55_780_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G4 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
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
    endpointUrl: `https://g4-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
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


await test("G4-01 pure: what a manual business offers follows what it does", () => {
  const names = (kind?: any) => manualProposedTools(kind).map((tool) => `${tool.name}:${tool.capability}`);
  assert.deepEqual(names(), ["placeRequest:CREATE"]);
  assert.deepEqual(names("DELIVERY"), ["placeRequest:CREATE"]);
  assert.deepEqual(names("RIDE"), ["placeRequest:CREATE", "bookRequest:BOOK"]);
  assert.deepEqual(names("FOOD"), ["placeRequest:CREATE", "bookRequest:BOOK"]);
  const schema = (manualProposedTools("RIDE")[1]!.operation as any).inputSchema;
  assert.deepEqual(Object.keys(schema.properties).sort(), ["details", "dropoff", "partySize", "pickup", "quantity", "time"]);
  assert.deepEqual(schema.required, ["details"], "only what the person asked is required");
});

await test("G4-02 a ride with no system: request, link, accept, on the way, tracking", async () => {
  process.env.DINAR_CONNECT_LIVE_CALLS = "true";
  const taxi = await business(rider, "تكسي أبو خليل", "TRANSPORT");
  await setConnectKindHint(rider.id, taxi.partnerId, "RIDE");
  const id = randomUUID();
  await db.insert(connectIntegrations).values({ id, partnerId: taxi.partnerId, siteId: taxi.siteId, name: "ربط يدوي", kind: "API", mode: "LIVE", status: "APPROVED", lifecycle: "SETUP_PENDING", capabilities: [], grantedCapabilities: [], revision: 1, approvedRevision: 1, config: {} } as any);
  assert.equal((await request(`/connect/integrations/${id}/manual/setup`, "POST", {}, stranger.cookie)).status, 404, "a stranger cannot set it up");
  const setup = await request(`/connect/integrations/${id}/manual/setup`, "POST", {}, rider.cookie);
  assert.equal(setup.status, 201, setup.raw);
  const token = (link: string) => link.replace(/^\/connect\/manual\//, "");
  assert.equal((await request(`/connect/manual/${token(setup.data.verificationLink)}/status`, "POST", { status: "ACCEPTED" })).status, 200);
  const tools = (await request(`/connect/integrations/${id}/api-tools`, "GET", undefined, rider.cookie)).data.tools as any[];
  assert.deepEqual(tools.map((tool) => [tool.name, tool.status]).sort(), [["bookRequest", "DISCOVERED"], ["placeRequest", "DISCOVERED"]], "a ride business is offered a booking too, nothing runs yet");
  assert.equal((await request(`/connect/integrations/${id}/capabilities`, "POST", { capabilities: ["CREATE", "BOOK"] }, rider.cookie)).status, 200);
  for (const tool of tools) {
    assert.equal((await request(`/connect/integrations/${id}/api-tools/${tool.id}/authorize`, "POST", { reviewedDigest: tool.digest }, rider.cookie)).status, 200);
    assert.equal((await request(`/connect/integrations/${id}/api-tools/${tool.id}/customer-access`, "POST", { open: true }, rider.cookie)).data.open, true);
  }
  // The customer, in the conversation.
  const created = await request("/ai/conversations", "POST", {}, customer.cookie);
  const say = async (message: string) => {
    const response = await fetch(`${base}/ai/conversations/${created.data.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: customer.cookie, origin: new URL(base).origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    return response.text();
  };
  const routed = await say("وصلني من الجامعة إلى المطار الساعة 6");
  assert.match(reply(routed), /تكسي أبو خليل \(.*عبر الربط اليدوي\)/u, reply(routed));
  const card = await say("اطلب من تكسي أبو خليل: وصلني من الجامعة إلى المطار الساعة 6");
  assert.match(card, /CONFIRMATION_REQUIRED/u, card.slice(0, 600));
  assert.match(card, /bookRequest/u, "a ride books");
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(card)![1]!;
  assert.equal((await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, stranger.cookie)).status, 404);
  const done = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(done.data.status, "EXECUTED", done.raw);
  const requestId = done.data.result.data.requestId as string;
  // The business's card: a booking with its facts, in the owner's conversation only.
  const ownerCard = (await pool.query("select m.body, m.metadata, c.owner_user_id from messages m join conversations c on c.id = m.conversation_id where m.metadata->>'kind'='CONNECT_MANUAL_REQUEST_LINK' and m.metadata->>'requestId'=$1", [requestId])).rows;
  assert.equal(ownerCard.length, 1);
  assert.equal(ownerCard[0].owner_user_id, rider.id);
  assert.match(ownerCard[0].body, /حجز جديد عبر الربط اليدوي/u);
  assert.match(ownerCard[0].body, /من: الجامعه، إلى: المطار، الوقت: الساعه 6/u, ownerCard[0].body);
  const link = token(ownerCard[0].metadata.link);
  const view = await request(`/connect/manual/${link}`);
  assert.deepEqual(view.data.details, { details: "وصلني من الجامعة إلى المطار الساعة 6", pickup: "الجامعه", dropoff: "المطار", time: "الساعه 6", type: "BOOKING" });
  assert.ok(!view.raw.includes(customer.id) && !view.raw.includes(customer.phone.slice(-7)) && !view.raw.includes(created.data.id), "nothing about who asked");
  for (const status of ["ACCEPTED", "OUT_FOR_DELIVERY"]) assert.equal((await request(`/connect/manual/${link}/status`, "POST", { status })).status, 200, status);
  assert.equal((await request(`/connect/manual/${link}/location`, "POST", { latitude: 31.99, longitude: 35.87 })).status, 200);
  // The customer's own conversation said each step; the tracking card reads it live.
  const said = (await db.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, created.data.id))).map((row) => row.body);
  for (const line of ["أُرسل طلبك إلى النشاط.", "قبل النشاط طلبك.", "طلبك في الطريق إليك."]) assert.ok(said.includes(line), `${line} — ${JSON.stringify(said.slice(-6))}`);
  const tracking = reply(await say("وين طلبي من النشاطات"));
  assert.match(tracking, /تكسي أبو خليل: طلبك في الطريق إليك — الموقع الذي شاركه النشاط: 31\.9900، 35\.8700/u, tracking);
  assert.doesNotMatch(reply(await turn(stranger, "وين طلبي من النشاطات")), /تكسي أبو خليل/u, "a stranger sees none of it");
  assert.equal((await request(`/connect/manual/${link}/status`, "POST", { status: "DELIVERED" })).status, 200);
  assert.match(reply(await say("وين طلبي من النشاطات")), /تكسي أبو خليل: سُلّم طلبك(?! — الموقع)/u, "the location is cleared on close");
});

server.close();
await pool.end();
