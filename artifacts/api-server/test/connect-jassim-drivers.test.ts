/**
 * Connect G7: Jassim's own drivers as one more connected business with delivery capability. Disposable
 * local PostgreSQL only; no model, no live provider, no network.
 *
 *  G7-01 pure: internal fields never leave the server; the handover digest is stable.
 *  G7-02 a delivery with no connected business is offered to Jassim's drivers; the request goes to the
 *        nearest available driver (by the pickup place), never the requester; the requester gets the
 *        handover code; the link hides who asked and the code; a decline passes it to the next driver
 *        with the same code; the driver closes it only with the code (a wrong one is refused);
 *        tracking follows; the hidden contact reaches the driver.
 *  G7-03 Bird on the same path: the person's physical prize is offered to a Jassim driver.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { birdCampaigns, birdRewards, businessProfiles, connectIntegrations, connectManualRequests, messages, connectPartners, connectSites, connectTools, conversations, db, driverProfiles, markets, offers, pool } from "@workspace/db";
import { and } from "drizzle-orm";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { setConnectKindHint } from "../src/connect/capability-profile";
import { handoverDigest, publicDetails } from "../src/connect/jassim-drivers";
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
const phoneBase = 55_860_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G7 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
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
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: owner.id, marketId: "JO", displayName: name, normalizedName: `${name}-${businessId}`, categoryKey, idempotencyKey: `g7-${businessId}` } as any);
  const partnerId = randomUUID();
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status: "APPROVED" } as any);
  const siteId = randomUUID();
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `g7-${partnerId.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  return { businessId, partnerId, siteId };
}
async function binding(b: { partnerId: string; siteId: string }, granted: string[], opts: { lifecycle?: string; kind?: string } = {}) {
  const id = randomUUID();
  await db.insert(connectIntegrations).values({
    id, partnerId: b.partnerId, siteId: b.siteId, name: `g7-${id.slice(0, 6)}`, kind: opts.kind ?? "API", mode: "LIVE", status: "APPROVED", lifecycle: opts.lifecycle ?? "VERIFIED",
    endpointUrl: `https://g7-${id.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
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
const driverNear = await account("driver-near");
const driverFar = await account("driver-far");
const advertiser = await account("advertiser");
const customer = await account("customer");
const stranger = await account("stranger");
const reply = (raw: string) => {
  const line = raw.split(/\r?\n/).find((item) => item.includes('"type":"complete"'));
  return line ? String(JSON.parse(line.slice(5)).assistantMessage?.body ?? "") : raw;
};




async function driver(actor: Actor, city: string, areas: string[] = []) {
  await db.insert(driverProfiles).values({ id: randomUUID(), userId: actor.id, marketId: "JO", status: "APPROVED", availability: "AVAILABLE", vehicleType: "CAR", serviceCity: city, serviceAreas: areas } as any);
}
await driver(driverFar, "اربد");
await driver(driverNear, "عمان", ["الجامعة"]);
const fleet = await business(owner, "سائقو جاسم", "TRANSPORT");
await setConnectKindHint(owner.id, fleet.partnerId, "DELIVERY");
const fleetBinding = await binding(fleet, ["CREATE"], { kind: "WEBSITE" });
await db.update(connectIntegrations).set({ endpointUrl: null } as any).where(eq(connectIntegrations.id, fleetBinding));
await tool(fleetBinding, "placeRequest", "CREATE", ["details", "pickup", "dropoff", "time"], ["details"]);
process.env.DINAR_CONNECT_JASSIM_DRIVERS_PARTNERS = fleet.partnerId;
process.env.DINAR_CONNECT_LIVE_CALLS = "true";

await test("G7-01 pure: internal fields never leave the server", () => {
  assert.deepEqual(publicDetails({ details: "x", pickup: "a", _jassim: { driverId: "d", handoverSha256: "h", tries: 0, declined: [] } }), { details: "x", pickup: "a" });
  assert.equal(handoverDigest("123456"), handoverDigest("123456"));
  assert.notEqual(handoverDigest("123456"), handoverDigest("123457"));
});

const created = await request("/ai/conversations", "POST", {}, customer.cookie);
const say = async (message: string) => {
  const response = await fetch(`${base}/ai/conversations/${created.data.id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: customer.cookie, origin: new URL(base).origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  return response.text();
};
const linkFor = async (requestId: string, driverId: string) => {
  const rows = await db
    .select({ metadata: messages.metadata })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.ownerUserId, driverId)));
  const card = rows.map((row) => row.metadata as any).find((meta) => meta?.kind === "CONNECT_MANUAL_REQUEST_LINK" && meta.requestId === requestId);
  return card ? String(card.link).replace(/^\/connect\/manual\//, "") : null;
};

await test("G7-02 Jassim's drivers: nearest driver, handover code, decline to the next, tracking, hidden contact", async () => {
  const routed = reply(await say("ابي مندوب يوصل هالكيس من الجامعة الى البيت"));
  assert.match(routed, /لا يوجد في سوقك الآن نشاط مربوط يقدّم توصيل، لكن «سائقو جاسم» متاحون/u, routed);
  const raw = await say("اطلب سائق جاسم: ابي توصيل الكيس من الجامعة الى البيت");
  const confirmationId = /"confirmationId":"([0-9a-f-]{36})"/u.exec(raw)?.[1];
  assert.ok(confirmationId, raw.slice(0, 800));
  const done = await request(`/connect/action-confirmations/${confirmationId}/confirm`, "POST", {}, customer.cookie);
  assert.equal(done.data.status, "EXECUTED", done.raw);
  const requestId = done.data.result.data.requestId as string;
  assert.ok(!done.raw.includes("_jassim") && !done.raw.includes(driverNear.id), "the requester learns nothing about the driver");
  const [row] = await db.select().from(connectManualRequests).where(eq(connectManualRequests.id, requestId));
  assert.equal((row!.details as any)._jassim.driverId, driverNear.id, "the nearest driver: the one serving the pickup place");
  const said = (await db.select({ body: messages.body, metadata: messages.metadata }).from(messages).where(eq(messages.conversationId, created.data.id))).map((item) => item.body);
  const code = /رمز التسليم: (\d{6})/u.exec(said.join("\n"))?.[1];
  assert.ok(code, said.join(" | "));
  assert.equal(await linkFor(requestId, owner.id), null, "the business owner does not get the driver's link");
  const nearLink = await linkFor(requestId, driverNear.id);
  assert.ok(nearLink, "the driver has the link");
  const view = await request(`/connect/manual/${nearLink}`);
  assert.equal(view.data.handoverRequired, true);
  assert.ok(!view.raw.includes("_jassim") && !view.raw.includes(customer.id) && !view.raw.includes(code!), "the link hides who asked and the code");
  // The near driver declines: the next driver gets it, same code.
  assert.equal((await request(`/connect/manual/${nearLink}/status`, "POST", { status: "DECLINED" })).status, 200);
  const [next] = await db.select().from(connectManualRequests).where(and(eq(connectManualRequests.requesterId, customer.id))).orderBy(connectManualRequests.createdAt);
  const open = (await db.select().from(connectManualRequests).where(eq(connectManualRequests.requesterId, customer.id))).filter((item) => !item.closedAt);
  assert.equal(open.length, 1, JSON.stringify(next));
  assert.equal((open[0]!.details as any)._jassim.driverId, driverFar.id);
  assert.equal((open[0]!.details as any)._jassim.handoverSha256, handoverDigest(code!), "the same code");
  const farLink = (await linkFor(open[0]!.id, driverFar.id))!;
  assert.ok(farLink);
  for (const status of ["ACCEPTED", "OUT_FOR_DELIVERY"]) assert.equal((await request(`/connect/manual/${farLink}/status`, "POST", { status })).status, 200, status);
  assert.match(reply(await say("وين طلبي من النشاطات")), /سائقو جاسم/u);
  assert.match(reply(await say("رسالة للنشاط: أنا عند الباب")), /أرسلت رسالتك إلى «سائقو جاسم»/u, "hidden contact reaches the driver");
  assert.equal((await request(`/connect/manual/${farLink}/messages`)).data.messages.length, 1);
  const missing = await request(`/connect/manual/${farLink}/status`, "POST", { status: "DELIVERED" });
  assert.equal(missing.status, 409);
  assert.match(missing.data.error, /اطلب رمز التسليم/u, missing.raw);
  const wrong = code === "000000" ? "111111" : "000000";
  const refused = await request(`/connect/manual/${farLink}/status`, "POST", { status: "DELIVERED", handoverCode: wrong });
  assert.equal(refused.status, 409, refused.raw);
  const [tried] = await db.select().from(connectManualRequests).where(eq(connectManualRequests.id, open[0]!.id));
  assert.equal((tried!.details as any)._jassim.tries, 1, "a wrong try is counted");
  assert.equal(tried!.status, "OUT_FOR_DELIVERY");
  const closed = await request(`/connect/manual/${farLink}/status`, "POST", { status: "DELIVERED", handoverCode: code });
  assert.equal(closed.status, 200, closed.raw);
  const final = (await db.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, created.data.id))).map((item) => item.body);
  assert.ok(final.some((body) => body.includes("اعتذر السائق، فأرسلت طلبك إلى أقرب سائق متاح بعده")), final.join(" | "));
  assert.ok(final.some((body) => body.startsWith("سُلّم طلبك")), final.join(" | "));
});

await test("G7-03 Bird on the same path: a physical prize is offered to a Jassim driver", async () => {
  assert.match(reply(await say("وصل جائزتي الى البيت")), /لا توجد لديك جائزة مادية صالحة/u);
  const shop = await business(advertiser, "متجر الهدايا", "RETAIL");
  void shop;
  const [listing] = await db.select({ id: offers.id }).from(offers).where(eq(offers.marketId, "JO")).limit(1);
  const campaignId = randomUUID();
  await db.insert(birdCampaigns).values({ id: campaignId, sellerId: advertiser.id, marketId: "JO", listingId: listing!.id } as any);
  await db.insert(birdRewards).values({ id: randomUUID(), birdCampaignId: campaignId, userId: customer.id, sellerId: advertiser.id, kind: "PHYSICAL", label: "سماعة لاسلكية", tokenHash: randomUUID(), codeHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) } as any);
  assert.match(reply(await say("وصل جائزتي")), /جائزتك «سماعة لاسلكية» لدى «متجر الهدايا»\. إلى أين أوصلها؟/u);
  const offered = await say("وصل جائزتي الى البيت");
  assert.match(reply(offered), /توصيل جائزتك «سماعة لاسلكية» من «متجر الهدايا» إلى البيت/u, reply(offered));
  assert.match(offered, /اطلب سائق جاسم: ابي توصيل جائزة سماعة لاسلكية من متجر الهدايا الى البيت/u);
  const card = await say("اطلب سائق جاسم: ابي توصيل جائزة سماعة لاسلكية من متجر الهدايا الى البيت");
  assert.match(card, /CONFIRMATION_REQUIRED/u, reply(card));
});

server.close();
await pool.end();
