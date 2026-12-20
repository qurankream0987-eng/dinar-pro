/**
 * Contact-first release — acceptance against the real HTTP app, a disposable loopback PostgreSQL
 * database and the real conversation runtime (model calls blocked).
 *
 * Covers: the mandatory image + consented phone on every publication path that is reachable here
 * (seller REST create, RESUME, business publication), hiding of legacy records at read time,
 * multiple images/phones, consent withdrawal, «تواصل مع البائع» (REST and conversation), the
 * absence of any cart/checkout/payment in the default mode, the two-party sale confirmation
 * (matching, conflicting, unanswered, IDOR), optional driver discovery, complementary suggestions
 * and conversational continuity after a card interaction.
 *
 * Driver approval is written directly (a reviewer's APPROVED row), as the F4 onboarding and admin
 * review flow has its own suite; everything after it is the product.
 */
import { localObjectStorage } from "./local-object-storage"; // uploads need the loopback object storage before the app
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import app from "../src/app";
import { db, driverProfiles, markets, offers, pool, saleReports, users } from "@workspace/db";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import { CONVERSATION_SURFACE_TOKENS, CONVERSATION_SURFACE_REGISTRY } from "@workspace/api-zod/conversation-runtime";
import { ENTITY_KINDS, ENTITY_KIND_SPECS } from "@workspace/api-zod/entity-card";
import { resolveMarket } from "../src/lib/markets";
import { createBusinessDraft, getOwnBusiness, setBusinessPublication, updateBusinessProfile } from "../src/lib/business-profiles";
import { businessProfiles } from "@workspace/db";
import { complementRulesFor } from "../src/lib/complements";
import { commerceMode } from "../src/lib/commerce-mode";
import { composeCard } from "../src/lib/card-engine";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import { directResultIds } from "../src/lib/complements";
import { isSaleConfirmationListRequest, withArabicOrdinal } from "../src/ai/contact-first-turns";
import { businessDirectoryRequest } from "../src/lib/business-directory";
import { saleReportStatus } from "../src/lib/seller-contact";
import { auditPublicationRequirements } from "../src/lib/publication-audit";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
delete process.env.BDINAR_COMMERCE_MODE;

