/**
 * Core readiness — universal entity cards and buyer business discovery.
 *
 * Runs against the real HTTP app and a disposable loopback PostgreSQL database with model calls
 * blocked: the same business authority (D2 identity + D3-A operating profile), the same listing
 * authority (publishBusinessDraft → createListingForActor) and the same conversation runtime.
 * Verification is written directly (a reviewer's VERIFIED row), because the document/scanner
 * review flow has its own suite (d1-d2-business-foundation); everything after it is the product.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { businessOperatingProfiles, businessProfiles, db, markets, pool, users } from "@workspace/db";
import {
  ComposedSurfaceSchema,
  applyCardEnvelope,
  parseComposedSurface,
  type ComposedSurface,
} from "@workspace/api-zod/surface-composition";
import { composeEntityDirectory, composeEntitySurface, ENTITY_KINDS, ENTITY_KIND_SPECS, type EntityCardInput } from "@workspace/api-zod/entity-card";
import { CONVERSATION_SURFACE_TOKENS } from "@workspace/api-zod/conversation-runtime";
import { resolveMarket } from "../src/lib/markets";
import {
  createBusinessDraft,
  getOwnBusiness,
  publicBusinessPhone,
  setBusinessPublication,
  updateBusinessProfile,
} from "../src/lib/business-profiles";
import { publishBusinessDraft } from "../src/lib/business-catalog";
import { businessDirectoryRequest } from "../src/lib/business-directory";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { aiToolRegistry as toolRegistry } from "../src/ai/tool-registry";
import { CAPABILITY_REGISTRY } from "../src/ai/capability-registry";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos, storedPublicListingPhoto } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_CORE_ENTITY_CARDS");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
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

type Actor = { id: string; cookie: string };
const phoneBase = 55_400_000 + ((Date.now() + process.pid) % 100_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CE-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `Core ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

async function turnRaw(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: actor.cookie },
    body: JSON.stringify({ message }),
  });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, raw.slice(0, 400));
  return { raw, payload: complete.assistantMessage.blocks[0]?.payload as Record<string, any>, body: complete.assistantMessage.body as string };
}
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

const listingBody = (title: string, price: string, extra: Record<string, unknown> = {}) => ({
  title, description: `وصف ${title} كما أعلنه النشاط`, category: "أخرى", categoryId: "other", area: "عمان", attributes: {},
  unitPrice: price, inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, ...extra,
});

type Made = { d2Id: string; operatingId: string };
let JO: Awaited<ReturnType<typeof resolveMarket>>;
let reviewer: Actor;
async function makeBusiness(owner: Actor, spec: {
  name: string; category: string; type: "RESTAURANT" | "SHOP" | "SERVICE_PROVIDER" | "OTHER"; description: string; area: string;
  phone?: string; visibility?: "PUBLIC" | "PRIVATE"; email?: string; services?: Array<[string, string]>; publish?: boolean; specialty?: string;
  /** Contact-first release: every published business carries at least one real photo. */
  photos?: string[];
}): Promise<Made> {
  const { business: draft } = await createBusinessDraft(owner.id, JO, { displayName: spec.name, categoryKey: spec.category, description: spec.description, address: { city: "عمان", area: spec.area, line: "شارع خاص 12 الطابق 3" }, idempotencyKey: `ce-${randomUUID()}` });
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: reviewer.id }).where(eq(businessProfiles.id, draft.id));
  {
    const current = await getOwnBusiness(owner.id, JO, draft.id);
    await updateBusinessProfile(owner.id, JO, draft.id, {
      expectedRevision: current.revision,
      photos: spec.photos ?? [`https://images.example.test/business-${encodeURIComponent(spec.area)}-${randomUUID().slice(0, 8)}.jpg`],
      ...(spec.phone || spec.email
        ? { contact: { ...(spec.phone ? { phone: spec.phone } : {}), ...(spec.email ? { email: spec.email } : {}), ...(spec.visibility ? { phoneVisibility: spec.visibility } : {}) } }
        : {}),
    });
  }
  if (spec.publish !== false) await setBusinessPublication(owner.id, JO, draft.id, true);
  const operatingId = randomUUID();
  await db.insert(businessOperatingProfiles).values({
    id: operatingId, d2BusinessId: draft.id, ownerUserId: owner.id, marketId: "JO", businessType: spec.type,
    displayName: spec.name, description: spec.description, status: "ACTIVE",
    profile: { hours: "السبت–الخميس 9:00–21:00", ...(spec.specialty ? { specialty: spec.specialty } : {}) },
  });
  if (spec.publish !== false && spec.services?.length) {
    const [ownerRow] = await db.select().from(users).where(eq(users.id, owner.id));
    for (const [title, price] of spec.services)
      await publishBusinessDraft({ businessId: operatingId, actor: ownerRow!, market: JO, body: listingBody(title, price, { imageUrl: await storedPublicListingPhoto(owner.id) }), idempotencyKey: randomUUID() });
  }
  return { d2Id: draft.id, operatingId };
}

