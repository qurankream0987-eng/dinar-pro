/**
 * PDF catalog import — independent adversarial review (docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md).
 *
 * Real HTTP against an isolated local database. Each test states the behaviour the feature must
 * have; the review recorded which ones failed on a15b687 before the fixes. Object storage is the
 * same in-memory stand-in as catalog-import.test.ts; hostile PDFs are generated here, in memory.
 */
import { TEST_PNG } from "./listing-photo-fixture";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync, constants as zlibConstants, createDeflate } from "node:zlib";
import { and, eq, inArray } from "drizzle-orm";
import { catalogImports, db, offers, orderItems, orders, pool } from "@workspace/db";
import { ListingOptions } from "@workspace/api-zod/product-options";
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
storage.downloadObject = async (file: { name: string }) => new Response(stored.get(file.name)?.bytes ?? Buffer.alloc(0));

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
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.72.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}),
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
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 29) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Rev-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
type Actor = { id: string; cookie: string };
const upload = (actor: Actor, name: string, bytes: Buffer, extra: { conversationId?: string; type?: string } = {}) =>
  request(`/catalog-imports${extra.conversationId ? `?conversationId=${extra.conversationId}` : ""}`, "POST", undefined, actor.cookie, { bytes, name, type: extra.type });
const send = (actor: Actor, view: { id: string; revision: number }, event: Record<string, unknown>) =>
  request(`/catalog-imports/${view.id}/events`, "POST", { revision: view.revision, ...event }, actor.cookie);
/** The merchant sets publication data for the batch and writes a description where the PDF had none. */
async function completeForPublication(actor: Actor, view: any) {
  let res = await send(actor, view, { type: "SET_DEFAULTS", defaults: { categoryId: "other", area: "خلدا", fulfilmentType: "PICKUP" } });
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

// ── Hostile PDFs (built here, in memory) ──
function pdf(objects: Buffer[]) {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  let length = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref)]);
}
const stream = (data: Buffer, extra = "") => Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode ${extra}>>\nstream\n`), data, Buffer.from("\nendstream")]);
const FONT = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
const page = (extra = "") => Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> ${extra} >> /Contents 4 0 R >>`);
const head = [Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"), Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")];
/** A content stream that inflates to `gigabytes` GB of newlines (≈1000:1). */
async function bomb(gigabytes: number) {
  const deflate = createDeflate({ level: 9 });
  const chunks: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => chunks.push(chunk));
  const block = Buffer.alloc(16 << 20, 0x0a);
  for (let i = 0; i < gigabytes * 64; i++) if (!deflate.write(block)) await new Promise((resolve) => deflate.once("drain", resolve));
  await new Promise((resolve) => deflate.end(resolve));
  return pdf([...head, page(), stream(Buffer.concat(chunks)), FONT]);
}
const textPdf = (text: string | string[], extraCatalog = "", more: Buffer[] = []) => {
  const lines = (Array.isArray(text) ? text : [text]).map((line, i) => `BT /F1 14 Tf 50 ${700 - i * 40} Td (${line}) Tj ET`).join("\n");
  return pdf([Buffer.from(`<< /Type /Catalog /Pages 2 0 R ${extraCatalog} >>`), head[1]!, page(), stream(deflateSync(Buffer.from(lines), { level: zlibConstants.Z_BEST_COMPRESSION })), FONT, ...more]);
};

const merchant = await register("تاجر المراجعة");
const other = await register("تاجر غريب");
const buyer = await register("مشتري المراجعة");
const conversationId = (await request("/ai/conversations", "POST", {}, merchant.cookie)).data.id as string;
// Stage 0: the existing product carries a photo in Jassim's (stubbed) storage, owned by the merchant.
const juicePhoto = `/objects/listing-photos/${merchant.id}/${randomUUID()}.png`;
stored.set(juicePhoto, { bytes: Buffer.from(TEST_PNG), contentType: "image/png", owner: merchant.id, visibility: "private" });
const existing = await request("/listings", "POST", {
  title: "عصير برتقال 250 مل", description: "عصير برتقال طازج للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "1.250", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
}, merchant.cookie);
assert.equal(existing.status, 201, existing.raw);