const here = import.meta.url.replace("/.test-build/", "/test/");
const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.100.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 55_500_000 + ((Date.now() + process.pid) % 100_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CF-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `CF ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie, phone: `+965${phoneNumber}` };
}

async function turn(actor: Actor | null, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(actor ? { Cookie: actor.cookie } : {}) },
    body: JSON.stringify({ message }),
  });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, raw.slice(0, 400));
  return { payload: complete.assistantMessage.blocks[0]?.payload as Record<string, any>, body: complete.assistantMessage.body as string };
}
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

const IMG = (name: string) => `https://images.example.test/${encodeURIComponent(name)}.jpg`;
const CONSENT = { phone: true, whatsapp: false };
const body = (title: string, price: string, extra: Record<string, unknown> = {}) => ({
  title, description: `وصف ${title} كما أعلنه البائع بالتفصيل`, category: "أخرى", categoryId: "other", area: "عمان", attributes: {},
  unitPrice: price, inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: IMG(title.replace(/\s+/g, "-")), imageUrls: [], contactSharing: CONSENT, ...extra,
});
async function publish(actor: Actor, title: string, price: string, extra: Record<string, unknown> = {}) {
  // Publication requires a photo uploaded to Jassim by the publishing seller (owner decision 2026-12-12).
  const photo = "imageUrl" in extra ? {} : { imageUrl: await uploadListingPhoto(base, actor.cookie) };
  const created = await request("/listings", "POST", body(title, price, { ...photo, ...extra }), actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data as { id: string };
}
async function searchIds(text: string, cookie = buyer.cookie) {
  const found = await request(`/listings?search=${encodeURIComponent(text)}`, "GET", undefined, cookie);
  assert.equal(found.status, 200, found.raw);
  return (found.data as Array<{ id: string }>).map((listing) => listing.id);
}

const surfaceActions = (surface: ComposedSurface) => surface.sections.flatMap((section) =>
  section.type === "actions" ? section.items : section.type === "options" ? section.items.flatMap((item) => item.actions ?? []) : []);

const results: Record<string, "PASS" | "FAIL"> = {};
async function check(id: string, name: string, run: () => Promise<void> | void) {
  await test(`${id} ${name}`, async () => {
    try { await run(); results[id] = "PASS"; } catch (error) { results[id] = "FAIL"; throw error; }
  });
}

const [joRow] = await db.select().from(markets).where(eq(markets.id, "JO"));
const JO = await resolveMarket(joRow!);
const seller = await register("seller");
const buyer = await register("buyer");
const stranger = await register("stranger");
const modelCallsAtStart = getModelGatewayCallCount();

await check("CF-01", "default mode is CONTACT_FIRST; every entity kind requires a public phone", () => {
  assert.equal(commerceMode(), "CONTACT_FIRST");
  assert.equal(commerceMode({ BDINAR_COMMERCE_MODE: "CHECKOUT" } as NodeJS.ProcessEnv), "CHECKOUT");
  for (const kind of ENTITY_KINDS) assert.equal(ENTITY_KIND_SPECS[kind].requiresPublicContact, true, kind);
});

await check("CF-02", "server refuses publication without a real image or without phone consent", async () => {
  const noImage = await request("/listings", "POST", body("جوال بلا صورة", "100", { imageUrl: "", imageUrls: [] }), seller.cookie);
  assert.equal(noImage.status, 409, noImage.raw);
  assert.equal(noImage.data.code, "PUBLICATION_REQUIREMENTS");
  assert.deepEqual(noImage.data.gaps ?? ["IMAGE"], ["IMAGE"]);
  for (const bad of ["http://images.example.test/a.jpg", "javascript:alert(1)", "/uploads/x.jpg", "data:image/png;base64,AAAA"]) {
    const refused = await request("/listings", "POST", body(`صورة غير صالحة ${bad.slice(0, 6)}`, "100", { imageUrl: bad }), seller.cookie);
    assert.ok(refused.status === 409 || refused.status === 400, `${bad}: ${refused.status}`);
  }
  const noConsent = await request("/listings", "POST", body("جوال بلا موافقة", "100", { contactSharing: undefined }), seller.cookie);
  assert.equal(noConsent.status, 409, noConsent.raw);
  assert.equal(noConsent.data.code, "PUBLICATION_REQUIREMENTS");
  const withdrawn = await request("/listings", "POST", body("جوال موافقة مسحوبة", "100", { contactSharing: { phone: false, whatsapp: false } }), seller.cookie);
  assert.equal(withdrawn.status, 409, withdrawn.raw);
  const [count] = await db.select({ id: offers.id }).from(offers).where(and(eq(offers.sellerId, seller.id), eq(offers.status, "PUBLISHED")));
  assert.equal(count, undefined, "nothing was published by the refused attempts");
});

let gallery: { id: string };
let mainPhoto = "";
await check("CF-03", "one image and several images keep their order; up to three phones under one consent", async () => {
  const singlePhoto = await uploadListingPhoto(base, seller.cookie);
  const single = await publish(seller, "شامبو للشعر الجاف", "4.500", { imageUrl: singlePhoto });
  const one = await request(`/listings/${single.id}`, "GET", undefined, buyer.cookie);
  assert.equal(one.status, 200, one.raw);
  assert.equal(one.data.imageUrl, singlePhoto);
  mainPhoto = await uploadListingPhoto(base, seller.cookie);
  gallery = await publish(seller, "جوال سامسونج مستعمل", "180", {
    imageUrl: mainPhoto, imageUrls: [IMG("side"), IMG("back")], extraContactPhones: ["+96555123456", "0791234567"],
  });
  const many = await request(`/listings/${gallery.id}`, "GET", undefined, buyer.cookie);
  assert.equal(many.data.imageUrl, mainPhoto, "main image first");
  assert.deepEqual(many.data.imageUrls, [IMG("side"), IMG("back")], "order preserved");
  const tooMany = await request("/listings", "POST", body("أرقام كثيرة", "5", { extraContactPhones: ["+96555123450", "+96555123451", "+96555123452"] }), seller.cookie);
  assert.equal(tooMany.status, 400, tooMany.raw);
});

await check("CF-04", "«تواصل مع البائع»: guests sign in, owners are told, buyers get consented tel numbers only", async () => {
  assert.equal((await request(`/listings/${gallery.id}/contact`, "POST")).status, 401);
  const own = await request(`/listings/${gallery.id}/contact`, "POST", {}, seller.cookie);
  assert.equal(own.status, 409, own.raw);
  const contact = await request(`/listings/${gallery.id}/contact`, "POST", {}, buyer.cookie);
  assert.equal(contact.status, 200, contact.raw);
  assert.equal(contact.data.phones.length, 3);
  assert.equal(contact.data.phones[0].e164, seller.phone, "the seller's own account number first");
  assert.deepEqual(contact.data.phones.slice(1).map((phone: { e164: string }) => phone.e164), ["+96555123456", "+962791234567"]);
  for (const phone of contact.data.phones) assert.match(phone.e164, /^\+[1-9]\d{6,14}$/);
  assert.equal(contact.data.unitPrice, "180.000", "declared price stays visible");
  assert.deepEqual(contact.data.images, [mainPhoto, IMG("side"), IMG("back")]);
  assert.equal(contact.data.whatsapp, null, "WhatsApp only with its own consent");
  const again = await request(`/listings/${gallery.id}/contact`, "POST", {}, buyer.cookie);
  assert.equal(again.data.saleReportId, contact.data.saleReportId, "one sale question per buyer and listing");
  for (const forbidden of ["orderId", "paymentId", "checkout", "trackingNumber"]) assert.equal(forbidden in contact.data, false, forbidden);
});

await check("CF-05", "no cart, checkout or payment in the default mode; the honest notice says so", async () => {
  const cart = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: gallery.id, quantity: 1 }] }, buyer.cookie);
  assert.equal(cart.status, 409, cart.raw);
  assert.equal(cart.data.code, "CONTACT_FIRST");
  const checkout = await request("/checkout", "POST", { items: [{ listingId: gallery.id, quantity: 1 }], idempotencyKey: randomUUID() }, buyer.cookie);
  assert.equal(checkout.status, 409, checkout.raw);
  assert.equal(checkout.data.code, "CONTACT_FIRST");
  assert.match(checkout.data.error ?? checkout.raw, /لم يُنشأ طلب/u);
});