const actions = (surface: ComposedSurface) => surface.sections.flatMap((section) =>
  section.type === "actions" ? section.items : section.type === "options" ? section.items.flatMap((item) => item.actions ?? []) : []);
const factValues = (surface: ComposedSurface) => surface.sections.flatMap((section) =>
  section.type === "facts" ? section.rows.map((row) => row.value) : section.type === "options" ? section.items.flatMap((item) => (item.facts ?? []).map((fact) => fact.value)) : []);

const results: Record<string, "PASS" | "FAIL"> = {};
async function focused(id: string, name: string, body: () => Promise<void> | void) {
  await test(`${id} ${name}`, async () => {
    try { await body(); results[id] = "PASS"; } catch (error) { results[id] = "FAIL"; throw error; }
  });
}

// ─── Contract (no database) ──────────────────────────────────────────────────

const sample = (kind: (typeof ENTITY_KINDS)[number], extra: Partial<EntityCardInput> = {}): EntityCardInput => ({
  version: 1, kind, id: `s-${kind.toLowerCase()}`, name: `عينة ${kind}`, verified: true,
  services: [{ key: "a", name: "خدمة أولى", price: "10.000 JOD" }, { key: "b", name: "خدمة بلا سعر", price: null }],
  location: { city: "عمان", area: "عبدون" }, profilePath: "/business/abc", ...extra,
});

await focused("CE-01", "one contract renders every required kind through the shared ComposedSurface", () => {
  for (const kind of ["CLINIC", "MEDICAL_SERVICE", "STORE", "PRODUCT", "RESTAURANT", "SERVICE_PROVIDER", "COMPANY", "OTHER"] as const) {
    for (const locale of ["ar", "en"] as const) {
      const surface = composeEntitySurface(sample(kind, { phone: { e164: "+962791234567", display: "+962 79 123 4567" } }), locale);
      assert.ok(parseComposedSurface(surface), `${kind}/${locale} is a valid surface`);
      assert.equal(surface.status, kind);
      const header = surface.sections[0];
      assert.equal(header?.type, "header");
      assert.equal((header as any).icon, ENTITY_KIND_SPECS[kind].icon);
      const table = surface.sections.find((section) => section.type === "table") as any;
      assert.equal(table.label, ENTITY_KIND_SPECS[kind].servicesLabel[locale]);
      assert.deepEqual(table.rows.map((row: any) => row.cells[1].display), ["10.000 JOD", locale === "ar" ? "غير معلن" : "Not declared"], "an undeclared price says so, never 0");
    }
  }
  assert.equal(ENTITY_KINDS.length, 8);
});

await focused("CE-02", "a consented phone is a tel: CALL action and a visible LTR fact; no phone means no call button", () => {
  const withPhone = composeEntitySurface(sample("CLINIC", { phone: { e164: "+962791234567", display: "+962 79 123 4567" } }));
  const call = actions(withPhone).find((action) => action.kind === "CALL") as any;
  assert.equal(call.phone, "+962791234567");
  assert.equal(call.display, "+962 79 123 4567");
  assert.equal(call.emphasis, "PRIMARY", "on a clinic the call is the primary action");
  const phoneFact = (withPhone.sections.find((section) => section.type === "facts") as any).rows.find((row: any) => row.value === "+962 79 123 4567");
  assert.equal(phoneFact.ltr, true);
  const without = composeEntitySurface(sample("CLINIC"));
  assert.equal(actions(without).some((action) => action.kind === "CALL"), false);
  assert.ok(without.sections.some((section) => section.type === "notice" && section.testId === "entity-no-phone"), "a clinic without a public phone says so");
  // Contact-first release: every kind needs a public phone; a card without one says so.
  const store = composeEntitySurface(sample("STORE"));
  assert.ok(store.sections.some((section) => section.type === "notice" && section.testId === "entity-no-phone"), "a store without a phone says so too");
  const noServices = composeEntitySurface(sample("RESTAURANT", { services: [] }));
  assert.ok(noServices.sections.some((section) => section.type === "text" && section.testId === "entity-no-services"));
  assert.equal(noServices.sections.some((section) => section.type === "table"), false);
});