let menu: any;
let classicDraft: string;
/** The merchant finishes an imported draft: a real uploaded photo and phone consent, through the create path (all checks). */
async function finishDraft(actor: Actor, listingId: string, extra: Record<string, unknown>) {
  const body = await resolveUploadedPhotos({
    category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP",
    imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, ...extra,
  }, (p, b) => request(p, "POST", b, actor.cookie), actor.cookie);
  const r = await fetch(`${base}/listings`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, "Idempotency-Key": listingId }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => undefined) };
}

await test("RV-01 tenant isolation: another merchant or a guest can reach nothing of the import; the published product is public but only its owner can change it", async () => {
  const created = await upload(merchant, "ar-menu.pdf", fixture("ar-menu.pdf"), { conversationId });
  assert.equal(created.status, 201, created.raw);
  menu = await completeForPublication(merchant, created.data);
  const classic = item(menu, "برغر كلاسيك");
  const approved = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: [classic.id] });
  assert.equal(approved.status, 200, approved.raw);
  menu = approved.data.view;
  classicDraft = approved.data.report.published[0].listingId;

  for (const actor of [other, { id: "", cookie: "" }]) {
    const expect = actor.cookie ? 404 : 401;
    assert.equal((await request(`/catalog-imports/${menu.id}`, "GET", undefined, actor.cookie)).status, expect);
    for (const itemId of [classic.id, "source", "..%2Fsource.pdf", "%2E%2E%2F%2E%2E%2Fsource", item(menu, "برغر دجاج").id])
      assert.equal((await request(`/catalog-imports/${menu.id}/items/${itemId}/image`, "GET", undefined, actor.cookie)).status, expect, itemId);
    for (const event of [
      { type: "EDIT", itemId: item(menu, "برغر دجاج").id, patch: { name: "x" } },
      { type: "REMOVE", itemId: item(menu, "برغر دجاج").id },
      { type: "SET_CURRENCY", currency: "JOD" },
      { type: "SET_DEFAULTS", defaults: { area: "x" } },
      { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" },
      { type: "DISCARD" },
    ])
      assert.equal((await send(actor, menu, event)).status, actor.cookie ? 404 : 401, event.type);
    if (actor.cookie) {
      // The approved product is a public listing in its market (that is the point), but it is the merchant's alone.
      const seen = await request(`/listings/${classicDraft}`, "GET", undefined, actor.cookie);
      assert.equal(seen.status, 200, seen.raw);
      assert.equal(seen.data.status, "PUBLISHED");
      assert.equal(seen.data.catalogImport, undefined, "the import trace is not exposed to buyers");
      assert.notEqual((await request(`/listings/${classicDraft}`, "PATCH", { title: "سرقة" }, actor.cookie)).status, 200);
      assert.notEqual((await request(`/listings/${classicDraft}/options`, "PUT", { groups: [] }, actor.cookie)).status, 200);
      assert.notEqual((await request(`/listings/${classicDraft}`, "DELETE", undefined, actor.cookie)).status, 200);
      assert.notEqual((await request(`/listings/${classicDraft}/status`, "PATCH", { action: "PAUSE" }, actor.cookie)).status, 200);
      const own = await request("/listings?own=true", "GET", undefined, actor.cookie);
      assert.ok(!(own.data ?? []).some((row: any) => row.id === classicDraft));
    }
  }
  // The stored source PDF and images are not served by the generic object route.
  const [row] = await db.select().from(catalogImports).where(eq(catalogImports.id, menu.id));
  for (const path of [row!.sourceObjectPath, (row!.items as any[]).find((i) => i.imagePath)!.imagePath])
    for (const actor of [merchant, other]) assert.equal((await request(`/storage${path}`, "GET", undefined, actor.cookie)).status, 404, path);
  // Nothing changed.
  const after = await request(`/catalog-imports/${menu.id}`, "GET", undefined, merchant.cookie);
  assert.equal(after.data.revision, menu.revision);
  const [published] = await db.select().from(offers).where(eq(offers.id, classicDraft));
  assert.equal(published!.data.title, "برغر كلاسيك");
  assert.equal(published!.status, "PUBLISHED");
});