await check("CF-06", "consent withdrawal hides the listing immediately; the owner sees the gap", async () => {
  const temp = await publish(seller, "سماعة بلوتوث مؤقتة", "20");
  assert.ok((await searchIds("سماعة بلوتوث")).includes(temp.id));
  const current = await request(`/listings/${temp.id}`, "GET", undefined, seller.cookie);
  const revoked = await request(`/listings/${temp.id}`, "PATCH", { ...body("سماعة بلوتوث مؤقتة", "20"), imageUrl: current.data.imageUrl, contactSharing: { phone: false, whatsapp: false }, expectedVersion: current.data.version }, seller.cookie);
  assert.equal(revoked.status, 200, revoked.raw);
  assert.equal((await searchIds("سماعة بلوتوث")).includes(temp.id), false, "hidden from search");
  assert.equal((await request(`/listings/${temp.id}`, "GET", undefined, buyer.cookie)).status, 404, "hidden from buyers");
  assert.equal((await request(`/listings/${temp.id}/contact`, "POST", {}, buyer.cookie)).status, 404, "no number after withdrawal");
  const ownerView = await request(`/listings/${temp.id}`, "GET", undefined, seller.cookie);
  assert.deepEqual(ownerView.data.publicationGaps, ["PHONE"]);
});

await check("CF-07", "legacy records without an image are hidden at read time, not changed; the audit only counts", async () => {
  const legacy = await publish(seller, "كاميرا قديمة بلا صورة", "75");
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, legacy.id));
  // Simulates a record published before the rule (the only way such a row can exist now).
  await db.update(offers).set({ data: { ...(row!.data as Record<string, unknown>), imageUrl: "", imageUrls: [] } }).where(eq(offers.id, legacy.id));
  assert.equal((await searchIds("كاميرا قديمة")).includes(legacy.id), false);
  assert.equal((await request(`/listings/${legacy.id}`, "GET", undefined, buyer.cookie)).status, 404);
  const [after] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, legacy.id));
  assert.equal(after!.status, "PUBLISHED", "status is not rewritten");
  const audit = await auditPublicationRequirements();
  assert.ok(audit.listings.hidden >= 2 && audit.listings.missingImage >= 1 && audit.listings.missingPhone >= 1, JSON.stringify(audit.listings));
  assert.equal(JSON.stringify(audit).includes(seller.phone), false, "audit carries no phone numbers");
  // RESUME of a non-compliant listing is refused by the same rule.
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, legacy.id));
  const resumed = await request(`/listings/${legacy.id}/status`, "PATCH", { action: "RESUME" }, seller.cookie);
  assert.equal(resumed.status, 409, resumed.raw);
});

