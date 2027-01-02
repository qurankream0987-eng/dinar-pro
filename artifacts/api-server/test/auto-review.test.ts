/**
 * Approval by code and «ما ينتظرني» (DINAR_AUTO_REVIEW). Disposable local PostgreSQL only; no provider,
 * no network, no model, no payment.
 *
 *  AR-01 flag off: a report withdraws nothing, a driver and a business wait, the phrase is not answered.
 *  AR-02 a report withdraws the listing at once; the admin restores it from the chat; once cleared, a
 *        second report only queues. Keeping it down records the admin. Nobody else may decide.
 *  AR-03 the word filter: a clean listing's ad is approved by code, an insulting one waits.
 *  AR-04 a parcel driver is approved on submission; passenger transport still waits for the admin.
 *  AR-05 a complete business application is registered, not «موثّق»; a taken name and bad words wait.
 *  AR-06 a Connect partner with a proven site needs no review; one an admin rejected still does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessProfiles, businessVerificationDocuments, connectIntegrations, connectPartners, connectSites, db, driverProfiles, marketplaceReports, moderationAudit, moderationReasonCodes, offers, pool, users } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { executeWaitingTurn, waitingIntentOf } from "../src/ai/waiting-turn";
import { approveCleanCreative, gateListingCreative } from "../src/ai/task-session/ads-creative-gate";
import { declareRide } from "../src/connect/partner-registry";
import { createConnectIntegration, submitConnectPartner } from "../src/connect/partners";
import { publicBusiness, submitBusinessForReview } from "../src/lib/business-profiles";
import { ensureDriverDraft, submitDriverProfile } from "../src/lib/driver";
import { marketFor } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_SITE_REVIEW = "true";
process.env.DINAR_PARTNER_REGISTRY = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
const on = () => { process.env.DINAR_AUTO_REVIEW = "on"; };
const off = () => { delete process.env.DINAR_AUTO_REVIEW; };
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
  const password = `Pr-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AR ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}

const market = await marketFor({ actor: { activeMarketId: "JO" } });
const seller = await account("seller");
const buyer = await account("buyer");
const second = await account("second");
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
const [reason] = (await db.select().from(moderationReasonCodes).where(eq(moderationReasonCodes.isActive, true))).filter((row) => row.targetTypes.includes("LISTING"));
const [sample] = await db.select().from(offers).where(and(eq(offers.marketId, "JO"), eq(offers.status, "PUBLISHED"))).limit(1);

async function listing(title = "كرسي خشبي بحالة جيدة", description = "كرسي مريح للمكتب") {
  const id = randomUUID();
  await db.insert(offers).values({ ...sample!, id, sellerId: seller.id, data: { ...sample!.data, title, description } } as any);
  return id;
}
const statusOf = async (id: string) => (await db.select({ status: offers.status }).from(offers).where(eq(offers.id, id)))[0]!.status;
const report = (targetId: string, who: Actor) => request("/reports", "POST", { targetType: "LISTING", targetId, reasonCode: reason!.code }, who.cookie);
const say = (actorId: string, message: string) => executeWaitingTurn({ actorId, marketId: "JO", message });
const buttons = (turn: any): string[] => turn.result.displaySurface.sections.flatMap((section: any) => (section.type === "actions" ? section.items.map((item: any) => item.message ?? item.path) : []));

async function applicant(name: string, description = "") {
  const owner = await account(`o-${name}`);
  const id = randomUUID();
  await db.insert(businessProfiles).values({
    id, ownerUserId: owner.id, marketId: "JO", displayName: name, normalizedName: name, categoryKey: "SHOP", description, idempotencyKey: `ar-${id}`, verificationStatus: "DOCUMENTS_REQUIRED",
    legalName: "مؤسسة الاختبار", legalForm: "SOLE_PROPRIETORSHIP", registrationNumberSha256: randomUUID().replace(/-/g, "").repeat(2), registrationNumberLast4: "1234", address: { city: "عمان" },
  } as any);
  for (const kind of ["COMMERCIAL_REGISTRATION", "COMMERCIAL_LICENSE", "MUNICIPALITY_LICENSE", "OWNER_IDENTITY"]) {
    const doc = randomUUID();
    await db.insert(businessVerificationDocuments).values({ id: doc, businessId: id, ownerUserId: owner.id, kind, objectPath: `/objects/business-documents/${owner.id}/${doc}`, contentType: "application/pdf", sizeBytes: 600, status: "UPLOADED", idempotencyKey: `doc-${doc}` } as any);
  }
  return { owner, id, submit: () => submitBusinessForReview(owner.id, market, id) };
}
async function driver(label: string) {
  const who = await account(label);
  await db.update(users).set({ phoneVerified: true }).where(eq(users.id, who.id));
  const draft = await ensureDriverDraft({ userId: who.id, market, vehicleType: "CAR", serviceCity: "عمان" } as any);
  const profile = (await db.select().from(driverProfiles).where(eq(driverProfiles.userId, who.id)))[0] ?? (draft as any);
  return { who, submitted: await submitDriverProfile({ userId: who.id, market, profileId: profile.id }) };
}
const dns = { lookup: async () => [{ address: "93.184.216.34", family: 4 }], resolveTxt: async () => [] };
let integration = "";
async function partner(name: string, status = "DRAFT") {
  const a = await applicant(name);
  const id = randomUUID();
  await db.insert(connectPartners).values({ id, businessId: a.id, marketId: "JO", status } as any);
  await db.insert(connectSites).values({ id: randomUUID(), partnerId: id, hostname: `ar-${id.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  await submitConnectPartner(a.owner.id, market as any, id, dns);
  const [site] = await db.select({ id: connectSites.id }).from(connectSites).where(eq(connectSites.partnerId, id));
  const request = await createConnectIntegration(a.owner.id, market as any, id, { siteId: site!.id, kind: "WEBSITE", name: "منتجات الصفحة", websiteCategoryId: "other", capabilities: ["CATALOG_READ"], mode: "SIMULATION_ONLY", allowedPathPrefixes: ["/"] }, dns);
  const [stored] = await db.select().from(connectIntegrations).where(eq(connectIntegrations.id, request.id));
  assert.equal(stored!.status === "APPROVED" && stored!.approvedRevision === stored!.revision, request.status === "APPROVED");
  integration = request.status;
  return (await db.select({ status: connectPartners.status }).from(connectPartners).where(eq(connectPartners.id, id)))[0]!.status;
}

await test("AR-01 with the flag off nothing changes", async () => {
  off();
  const id = await listing();
  assert.equal((await report(id, buyer)).status, 201);
  assert.equal(await statusOf(id), "PUBLISHED");
  assert.equal((await driver("d-off")).submitted.status, "PENDING_VERIFICATION");
  assert.equal((await (await applicant("متجر بلا مفتاح")).submit()).verificationStatus, "PENDING_REVIEW");
  assert.equal(await partner("شريك بلا مفتاح"), "PENDING_REVIEW");
  assert.equal(await say(admin.id, "ما ينتظرني"), null);
  await db.update(marketplaceReports).set({ status: "ACTIONED", resolvedBy: admin.id, resolvedAt: new Date() }).where(eq(marketplaceReports.status, "OPEN"));
});

await test("AR-02 a report withdraws at once and the admin decides in the chat", async () => {
  on();
  for (const words of ["ما ينتظرني", "جاسم شو بينتظرني؟", "اعرض لي ما ينتظرني", "ايش ينتظر موافقتي", "الأمور التي تنتظرني"]) assert.equal(waitingIntentOf(words)?.kind, "LIST", words);
  for (const words of ["ما ينتظرني في عمان من مطاعم", "طلبي ينتظر", "انتظرني"]) assert.equal(waitingIntentOf(words), undefined, words);
  const id = await listing("طاولة سفرة");
  assert.equal((await report(id, buyer)).status, 201);
  assert.equal(await statusOf(id), "MODERATION_HIDDEN");
  assert.equal(await say(buyer.id, "ما ينتظرني"), null, "only an administrator has this card");
  const card = await say(admin.id, "ما ينتظرني");
  const text = JSON.stringify(card);
  assert.match(text, /طاولة سفرة/);
  assert.match(text, /مسحوب حتى تقرر/);
  const [restore] = buttons(card);
  assert.match(restore!, /^أعد الإعلان معروضا /);
  assert.equal(await say(seller.id, restore!), null);
  assert.equal(await statusOf(id), "MODERATION_HIDDEN");
  await say(admin.id, restore!);
  assert.equal(await statusOf(id), "PUBLISHED");
  assert.match((await say(admin.id, restore!))!.result.prompt!, /لم يتغير شيء/);
  assert.equal((await report(id, second)).status, 201);
  assert.equal(await statusOf(id), "PUBLISHED", "a cleared listing is not taken down by another report");

  const bad = await listing("ساعة مقلدة");
  await report(bad, buyer);
  await report(bad, second);
  const keep = buttons(await say(admin.id, "ما ينتظرني")).find((message) => message.startsWith("أبق") && message.includes("مسحوبا"));
  const open = await db.select({ id: marketplaceReports.id }).from(marketplaceReports).where(and(eq(marketplaceReports.targetId, bad), eq(marketplaceReports.status, "OPEN")));
  assert.ok(keep);
  await say(admin.id, `أبق الإعلان مسحوبا ${open[0]!.id}`);
  assert.equal(await statusOf(bad), "MODERATION_HIDDEN");
  assert.equal((await db.select().from(marketplaceReports).where(and(eq(marketplaceReports.targetId, bad), eq(marketplaceReports.status, "ACTIONED")))).length, 1);
  const trail = await db.select().from(moderationAudit).where(and(eq(moderationAudit.targetId, bad), eq(moderationAudit.action, "LISTING_HIDE")));
  assert.ok(trail.some((row) => row.actorRole === "SYSTEM") && trail.some((row) => row.actorId === admin.id));

  // The admin page decides the same withdrawn listing without an error.
  const third = await listing("مكتبة");
  const made = await report(third, buyer);
  assert.equal((await request(`/admin/reports/${made.data.report.id}/resolve`, "POST", { decision: "ACTION", action: "HIDE_LISTING", reason: "مخالف" }, admin.cookie)).status, 200);
  const fourth = await listing("كنبة");
  const again = await report(fourth, buyer);
  assert.equal((await request(`/admin/reports/${again.data.report.id}/resolve`, "POST", { decision: "DISMISS", reason: "سليم" }, admin.cookie)).status, 200);
  assert.equal(await statusOf(fourth), "PUBLISHED");
});

await test("AR-03 the word filter decides a paid ad", async () => {
  const creative = (id: string, title: string) => {
    const gate = gateListingCreative({ campaignId: id, advertiserId: seller.id, slot: null, origin: "https://jassimai.com", listing: { id, data: { title, imageUrl: "https://jassimai.com/img/x.jpg" } } });
    assert.ok(gate.ok);
    return gate.review;
  };
  const clean = await listing("كرسي خشبي");
  assert.equal((await approveCleanCreative("JO", clean, creative(clean, "كرسي خشبي"))).state, "APPROVED");
  const rude = await listing("كرسي خشبي", "يا حرامي يا نصاب");
  assert.equal((await approveCleanCreative("JO", rude, creative(rude, "كرسي خشبي"))).state, "SUBMITTED");
  off();
  assert.equal((await approveCleanCreative("JO", clean, creative(clean, "كرسي خشبي"))).state, "SUBMITTED");
  on();
});

await test("AR-04 parcels by code, passengers by a person", async () => {
  const { who, submitted } = await driver("d-on");
  assert.equal(submitted.status, "APPROVED");
  await declareRide(who.id, { driverProfileId: submitted.id }, { licenceRef: "LIC-100", insuranceRef: "INS-200" });
  const card = await say(admin.id, "ما ينتظرني");
  assert.ok(buttons(card).some((message) => message.startsWith("اعتمد نقل الركاب ")));
  assert.match(JSON.stringify(card), /LIC-100/);
});

await test("AR-05 a business is registered by code and never called verified", async () => {
  const one = await applicant("متجر الزاوية", "أدوات منزلية");
  const view = await one.submit();
  assert.equal(view.verificationStatus, "VERIFIED");
  assert.equal(view.statusLabel, "نشاط مسجّل");
  assert.ok(view.documents.every((doc: any) => doc.status === "UPLOADED"), "no document is marked accepted");
  await db.update(businessProfiles).set({ publicationStatus: "PUBLISHED", contact: { phone: "+962790000123", phoneVisibility: "PUBLIC", phonePublicConsentAt: new Date().toISOString() }, photos: ["https://jassimai.com/img/x.jpg"] } as any).where(eq(businessProfiles.id, one.id));
  const shown = await publicBusiness(one.id);
  assert.deepEqual([shown.verified, shown.verifiedLabel], [false, "نشاط مسجّل"]);
  assert.equal((await (await applicant("متجر الزاوية")).submit()).verificationStatus, "PENDING_REVIEW", "a taken name waits for a person");
  assert.equal((await (await applicant("متجر آخر", "يا حرامي")).submit()).verificationStatus, "PENDING_REVIEW");
});

await test("AR-06 Connect needs no review, unless an admin refused it before", async () => {
  assert.equal(await partner("شريك جديد"), "APPROVED");
  assert.equal(integration, "APPROVED");
  assert.equal(await partner("شريك مرفوض", "REJECTED"), "PENDING_REVIEW");
  assert.equal(integration, "PENDING_REVIEW");
});

server.close();
await pool.end();
