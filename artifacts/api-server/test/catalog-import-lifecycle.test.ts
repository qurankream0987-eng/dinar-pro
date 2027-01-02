/**
 * PDF catalog import lifecycle (release items 1–2, docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md §6):
 * personal-data export, account deletion (records and private files), expiry of abandoned reviews,
 * removal of working files and orphans — and what cleanup must never touch (drafts, published
 * products, their photos, other merchants' files, files still named by a review). Object storage is
 * the same in-memory stand-in as the other catalog-import suites, with listing and creation times.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync, constants as zlibConstants, createDeflate } from "node:zlib";
import { and, eq, inArray, sql } from "drizzle-orm";
import { accountMediaUsageDaily, catalogImports, db, offers, pool } from "@workspace/db";
import { ObjectStorageService, ObjectNotFoundError } from "../src/lib/objectStorage";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, installMemoryUploadEndpoint, resolveUploadedPhotos } from "./listing-photo-fixture";
// G-13: PDF catalog import is OFF by default in 1.0; these suites exercise it switched on.
process.env.DINAR_CATALOG_IMPORT = "true";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const stored = new Map<string, { bytes: Buffer; contentType: string; owner?: string; visibility?: string; created?: Date }>();
const storage = ObjectStorageService.prototype as any;
storage.saveObjectEntityFromBuffer = async (path: string, bytes: Buffer, contentType: string) => {
  if (stored.has(path)) return false;
  stored.set(path, { bytes: Buffer.from(bytes), contentType, created: new Date() });
  return true;
};
const fileOf = (path: string) => ({
  name: path,
  getMetadata: async () => [{ size: String(stored.get(path)?.bytes.length ?? 0), contentType: stored.get(path)?.contentType, generation: "1", timeCreated: stored.get(path)?.created?.toISOString() }],
  download: async () => [Buffer.from(stored.get(path)?.bytes ?? Buffer.alloc(0))],
  delete: async () => void stored.delete(path),
});
storage.listObjectEntityFiles = async (prefix: string) => [...stored.keys()].filter((path) => path.startsWith(`/objects/${prefix}`)).map(fileOf);
storage.getObjectEntityFile = async (path: string) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  return fileOf(path);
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
  return { id: registered.data.user.id as string, cookie: registered.cookie, password };
}
type Actor = { id: string; cookie: string };
/** The merchant finishes an imported draft: a real uploaded photo and phone consent, through the create path (all checks). */
async function finishDraft(actor: Actor, listingId: string, title: string, unitPrice: string) {
  const body = await resolveUploadedPhotos({
    title, description: `${title} للاختبار`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice,
    inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, (p, b) => request(p, "POST", b, actor.cookie), actor.cookie);
  const r = await fetch(`${base}/listings`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, "Idempotency-Key": listingId }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, await r.text());
}
const upload = (actor: Actor, name: string, bytes: Buffer, extra: { conversationId?: string; type?: string } = {}) =>
  request(`/catalog-imports${extra.conversationId ? `?conversationId=${extra.conversationId}` : ""}`, "POST", undefined, actor.cookie, { bytes, name, type: extra.type });
const send = (actor: Actor, view: { id: string; revision: number }, event: Record<string, unknown>) =>
  request(`/catalog-imports/${view.id}/events`, "POST", { revision: view.revision, ...event }, actor.cookie);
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


const { sweepCatalogImports, CATALOG_IMPORT_RETENTION } = await import("../src/lib/catalog-import/retention");
const DAY = 24 * 60 * 60 * 1000;
const filesOf = (ownerId: string, importId?: string) => [...stored.keys()].filter((key) => key.startsWith(`/objects/catalog-imports/${ownerId}/${importId ?? ""}`));
const age = async (importId: string, days: number) =>
  db.update(catalogImports).set({ updatedAt: new Date(Date.now() - days * DAY) }).where(eq(catalogImports.id, importId));