await check("CF-08", "sale confirmation: unanswered, one side, matching, conflicting; strangers get 404", async () => {
  const reports = await request("/sale-reports?pending=true", "GET", undefined, buyer.cookie);
  assert.equal(reports.status, 200, reports.raw);
  const mine = reports.data.find((view: { listingId: string }) => view.listingId === gallery.id);
  assert.ok(mine, reports.raw);
  assert.equal(mine.status, "AWAITING_BOTH");
  assert.match(mine.question, /هل اشتريت/u);
  const sellerSide = (await request("/sale-reports", "GET", undefined, seller.cookie)).data.find((view: { id: string }) => view.id === mine.id);
  assert.match(sellerSide.question, /هل بعت/u);
  assert.equal(sellerSide.question.includes("CF buyer"), false, "the seller is not told who the buyer is");
  assert.equal((await request(`/sale-reports/${mine.id}/answer`, "POST", { answer: "YES" }, stranger.cookie)).status, 404, "IDOR");
  assert.equal((await request(`/sale-reports/${mine.id}/answer`, "POST", { answer: "MAYBE" }, buyer.cookie)).status, 400);
  const one = await request(`/sale-reports/${mine.id}/answer`, "POST", { answer: "YES" }, buyer.cookie);
  assert.equal(one.data.status, "AWAITING_SELLER", "one YES is only that party's statement");
  const both = await request(`/sale-reports/${mine.id}/answer`, "POST", { answer: "YES" }, seller.cookie);
  assert.equal(both.data.status, "REPORTED_BY_BOTH");
  assert.match(both.data.statusText, /ليست تحققًا من الدفع/u);
  const changed = await request(`/sale-reports/${mine.id}/answer`, "POST", { answer: "NO" }, seller.cookie);
  assert.equal(changed.data.status, "UNRESOLVED", "different answers stay unresolved");
  assert.equal(saleReportStatus({ buyerAnswer: "NO", sellerAnswer: "NO" }), "DECLINED_BY_BOTH");
  assert.equal(saleReportStatus({ buyerAnswer: null, sellerAnswer: "YES" }), "AWAITING_BUYER");
  const [row] = await db.select().from(saleReports).where(eq(saleReports.id, mine.id));
  assert.equal(row!.buyerAnswer, "YES");
  assert.equal(row!.sellerAnswer, "NO");
});