await test("RV-02 an imported product is managed with the existing listing routes; a draft left by the earlier version is still published only through the create path (all checks)", async () => {
  const own = await request("/listings?own=true", "GET", undefined, merchant.cookie);
  assert.equal(own.status, 200, "own: " + own.raw);
  assert.ok(own.data.some((row: any) => row.id === classicDraft && row.status === "PUBLISHED"), "the product is in the merchant's own listings");
  // The options of the published product are managed with the existing 1B route.
  const [current] = await db.select().from(offers).where(eq(offers.id, classicDraft));
  const options = ListingOptions.parse((current!.data as any).options);
  const put = await request(`/listings/${classicDraft}/options`, "PUT", { groups: options.groups.map((g) => ({ ...g, values: g.values.map((v) => ({ id: v.id, label: v.label, deltaMinor: v.deltaMinor })) })) }, merchant.cookie);
  assert.equal(put.status, 200, "options: " + put.raw);

  // A DRAFT saved by the earlier draft-only version (a real row shape from that version).
  const legacyId = randomUUID();
  await db.insert(offers).values({
    id: legacyId, sellerId: merchant.id, marketId: "JO", status: "DRAFT", unitPriceMinor: 3000, pricingMode: "FIXED", inventoryMode: "UNLIMITED", availableQuantity: null,
    data: { title: "شاورما", description: "", category: "", attributes: {}, pricingMode: "FIXED", rating: 0, reviewCount: 0, catalogImport: { importId: menu.id, itemId: "legacy", page: 1 } },
  });
  const body = {
    title: "شاورما", description: "شاورما دجاج مع ثوم ومخلل", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "3.000", inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  };
  const publish = async (actor: Actor, extra: Record<string, unknown> = {}) => {
    const real = await resolveUploadedPhotos({ ...body, ...extra }, (p, b) => request(p, "POST", b, actor.cookie), actor.cookie);
    return fetch(`${base}/listings`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, "Idempotency-Key": legacyId }, body: JSON.stringify(real) }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => undefined) }));
  };
  assert.equal((await request(`/listings/${legacyId}`, "GET", undefined, other.cookie)).status, 404, "a draft is never public");
  // Another merchant cannot adopt (publish) this draft by knowing its id.
  assert.notEqual((await publish(other)).status, 200);
  // The listing checks run on the draft too: a phone number in the text is refused, nothing published.
  const phone = await publish(merchant, { description: "اتصل على 0791234567 للطلب" });
  assert.equal(phone.status, 400, JSON.stringify(phone.data));
  assert.equal((await db.select().from(offers).where(eq(offers.id, legacyId)))[0]!.status, "DRAFT");
  const done = await publish(merchant);
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.id, legacyId, "the same product, not a copy");
  const [after] = await db.select().from(offers).where(eq(offers.id, legacyId));
  assert.equal(after!.status, "PUBLISHED");
  assert.deepEqual((after!.data as any).catalogImport, { importId: menu.id, itemId: "legacy", page: 1 }, "the trace to the PDF stays");
  assert.equal((await publish(merchant)).status, 200, "publishing again with the same key is idempotent");
  // A published imported product can be archived by its owner, not by anyone else.
  const chicken = await send(merchant, menu, { type: "APPROVE", sharePhone: true, itemIds: [item(menu, "برغر دجاج").id] });
  assert.equal(chicken.status, 200, chicken.raw);
  menu = chicken.data.view;
  // No photo in the PDF: kept as the merchant's draft; they add a photo and publish it through the create path.
  const chickenId = chicken.data.report.saved[0].listingId;
  assert.equal((await request(`/listings/${chickenId}`, "GET", undefined, other.cookie)).status, 404, "a photo-less draft is never public");
  const finished = await finishDraft(merchant, chickenId, { title: "برغر دجاج", description: "برغر دجاج مقرمش", unitPrice: "1.750" });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  assert.equal(finished.data.id, chickenId, "the same imported product, not a copy");
  assert.notEqual((await request(`/listings/${chickenId}`, "DELETE", undefined, other.cookie)).status, 200);
  const removed = await request(`/listings/${chickenId}`, "DELETE", undefined, merchant.cookie);
  assert.equal(removed.status, 200, removed.raw);
  assert.equal((await db.select().from(offers).where(eq(offers.id, chickenId)))[0]!.status, "ARCHIVED");
});

