/**
 * Connect G1: one capability profile per connected business. Disposable local PostgreSQL only;
 * no provider, no network, no model.
 *
 *  G1-01 pure: argument names become generic inputs; the kind hint comes from tool names, then category.
 *  G1-02 a business with tools: the offers come from AUTHORIZED tools of APPROVED+VERIFIED bindings whose
 *        capability is granted. A discovered tool, an ungranted capability or an unverified binding adds nothing.
 *  G1-03 website only: reading services and prices; a manual link adds requests «عبر الربط اليدوي».
 *  G1-04 the owner sees the card in the conversation and confirms or changes the hint; a stranger
 *        cannot set it (404); the hint grants nothing (decideToolUse is unchanged).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { businessProfiles, connectIntegrations, connectOffers, connectPartners, connectSites, connectTools, db, pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { connectCapabilityProfile, marketCapabilityProfiles, offersFromTools, setConnectKindHint, slotOf, suggestKindHint } from "../src/connect/capability-profile";
import { kindFromWords } from "../src/ai/connect-merchant-turn";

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
const phoneBase = 55_680_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cg-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `G1 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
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
    capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
  } as any);
  return id;
}
async function tool(integrationId: string, name: string, capability: string, properties: string[], required: string[], status = "AUTHORIZED", protocol = "HTTP") {
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name, capability, access: ["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? "READ" : "WRITE", status, inputSchemaSha256: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), ...(status === "AUTHORIZED" ? { authorizedBy: owner.id, authorizedAt: new Date() } : {}),
    operation: { protocol, inputSchema: { type: "object", properties: Object.fromEntries(properties.map((key) => [key, { type: "string" }])), required } },
  } as any);
}

const owner = await account("owner");
const stranger = await account("stranger");
const shopOwner = await account("shop-owner");
const rides = await business(owner, "نقليات الأمانة", "TRANSPORT");

await test("G1-01 pure: inputs from argument names; the kind from tool names, then the category", () => {
  assert.equal(slotOf("pickup_address"), "ORIGIN");
  assert.equal(slotOf("dropoff"), "DESTINATION");
  assert.equal(slotOf("passengers"), "PARTY_SIZE");
  assert.equal(slotOf("scheduledAt"), "TIME");
  assert.equal(slotOf("quantity"), "QUANTITY");
  assert.equal(slotOf("zzz"), null);
  assert.equal(suggestKindHint(["requestRide", "trackTrip"], "retail"), "RIDE");
  assert.equal(suggestKindHint(["createShipment"], null), "DELIVERY");
  assert.equal(suggestKindHint([], "restaurant"), "FOOD");
  assert.equal(suggestKindHint([], "unknown"), "OTHER");
  const offers = offersFromTools([
    { name: "quote", capability: "READ", operation: { inputSchema: { properties: { from: {}, to: {} }, required: ["from", "to"] } } },
    { name: "book", capability: "BOOK", operation: { inputSchema: { properties: { from: {}, to: {}, when: {}, passengers: {} }, required: ["from", "to"] } } },
    { name: "bad", capability: "NOT_A_CAPABILITY", operation: {} },
  ]);
  assert.deepEqual(offers.map((offer) => offer.capability), ["BOOK", "READ"]);
  assert.deepEqual(offers.find((offer) => offer.capability === "BOOK")?.inputs, ["ORIGIN", "DESTINATION", "TIME", "PARTY_SIZE"]);
  assert.deepEqual(offers.find((offer) => offer.capability === "BOOK")?.requiredInputs, ["ORIGIN", "DESTINATION"]);
  assert.equal(kindFromWords("نوع نشاطي توصيل وشحن"), "DELIVERY");
  assert.equal(kindFromWords("نوع نشاطي أخرى"), "OTHER");
  assert.equal(kindFromWords("نوع نشاطي فضاء"), null);
  assert.equal(kindFromWords("مرحبا"), undefined);
});


await test("G1-02 offers come only from authorized tools of verified bindings with granted capabilities", async () => {
  const live = await binding(rides, ["READ", "BOOK", "TRACK"]);
  await tool(live, "quoteRide", "READ", ["pickup", "dropoff"], ["pickup", "dropoff"]);
  await tool(live, "requestRide", "BOOK", ["pickup", "dropoff", "passengers", "time"], ["pickup", "dropoff"]);
  await tool(live, "trackTrip", "TRACK", ["tripId"], []);
  await tool(live, "cancelTrip", "CANCEL", ["tripId"], []); // capability not granted
  await tool(live, "rateDriver", "UPDATE", ["tripId"], [], "DISCOVERED"); // not authorized
  const pending = await binding(rides, ["MESSAGE"], { lifecycle: "AUTHORIZED" });
  await tool(pending, "messageDriver", "MESSAGE", ["text"], []); // binding not verified
  const profile = await connectCapabilityProfile(rides.partnerId);
  assert.ok(profile);
  assert.deepEqual(profile!.offers.map((offer) => offer.capability), ["BOOK", "READ", "TRACK"]);
  assert.deepEqual(profile!.offers.find((offer) => offer.capability === "BOOK")!.requiredInputs, ["ORIGIN", "DESTINATION"]);
  assert.equal(profile!.websiteOnly, false);
  assert.equal(profile!.kindHint.kind, "RIDE");
  assert.equal(profile!.kindHint.source, "SUGGESTED");
  assert.equal(profile!.grantsNothing, true);
  assert.ok((await marketCapabilityProfiles("JO")).some((item) => item.partnerId === rides.partnerId));
  assert.equal(JSON.stringify(profile).includes("pickup"), false, "argument names stay inside: only generic inputs");
});

await test("G1-03 website only reads services and prices; a manual link adds requests", async () => {
  const shop = await business(shopOwner, "حلويات السعادة", "RESTAURANT");
  const feed = await binding(shop, ["READ"], { lifecycle: "SUSPENDED" });
  await db.insert(connectOffers).values({
    id: randomUUID(), partnerId: shop.partnerId, integrationId: feed, externalId: "k1", kind: "PRODUCT", title: "كنافة", description: "كنافة", categoryId: "food",
    availability: "AVAILABLE", targetPath: "/k1", sourceVersion: 1, sourceCheckedAt: new Date(), payloadDigest: "0".repeat(64),
  } as any);
  let profile = (await connectCapabilityProfile(shop.partnerId))!;
  assert.equal(profile.websiteOnly, true);
  assert.deepEqual(profile.offers.map((offer) => [offer.capability, offer.via]), [["READ", "WEBSITE"]]);
  assert.equal(profile.kindHint.kind, "FOOD");
  const manual = await binding(shop, ["CREATE"], { kind: "WEBSITE" });
  await tool(manual, "placeRequest", "CREATE", ["details", "quantity"], ["details"], "AUTHORIZED", "MANUAL");
  profile = (await connectCapabilityProfile(shop.partnerId))!;
  assert.equal(profile.websiteOnly, true, "a manual link is not a system connection");
  assert.deepEqual(profile.offers.map((offer) => [offer.capability, offer.via]), [["READ", "WEBSITE"], ["CREATE", "MANUAL_LINK"]]);
});

await test("G1-04 the owner's card; the owner confirms or changes the hint; a stranger cannot", async () => {
  const card = await turn(owner, "ملف قدرات نشاطي");
  assert.match(card, /الحجز/u, card.slice(0, 600));
  assert.match(card, /نقل أشخاص/u);
  assert.match(card, /لا يمنح أي صلاحية/u);
  await assert.rejects(setConnectKindHint(stranger.id, rides.partnerId, "FOOD"), /النشاط غير موجود/u);
  await assert.rejects(setConnectKindHint(owner.id, rides.partnerId, "SPACESHIP"), /نوع غير معروف/u);
  const changed = await turn(owner, "نوع نشاطي توصيل");
  assert.match(changed, /توصيل وشحن/u, changed.slice(0, 600));
  const profile = (await connectCapabilityProfile(rides.partnerId))!;
  assert.deepEqual([profile.kindHint.kind, profile.kindHint.source, profile.kindHint.suggested], ["DELIVERY", "OWNER", "RIDE"]);
  assert.deepEqual(profile.offers.map((offer) => offer.capability), ["BOOK", "READ", "TRACK"], "the hint changes no offer");
  const strangerCard = await turn(stranger, "ملف قدرات نشاطي");
  assert.doesNotMatch(strangerCard, /نقليات الأمانة/u, "a stranger never sees another business's profile");
});

server.close();
await pool.end();