await focused("CE-03", "the engine refuses fake or unsafe contact data", () => {
  const surface = composeEntitySurface(sample("CLINIC", { phone: { e164: "+962791234567", display: "+962 79 123 4567" } }));
  const tamper = (mutate: (call: any) => void) => {
    const copy = structuredClone(surface) as any;
    mutate(copy.sections.find((section: any) => section.type === "actions").items[0]);
    return ComposedSurfaceSchema.safeParse(copy).success;
  };
  assert.equal(tamper((call) => { call.phone = "0791234567"; }), false, "tel target must be E.164");
  assert.equal(tamper((call) => { call.phone = "+962791234567;ext=1"; }), false);
  assert.equal(tamper((call) => { call.display = "<b>call</b>"; }), false);
  assert.equal(tamper((call) => { call.phone = "javascript:alert(1)"; }), false);
  assert.throws(() => composeEntitySurface(sample("CLINIC", { phone: { e164: "+12", display: "12" } })));
  const illustrative = { ...structuredClone(surface), illustrative: true } as any;
  illustrative.sections = illustrative.sections.map((section: any) => section.type === "actions" ? { ...section, items: section.items.map((item: any) => ({ ...item, emphasis: "SECONDARY" })) } : section);
  assert.equal(ComposedSurfaceSchema.safeParse(illustrative).success, false, "an illustrative mockup cannot carry a real call");
  const gallery = (src: string) => ComposedSurfaceSchema.safeParse({ ...surface, sections: [...surface.sections.slice(0, 1), { type: "gallery", label: "صور", items: [{ src, alt: "" }] }] }).success;
  assert.equal(gallery("/objects/listing-photos/a.png"), true);
  assert.equal(gallery("https://cdn.example.com/a.png"), true);
  assert.equal(gallery("javascript:alert(1)"), false);
  assert.equal(gallery("//evil.example/a.png"), false);
  assert.equal(gallery("http://plain.example/a.png"), false);
});

await focused("CE-04", "a call survives a terminal envelope (it changes no state); a SEND does not", () => {
  const surface = composeEntitySurface(sample("SERVICE_PROVIDER", { phone: { e164: "+962791234567", display: "+962 79 123 4567" } }));
  const applied = applyCardEnvelope(surface, {
    schemaVersion: 1, surfaceType: "BUSINESS_DIRECTORY", surfaceId: "dir:1", resource: { kind: "BUSINESS" }, conversationId: randomUUID(),
    context: { marketId: "JO" }, status: { lifecycle: "EXPIRED" }, refresh: { strategy: "NONE" }, sourceTimestamp: new Date().toISOString(), accessibility: { label: "x" },
  });
  assert.ok(applied);
  assert.ok(actions(applied!).some((action) => action.kind === "CALL"));
  assert.ok(CONVERSATION_SURFACE_TOKENS.includes("BUSINESS_DIRECTORY" as never));
});

await focused("CE-05", "directory card: several entities, empty and unavailable states are honest", () => {
  const many = composeEntityDirectory([sample("CLINIC", { id: "c1", phone: { e164: "+962791234567", display: "+962 79 123 4567" } }), sample("RESTAURANT", { id: "r1" })]);
  const options = many.sections.find((section) => section.type === "options") as any;
  assert.equal(options.items.length, 2);
  assert.ok(options.items[0].actions.some((action: any) => action.kind === "CALL"));
  assert.equal(options.items[1].actions.some((action: any) => action.kind === "CALL"), false);
  const empty = composeEntityDirectory([]);
  assert.equal(empty.state, "EMPTY");
  assert.equal(actions(empty).length, 0);
  const down = composeEntityDirectory([], "en", { state: "UNAVAILABLE" });
  assert.equal(down.state, "UNAVAILABLE");
  assert.match(JSON.stringify(down), /no unconfirmed result/);
  assert.equal(businessDirectoryRequest("أبي عيادة أسنان في عمان")?.kind, "CLINIC");
  assert.equal(businessDirectoryRequest("find a restaurant in Amman")?.kind, "RESTAURANT");
  assert.equal(businessDirectoryRequest("ابحث عن آيفون 15"), null, "an item search keeps its marketplace route");
  assert.equal(businessDirectoryRequest("كيف حالك"), null);
});

