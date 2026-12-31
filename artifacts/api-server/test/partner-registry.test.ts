/**
 * Item 5, Jassim Partner Network (DINAR_PARTNER_REGISTRY). Disposable local PostgreSQL only; no provider,
 * no network, no model.
 *
 *  PR-01 pure: the level comes from evidence only; a listed brand never reads above LISTED; claims follow
 *        the level («تم» only after the partner's own status); words become kinds, order types, areas.
 *  PR-02 Connect partners: catalog only → CONNECTED, manual link → OPERATIONAL (manual confirmation),
 *        create+track+cancel tools → INTEGRATED, not approved → under review.
 *  PR-03 a listed brand: only an active admin adds it, with a plain https address; it shows as LISTED.
 *  PR-04 passenger transport: hidden from customers until an admin verifies licence and insurance; the
 *        owner declares, a stranger cannot, a non-admin cannot review; with the flag off nothing changes.
 *  PR-05 a company in Jassim's drivers system reads OPERATIONAL once approved; its owner sets its facts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectPartners, connectSites, connectTools, db, driverProfiles, partnerRegistryEntries, pool, users } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { marketCapabilityProfiles } from "../src/connect/capability-profile";
import {
  addListedPartner, areasOf, claimsFor, connectPartnerView, declareRide, driverPartnerView, levelFromEvidence, marketRegistry, methodsFromEvidence, officialUrlOf,
  orderTypesOf, reviewRide, serviceKindsOf, statusClaim, updateRegistryFacts, withRideAccreditation, type PartnerEvidence,
} from "../src/connect/partner-registry";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_PARTNER_REGISTRY = "true";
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
type Actor = { id: string; cookie: string };
const phoneBase = 55_710_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pr-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `PR ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function business(_: Actor, name: string, categoryKey: string, status = "APPROVED") {
  const owner = await account(`b-${name}`);
  const businessId = randomUUID();
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: owner.id, marketId: "JO", displayName: name, normalizedName: `${name}-${businessId}`, categoryKey: categoryKey.toUpperCase(), idempotencyKey: `pr-${businessId}` } as any);
  const partnerId = randomUUID();
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status } as any);
  const siteId = randomUUID();
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `pr-${partnerId.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  return { partnerId, siteId, owner };
}
async function binding(b: { partnerId: string; siteId: string }, granted: string[], kind = "API") {
  const id = randomUUID();
  await db.insert(connectIntegrations).values({
    id, partnerId: b.partnerId, siteId: b.siteId, name: `pr-${id.slice(0, 6)}`, kind, mode: "LIVE", status: "APPROVED", lifecycle: "VERIFIED",
    capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted },
  } as any);
  return id;
}
async function tool(integrationId: string, authorizedBy: string, name: string, capability: string, protocol = "HTTP") {
  await db.insert(connectTools).values({
    id: randomUUID(), integrationId, name, capability, access: ["READ", "SEARCH", "TRACK", "OBSERVE"].includes(capability) ? "READ" : "WRITE", status: "AUTHORIZED", inputSchemaSha256: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), authorizedBy, authorizedAt: new Date(),
    operation: { protocol, inputSchema: { type: "object", properties: { details: { type: "string" } }, required: [] } },
  } as any);
}

const owner = await account("owner");
const stranger = await account("stranger");
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));

await test("PR-01 pure: level from evidence, claims by level, words to facts", () => {
  const e = (patch: Partial<PartnerEvidence>): PartnerEvidence => ({ source: "CONNECT", approved: true, catalogFromSource: false, requestPath: "NONE", statusPath: "NONE", cancelPath: "NONE", ...patch });
  assert.equal(levelFromEvidence(e({ approved: false, catalogFromSource: true })), null);
  assert.equal(levelFromEvidence(e({})), "LISTED");
  assert.equal(levelFromEvidence(e({ catalogFromSource: true })), "CONNECTED");
  assert.equal(levelFromEvidence(e({ requestPath: "MANUAL", statusPath: "MANUAL", cancelPath: "MANUAL" })), "OPERATIONAL");
  assert.equal(levelFromEvidence(e({ requestPath: "TOOL", statusPath: "MANUAL" })), "OPERATIONAL");
  assert.equal(levelFromEvidence(e({ requestPath: "TOOL", statusPath: "TOOL", cancelPath: "TOOL" })), "INTEGRATED");
  // A request path with no way back is not operational: Jassim could never say it was accepted.
  assert.equal(levelFromEvidence(e({ requestPath: "TOOL", catalogFromSource: true })), "CONNECTED");
  // A listed brand stays LISTED whatever else is claimed for it.
  assert.equal(levelFromEvidence(e({ source: "LISTED", catalogFromSource: true, requestPath: "TOOL", statusPath: "TOOL", cancelPath: "TOOL" })), "LISTED");
  assert.equal(levelFromEvidence(e({ source: "JASSIM_DRIVERS" })), "OPERATIONAL");
  assert.deepEqual(methodsFromEvidence(e({ source: "LISTED" })), ["OFFICIAL_REDIRECT"]);
  assert.deepEqual(methodsFromEvidence(e({ requestPath: "MANUAL", statusPath: "MANUAL", catalogFromSource: true })), ["MANUAL_CONFIRMATION", "CATALOG_IMPORT"]);
  assert.ok(!methodsFromEvidence(e({ requestPath: "TOOL", statusPath: "TOOL", cancelPath: "TOOL" })).includes("WEBHOOK"), "a webhook is never claimed: it does not move a status yet");

  assert.equal(claimsFor("LISTED").sendsRequests, false);
  assert.equal(claimsFor("LISTED").redirectOnly, true);
  assert.equal(claimsFor("CONNECTED").showsPrices, true);
  assert.equal(claimsFor("CONNECTED").sendsRequests, false);
  assert.equal(claimsFor(null).showsCatalog, false);
  assert.equal(statusClaim("LISTED", "طلبات", { kind: "SENT", receiptId: "r1" }), null);
  assert.equal(statusClaim("CONNECTED", "س", { kind: "ACCEPTED", partnerStatus: "ACCEPTED" }), null);
  assert.equal(statusClaim("OPERATIONAL", "السهم", { kind: "SENT" }), null, "no receipt, no «أُرسل»");
  assert.match(statusClaim("OPERATIONAL", "السهم", { kind: "SENT", receiptId: "r1" })!, /ينتظر قبوله/u);
  assert.equal(statusClaim("OPERATIONAL", "السهم", { kind: "ACCEPTED", partnerStatus: "SENT" }), null, "no acceptance from the partner, no «قبل»");
  assert.match(statusClaim("INTEGRATED", "السهم", { kind: "ACCEPTED", partnerStatus: "ACCEPTED" })!, /قبل/u);

  assert.deepEqual(serviceKindsOf("نقل ركاب"), ["RIDE"]);
  assert.deepEqual(serviceKindsOf("توصيل طرود وطعام"), ["DELIVERY", "FOOD"]);
  assert.deepEqual(orderTypesOf("طعام، طرود وهواتف مستعملة وأثاث"), ["FOOD", "USED_PHONE", "FURNITURE", "PARCELS"]);
  assert.deepEqual(areasOf("عمان، الزرقاء و إربد"), ["عمان", "الزرقاء", "إربد"]);
  assert.deepEqual(areasOf("وادي السير"), ["وادي السير"]);
  assert.equal(officialUrlOf("https://www.example.com/jo"), "https://www.example.com/jo");
  assert.equal(officialUrlOf("http://www.example.com"), null);
  assert.equal(officialUrlOf("https://www.example.com/?ref=x"), null);
  assert.equal(officialUrlOf("https://user:p@example.com"), null);
});

await test("PR-02 Connect partners read their level from bindings and tools", async () => {
  const catalog = await business(owner, "متجر الكتالوج", "retail");
  await tool(await binding(catalog, ["READ"]), catalog.owner.id, "listProducts", "READ");
  const manual = await business(owner, "توصيل السهم", "delivery");
  await tool(await binding(manual, ["CREATE"], "WEBSITE"), manual.owner.id, "placeRequest", "CREATE", "MANUAL");
  const full = await business(owner, "شحن النظام", "delivery");
  const api = await binding(full, ["CREATE", "TRACK", "CANCEL"]);
  for (const [name, cap] of [["createShipment", "CREATE"], ["trackShipment", "TRACK"], ["cancelShipment", "CANCEL"]]) await tool(api, full.owner.id, name!, cap!);
  const pending = await business(owner, "قيد المراجعة", "delivery", "PENDING_REVIEW");

  const one = await connectPartnerView(catalog.partnerId);
  assert.equal(one?.level, "CONNECTED");
  assert.deepEqual(one?.methods, ["CATALOG_IMPORT"]);
  const two = await connectPartnerView(manual.partnerId);
  assert.equal(two?.level, "OPERATIONAL");
  assert.deepEqual(two?.methods, ["MANUAL_CONFIRMATION"]);
  assert.deepEqual(two?.serviceKinds, ["DELIVERY"], "the confirmed or suggested kind until the owner names its own");
  assert.equal(two?.nextSteps.length, 1);
  const three = await connectPartnerView(full.partnerId);
  assert.equal(three?.level, "INTEGRATED");
  assert.deepEqual(three?.methods, ["API"]);
  assert.deepEqual(three?.nextSteps, []);
  const four = await connectPartnerView(pending.partnerId);
  assert.equal(four?.level, null);
  assert.equal(four?.accreditation, "PENDING_REVIEW");
  assert.equal(four?.claims.showsCatalog, false);

  // The owner states facts; a stranger's attempt reads as not found and writes nothing.
  await updateRegistryFacts(manual.owner.id, { partnerId: manual.partnerId }, { orderTypes: ["PARCELS", "FOOD", "NOT_A_TYPE" as any], areas: ["عمان", "الزرقاء"], policies: { cancellation: "مجاني قبل الاستلام" }, serviceKinds: ["DELIVERY", "RIDE"] });
  const after = await connectPartnerView(manual.partnerId);
  assert.deepEqual(after?.orderTypes, ["PARCELS", "FOOD"]);
  assert.deepEqual(after?.areas, ["عمان", "الزرقاء"]);
  assert.equal(after?.policies.cancellation, "مجاني قبل الاستلام");
  assert.deepEqual(after?.serviceKinds, ["DELIVERY"], "passenger transport is never set as a plain fact");
  await assert.rejects(updateRegistryFacts(stranger.id, { partnerId: manual.partnerId }, { areas: ["إربد"] }), (error: any) => error.status === 404);
  assert.deepEqual((await connectPartnerView(manual.partnerId))?.areas, ["عمان", "الزرقاء"]);
  // The level is evidence, never a fact anyone can write.
  assert.equal(after?.level, "OPERATIONAL");
});

await test("PR-03 a listed brand: admin only, official https address, LISTED", async () => {
  await assert.rejects(addListedPartner(owner.id, "JO", { name: "طلبات", officialUrl: "https://www.example-talabat.test/jo" }), (error: any) => error.status === 404);
  await assert.rejects(addListedPartner(admin.id, "JO", { name: "طلبات", officialUrl: "https://www.example-talabat.test/jo?utm=1" }), (error: any) => error.status === 400);
  const added = await addListedPartner(admin.id, "JO", { name: "طلبات", officialUrl: "https://www.example-talabat.test/jo", serviceKinds: ["FOOD", "DELIVERY", "RIDE"], areas: ["عمان"] });
  assert.equal(added.level, "LISTED");
  const registry = await marketRegistry("JO");
  const listed = registry.find((row) => row.entryId === added.entryId);
  assert.equal(listed?.level, "LISTED");
  assert.equal(listed?.claims.redirectOnly, true);
  assert.equal(listed?.claims.sendsRequests, false);
  assert.deepEqual(listed?.serviceKinds, ["FOOD", "DELIVERY"], "a listed brand cannot carry passenger transport");
  assert.equal(listed?.officialUrl, "https://www.example-talabat.test/jo");
  // Integrated partners come before listed ones.
  const levels = registry.map((row) => row.level);
  assert.ok(levels.indexOf("INTEGRATED") < levels.indexOf("LISTED"));
});

await test("PR-04 passenger transport waits for licence and insurance review", async () => {
  const taxi = await business(owner, "تكسي الأمانة", "transport");
  await tool(await binding(taxi, ["BOOK"]), taxi.owner.id, "requestRide", "BOOK");
  const shown = async () => (await withRideAccreditation(await marketCapabilityProfiles("JO"))).some((profile) => profile.partnerId === taxi.partnerId);
  process.env.DINAR_PARTNER_REGISTRY = "false";
  assert.equal(await shown(), true, "flag off: nothing changes");
  process.env.DINAR_PARTNER_REGISTRY = "true";
  assert.equal(await shown(), false, "not declared: hidden");
  await assert.rejects(declareRide(taxi.owner.id, { partnerId: taxi.partnerId }, { licenceRef: "", insuranceRef: "INS-1" }), (error: any) => error.status === 400);
  await assert.rejects(declareRide(stranger.id, { partnerId: taxi.partnerId }, { licenceRef: "LIC-1", insuranceRef: "INS-1" }), (error: any) => error.status === 404);
  const declared = await declareRide(taxi.owner.id, { partnerId: taxi.partnerId }, { licenceRef: "LIC-77", insuranceRef: "INS-88" });
  assert.equal(declared.rideStatus, "PENDING");
  assert.equal(await shown(), false, "pending: still hidden");
  await assert.rejects(reviewRide(taxi.owner.id, declared.entryId, "VERIFIED"), (error: any) => error.status === 404);
  await reviewRide(admin.id, declared.entryId, "VERIFIED");
  assert.equal(await shown(), true, "verified: offered");
  const view = await connectPartnerView(taxi.partnerId);
  assert.equal(view?.ride.offeredToCustomers, true);
  assert.ok(view?.orderTypes.includes("PASSENGERS"));
  await reviewRide(admin.id, declared.entryId, "SUSPENDED");
  assert.equal(await shown(), false, "suspended: hidden again");
  await assert.rejects(reviewRide(admin.id, declared.entryId, "VERIFIED"), (error: any) => error.status === 409, "a suspended one is declared again before a new review");
  // The database refuses a verified ride without its references and reviewer, whatever path writes it.
  await assert.rejects(db.update(partnerRegistryEntries).set({ rideStatus: "VERIFIED", rideReviewedBy: null }).where(eq(partnerRegistryEntries.id, declared.entryId)));
});

await test("PR-05 a company in Jassim's drivers system is operational once approved", async () => {
  const driverId = randomUUID();
  await db.insert(driverProfiles).values({ id: driverId, userId: owner.id, marketId: "JO", status: "PENDING_VERIFICATION", companyName: "السهم للتوصيل", serviceCity: "عمان" } as any);
  assert.equal((await driverPartnerView(driverId))?.level, null);
  await db.update(driverProfiles).set({ status: "APPROVED" }).where(eq(driverProfiles.id, driverId));
  const view = await driverPartnerView(driverId);
  assert.equal(view?.level, "OPERATIONAL");
  assert.deepEqual(view?.methods, ["MANUAL_CONFIRMATION"]);
  assert.equal(view?.name, "السهم للتوصيل");
  assert.deepEqual(view?.areas, ["عمان"]);
  await updateRegistryFacts(owner.id, { driverProfileId: driverId }, { orderTypes: ["DOCUMENTS"], areas: ["عمان", "السلط"] });
  assert.deepEqual((await driverPartnerView(driverId))?.areas, ["عمان", "السلط"]);
  await assert.rejects(updateRegistryFacts(stranger.id, { driverProfileId: driverId }, { areas: ["العقبة"] }), (error: any) => error.status === 404);
  assert.ok((await marketRegistry("JO")).some((row) => row.subject.kind === "JASSIM_DRIVERS" && row.name === "السهم للتوصيل"));
});

server.close();
await pool.end();