await test("RV-03 «publish all ready» never publishes a likely duplicate; the merchant must pick it explicitly", async () => {
  const juice = item(menu, "عصير برتقال 250 مل");
  const twin = item(menu, "برغر كلاسيك", 1);
  assert.equal(juice.duplicate.kind, "EXISTING");
  assert.equal(twin.duplicate.kind, "IN_FILE");
  let view = (await send(merchant, menu, { type: "SET_CURRENCY", currency: "JOD" })).data.view;
  const before = (await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id))).length;
  const all = await send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(all.status, 200, all.raw);
  view = all.data.view;
  const titles = [...all.data.report.published, ...all.data.report.saved].map((s: any) => s.title);
  assert.ok(!titles.includes("عصير برتقال 250 مل"), "the existing product is not duplicated by «publish all»");
  assert.equal(titles.filter((t: string) => t === "برغر كلاسيك").length, 0, "the in-file twin is not published by «publish all»");
  assert.ok(all.data.report.skipped.some((s: any) => s.itemId === juice.id && s.reasons.includes("POSSIBLE_DUPLICATE")));
  assert.equal(item(view, "عصير برتقال 250 مل").state, "PENDING", "it waits for the merchant");
  const after = (await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, merchant.id))).length;
  assert.equal(after - before, titles.length);
  // An explicit choice still publishes it (a second, different product the merchant confirmed).
  const chosen = await send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: [juice.id] });
  assert.equal(chosen.status, 200, chosen.raw);
  assert.deepEqual([...chosen.data.report.published, ...chosen.data.report.saved].map((s: any) => s.title), ["عصير برتقال 250 مل"]);
  menu = chosen.data.view;
});

await test("RV-04 one product that cannot be stored does not abort the others; the report says why", async () => {
  const res = await upload(merchant, "three.pdf", textPdf(["Lamp Alpha ..... 12.000 JOD", "Lamp Beta ..... 15.000 JOD", "Lamp Gamma ..... 18.000 JOD"]));
  assert.equal(res.status, 201, res.raw);
  let view = await completeForPublication(merchant, res.data);
  const ready = view.items.filter((i: any) => i.state === "PENDING" && !i.blockers.length && !i.duplicate);
  assert.ok(ready.length >= 3, "three ready products");
  const [good, huge, addon] = ready;
  // 3,000,000 JOD = 3e9 fils: beyond what a listing price can hold.
  view = (await send(merchant, view, { type: "EDIT", itemId: huge.id, patch: { price: { amount: "3000000", currency: "JOD" } } })).data.view;
  // An add-on of 200,000 JOD: beyond the 1B option delta limit.
  const edit = await send(merchant, view, { type: "EDIT", itemId: addon.id, patch: { price: { amount: "5", currency: "JOD" }, options: [{ kind: "ADDON", label: "إضافات", selection: "MULTI", required: false, values: [{ label: "ذهب", price: { raw: "200000", amount: "200000", currency: "JOD" } }] }] } });
  assert.equal(edit.status, 200, edit.raw);
  view = edit.data.view;
  assert.ok(item(view, huge.name).blockers.includes("PRICE_TOO_HIGH"), "shown before approval");
  assert.ok(item(view, addon.name).blockers.includes("OPTION_PRICE_TOO_HIGH"), "shown before approval");
  const approved = await send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: [good.id, huge.id, addon.id] });
  assert.equal(approved.status, 200, approved.raw);
  assert.deepEqual(approved.data.report.saved.map((s: any) => s.itemId), [good.id], "text-only PDF: kept as a draft");
  assert.deepEqual(approved.data.report.skipped.map((s: any) => [s.itemId, s.reasons]), [[huge.id, ["PRICE_TOO_HIGH"]], [addon.id, ["OPTION_PRICE_TOO_HIGH"]]]);
});