// ─── Product (HTTP + database) ───────────────────────────────────────────────

let clinicOwner: Actor, restaurantOwner: Actor, storeOwner: Actor, providerOwner: Actor, privateOwner: Actor, hiddenOwner: Actor, buyer: Actor;
let clinic: Made, restaurant: Made, store: Made, provider: Made, privatePhone: Made, unpublished: Made, medical: Made;
let buyerConv = "";
const CLINIC_PHONE = "0791234567";
const PRIVATE_PHONE = "0781112233";

await focused("CE-06", "setup: verified businesses of each kind through the real business and listing authorities", async () => {
  const [row] = await db.select().from(markets).where(eq(markets.id, "JO"));
  JO = await resolveMarket(row!);
  [reviewer, clinicOwner, restaurantOwner, storeOwner, providerOwner, privateOwner, hiddenOwner, buyer] = await Promise.all(
    ["Reviewer", "Clinic", "Restaurant", "Store", "Provider", "Private", "Hidden", "Buyer"].map(register));
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, reviewer.id));
  clinic = await makeBusiness(clinicOwner, { name: "عيادة الابتسامة لطب الأسنان", category: "CLINIC", type: "SERVICE_PROVIDER", description: "عيادة أسنان: تنظيف وحشوات وتقويم", area: "عبدون", phone: CLINIC_PHONE, visibility: "PUBLIC", email: "private-clinic@example.com", specialty: "طب الأسنان", services: [["تنظيف أسنان", "25.000"], ["حشوة تجميلية", "40.000"]] });
  medical = await makeBusiness(clinicOwner, { name: "مختبر الشفاء للتحاليل", category: "MEDICAL_SERVICES", type: "SERVICE_PROVIDER", description: "تحاليل دم وفحوصات مخبرية", area: "الشميساني", phone: "0797654321", visibility: "PUBLIC", services: [["تحليل دم شامل", "15.000"]] });
  restaurant = await makeBusiness(restaurantOwner, { name: "مطعم الياسمين", category: "RESTAURANT", type: "RESTAURANT", description: "مشاوي ومقبلات شامية", area: "جبل عمان", phone: "0790001111", visibility: "PUBLIC", services: [["مشاوي مشكلة", "8.500"], ["حمص", "1.750"]] });
  store = await makeBusiness(storeOwner, { name: "متجر الأمل للإلكترونيات", category: "ELECTRONICS", type: "SHOP", description: "هواتف وإكسسوارات", area: "الصويفية", phone: "0790002222", visibility: "PUBLIC", services: [["سماعة لاسلكية", "19.990"]] });
  provider = await makeBusiness(providerOwner, { name: "صيانة النور المنزلية", category: "HOME_SERVICES", type: "SERVICE_PROVIDER", description: "صيانة كهرباء وسباكة في المنازل", area: "خلدا", phone: "0771234567", visibility: "PUBLIC", services: [["كشف صيانة", "10.000"]] });
  privatePhone = await makeBusiness(privateOwner, { name: "متجر الورد", category: "RETAIL", type: "SHOP", description: "ورود وهدايا", area: "عبدون", phone: PRIVATE_PHONE, visibility: "PRIVATE", email: "owner-private@example.com", services: [["باقة ورد", "12.000"]], publish: false });
  unpublished = await makeBusiness(hiddenOwner, { name: "عيادة مخفية غير منشورة", category: "RESTAURANT", type: "RESTAURANT", description: "مطعم غير منشور", area: "عبدون", publish: false });
  buyerConv = await conversation(buyer);
});