let driver: Actor;
await check("CF-09", "drivers: honest empty state, then only approved + available + published", async () => {
  const none = await request("/drivers/available", "GET", undefined, buyer.cookie);
  assert.equal(none.status, 200, none.raw);
  assert.deepEqual(none.data, []);
  assert.equal((await request("/drivers/available")).status, 401);
  driver = await register("driver");
  assert.equal((await request("/drivers/me/public-contact", "PUT", { publish: true }, driver.cookie)).status, 404, "no driver profile");
  await db.insert(driverProfiles).values({ id: randomUUID(), userId: driver.id, marketId: "JO", status: "APPROVED", availability: "UNAVAILABLE", vehicleType: "CAR", serviceCity: "عمان", reviewedBy: stranger.id });
  const published = await request("/drivers/me/public-contact", "PUT", { publish: true, priceNote: "من 2 دينار داخل عمان" }, driver.cookie);
  assert.equal(published.status, 200, published.raw);
  assert.equal(published.data.phone, driver.phone);
  assert.deepEqual((await request("/drivers/available", "GET", undefined, buyer.cookie)).data, [], "unavailable drivers are not listed");
  await db.update(driverProfiles).set({ availability: "AVAILABLE" }).where(eq(driverProfiles.userId, driver.id));
  const listed = await request("/drivers/available", "GET", undefined, buyer.cookie);
  assert.equal(listed.data.length, 1);
  assert.equal(listed.data[0].phone.e164, driver.phone);
  assert.equal(listed.data[0].priceNote, "من 2 دينار داخل عمان", "the driver's own declared price");
  for (const forbidden of ["location", "eta", "tracking", "assignment", "fee"]) assert.equal(forbidden in listed.data[0], false, forbidden);
  await request("/drivers/me/public-contact", "PUT", { publish: false }, driver.cookie);
  assert.deepEqual((await request("/drivers/available", "GET", undefined, buyer.cookie)).data, [], "withdrawn consent hides the driver");
  await request("/drivers/me/public-contact", "PUT", { publish: true, priceNote: "من 2 دينار داخل عمان" }, driver.cookie);
});

await check("CF-10", "business publication needs a photo and a public phone for every category", async () => {
  const owner = await register("business");
  const { business } = await createBusinessDraft(owner.id, JO, { displayName: "مطعم بلا صورة", categoryKey: "RESTAURANT", description: "مطعم تجريبي", address: { city: "عمان", area: "الصويفية" }, idempotencyKey: `cf-${randomUUID()}` });
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: stranger.id }).where(eq(businessProfiles.id, business.id));
  const current = await getOwnBusiness(owner.id, JO, business.id);
  await updateBusinessProfile(owner.id, JO, business.id, { expectedRevision: current.revision, contact: { phone: "+962791112233", phoneVisibility: "PUBLIC" } });
  await assert.rejects(setBusinessPublication(owner.id, JO, business.id, true), (error: Error & { status?: number }) => {
    assert.match(error.message, /صورة/u);
    return true;
  });
});

await check("CF-11", "complement rules: shampoo → conditioner and loofah; «فقط» and an already-named complement suppress them", () => {
  assert.deepEqual(complementRulesFor("أبي شامبو للشعر الجاف").map((item) => item.label), ["بلسم", "ليفة استحمام"]);
  assert.deepEqual(complementRulesFor("أبي شامبو فقط"), []);
  assert.deepEqual(complementRulesFor("أبي شامبو وبلسم").map((item) => item.label), ["ليفة استحمام"]);
  assert.deepEqual(complementRulesFor("أبي كنبة"), []);
});

let chat: string;
await check("CF-12", "conversation: direct results first, then real complements labelled with their reason", async () => {
  const conditioner = await publish(seller, "بلسم مرطب للشعر", "3.250");
  chat = await conversation(buyer);
  const found = await turn(buyer, chat, "ابحث عن شامبو");
  const listings = found.payload.listings as Array<{ id: string; title: string; recommendationReasons?: string[] }>;
  assert.ok(listings.length >= 2, JSON.stringify(found.payload).slice(0, 600));
  assert.match(listings[0]!.title, /شامبو/u, "the direct result comes first");
  const complement = listings.find((listing) => listing.id === conditioner.id);
  assert.ok(complement, "the real conditioner is suggested");
  assert.match(complement!.recommendationReasons?.[0] ?? "", /مكمّل مقترح/u);
  assert.match(found.body + JSON.stringify(found.payload), /اقتراح(?:ًا|ات) مكمّل/u);
  assert.equal(listings.some((listing) => /ليفة/u.test(listing.title)), false, "no loofah exists, none is invented");
  const only = await turn(buyer, await conversation(buyer), "ابحث عن شامبو فقط");
  assert.equal((only.payload.listings as Array<{ id: string }>).some((listing) => listing.id === conditioner.id), false);
});