await test("RV-05 two approvals of the same card at once: one wins, no product is created twice", async () => {
  const res = await upload(merchant, "images.pdf", fixture("images.pdf"));
  assert.equal(res.status, 201, res.raw);
  const view = await completeForPublication(merchant, (await send(merchant, res.data, { type: "SET_CURRENCY", currency: "JOD" })).data.view);
  const ids = view.items.filter((i: any) => !i.blockers.length && !i.duplicate).map((i: any) => i.id);
  assert.ok(ids.length >= 1);
  const results = await Promise.all([0, 1, 2].map(() => send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: ids })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  const drafts = (await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).filter((row) => (row.data as any).catalogImport?.importId === view.id);
  assert.equal(drafts.length, ids.length, "each product once");
});

await test("RV-06 hostile and odd files: active content is ignored, broken structures fail honestly, names cannot reach paths", async () => {
  const count = stored.size;
  const js = textPdf("Burger 2.500 JOD", "/OpenAction 6 0 R /Names << /EmbeddedFiles << /Names [(x.exe) 7 0 R] >> >>", [
    Buffer.from("<< /S /JavaScript /JS (app.alert(1); require('child_process').execSync('touch /tmp/pwned'))>>"),
    Buffer.from("<< /Type /Filespec /F (x.exe) /EF << /F 8 0 R >> >>"),
    stream(deflateSync(Buffer.from("MZ not a program")), "/Type /EmbeddedFile "),
  ]);
  const evil = await upload(other, "../../etc/<img src=x onerror=alert(1)>.pdf", js);
  assert.equal(evil.status, 201, evil.raw);
  assert.deepEqual(evil.data.items.map((i: any) => i.name), ["Burger"]);
  assert.ok(!evil.data.fileName.includes("/") && !evil.data.fileName.includes("\\"), evil.data.fileName);
  const keys = [...stored.keys()].filter((key) => key.includes(evil.data.id));
  assert.deepEqual(keys, [`/objects/catalog-imports/${other.id}/${evil.data.id}/source.pdf`], "only the source is kept; no embedded file is extracted");
  await send(other, evil.data, { type: "DISCARD" });

  const cyclic = pdf([head[0]!, Buffer.from("<< /Type /Pages /Kids [2 0 R] /Count 1 >>")]);
  const deep = pdf([Buffer.from(`<< /Type /Catalog /Pages 2 0 R /X ${"[".repeat(100_000)}${"]".repeat(100_000)} >>`), head[1]!, Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>")]);
  const kids = Array.from({ length: 41 }, (_, i) => `${i + 3} 0 R`).join(" ");
  const manyPages = pdf([head[0]!, Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count 41 >>`), ...Array.from({ length: 41 }, () => Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>"))]);
  for (const [name, bytes, code] of [
    ["cyclic.pdf", cyclic, "CATALOG_PDF_MALFORMED"],
    ["deep.pdf", deep, "CATALOG_PDF_MALFORMED"],
    ["pages.pdf", manyPages, "CATALOG_PDF_TOO_MANY_PAGES"],
    ["header.pdf", Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(400, 7)]), "CATALOG_PDF_MALFORMED"],
  ] as const) {
    const res = await upload(other, name, bytes);
    assert.equal(res.status, 422, `${name}: ${res.raw}`);
    assert.equal(res.data.code, code, name);
  }
  // A PDF sent with another content type is not read (JSON-only guard), and nothing is stored.
  const wrongType = await upload(other, "menu.pdf", fixture("ar-menu.pdf"), { type: "application/octet-stream" });
  assert.ok([403, 415].includes(wrongType.status), wrongType.raw);
  assert.equal(stored.size, count);
});

await test("RV-07 a body over 10 MB is refused with a clear JSON error and the server keeps serving", async () => {
  const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(11 * 1024 * 1024, 0x20)]);
  const res = await upload(other, "big.pdf", big);
  assert.equal(res.status, 413, res.raw);
  assert.equal(typeof res.data?.error, "string", res.raw);
  assert.equal((await request(`/catalog-imports/${menu.id}`, "GET", undefined, merchant.cookie)).status, 200);
});

await test("RV-08 a decompression bomb is stopped by the memory budget, quickly, without growing the server", async () => {
  const bytes = await bomb(3);
  assert.ok(bytes.length < 10 * 1024 * 1024, `bomb is ${bytes.length} bytes`);
  const before = process.memoryUsage().rss;
  let peak = before;
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
  const started = Date.now();
  const res = await upload(other, "bomb.pdf", bytes);
  clearInterval(timer);
  const { readerMemoryPeak } = await import("../src/lib/catalog-import/pdf-reader");
  console.log("RV08_MEASURED", JSON.stringify({ fileBytes: bytes.length, ms: Date.now() - started, apiGrowthMB: Math.round((peak - before) / 1e6), readerPeakMB: Math.round(readerMemoryPeak() / 1e6), status: res.status }));
  assert.equal(res.status, 422, res.raw);
  assert.equal(res.data.code, "CATALOG_PDF_TOO_COMPLEX");
  assert.ok(Date.now() - started < 15_000, `stopped in ${Date.now() - started} ms`);
  // The reader is a separate process: the API process itself barely grows (was 405 MB in-process, 4.4 GB before any fix).
  assert.ok(peak - before < 150 * 1024 * 1024, `API process growth ${Math.round((peak - before) / 1e6)} MB`);
});

await test("RV-09 reading is limited process-wide: a burst of uploads is queued or refused, never run all at once", async () => {
  const { readerStats } = await import("../src/lib/catalog-import/pdf-reader");
  const burst = await register("تاجر الدفعة");
  const files = Array.from({ length: 8 }, (_, i) => textPdf(`Item${i} ${i + 1}.000 JOD`));
  const results = await Promise.all(files.map((bytes, i) => upload(burst, `burst-${i}.pdf`, bytes)));
  const statuses = results.map((r) => r.status);
  console.log("RV09_MEASURED", JSON.stringify({ statuses, reader: readerStats() }));
  assert.ok(statuses.every((s) => s === 201 || s === 503), statuses.join(","));
  assert.ok(statuses.includes(201));
  for (const r of results.filter((r) => r.status === 503)) assert.equal(r.data.code, "CATALOG_PDF_BUSY");
  assert.ok(readerStats().maxRunning <= readerStats().limit, JSON.stringify(readerStats()));
});

await test("RV-13 unrelated load in the API process does not reject a valid PDF; photos left out by the limits are counted", async () => {
  const { readPdf, PDF_LIMITS } = await import("../src/lib/catalog-import/pdf-reader");
  const loaded = await register("تاجر تحت الضغط");
  const results: number[] = [];
  for (let round = 0; round < 3; round++) {
    const hold: Buffer[] = [];
    const reading = upload(loaded, `load-${round}.pdf`, textPdf(`Load Lamp ${round} ..... ${round + 2}.000 JOD`));
    // Another request allocates 500 MB while this file is read (before the fix: 2 of 3 rejected).
    for (let i = 0; i < 25; i++) { hold.push(Buffer.alloc(20 * 1024 * 1024, 1)); await new Promise((resolve) => setImmediate(resolve)); }
    const res = await reading;
    results.push(res.status);
    hold.length = 0;
  }
  assert.deepEqual(results, [201, 201, 201]);
  const limited = await readPdf(fixture("images.pdf"), { ...PDF_LIMITS, maxImages: 1 });
  assert.ok(limited.ok);
  if (limited.ok) {
    assert.equal(limited.pages.flatMap((p) => p.images).length, 1);
    assert.equal(limited.skippedImages, 2, "two photos left out, counted for the merchant's note");
  }
});

await test("RV-10 rate limit: the 21st upload within an hour is refused before the file is read", async () => {
  const spammer = await register("تاجر متكرر");
  const statuses: number[] = [];
  for (let i = 0; i < 21; i++) statuses.push((await upload(spammer, `s-${i}.pdf`, Buffer.from(`not a pdf ${i}`))).status);
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(415));
  assert.equal(statuses[20], 429);
});

await test("RV-11 1B compatibility: an imported product with add-ons is priced, carted, ordered and snapshotted by the existing engine", async () => {
  // The dormant checkout engine (contact-first is this release's mode); exercised here, restored after.
  const mode = process.env.BDINAR_COMMERCE_MODE;
  process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
  try {
  const [draft] = await db.select().from(offers).where(eq(offers.id, classicDraft));
  const options = ListingOptions.parse(draft!.data.options);
  assert.ok(options.groups[0]!.id && options.groups[0]!.values.every((v) => v.id), "stable 1B ids");
  assert.equal(draft!.status, "PUBLISHED", "published by the merchant's approval in RV-01");
  const cheese = options.groups[0]!.values[0]!;
  const put = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: classicDraft, quantity: 2, selection: [cheese.id], unitPrice: "0.001", fulfilmentType: "PICKUP" }] }, buyer.cookie);
  assert.equal(put.status, 200, put.raw);
  const [line] = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  const expected = draft!.unitPriceMinor! + cheese.deltaMinor;
  assert.equal(line.unitPrice, (expected / 1000).toFixed(3), "server price = base + add-on; the client's 0.001 is ignored");
  const bad = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: classicDraft, quantity: 1, selection: ["not-a-value"], fulfilmentType: "PICKUP" }] }, buyer.cookie);
  assert.notEqual(bad.status, 200, "an unknown option id is refused");
  await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: classicDraft, quantity: 2, selection: [cheese.id], fulfilmentType: "PICKUP" }] }, buyer.cookie);
  const done = await request("/checkout", "POST", { idempotencyKey: `rv-${randomUUID()}`, items: [{ listingId: classicDraft, quantity: 2, fulfilmentType: "PICKUP", selection: [cheese.id] }], expectedSubtotalMinor: expected * 2, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(done.status, 201, done.raw);
  const [order] = await db.select().from(orders).where(inArray(orders.id, done.data.orders.map((o: any) => o.id)));
  const snapshot = (order!.data as any).items[0];
  assert.equal(snapshot.unitPriceMinor, expected);
  assert.deepEqual(snapshot.options.map((o: any) => o.valueLabel), [cheese.label]);
  // A later change of the imported product's options leaves the order as it was.
  const changed = await request(`/listings/${classicDraft}/options`, "PUT", { groups: options.groups.map((g) => ({ ...g, values: g.values.map((v) => ({ id: v.id, label: v.label, deltaMinor: v.deltaMinor + 1000 })) })) }, merchant.cookie);
  assert.equal(changed.status, 200, changed.raw);
  const [still] = await db.select().from(orders).where(eq(orders.id, order!.id));
  assert.deepEqual((still!.data as any).items, (order!.data as any).items);
  const [lineRow] = await db.select().from(orderItems).where(and(eq(orderItems.orderId, order!.id)));
  assert.equal(lineRow!.unitPriceMinor, expected);
  } finally {
    if (mode === undefined) delete process.env.BDINAR_COMMERCE_MODE; else process.env.BDINAR_COMMERCE_MODE = mode;
  }
});

await test("RV-12 the same file under review in another market is named, not a server error", async () => {
  const mover = await register("تاجر متنقل");
  const bytes = textPdf("Desk Lamp ..... 9.000 JOD");
  assert.equal((await upload(mover, "lamp.pdf", bytes)).status, 201);
  const moved = await request("/account/market", "PATCH", { marketId: "KW" }, mover.cookie);
  assert.equal(moved.status, 200, moved.raw);
  const again = await upload(mover, "lamp.pdf", bytes);
  assert.equal(again.status, 409, again.raw);
  assert.equal(again.data.code, "CATALOG_IMPORT_OTHER_MARKET");
});

server.close();
await closeUploads();
await pool.end();