await focused("CE-07", "owner: a public phone needs a valid number and explicit consent; a private one never leaves the owner view", async () => {
  const view = await getOwnBusiness(clinicOwner.id, JO, clinic.d2Id);
  assert.deepEqual(view.publicPhone, { e164: "+962791234567", display: "+962 7 9123 4567" }, "stored in E.164, shown in the international format");
  assert.equal(view.contact.phoneVisibility, "PUBLIC");
  assert.ok(Date.parse(view.contact.phonePublicConsentAt!) > 0, "consent time recorded");
  const priv = await getOwnBusiness(privateOwner.id, JO, privatePhone.d2Id);
  assert.equal(priv.publicPhone, null);
  assert.equal(priv.contact.phone, "+962781112233", "the owner still sees their own number");
  await assert.rejects(updateBusinessProfile(privateOwner.id, JO, privatePhone.d2Id, { expectedRevision: priv.revision, contact: { phoneVisibility: "PUBLIC" } }), (error: any) => error.code === "BUSINESS_PHONE_REQUIRED");
  await assert.rejects(updateBusinessProfile(privateOwner.id, JO, privatePhone.d2Id, { expectedRevision: priv.revision, contact: { phone: "123456", phoneVisibility: "PUBLIC" } }), (error: any) => error.code === "BUSINESS_PHONE_INVALID");
  assert.equal(publicBusinessPhone({ phone: "+962781112233", phoneVisibility: "PUBLIC" }), undefined, "PUBLIC without a consent time is not public");
});

await focused("CE-08", "publishing a clinic without a public phone is refused with a clear instruction; a restaurant is not", async () => {
  const owner = await register("Gate");
  const { business: draft } = await createBusinessDraft(owner.id, JO, { displayName: "عيادة بلا هاتف", categoryKey: "CLINIC", description: "عيادة عامة", idempotencyKey: `ce-${randomUUID()}` });
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: reviewer.id }).where(eq(businessProfiles.id, draft.id));
  const before = await getOwnBusiness(owner.id, JO, draft.id);
  assert.deepEqual(before.publicationRequirements, ["رقم هاتف عام توافق على إظهاره للعملاء", "صورة حقيقية واحدة على الأقل للنشاط"]);
  await assert.rejects(setBusinessPublication(owner.id, JO, draft.id, true), (error: any) => error.status === 409 && error.code === "PUBLIC_CONTACT_REQUIRED" && /رقم هاتف عام/u.test(error.message));
  const [stillHidden] = await db.select().from(businessProfiles).where(eq(businessProfiles.id, draft.id));
  assert.equal(stillHidden!.publicationStatus, "UNPUBLISHED");
  await updateBusinessProfile(owner.id, JO, draft.id, { expectedRevision: before.revision, contact: { phone: "+962 79 555 1234", phoneVisibility: "PUBLIC" } });
  const withPhone = await getOwnBusiness(owner.id, JO, draft.id);
  assert.deepEqual(withPhone.publicationRequirements, ["صورة حقيقية واحدة على الأقل للنشاط"], "a phone alone is not enough");
  await assert.rejects(setBusinessPublication(owner.id, JO, draft.id, true), (error: any) => error.status === 409 && /صورة حقيقية/u.test(error.message));
  await updateBusinessProfile(owner.id, JO, draft.id, { expectedRevision: withPhone.revision, photos: [await storedPublicListingPhoto(owner.id)] });
  const published = await setBusinessPublication(owner.id, JO, draft.id, true);
  assert.equal(published.publicationStatus, "PUBLISHED");
  assert.deepEqual(published.publicationRequirements, []);
  // Withdrawing consent leaves the business published but hides the number at once.
  await updateBusinessProfile(owner.id, JO, draft.id, { expectedRevision: published.revision, contact: { phone: "+962795551234" } });
  assert.equal((await request(`/businesses/${draft.id}`)).data?.phone ?? null, null);
  const [restaurantRow] = await db.select().from(businessProfiles).where(eq(businessProfiles.id, restaurant.d2Id));
  assert.equal(restaurantRow!.publicationStatus, "PUBLISHED", "a restaurant publishes with its photo and public phone");
});