await check("CF-13", "conversation: «أبي الأول» and «تواصل مع بائع العرض 1» open the seller contact, never a purchase review", async () => {
  const want = await turn(buyer, chat, "أبي الأول");
  assert.equal(want.payload.surface, "SELLER_CONTACT", JSON.stringify(want.payload).slice(0, 400));
  const surface = ComposedSurfaceSchema.parse(want.payload.displaySurface);
  const calls = surfaceActions(surface).filter((action) => action.kind === "CALL");
  assert.ok(calls.length >= 1);
  assert.equal(calls[0]!.kind === "CALL" && calls[0]!.phone, seller.phone);
  assert.ok(surfaceActions(surface).some((action) => action.kind === "SEND" && action.actionId === "MESSAGE_SELLER"));
  assert.ok(surfaceActions(surface).some((action) => action.kind === "SEND" && action.actionId === "FIND_DRIVER"));
  assert.match(JSON.stringify(surface), /جاسم لا يستلم مالًا/u);
  const named = await turn(buyer, chat, "تواصل مع بائع العرض 2");
  assert.equal(named.payload.surface, "SELLER_CONTACT", "ordinals still resolve against the search after a card interaction");
  const pay = await turn(buyer, chat, "ادفع");
  assert.match(pay.body + JSON.stringify(pay.payload), /غير متاحين في هذا الإصدار/u);
  assert.notEqual(pay.payload.surface, "PAYMENT_REVIEW");
});

await check("CF-14", "conversation: driver discovery and its honest limits", async () => {
  const drivers = await turn(buyer, chat, "ابحث عن مندوب توصيل");
  assert.equal(drivers.payload.surface, "DRIVER_DIRECTORY");
  const surface = ComposedSurfaceSchema.parse(drivers.payload.displaySurface);
  assert.ok(surfaceActions(surface).some((action) => action.kind === "CALL" && action.phone === driver.phone));
  assert.match(JSON.stringify(surface), /لا يُسند الطلب ولا يتتبع/u);
});

await check("CF-15", "conversation: sale questions answered with Yes/No buttons, per party", async () => {
  const list = await turn(buyer, chat, "تأكيدات البيع");
  assert.equal(list.payload.surface, "SALE_CONFIRMATION");
  const surface = ComposedSurfaceSchema.parse(list.payload.displaySurface);
  const yes = surfaceActions(surface).find((action) => action.kind === "SEND" && action.actionId === "SALE_YES");
  assert.ok(yes && yes.kind === "SEND", JSON.stringify(surface).slice(0, 400));
  const answered = await turn(buyer, chat, yes.message);
  assert.equal(answered.payload.surface, "SALE_CONFIRMATION");
  assert.match(answered.body, /بانتظار إجابة البائع/u);
  const strangerChat = await conversation(stranger);
  const other = await turn(stranger, strangerChat, yes.message);
  assert.notEqual(other.payload.surface, "SALE_CONFIRMATION", "another account cannot answer through a copied button text");
});

await check("CF-16", "surfaces and routes are registered: tokens, registry, OpenAPI enum and access, card labels", () => {
  const spec = readFileSync(new URL("../../../lib/api-spec/openapi.yaml", here), "utf8").replace(/\r\n/g, "\n");
  const labels = readFileSync(new URL("../src/ai/card-envelope.ts", here), "utf8").replace(/\r\n/g, "\n");
  for (const token of ["SELLER_CONTACT", "DRIVER_DIRECTORY", "SALE_CONFIRMATION"] as const) {
    assert.ok((CONVERSATION_SURFACE_TOKENS as readonly string[]).includes(token), token);
    assert.ok(token in CONVERSATION_SURFACE_REGISTRY, token);
    assert.ok(spec.includes(`, ${token},`), `openapi ${token}`);
    assert.ok(labels.includes(`${token}:`), `label ${token}`);
  }
  for (const path of ["/listings/{id}/contact:", "/sale-reports:", "/sale-reports/{id}/answer:", "/drivers/me/public-contact:", "/drivers/available:"]) {
    const at = spec.indexOf(`\n  ${path}\n`);
    assert.ok(at >= 0, path);
    // Guest seller contact (owner option A, 2026-12-20): public for visitors only behind its own flag.
    const access = path === "/listings/{id}/contact:" ? /Access: AUTHENTICATED; PUBLIC for visitors only while DINAR_GUEST_SELLER_CONTACT=true\./u : /Access: AUTHENTICATED\./u;
    assert.match(spec.slice(at, at + 400), access, path);
  }
});