const rowOf = async (importId: string) => (await db.select().from(catalogImports).where(eq(catalogImports.id, importId)))[0];
const imagesPdf = fixture("images.pdf");
const publishBody = (title: string) => ({
  title, description: "منتج مستورد من ملف PDF للاختبار", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "3.000", inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
});
/** The merchant sets publication data for the batch and writes a description where the PDF had none. */
async function completeForPublication(actor: { cookie: string }, view: any) {
  let res = await send(actor as any, view, { type: "SET_DEFAULTS", defaults: { categoryId: "other", area: "خلدا", fulfilmentType: "PICKUP" } });
  assert.equal(res.status, 200, res.raw);
  view = res.data.view;
  for (const candidate of view.items) {
    if (candidate.state !== "PENDING" || (candidate.description ?? "").length >= 10) continue;
    res = await send(actor as any, view, { type: "EDIT", itemId: candidate.id, patch: { description: `${candidate.name}: وصف كتبه التاجر` } });
    assert.equal(res.status, 200, res.raw);
    view = res.data.view;
  }
  return view;
}

await test("LC-01 export: the merchant's imports (file name, products as read, states, pages) and nothing of anyone else's", async () => {
  const owner = await register("تاجر التصدير");
  const stranger = await register("تاجر آخر للتصدير");
  const mine = await upload(owner, "منيو التصدير.pdf", imagesPdf);
  assert.equal(mine.status, 201, mine.raw);
  const ready = await completeForPublication(owner, mine.data);
  // A full monthly listing limit never stops a product imported from a PDF, and it is not counted.
  process.env.DINAR_LISTING_LIMITS = "true";
  await db.insert(accountMediaUsageDaily).values({ userId: owner.id, day: new Date().toISOString().slice(0, 10), kind: "LISTINGS", units: 100 });
  const approved = await send(owner, ready, { type: "APPROVE", sharePhone: true, itemIds: [ready.items.find((i: any) => !i.blockers.length && !i.duplicate).id] });
  delete process.env.DINAR_LISTING_LIMITS;
  assert.equal(approved.status, 200, approved.raw);
  assert.equal((await db.select().from(accountMediaUsageDaily).where(eq(accountMediaUsageDaily.userId, owner.id)))[0]!.units, 100);
  assert.equal((await upload(stranger, "stranger.pdf", textPdf("Stranger Lamp ..... 4.000 JOD"))).status, 201);

  const summary = await request("/account/privacy", "GET", undefined, owner.cookie);
  assert.equal(summary.status, 200, summary.raw);
  assert.equal(summary.data.categories.find((c: any) => c.key === "catalogImports")?.count, 1);
  const exported = await request("/account/privacy/exports", "POST", { currentPassword: owner.password, idempotencyKey: `lc01-${randomUUID()}` }, owner.cookie);
  assert.equal(exported.status, 200, exported.raw);
  const imports = exported.data.export.catalogImports;
  assert.equal(imports.truncated, false);
  assert.deepEqual(imports.items.map((i: any) => i.fileName), ["منيو التصدير.pdf"], "only the owner's own import");
  const record = imports.items[0];
  assert.equal(record.id, mine.data.id);
  assert.equal(record.sourceFileKept, true);
  assert.equal(record.items.length, mine.data.items.length);
  const saved = record.items.find((i: any) => i.state === "PUBLISHED");
  assert.ok(saved?.listingId && saved.sourcePage >= 1 && saved.sourceText.length, JSON.stringify(saved));
  assert.ok(record.items.every((i: any) => typeof i.name === "string" && typeof i.photoKept === "boolean"));
  assert.doesNotMatch(exported.raw + JSON.stringify(exported.data), /\/objects\/catalog-imports\//, "no storage paths in the export");
  assert.doesNotMatch(JSON.stringify(exported.data), /Stranger Lamp/);
});

await test("LC-02 account deletion removes the import records and every private file; published imported products are archived; others untouched", async () => {
  const owner = await register("تاجر يحذف حسابه");
  const neighbour = await register("تاجر جار");
  const open = await upload(owner, "open.pdf", imagesPdf);
  const saved = await upload(owner, "saved.pdf", textPdf(["Desk Fan ..... 7.000 JOD", "Floor Fan ..... 9.000 JOD"]));
  const keep = await upload(neighbour, "neighbour.pdf", imagesPdf);
  for (const r of [open, saved, keep]) assert.equal(r.status, 201, r.raw);
  const approved = await send(owner, await completeForPublication(owner, saved.data), { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(approved.status, 200, approved.raw);
  // Text-only PDF: both kept as drafts (no photo); the merchant finishes one with a photo and publishes it.
  const draftIds = approved.data.report.saved.map((s: any) => s.listingId);
  assert.equal(draftIds.length, 2);
  await finishDraft(owner, draftIds[1], "Floor Fan", "9.000");
  assert.ok(filesOf(owner.id).length >= 4, "owner has working files before deletion");
  const neighbourFiles = filesOf(neighbour.id);
  assert.ok(neighbourFiles.length >= 4);

  const deleted = await request("/account/deletion", "POST", { currentPassword: owner.password, confirm: true }, owner.cookie);
  assert.equal(deleted.status, 200, deleted.raw);
  assert.equal((await db.select().from(catalogImports).where(eq(catalogImports.ownerUserId, owner.id))).length, 0, "records deleted");
  assert.deepEqual(filesOf(owner.id), [], "every private import file deleted");
  assert.deepEqual(filesOf(neighbour.id), neighbourFiles, "another merchant's files untouched");
  assert.equal((await rowOf(keep.data.id))?.status, "REVIEW", "another merchant's import untouched");
  const drafts = await db.select({ status: offers.status }).from(offers).where(inArray(offers.id, draftIds));
  assert.deepEqual(drafts.map((d) => d.status), ["ARCHIVED", "ARCHIVED"], "imported products follow the listing policy (archived, no longer public)");
  // The closed account cannot reach anything any more.
  assert.equal((await request(`/catalog-imports/${open.data.id}`, "GET", undefined, owner.cookie)).status, 401);
});

await test("LC-03 expiry: an abandoned review closes and loses its files; recent reviews, a merchant acting now, drafts and published products are untouched", async () => {
  const a = await register("تاجر التنظيف أ");
  const b = await register("تاجر التنظيف ب");
  const abandoned = await upload(a, "abandoned.pdf", imagesPdf);
  const recent = await upload(a, "recent.pdf", textPdf("Table Lamp ..... 11.000 JOD"));
  const active = await upload(a, "active.pdf", textPdf("Wall Lamp ..... 13.000 JOD"));
  const finished = await upload(a, "finished.pdf", textPdf(["Night Lamp ..... 6.000 JOD", "Desk Lamp Pro ..... 8.000 JOD"]));
  const bRecent = await upload(b, "b-recent.pdf", imagesPdf);
  for (const r of [abandoned, recent, active, finished, bRecent]) assert.equal(r.status, 201, r.raw);

  // A finished import: both products approved and published.
  const done = await send(a, await completeForPublication(a, finished.data), { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(done.status, 200, done.raw);
  // Text-only PDF: both kept as drafts; the merchant finishes one with a photo (one draft, one published).
  const [draftId, publishedId] = done.data.report.saved.map((s: any) => s.listingId);
  await finishDraft(a, publishedId, "Desk Lamp Pro", "8.000");
  const statuses = Object.fromEntries((await db.select({ id: offers.id, status: offers.status }).from(offers).where(inArray(offers.id, [draftId, publishedId]))).map((r) => [r.id, r.status]));
  assert.deepEqual([statuses[draftId], statuses[publishedId]], ["DRAFT", "PUBLISHED"]);
  const listingsBefore = await db.select().from(offers).where(inArray(offers.id, [draftId, publishedId]));

  await age(abandoned.data.id, 8);
  await age(active.data.id, 8);
  await age(finished.data.id, 8);
  // The merchant comes back to "active" just before the sweep: their action makes it recent again.
  const edited = await send(a, active.data, { type: "EDIT", itemId: active.data.items[0].id, patch: { name: "Wall Lamp XL" } });
  assert.equal(edited.status, 200, edited.raw);
  const abandonedFiles = filesOf(a.id, abandoned.data.id);
  const finishedFiles = filesOf(a.id, finished.data.id);
  assert.ok(abandonedFiles.length >= 4 && finishedFiles.length >= 1);

  const result = await sweepCatalogImports(new Date());
  assert.ok(result.expired >= 1 && result.finishedPurged >= 1, JSON.stringify(result));

  const expired = await rowOf(abandoned.data.id);
  assert.equal(expired?.status, "DISCARDED");
  assert.ok((expired?.notes as any[]).some((n) => n.code === "EXPIRED"));
  assert.deepEqual(filesOf(a.id, abandoned.data.id), [], "expired review's files removed");
  const view = await request(`/catalog-imports/${abandoned.data.id}`, "GET", undefined, a.cookie);
  assert.equal(view.status, 200, view.raw);
  assert.ok(view.data.items.every((i: any) => i.hasImage === false), "no broken photos in the old card");
  const late = await send(a, view.data, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(late.status, 409, "a late tap on an expired import changes nothing");
  assert.equal(late.data.code, "CATALOG_IMPORT_CLOSED");

  assert.equal((await rowOf(recent.data.id))?.status, "REVIEW", "a recent review stays");
  assert.ok(filesOf(a.id, recent.data.id).length >= 1);
  assert.equal((await rowOf(active.data.id))?.status, "REVIEW", "the merchant acting now keeps the review");
  assert.equal((await rowOf(bRecent.data.id))?.status, "REVIEW");
  assert.ok(filesOf(b.id, bRecent.data.id).length >= 4, "another merchant's files untouched");

  const finishedRow = await rowOf(finished.data.id);
  assert.equal(finishedRow?.status, "SAVED", "a finished import keeps its record (the merchant's trace)");
  assert.equal(finishedRow?.sourceObjectPath, "");
  assert.deepEqual(filesOf(a.id, finished.data.id), [], "its working files are removed");
  const listingsAfter = await db.select().from(offers).where(inArray(offers.id, [draftId, publishedId]));
  assert.deepEqual(listingsAfter, listingsBefore, "drafts and published products are unchanged");
  const listingPhotos = listingsAfter.flatMap((row: any) => [row.data.imageUrl, ...(row.data.imageUrls ?? [])]).filter(Boolean);
  for (const path of listingPhotos) assert.ok(stored.has(path), `listing photo kept: ${path}`);
  const exported = await request("/account/privacy/exports", "POST", { currentPassword: a.password, idempotencyKey: `lc03-${randomUUID()}` }, a.cookie);
  assert.equal(exported.data.export.catalogImports.items.find((i: any) => i.id === finished.data.id)?.sourceFileKept, false);

  // A second sweep finds nothing more to do (idempotent).
  const again = await sweepCatalogImports(new Date());
  assert.equal(again.expired + again.finishedPurged + again.filesDeleted, 0, JSON.stringify(again));
});

await test("LC-04 isolation and guards: a record cannot make the sweep delete another merchant's file, a file a listing uses, or a non-canonical path", async () => {
  const a = await register("تاجر الحراسة أ");
  const b = await register("تاجر الحراسة ب");
  const victim = await upload(b, "victim.pdf", imagesPdf);
  assert.equal(victim.status, 201, victim.raw);
  const victimFiles = filesOf(b.id, victim.data.id);
  // A tampered record of A naming B's files (impossible through the API) and then abandoned.
  const forged = randomUUID();
  await db.insert(catalogImports).values({
    id: forged, ownerUserId: a.id, marketId: "JO", sourceObjectPath: victimFiles.find((p) => p.endsWith("source.pdf"))!, sourceSha256: "a".repeat(64),
    fileName: "forged.pdf", byteSize: 10, pageCount: 1,
    items: victimFiles.filter((p) => p.endsWith(".png")).map((p, i) => ({ id: `p1-${i}`, name: "x", options: [], source: { page: 1, lines: [] }, issues: [], state: "PENDING", edited: false, imagePath: p })) as any,
    updatedAt: new Date(Date.now() - 30 * DAY),
  });
  // Orphans: an old canonical file with no record, a recent one, a non-canonical path, and an old
  // canonical file a listing (tampered) points at.
  const orphanOld = `/objects/catalog-imports/${a.id}/${randomUUID()}/source.pdf`;
  const orphanNew = `/objects/catalog-imports/${a.id}/${randomUUID()}/source.pdf`;
  const odd = `/objects/catalog-imports/${a.id}/not-an-import/source.pdf`;
  const usedByListing = `/objects/catalog-imports/${a.id}/${randomUUID()}/p1-1.png`;
  for (const [path, days] of [[orphanOld, 3], [orphanNew, 0], [odd, 30], [usedByListing, 30]] as const)
    stored.set(path, { bytes: Buffer.from("x"), contentType: "application/pdf", created: new Date(Date.now() - days * DAY) });
  const listing = await request("/listings", "POST", publishBody("Guarded Lamp"), a.cookie);
  assert.ok(listing.status === 201 || listing.status === 200, listing.raw);
  await db.update(offers).set({ data: sql`jsonb_set(${offers.data}, '{imageUrl}', to_jsonb(${usedByListing}::text))` }).where(eq(offers.id, listing.data.id));

  const result = await sweepCatalogImports(new Date());
  assert.deepEqual(filesOf(b.id, victim.data.id), victimFiles, "B's files survive A's forged record");
  assert.equal((await rowOf(forged))?.status, "DISCARDED", "the forged review itself expires");
  assert.equal(stored.has(orphanOld), false, "an old orphan is removed");
  assert.equal(stored.has(orphanNew), true, "a recent file without a record may be an upload in progress: kept");
  assert.equal(stored.has(odd), true, "non-canonical paths are never touched");
  assert.equal(stored.has(usedByListing), true, "a file a listing references is never deleted");
  assert.ok(result.orphansDeleted >= 1, JSON.stringify(result));
  assert.equal((await rowOf(victim.data.id))?.status, "REVIEW");
  assert.equal(CATALOG_IMPORT_RETENTION.reviewIdleMs, 7 * DAY);
});

await test("LC-05 the retention schedule names PDF imports, deleted with the account", async () => {
  const res = await request("/privacy/retention");
  assert.equal(res.status, 200);
  const record = res.data.records.find((r: any) => /PDF catalog imports/.test(r.record));
  assert.equal(record?.handling, "DELETED_ON_DELETION");
});

await test("LC-06 a file still under review answers in every conversation it is sent from, once", async () => {
  const a = await register("تاجر يعيد الإرسال");
  const conversation = async () => (await request("/ai/conversations", "POST", {}, a.cookie)).data.id as string;
  const cards = async (id: string) =>
    (await request(`/ai/conversations/${id}`, "GET", undefined, a.cookie)).data.messages.filter((message: any) => message.actor === "ASSISTANT").length;
  const [first, second] = [await conversation(), await conversation()];
  const bytes = textPdf("LC06 Lamp 3.000 JOD");
  const sent = await upload(a, "lc06.pdf", bytes, { conversationId: first });
  assert.equal(sent.status, 201, sent.raw);
  for (let press = 0; press < 2; press++) {
    const again = await upload(a, "lc06.pdf", bytes, { conversationId: second });
    assert.equal(again.data.id, sent.data.id, "the same review, not a second copy");
  }
  assert.deepEqual([await cards(first), await cards(second)], [1, 1]);
});

server.close();
await closeUploads();
await pool.end();