await focused("CE-09", "buyer: «أبي عيادة أسنان في عمان» returns the clinic card with its published phone as a tel: link", async () => {
  const calls = getModelGatewayCallCount();
  const { payload, raw } = await turnRaw(buyer, buyerConv, "أبي عيادة أسنان في عمان");
  assert.equal(payload.surface, "BUSINESS_DIRECTORY");
  const surface = parseComposedSurface(payload.displaySurface);
  assert.ok(surface, "the stored card is a valid ComposedSurface");
  assert.match(JSON.stringify(surface), /عيادة الابتسامة لطب الأسنان/u);
  const call = actions(surface!).find((action) => action.kind === "CALL") as any;
  assert.equal(call?.phone, "+962791234567");
  assert.ok(factValues(surface!).includes("+962 7 9123 4567"), "the number is visible, not only behind a button");
  assert.match(JSON.stringify(surface), /"value":"(?:25|40)\.000 JOD"/u, "a declared service price is shown as declared");
  const options = surface!.sections.find((section) => section.type === "options") as any;
  if (options) assert.equal(options.items[0].title, "عيادة الابتسامة لطب الأسنان", "the business matching more of the request ranks first");
  assert.ok(actions(surface!).some((action) => action.kind === "NAVIGATE" && action.path === `/business/${clinic.operatingId}`));
  for (const secret of ["private-clinic@example.com", "شارع خاص 12", "+962781112233", PRIVATE_PHONE, "registration"])
    assert.equal(raw.includes(secret), false, `${secret} never reaches a buyer`);
  assert.equal(getModelGatewayCallCount(), calls, "no model call");
});

await focused("CE-10", "buyer: restaurant, store, medical service and service provider each come back as their own kind", async () => {
  const cases: Array<[string, string, string]> = [
    ["أبي مطعم مشاوي", "RESTAURANT", "مطعم الياسمين"],
    ["أبي متجر إلكترونيات", "STORE", "متجر الأمل للإلكترونيات"],
    ["أبي مختبر تحاليل", "MEDICAL_SERVICE", "مختبر الشفاء للتحاليل"],
    ["أبي صيانة كهرباء", "SERVICE_PROVIDER", "صيانة النور المنزلية"],
  ];
  for (const [message, kind, name] of cases) {
    const { payload } = await turnRaw(buyer, await conversation(buyer), message);
    assert.equal(payload.surface, "BUSINESS_DIRECTORY", message);
    const surface = parseComposedSurface(payload.displaySurface)!;
    const text = JSON.stringify(surface);
    assert.match(text, new RegExp(name), message);
    assert.ok(text.includes(`"status":"${kind}"`), `${message} → ${kind}`);
  }
  const english = await turnRaw(buyer, await conversation(buyer), "find a restaurant");
  assert.equal(english.payload.surface, "BUSINESS_DIRECTORY");
  assert.match(JSON.stringify(english.payload.displaySurface), /Restaurant|Menu|View page/u, "English request, English card labels");
});

await focused("CE-11", "privacy: a private phone, an unpublished business and another market never appear", async () => {
  // Contact-first release: a business whose number is private cannot be public at all.
  const { payload, raw } = await turnRaw(buyer, await conversation(buyer), "أبي محل ورد في عبدون");
  assert.equal(JSON.stringify(payload).includes("متجر الورد"), false, "a business without a public phone is not shown");
  await assert.rejects(setBusinessPublication(privateOwner.id, JO, privatePhone.d2Id, true), (error: any) => error.status === 409 && error.code === "PUBLIC_CONTACT_REQUIRED");
  for (const secret of ["+962781112233", "+962 7 8111 2233", "0781112233", "owner-private@example.com"]) assert.equal(raw.includes(secret), false, secret);
  const restaurants = await turnRaw(buyer, await conversation(buyer), "أبي مطعم في عبدون");
  assert.equal(JSON.stringify(restaurants.payload).includes("مطعم غير منشور"), false, "unpublished is invisible");
  // Suspension hides at once.
  await db.update(businessProfiles).set({ verificationStatus: "SUSPENDED", suspendedAt: new Date(), publicationStatus: "UNPUBLISHED" }).where(eq(businessProfiles.id, provider.d2Id));
  const afterSuspend = await turnRaw(buyer, await conversation(buyer), "أبي صيانة كهرباء");
  assert.equal(JSON.stringify(afterSuspend.payload).includes("صيانة النور المنزلية"), false, "a suspended business disappears");
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", suspendedAt: null, publicationStatus: "PUBLISHED" }).where(eq(businessProfiles.id, provider.d2Id));
  // Another market: the same clinic is not found from KW.
  const toolResult = await toolRegistry.searchBusinesses.execute({ query: "عيادة أسنان" }, { market: { ...JO, id: "KW" } } as any);
  assert.equal(JSON.stringify(toolResult).includes("عيادة الابتسامة"), false, "market-scoped");
});

