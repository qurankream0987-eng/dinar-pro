/**
 * PDF-to-Product-Catalog — real HTTP against an isolated local database (docs/catalog-import).
 *
 * The merchant uploads real PDFs (test/fixtures/catalog-import), reviews the candidates in the
 * conversation card, edits / removes / approves, and only explicitly approved candidates become
 * published listings through the listing publication authority (options through the 1B contract,
 * images as sealed listing photos). Unapproved, ambiguous and removed candidates are never listed.
 * Object storage is an in-memory stand-in on ObjectStorageService.prototype; no network, no model.
 */
import { TEST_PNG } from "./listing-photo-fixture";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, inArray } from "drizzle-orm";
import { aiUiBlocks, catalogImports, db, messages, offers, pool } from "@workspace/db";
import { ListingOptions } from "@workspace/api-zod/product-options";
import { CatalogImportView } from "@workspace/api-zod/catalog-import";
import { ObjectStorageService, ObjectNotFoundError } from "../src/lib/objectStorage";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, installMemoryUploadEndpoint, resolveUploadedPhotos } from "./listing-photo-fixture";
// G-13: PDF catalog import is OFF by default in 1.0; these suites exercise it switched on.
process.env.DINAR_CATALOG_IMPORT = "true";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const stored = new Map<string, { bytes: Buffer; contentType: string; owner?: string; visibility?: string }>();
const storage = ObjectStorageService.prototype as any;
storage.saveObjectEntityFromBuffer = async (path: string, bytes: Buffer, contentType: string) => {
  if (stored.has(path)) return false;
  stored.set(path, { bytes: Buffer.from(bytes), contentType });
  return true;
};
storage.getObjectEntityFile = async (path: string) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  return {
    name: path,
    getMetadata: async () => [{ size: String(entry.bytes.length), contentType: entry.contentType, generation: "1" }],
    download: async () => [Buffer.from(entry.bytes)],
    delete: async () => void stored.delete(path),
  };
};
storage.trySetObjectEntityAclPolicy = async (path: string, policy: { owner: string; visibility: string }) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  Object.assign(entry, policy);
  return path;
};
storage.canAccessObjectEntity = async ({ userId, objectFile }: { userId?: string; objectFile: { name: string } }) => {
  const entry = stored.get(objectFile.name);
  return Boolean(entry && (entry.visibility === "public" || entry.owner === userId));
};