await check("CF-18", "a Jassim seller's smart card leads to «تواصل مع البائع» (no cart) in contact-first mode", () => {
  const inside = Object.values(SMART_STORE_FIXTURES).filter((card: any) => card.store?.mode === "SELL_INSIDE_JASSIM");
  assert.ok(inside.length, "fixtures include Jassim-seller cards");
  for (const card of inside) {
    const composed = composeCard(card as any, {});
    assert.equal(composed.primaryAction.kind, "CONTACT_SELLER");
    assert.equal(composed.primaryAction.label, "تواصل مع البائع");
  }
});

await check("CF-19", "complementary suggestions never make a single direct result ambiguous", () => {
  assert.deepEqual(directResultIds({ resourceIds: ["a", "b", "c"], query: { complements: [{ id: "b" }, { id: "c" }] } }), ["a"]);
  assert.deepEqual(directResultIds({ resourceIds: ["a", "b"], query: {} }), ["a", "b"]);
});

await check("CF-20", "only a request for the list opens sale confirmations; «تأكيد الشراء» inside a sentence does not", () => {
  for (const message of ["تأكيدات البيع", "اعرض تأكيدات البيع", "أسئلة الشراء", "هل اشتريت؟", "sale confirmations", "Show my sale confirmations"])
    assert.equal(isSaleConfirmationListRequest(message), true, message);
  for (const message of ["لا أريد مشاركة رقم حسابي قبل تأكيد الشراء", "متى يتم تأكيد الشراء", "أكمل تأكيد البيع للطلب", "هل اشتريت الجوال الأسود من محمد؟"])
    assert.equal(isSaleConfirmationListRequest(message), false, message);
});

await check("CF-21", "a business kind word counts only at the start of a word and at the head of the request («قرطبية» is not «طبي», «كيبل مختبر» is a product)", () => {
  for (const message of ["ابغى غسالة قرطبية اوتوماتيك للبيت الجديد", "بدي بيانو قرطبي للبيت", "ابحث عن كيبل مختبر 3 متر", "ابحث عن طاولة محل", "find a cable for the shop"])
    assert.equal(businessDirectoryRequest(message), null, message);
  for (const [message, kind] of [["أبي عيادة أسنان في عمان", "CLINIC"], ["ابي مركز طبي في خلدا", "CLINIC"], ["أبي العيادة الطبية", "CLINIC"], ["دور لي على محل جوالات", "STORE"], ["find a restaurant", "RESTAURANT"], ["أبي مختبر تحاليل", "CLINIC"], ["أبي أقرب مطعم مشاوي", "RESTAURANT"]] as const)
    assert.equal(businessDirectoryRequest(message)?.kind, kind, message);
});

await check("CF-22", "English ordinals name the same result as the Arabic ones («contact the seller of the first» → الأول)", () => {
  for (const [message, expected] of [
    ["contact the seller of the first", "تواصل مع بائع الأول"],
    ["call the seller of the second one", "تواصل مع بائع الثاني"],
    ["contact seller #3", "تواصل مع بائع الثالث"],
    ["contact the seller", "contact the seller"],
    ["contact seller #12", "contact seller #12"],
  ] as const) assert.equal(withArabicOrdinal(message), expected, message);
});

await check("CF-17", "no model call was needed for any of these turns", () => {
  assert.equal(getModelGatewayCallCount(), modelCallsAtStart);
});

console.log(`CONTACT_FIRST_RESULTS ${JSON.stringify(results)}`);
await new Promise<void>((resolve) => server.close(() => resolve()));
await pool.end();
// The loopback object storage never keeps the process alive.
localObjectStorage?.unref();