await focused("CE-12", "empty and partial matches are told plainly; nothing is invented", async () => {
  const none = await turnRaw(buyer, await conversation(buyer), "أبي عيادة بيطرية في العقبة");
  assert.equal(none.payload.surface, "BUSINESS_DIRECTORY");
  const surface = parseComposedSurface(none.payload.displaySurface)!;
  assert.ok(["EMPTY", "READY"].includes(surface.state));
  if (surface.state === "READY") assert.match(none.body + JSON.stringify(surface), /ليست مطابقة تامة|لا تطابق تام/u, "same-kind results are labelled as not exact");
  else assert.match(none.body, /لم أختلق/u);
  assert.equal(unpublished.operatingId.length > 0, true);
});

await focused("CE-13", "public endpoints: phone only when PUBLIC; owner records are 404 to strangers (IDOR)", async () => {
  const clinicPublic = await request(`/businesses/${clinic.d2Id}`);
  assert.equal(clinicPublic.status, 200, clinicPublic.raw);
  assert.deepEqual(clinicPublic.data.phone, { e164: "+962791234567", display: "+962 7 9123 4567" });
  assert.equal(clinicPublic.raw.includes("private-clinic@example.com"), false);
  assert.equal(clinicPublic.raw.includes("شارع خاص"), false);
  const privatePublic = await request(`/businesses/${privatePhone.d2Id}`);
  assert.equal(privatePublic.status, 404, "unpublished: a private number keeps the business off the public pages");
  assert.equal(privatePublic.raw.includes("2233"), false);
  assert.equal((await request(`/businesses/${unpublished.d2Id}`)).status, 404);
  // Another account cannot read or change the owner's record, nor learn it exists.
  assert.equal((await request(`/business/profiles/${clinic.d2Id}`, "GET", undefined, buyer.cookie)).status, 404);
  const tamper = await request(`/business/profiles/${clinic.d2Id}`, "PATCH", { expectedRevision: 1, contact: { phone: "+962790000000", phoneVisibility: "PUBLIC" } }, buyer.cookie);
  assert.equal(tamper.status, 404, tamper.raw);
  assert.equal((await request(`/business/profiles/${clinic.d2Id}/publication`, "POST", { publish: false }, buyer.cookie)).status, 404);
  await assert.rejects(updateBusinessProfile(buyer.id, JO, clinic.d2Id, { expectedRevision: 1, contact: { phone: "+962790000000" } }), (error: any) => error.status === 404);
  const [row] = await db.select().from(businessProfiles).where(eq(businessProfiles.id, clinic.d2Id));
  assert.equal(row!.contact.phone, "+962791234567", "unchanged");
  const storefront = await request(`/businesses/${clinic.operatingId}/storefront`, "GET", undefined, buyer.cookie);
  assert.equal(storefront.status, 200, storefront.raw);
  assert.equal(storefront.raw.includes("private-clinic@example.com"), false);
});

await focused("CE-14", "the model tool and the capability registry expose the same read-only directory", async () => {
  const tool = toolRegistry.searchBusinesses;
  assert.equal(tool.exposedToModel, true);
  assert.equal(tool.idempotency, "READ_ONLY");
  assert.equal(CAPABILITY_REGISTRY.searchBusinesses.mutation, "READ_ONLY");
  assert.equal(CAPABILITY_REGISTRY.searchBusinesses.toolName, "searchBusinesses");
  const result = await tool.execute({ query: "عيادة أسنان في عمان", kind: "CLINIC" }, { market: JO } as any);
  assert.equal(result.kind, "SURFACE");
  assert.equal(result.surface, "BUSINESS_DIRECTORY");
  assert.ok(actions(result.displaySurface!).some((action) => action.kind === "CALL" && action.phone === "+962791234567"));
  assert.throws(() => tool.inputSchema.parse({ query: "x" }), "too short");
  assert.throws(() => tool.inputSchema.parse({ query: "عيادة", phone: "+1" }), "no extra fields");
});

await test("summary", async () => {
  console.log(`CORE_ENTITY_CARDS ${JSON.stringify(results)}`);
  server.close();
  await pool.end();
});