const closeUploads = await installMemoryUploadEndpoint(storage, stored as any);
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../test/fixtures/catalog-import/${name}`, import.meta.url)));

let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "", raw?: { bytes: Buffer; name?: string; type?: string }) {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(raw ? { "content-type": raw.type ?? "application/pdf", ...(raw.name ? { "X-File-Name": encodeURIComponent(raw.name) } : {}) } : method !== "GET" ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.71.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}),
    },
    body: method === "GET" ? undefined : raw ? new Uint8Array(raw.bytes) : JSON.stringify(body ?? {}),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let data: any;
  try {
    data = JSON.parse(buffer.toString("utf8"));
  } catch {
    data = undefined;
  }
  return { status: response.status, data, buffer, raw: buffer.toString("utf8").slice(0, 400), contentType: response.headers.get("content-type") ?? "", cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_450_000 + ((Date.now() + process.pid + 17) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Pdf-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
const upload = (actor: { cookie: string }, name: string, conversationId?: string, bytes = fixture(name)) =>
  request(`/catalog-imports${conversationId ? `?conversationId=${conversationId}` : ""}`, "POST", undefined, actor.cookie, { bytes, name });
const send = (actor: { cookie: string }, view: { id: string; revision: number }, event: Record<string, unknown>) =>
  request(`/catalog-imports/${view.id}/events`, "POST", { revision: view.revision, ...event }, actor.cookie);
const PUBLICATION = ["CATEGORY_MISSING", "AREA_MISSING", "FULFILMENT_MISSING", "DESCRIPTION_TOO_SHORT"];
/** What the document itself left unclear (publication settings are the merchant's, checked apart). */
const docBlockers = (found: any) => found.blockers.filter((blocker: string) => !PUBLICATION.includes(blocker));
const SETTINGS = { categoryId: "other", area: "خلدا", fulfilmentType: "PICKUP" };
/** The merchant sets publication data for the batch and writes a description where the PDF had none. */
async function completeForPublication(actor: { cookie: string }, view: any) {
  let res = await send(actor, view, { type: "SET_DEFAULTS", defaults: SETTINGS });
  assert.equal(res.status, 200, res.raw);
  view = res.data.view;
  for (const candidate of view.items) {
    if (candidate.state !== "PENDING" || (candidate.description ?? "").length >= 10) continue;
    res = await send(actor, view, { type: "EDIT", itemId: candidate.id, patch: { description: `${candidate.name}: وصف كتبه التاجر` } });
    assert.equal(res.status, 200, res.raw);
    view = res.data.view;
  }
  return view;
}
const item = (view: any, name: string, nth = 0) => {
  const found = view.items.filter((candidate: any) => candidate.name === name)[nth];
  assert.ok(found, `missing ${name}`);
  return found;
};

const merchant = await register("تاجر المنيو");
const other = await register("تاجر آخر");
const conversationId = (await request("/ai/conversations", "POST", {}, merchant.cookie)).data.id as string;
// An existing product of this merchant: the import must flag it, not overwrite or merge it.
// Stage 0: the existing product carries a photo in Jassim's (stubbed) storage, owned by the merchant.
const juicePhoto = `/objects/listing-photos/${merchant.id}/${randomUUID()}.png`;
stored.set(juicePhoto, { bytes: Buffer.from(TEST_PNG), contentType: "image/png", owner: merchant.id, visibility: "private" });
const existing = await request("/listings", "POST", {
  title: "عصير برتقال 250 مل", description: "عصير برتقال طازج للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "1.250", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [],
  // Publication needs a real photo and the seller's consent to show a phone (contact-first).
  contactSharing: { phone: true, whatsapp: false },
}, merchant.cookie);
assert.equal(existing.status, 201, existing.raw);
const existingId: string = existing.data.id;

let menu: any;

await test("CI-01 Arabic menu PDF in the conversation: candidates, card block, nothing listed; same file returns the same import", async () => {
  const before = await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id));
  const created = await upload(merchant, "ar-menu.pdf", conversationId);
  assert.equal(created.status, 201, created.raw);
  menu = CatalogImportView.parse(created.data);
  assert.equal(menu.status, "REVIEW");
  assert.equal(menu.pageCount, 2);
  assert.equal(menu.marketCurrency, "JOD");
  assert.ok(menu.items.length >= 7);
  const after = await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id));
  assert.equal(after.length, before.length, "nothing becomes a product before approval");
  // The conversation got the merchant's file message, Jassim's summary and the live card.
  const rows = await db.select().from(messages).where(eq(messages.conversationId, conversationId));
  assert.deepEqual(rows.map((row) => row.actor).sort(), ["ASSISTANT", "USER"]);
  assert.ok(rows.find((row) => row.actor === "ASSISTANT")!.body.includes("لن يُنشر أي منتج قبل موافقتك الصريحة"));
  const [block] = await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId));
  assert.deepEqual(block!.payload, { surface: "CATALOG_IMPORT", importId: menu.id, resultSetId: menu.id, listings: [] });
  // The conversation as the app reads it carries the card block (id only, no product data).
  const read = await request(`/ai/conversations/${conversationId}`, "GET", undefined, merchant.cookie);
  assert.equal(read.status, 200, read.raw);
  const blocks = (read.data.messages ?? []).flatMap((message: any) => message.blocks ?? []);
  const card = blocks.find((b: any) => b.payload?.surface === "CATALOG_IMPORT");
  assert.ok(card, "the CATALOG_IMPORT block is served to the app");
  assert.equal(card.payload.importId, menu.id);
  // The source PDF is kept privately for traceability.
  const [row] = await db.select().from(catalogImports).where(eq(catalogImports.id, menu.id));
  assert.deepEqual(stored.get(row!.sourceObjectPath)?.bytes, fixture("ar-menu.pdf"));
  assert.ok(row!.sourceObjectPath.startsWith(`/objects/catalog-imports/${merchant.id}/`));
  const again = await upload(merchant, "ar-menu.pdf", conversationId);
  assert.equal(again.status, 200);
  assert.equal(again.data.id, menu.id);
  assert.equal((await db.select().from(messages).where(eq(messages.conversationId, conversationId))).length, 2, "no second card");
});

await test("CI-02 review state: blockers explain what needs the merchant, duplicates are flagged and never merged", async () => {
  const classic = item(menu, "برغر كلاسيك");
  // Publication data is never guessed from the PDF: the merchant chooses it.
  assert.deepEqual(classic.blockers, ["CATEGORY_MISSING", "AREA_MISSING", "FULFILMENT_MISSING"]);
  assert.equal(classic.category, undefined);
  assert.deepEqual(docBlockers(classic), []);
  assert.equal(classic.hasImage, true);
  assert.deepEqual(classic.source.page, 1);
  assert.equal(item(menu, "برغر كلاسيك", 1).duplicate.kind, "IN_FILE");
  assert.equal(item(menu, "برغر كلاسيك", 1).duplicate.itemId, classic.id);
  assert.deepEqual(docBlockers(item(menu, "برغر نباتي")), ["PRICE_ON_REQUEST"]);
  assert.deepEqual(docBlockers(item(menu, "قهوة عربية")), ["CURRENCY_UNCLEAR"]);
  assert.ok(menu.items.find((i: any) => i.name.startsWith("كيك")).blockers.includes("MULTIPLE_PRICES"));
  assert.deepEqual(docBlockers(item(menu, "برغر دجاج")), [], "a price per size is a valid price");
  assert.deepEqual(item(menu, "عصير برتقال 250 مل").duplicate, { kind: "EXISTING", listingId: existingId, title: "عصير برتقال 250 مل" });
  // An unknown or inactive category is refused; the batch settings apply to every pending product.
  const bad = await send(merchant, menu, { type: "SET_DEFAULTS", defaults: { categoryId: "no-such-category" } });
  assert.equal(bad.status, 400, bad.raw);
  assert.equal(bad.data.code, "CATALOG_CATEGORY_INVALID");
  menu = await completeForPublication(merchant, menu);
  const ready = item(menu, "برغر كلاسيك");
  assert.deepEqual(ready.blockers, []);
  assert.deepEqual([ready.category, ready.area, ready.fulfilmentType], [{ id: "other", label: "أخرى" }, "خلدا", "PICKUP"]);
  assert.equal(ready.description, "لحم بقري مشوي مع خس وطماطم", "the PDF's own description is kept");
  assert.equal((await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id))).length, 1, "settings and edits publish nothing");
});

await test("CI-03 ownership: another merchant cannot read, see images of, or change this import", async () => {
  const classic = item(menu, "برغر كلاسيك");
  const image = await request(`/catalog-imports/${menu.id}/items/${classic.id}/image`, "GET", undefined, merchant.cookie);
  assert.equal(image.status, 200);
  assert.equal(image.contentType, "image/png");
  assert.deepEqual([...image.buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal((await request(`/catalog-imports/${menu.id}`, "GET", undefined, other.cookie)).status, 404);
  assert.equal((await request(`/catalog-imports/${menu.id}/items/${classic.id}/image`, "GET", undefined, other.cookie)).status, 404);
  assert.equal((await send(other, menu, { type: "REMOVE", itemId: classic.id })).status, 404);
  assert.equal((await request(`/catalog-imports/${menu.id}`, "GET")).status, 401);
  // Uploading into someone else's conversation is refused and nothing is kept.
  const count = stored.size;
  assert.equal((await upload(other, "images.pdf", conversationId)).status, 404);
  assert.equal(stored.size, count);
});

await test("CI-04 edits, removal, restore, the merchant's currency, and stale revisions", async () => {
  const cake = menu.items.find((i: any) => i.name.startsWith("كيك"));
  const stale = { ...menu };
  let res = await send(merchant, menu, { type: "EDIT", itemId: cake.id, patch: { name: "كيك الشوكولاتة", price: { amount: "4.500", currency: "JOD" } } });
  assert.equal(res.status, 200, res.raw);
  menu = res.data.view;
  assert.equal(menu.revision, stale.revision + 1);
  const edited = item(menu, "كيك الشوكولاتة");
  assert.deepEqual([edited.price.amount, edited.edited, edited.blockers], ["4.500", true, []]);
  res = await send(merchant, stale, { type: "REMOVE", itemId: cake.id });
  assert.equal(res.status, 409, "an old card cannot overwrite a newer state");
  assert.equal(res.data.code, "CATALOG_IMPORT_STALE");
  res = await send(merchant, menu, { type: "SET_CURRENCY", currency: "JOD" });
  menu = res.data.view;
  assert.deepEqual(item(menu, "قهوة عربية").blockers, [], "«دينار» became JOD only because the merchant said so");
  assert.equal(item(menu, "قهوة عربية").price.raw, "1.000 دينار", "the printed price is still kept");
  const veggie = item(menu, "برغر نباتي");
  res = await send(merchant, menu, { type: "REMOVE", itemId: veggie.id });
  menu = res.data.view;
  assert.equal(item(menu, "برغر نباتي").state, "REMOVED");
  res = await send(merchant, menu, { type: "RESTORE", itemId: veggie.id });
  menu = res.data.view;
  assert.equal(item(menu, "برغر نباتي").state, "PENDING");
  res = await send(merchant, menu, { type: "EDIT", itemId: veggie.id, patch: { price: { amount: "-1", currency: "JOD" } } });
  assert.equal(res.status, 400, "an invalid price is refused");
});

await test("CI-04b approval without the merchant's phone consent publishes nothing and says why", async () => {
  const classic = item(menu, "برغر كلاسيك");
  const before = await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id));
  const res = await send(merchant, menu, { type: "APPROVE", itemIds: [classic.id] });
  assert.equal(res.status, 200, res.raw);
  menu = res.data.view;
  assert.deepEqual(res.data.report.published, []);
  assert.equal(res.data.report.skipped[0]?.reasons?.[0], "PUBLISH_REFUSED", res.raw);
  assert.match(String(res.data.report.skipped[0]?.message ?? ""), /رقم هاتف/);
  assert.equal(item(menu, "برغر كلاسيك").state, "PENDING", "the product stays in review for a later approval");
  const after = await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id));
  assert.equal(after.length, before.length, "no listing was created");
});

await test("CI-05 explicit approval of selected products publishes them: exact prices, 1B options, public photo, traceability, discovery; report is exact", async () => {
  const classic = item(menu, "برغر كلاسيك");
  const chicken = item(menu, "برغر دجاج");
  const veggie = item(menu, "برغر نباتي");
  const res = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: [classic.id, chicken.id, veggie.id] });
  assert.equal(res.status, 200, res.raw);
  menu = res.data.view;
  const report = res.data.report;
  // Owner decision: a product without a photo in the PDF is not published; it is kept as the
  // merchant's draft (exact price and options) until they add a photo.
  assert.deepEqual(report.published.map((s: any) => s.title), ["برغر كلاسيك"]);
  assert.deepEqual(report.saved.map((s: any) => s.title), ["برغر دجاج"]);
  assert.deepEqual(report.skipped, [{ itemId: veggie.id, name: "برغر نباتي", reasons: ["PRICE_ON_REQUEST"] }]);
  const drafts = await db.select().from(offers).where(inArray(offers.id, [...report.published, ...report.saved].map((s: any) => s.listingId)));
  const byTitle = Object.fromEntries(drafts.map((row) => [row.data.title, row]));
  const burger = byTitle["برغر كلاسيك"]!;
  assert.equal(burger.status, "PUBLISHED", "the merchant approved it: it is a real catalog product");
  assert.equal(burger.data.categoryId, "other");
  assert.equal(burger.data.area, "خلدا");
  assert.ok(burger.data.__publishFingerprint, "published by the listing authority (fingerprinted body)");
  assert.equal(burger.unitPriceMinor, 2500, "2.500 JOD exactly");
  assert.equal(burger.sellerId, merchant.id);
  assert.equal(burger.data.description, "لحم بقري مشوي مع خس وطماطم");
  assert.deepEqual(burger.data.catalogImport, { importId: menu.id, itemId: classic.id, page: 1, section: "البرغر" });
  assert.match(burger.data.imageUrl, new RegExp(`^/objects/listing-photos/${merchant.id}/`));
  assert.deepEqual(burger.data.imageUrls, [], "extra photos only (the main one is imageUrl)");
  assert.equal(stored.get(burger.data.imageUrl)?.contentType, "image/png");
  assert.equal(stored.get(burger.data.imageUrl)?.visibility, "public", "a published product's photo is public like any listing photo");
  const addons = ListingOptions.parse(burger.data.options).groups[0]!;
  assert.deepEqual([addons.kind, addons.selection, addons.required], ["ADDON", "MULTI", false]);
  assert.deepEqual(addons.values.map((v) => [v.label, v.deltaMinor]), [["جبنة إضافية", 350], ["بيكون", 500]], "extra charges stay extra charges");
  const sized = byTitle["برغر دجاج"]!;
  assert.equal(sized.status, "DRAFT", "no photo: the merchant's draft, never public");
  assert.equal(sized.data.imageUrl, undefined);
  assert.equal(item(menu, "برغر دجاج").state, "SAVED");
  assert.equal(sized.unitPriceMinor, 1750, "base = the cheapest size");
  assert.deepEqual(ListingOptions.parse(sized.data.options).groups[0]!.values.map((v) => [v.label, v.deltaMinor]), [["صغير", 0], ["كبير", 1000]]);
  assert.equal(item(menu, "برغر كلاسيك").state, "PUBLISHED");
  assert.equal(item(menu, "برغر كلاسيك").listingId, burger.id);
  // Buyers see it through the existing listing read and discovery, with its options.
  const seen = await request(`/listings/${burger.id}`, "GET", undefined, other.cookie);
  assert.equal(seen.status, 200, seen.raw);
  assert.deepEqual([seen.data.status, seen.data.title, seen.data.unitPrice, seen.data.fulfilmentType], ["PUBLISHED", "برغر كلاسيك", "2.500", "PICKUP"]);
  const found = await request(`/listings?search=${encodeURIComponent("برغر كلاسيك")}`, "GET", undefined, other.cookie);
  assert.equal(found.status, 200, found.raw);
  assert.ok(found.data.some((row: any) => row.id === burger.id), "discoverable in search");
  // The product the merchant could not approve (price on request) is not listed anywhere.
  const stray = (await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).filter((row) => row.data.catalogImport?.itemId === veggie.id);
  assert.deepEqual(stray, [], "an unapproved product leaves no row, not even a draft");
  assert.ok(!found.data.some((row: any) => row.title === "برغر نباتي"));
  // Approving again does not duplicate.
  const again = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: [classic.id] });
  assert.deepEqual(again.data.report, { published: [], saved: [], skipped: [{ itemId: classic.id, name: "برغر كلاسيك", reasons: ["ALREADY_PUBLISHED"] }] });
  menu = again.data.view;
  assert.equal((await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).length, drafts.length + 1);
});

await test("CI-06 approve all valid, then finish by removing what stays unclear", async () => {
  let res = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  menu = res.data.view;
  // Products with a photo are published; those without one are kept as drafts (owner decision).
  const savedTitles = [...res.data.report.published, ...res.data.report.saved].map((s: any) => s.title).sort();
  assert.ok(savedTitles.includes("كنافة نابلسية") && savedTitles.includes("قهوة عربية") && savedTitles.includes("كيك الشوكولاتة"));
  // «Save all valid» leaves likely duplicates to the merchant (review RV-03): the juice that exists
  // already and the second classic burger are reported, not saved.
  assert.deepEqual(
    res.data.report.skipped.map((s: any) => [s.name, s.reasons]).sort(),
    [["برغر كلاسيك", ["POSSIBLE_DUPLICATE"]], ["برغر نباتي", ["PRICE_ON_REQUEST"]], ["عصير برتقال 250 مل", ["POSSIBLE_DUPLICATE"]]].sort(),
  );
  assert.ok(!savedTitles.includes("عصير برتقال 250 مل"));
  assert.equal(menu.status, "REVIEW", "an unresolved item keeps the review open");
  for (const name of ["برغر نباتي", "عصير برتقال 250 مل"]) {
    res = await send(merchant, menu, { type: "REMOVE", itemId: item(menu, name).id });
    menu = res.data.view;
  }
  res = await send(merchant, menu, { type: "REMOVE", itemId: menu.items.find((i: any) => i.name === "برغر كلاسيك" && i.state === "PENDING").id });
  menu = res.data.view;
  res = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(res.data.view.status, "SAVED");
  const coffee = (await db.select().from(offers).where(and(eq(offers.sellerId, merchant.id)))).find((row) => row.data.title === "قهوة عربية")!;
  assert.equal(coffee.unitPriceMinor, 1000);
  assert.equal(coffee.status, coffee.data.imageUrl ? "PUBLISHED" : "DRAFT", "public only with a real photo");
  // Removed products never became listings.
  const titles = (await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).map((row) => row.data.title);
  assert.equal(titles.filter((title) => title === "برغر نباتي").length, 0);
  assert.equal(titles.filter((title) => title === "عصير برتقال 250 مل").length, 1, "only the merchant's existing juice");
  assert.ok(stored.has(`/objects/catalog-imports/${merchant.id}/${menu.id}/source.pdf`), "the source PDF of saved products is kept");
});

await test("CI-07 mixed multi-currency PDF: a USD price is never converted or published; a refusal by the listing authority leaves nothing", async () => {
  const res = await upload(merchant, "mixed.pdf");
  assert.equal(res.status, 201, res.raw);
  let view = await completeForPublication(merchant, res.data);
  assert.deepEqual(item(view, "Apple AirPods").blockers, ["CURRENCY_MISMATCH"]);
  assert.deepEqual(item(view, "شاحن سريع Fast Charger").blockers, []);
  // A phone number in the text is refused by the existing listing contact rule, at publication.
  const charger = item(view, "شاحن سريع Fast Charger");
  const edited = await send(merchant, view, { type: "EDIT", itemId: charger.id, patch: { description: "شاحن أصلي، للطلب اتصل على 0791234567" } });
  view = edited.data.view;
  const before = (await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id))).length;
  const approved = await send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(approved.status, 200, approved.raw);
  assert.ok(approved.data.report.skipped.some((s: any) => s.name === "Apple AirPods" && s.reasons.includes("CURRENCY_MISMATCH")));
  const refused = approved.data.report.skipped.find((s: any) => s.itemId === charger.id);
  assert.deepEqual(refused?.reasons, ["PUBLISH_REFUSED"]);
  assert.ok(typeof refused.message === "string" && refused.message.length > 5, "the listing authority's own explanation");
  assert.equal(item(approved.data.view, "شاحن سريع Fast Charger").state, "PENDING", "a refused product stays in review to fix");
  const rows = await db.select().from(offers).where(eq(offers.sellerId, merchant.id));
  assert.equal(rows.filter((row) => row.data.catalogImport?.itemId === charger.id && row.data.catalogImport?.importId === view.id).length, 0, "the refused product's savepoint left no draft and no options");
  assert.equal(rows.length, before + approved.data.report.published.length + approved.data.report.saved.length);
  const phone = rows.find((row) => row.data.title === "Samsung Galaxy A54 سامسونج")!;
  assert.equal(phone.status, "DRAFT", "this PDF has no product photos: kept as the merchant's drafts, never public");
  assert.equal(phone.unitPriceMinor, 289_000);
  assert.deepEqual(ListingOptions.parse(phone.data.options).groups[0]!.values.map((v) => v.label), ["128GB", "256GB"]);
  // Fixed by the merchant, it publishes.
  const fixed = await send(merchant, approved.data.view, { type: "EDIT", itemId: charger.id, patch: { description: "شاحن أصلي سريع بقوة 25 واط" } });
  const retry = await send(merchant, fixed.data.view, { type: "APPROVE", sharePhone: true, itemIds: [charger.id] });
  assert.deepEqual(retry.data.report.saved.map((s: any) => s.title), ["شاحن سريع Fast Charger"], "fixed by the merchant, it is kept (as a draft until it has a photo)");
});

await test("CI-08 bad files fail honestly and leave nothing behind; discard removes the stored copies", async () => {
  const count = stored.size;
  const imports = (await db.select().from(catalogImports).where(eq(catalogImports.ownerUserId, other.id))).length;
  const cases: Array<[string, Buffer, number, string]> = [
    ["notes.txt", Buffer.from("burger 2.500"), 415, "CATALOG_NOT_PDF"],
    ["fake.pdf", Buffer.from("\x89PNG\r\n\x1a\nnot a pdf at all"), 415, "CATALOG_NOT_PDF"],
    ["broken.pdf", Buffer.from("%PDF-1.7\nbroken broken broken"), 422, "CATALOG_PDF_MALFORMED"],
    ["encrypted.pdf", fixture("encrypted.pdf"), 422, "CATALOG_PDF_ENCRYPTED"],
    ["scanned.pdf", fixture("scanned.pdf"), 422, "CATALOG_NO_TEXT"],
    ["real-invoice.pdf", fixture("real-invoice.pdf"), 422, "CATALOG_INVOICE"],
  ];
  for (const [name, bytes, status, code] of cases) {
    const res = await upload(other, name, undefined, bytes);
    assert.equal(res.status, status, `${name}: ${res.raw}`);
    assert.equal(res.data.code, code, name);
    assert.ok(typeof res.data.error === "string" && res.data.error.length > 10, `${name} explains itself`);
  }
  const big = await upload(other, "big.pdf", undefined, Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(10 * 1024 * 1024 + 10, 0x20)]));
  assert.equal(big.status, 413);
  assert.equal(stored.size, count, "no file kept for a failed import");
  assert.equal((await db.select().from(catalogImports).where(eq(catalogImports.ownerUserId, other.id))).length, imports);
  const res = await upload(other, "images.pdf");
  assert.equal(res.status, 201, res.raw);
  assert.equal(res.data.items.filter((i: any) => i.hasImage).length, 3);
  const discarded = await send(other, res.data, { type: "DISCARD" });
  assert.equal(discarded.data.view.status, "DISCARDED");
  assert.equal([...stored.keys()].filter((key) => key.includes(res.data.id)).length, 0, "discarded file and images are deleted");
  assert.equal((await send(other, discarded.data.view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" })).status, 409);
});

server.close();
await closeUploads();
await pool.end();
