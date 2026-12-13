/**
 * PDF catalog import — publication safety (docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md §11).
 *
 * PS: the listing authority makes a product's photo public inside the product's savepoint, before the
 *     approval commits. If the approval then rolls back (or is refused, cancelled, retried, or the
 *     process dies), no public photo may remain. Each case is reproduced for real (a database trigger
 *     fails the approval's own final write; a held row lock stands in for an approval still running;
 *     planted leftovers stand in for a crash), and the photo is fetched as a guest and as another
 *     merchant through the real storage route.
 * DS: the 10-character description minimum on a 200-product menu with incomplete data: what the PDF
 *     describes publishes as printed, the rest stays unpublished with its reason, nothing is invented,
 *     and the platform rule is not weakened.
 * Object storage is the same in-memory stand-in as the other catalog-import suites.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { catalogImports, db, offers, pool } from "@workspace/db";
import { ObjectStorageService, ObjectNotFoundError } from "../src/lib/objectStorage";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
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
/** Every ACL change, in order: the evidence that a photo was public at some point. */
const aclLog: Array<{ path: string; visibility: string }> = [];
storage.trySetObjectEntityAclPolicy = async (path: string, policy: { owner: string; visibility: string }) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  aclLog.push({ path, visibility: policy.visibility });
  Object.assign(entry, policy);
  return path;
};
storage.canAccessObjectEntity = async ({ userId, objectFile }: { userId?: string; objectFile: { name: string } }) => {
  const entry = stored.get(objectFile.name);
  return Boolean(entry && (entry.visibility === "public" || entry.owner === userId));
};
storage.downloadObject = async (file: { name: string }) => new Response(stored.get(file.name)?.bytes ?? Buffer.alloc(0));

const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../test/fixtures/catalog-import/${name}`, import.meta.url)));

let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "", raw?: { bytes: Buffer; name?: string; type?: string }) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(raw ? { "content-type": raw.type ?? "application/pdf", ...(raw.name ? { "X-File-Name": encodeURIComponent(raw.name) } : {}) } : method !== "GET" ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.73.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}),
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
const phoneBase = 51_550_000 + ((Date.now() + process.pid + 41) % 40_000);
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
const upload = (actor: Actor, name: string, bytes: Buffer) => request(`/catalog-imports`, "POST", undefined, actor.cookie, { bytes, name });
const send = (actor: Actor, view: { id: string; revision: number }, event: Record<string, unknown>, signal?: AbortSignal) =>
  signal
    ? fetch(`${base}/catalog-imports/${view.id}/events`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ revision: view.revision, ...event }), signal })
    : request(`/catalog-imports/${view.id}/events`, "POST", { revision: view.revision, ...event }, actor.cookie);
const reload = async (actor: Actor, id: string) => (await request(`/catalog-imports/${id}`, "GET", undefined, actor.cookie)).data;
const SETTINGS = { categoryId: "other", area: "خلدا", fulfilmentType: "PICKUP" };
async function ready(actor: Actor, view: any) {
  let res: any = await send(actor, view, { type: "SET_DEFAULTS", defaults: SETTINGS });
  assert.equal(res.status, 200, res.raw);
  view = res.data.view;
  const missing = view.items.filter((i: any) => i.state === "PENDING" && (i.description ?? "").trim().length < 10);
  for (const i of missing) {
    res = await send(actor, view, { type: "EDIT", itemId: i.id, patch: { description: `${i.name}: وصف كتبه التاجر` } });
    assert.equal(res.status, 200, res.raw);
    view = res.data.view;
  }
  return view;
}
const sealedOf = (ownerId: string) => [...stored.keys()].filter((key) => key.startsWith(`/objects/listing-photos/${ownerId}/sealed-`));
const intentsOf = (ownerId: string) => [...stored.keys()].filter((key) => key.startsWith(`/objects/catalog-imports/${ownerId}/`) && key.endsWith(".intent"));
const listingsOf = async (importId: string) =>
  db.select().from(offers).where(sql`${offers.data}->'catalogImport'->>'importId' = ${importId}`);
const fetchPhoto = (path: string, cookie = "") => request(`/storage${path}`, "GET", undefined, cookie);

const merchant = await register("تاجر سلامة النشر");
const other = await register("تاجر آخر للنشر");
const imagesPdf = fixture("images.pdf");
const { sweepCatalogImports, deleteCatalogImportFilesForOwner } = await import("../src/lib/catalog-import/retention");

// The approval's own final write fails for these imports only: a real rollback after every product's
// savepoint (and its public photo) has already succeeded.
await db.execute(sql`CREATE TABLE IF NOT EXISTS ps_fail_imports (id text PRIMARY KEY)`);
await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION ps_fail_import() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ps_fail_imports WHERE id = NEW.id) THEN RAISE EXCEPTION 'ps: approval write fails'; END IF;
  RETURN NEW;
END $$`));
await db.execute(sql`DROP TRIGGER IF EXISTS ps_fail_import ON catalog_imports`);
await db.execute(sql.raw(`CREATE TRIGGER ps_fail_import BEFORE UPDATE ON catalog_imports FOR EACH ROW EXECUTE FUNCTION ps_fail_import()`));

let rolledBack: any;
let failedPhotos: string[] = [];
await test("PS-01 full rollback: photos made public inside savepoints are made private and removed; nothing is served; nothing listed", async () => {
  const created = await upload(merchant, "rollback.pdf", imagesPdf);
  assert.equal(created.status, 201, created.raw);
  const view = await ready(merchant, created.data);
  assert.equal(view.items.filter((i: any) => i.hasImage).length, 3);
  await db.execute(sql`INSERT INTO ps_fail_imports (id) VALUES (${view.id})`);
  const before = aclLog.length;
  const res: any = await send(merchant, view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(res.status, 500, res.raw);

  // Reproduced: inside the approval, each product's sealed photo was set public…
  const madePublic = aclLog.slice(before).filter((entry) => entry.visibility === "public").map((entry) => entry.path);
  assert.equal(madePublic.length, 3, JSON.stringify(aclLog.slice(before)));
  failedPhotos = madePublic;
  // …then the approval rolled back: no listing row, the review unchanged.
  assert.equal((await listingsOf(view.id)).length, 0);
  const after = await reload(merchant, view.id);
  assert.equal(after.revision, view.revision);
  assert.ok(after.items.every((i: any) => i.state === "PENDING"));
  // The photos were made private again, then removed; no intent is left; nothing is served.
  for (const path of madePublic) {
    const history = aclLog.slice(before).filter((entry) => entry.path === path).map((entry) => entry.visibility);
    assert.equal(history.at(-1), "private", `${path} made private after being public: ${history.join(" → ")}`);
    assert.equal(stored.has(path), false, `${path} removed`);
    assert.equal((await fetchPhoto(path)).status, 404);
    assert.equal((await fetchPhoto(path, other.cookie)).status, 404);
  }
  assert.deepEqual(sealedOf(merchant.id), []);
  assert.deepEqual(intentsOf(merchant.id), []);
  rolledBack = after;
});

await test("PS-02 retry after the rollback publishes once: new public photos served to others, the failed attempt's photos stay gone", async () => {
  await db.execute(sql`DELETE FROM ps_fail_imports`);
  const res: any = await send(merchant, rolledBack, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.data.report.published.length, 3);
  const rows = await listingsOf(rolledBack.id);
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.status, "PUBLISHED");
    const photo = (row.data as any).imageUrl as string;
    assert.match(photo, new RegExp(`/sealed-${row.id}\\.png$`));
    assert.equal(stored.get(photo)?.visibility, "public");
    assert.equal((await fetchPhoto(photo, other.cookie)).status, 200);
    assert.equal((await fetchPhoto(photo)).status, 200);
    assert.ok(!failedPhotos.includes(photo));
  }
  assert.deepEqual(sealedOf(merchant.id).sort(), rows.map((row) => (row.data as any).imageUrl).sort());
  for (const path of failedPhotos) assert.equal(stored.has(path), false);
  assert.deepEqual(intentsOf(merchant.id), []);
});

await test("PS-03 partial success: the refused product's photo is removed, the published one is public, nothing else remains", async () => {
  const seller = await register("تاجر النشر الجزئي");
  const created = await upload(seller, "partial.pdf", imagesPdf);
  let view = await ready(seller, created.data);
  const [refused, accepted] = view.items.filter((i: any) => i.hasImage);
  const edited: any = await send(seller, view, { type: "EDIT", itemId: refused.id, patch: { description: "للطلب اتصل على 0791234567 فورًا" } });
  assert.equal(edited.status, 200, edited.raw);
  view = edited.data.view;
  const res: any = await send(seller, view, { type: "APPROVE", sharePhone: true, itemIds: [refused.id, accepted.id] });
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(res.data.report.published.map((p: any) => p.itemId), [accepted.id]);
  assert.deepEqual(res.data.report.skipped.find((s: any) => s.itemId === refused.id)?.reasons, ["PUBLISH_REFUSED"]);
  const rows = await listingsOf(view.id);
  assert.equal(rows.length, 1);
  const photo = (rows[0]!.data as any).imageUrl as string;
  // The only sealed photo left is the published product's; the refused one's snapshot is gone.
  assert.deepEqual(sealedOf(seller.id), [photo]);
  assert.equal((await fetchPhoto(photo, other.cookie)).status, 200);
  assert.deepEqual(intentsOf(seller.id), []);
  const after = await reload(seller, view.id);
  assert.equal(after.items.find((i: any) => i.id === refused.id).state, "PENDING");
});

let repeated: { seller: Actor; id: string } | undefined;
await test("PS-04 repeated approval: a double send publishes once; approving a published product again creates no photo", async () => {
  const seller = await register("تاجر التكرار");
  const created = await upload(seller, "repeat.pdf", imagesPdf);
  const view = await ready(seller, created.data);
  const first = view.items.filter((i: any) => i.hasImage)[0];
  const [a, b] = await Promise.all([
    send(seller, view, { type: "APPROVE", sharePhone: true, itemIds: [first.id] }),
    send(seller, view, { type: "APPROVE", sharePhone: true, itemIds: [first.id] }),
  ]) as any[];
  assert.deepEqual([a.status, b.status].sort(), [200, 409], `${a.raw} | ${b.raw}`);
  assert.equal((await listingsOf(view.id)).length, 1);
  assert.equal(sealedOf(seller.id).length, 1);
  const current = await reload(seller, view.id);
  const keys = stored.size;
  const again: any = await send(seller, current, { type: "APPROVE", sharePhone: true, itemIds: [first.id] });
  assert.equal(again.status, 200, again.raw);
  assert.deepEqual(again.data.report.skipped[0].reasons, ["ALREADY_PUBLISHED"]);
  assert.equal(stored.size, keys, "no snapshot, no intent for an already published product");
  assert.equal((await listingsOf(view.id)).length, 1);
  assert.deepEqual(intentsOf(seller.id), []);
  repeated = { seller, id: view.id };
});

await test("PS-05 cancellation: the client aborts mid-approval; the outcome is all-or-nothing per product and no stray photo remains", async () => {
  const seller = await register("تاجر الإلغاء");
  const created = await upload(seller, "cancel.pdf", imagesPdf);
  const view = await ready(seller, created.data);
  const controller = new AbortController();
  const pending = (send(seller, view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" }, controller.signal) as Promise<Response>).catch((error) => error);
  setTimeout(() => controller.abort(), 5);
  await pending;
  // An aborted client does not stop the server: the approval still runs to its end. A free row lock
  // proves nothing (the abort can land before the server takes it), so wait for the outcome itself:
  // the review's revision moves when the approval commits. Then wait for the post-commit resolution.
  let after: any;
  for (let i = 0; i < 200; i++) {
    after = await reload(seller, view.id);
    if (after.revision !== view.revision) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.notEqual(after.revision, view.revision, "the approval completed on the server after the client left");
  for (let i = 0; i < 100 && intentsOf(seller.id).length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const rows = await listingsOf(view.id);
  const published = after.items.filter((i: any) => i.state === "PUBLISHED");
  assert.equal(rows.length, published.length);
  assert.deepEqual(sealedOf(seller.id).sort(), rows.map((row) => (row.data as any).imageUrl).filter(Boolean).sort());
  for (const row of rows) assert.equal(stored.get((row.data as any).imageUrl)?.visibility, "public");
  assert.deepEqual(intentsOf(seller.id), []);
});

await test("PS-06 crash leftovers: never served; the sweep waits for a running approval, then removes the photo; a committed product keeps its photo", async () => {
  assert.ok(repeated);
  const { seller, id } = repeated!;
  const old = new Date(Date.now() - 60 * 60 * 1000);
  const plant = (listingId: string, photoBytes = imagesPdf.subarray(0, 64)) => {
    const photo = `/objects/listing-photos/${seller.id}/sealed-${listingId}.png`;
    const intent = `/objects/catalog-imports/${seller.id}/${id}/publish-${listingId}.intent`;
    stored.set(photo, { bytes: Buffer.from(photoBytes), contentType: "image/png", owner: seller.id, visibility: "public", created: old });
    stored.set(intent, { bytes: Buffer.from(photo), contentType: "text/plain", created: old });
    return { photo, intent };
  };
  // A process that died after the authority set the photo public, before the approval committed.
  const crashed = plant(randomUUID());
  // The storage route serves listing photos to others only for a committed PUBLISHED listing.
  assert.equal((await fetchPhoto(crashed.photo)).status, 404);
  assert.equal((await fetchPhoto(crashed.photo, other.cookie)).status, 404);

  // An approval still running on that import (its row lock held): the sweep leaves the intent.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM catalog_imports WHERE id = $1 FOR UPDATE", [id]);
    const held = await sweepCatalogImports(new Date(), new ObjectStorageService());
    assert.equal(stored.has(crashed.photo), true, JSON.stringify(held));
    assert.equal(stored.has(crashed.intent), true);
  } finally {
    await client.query("COMMIT");
    client.release();
  }
  // Not yet old enough: left alone.
  const young = plant(randomUUID());
  stored.get(young.intent)!.created = new Date();
  const swept = await sweepCatalogImports(new Date(), new ObjectStorageService());
  assert.equal(stored.has(crashed.photo), false, JSON.stringify(swept));
  assert.equal(stored.has(crashed.intent), false);
  assert.ok(swept.photosRemoved >= 1 && swept.intentsResolved >= 1, JSON.stringify(swept));
  assert.equal(aclLog.filter((entry) => entry.path === crashed.photo).at(-1)?.visibility, "private");
  assert.equal(stored.has(young.photo), true);

  // An intent whose listing committed: only the intent goes, the published photo stays public.
  const [published] = await listingsOf(id);
  const photo = (published!.data as any).imageUrl as string;
  const intent = `/objects/catalog-imports/${seller.id}/${id}/publish-${published!.id}.intent`;
  stored.set(intent, { bytes: Buffer.from(photo), contentType: "text/plain", created: old });
  await sweepCatalogImports(new Date(), new ObjectStorageService());
  assert.equal(stored.has(intent), false);
  assert.equal(stored.get(photo)?.visibility, "public");
  assert.equal((await fetchPhoto(photo, other.cookie)).status, 200);

  // Account deletion resolves every intent of the owner, young or old.
  await deleteCatalogImportFilesForOwner(seller.id, new ObjectStorageService());
  assert.equal(stored.has(young.photo), false);
  assert.deepEqual(intentsOf(seller.id), []);
  assert.equal(stored.has(photo), true, "a published listing's photo is not an import file");
});

// ── DS: the description minimum on a large, incomplete menu ──
const pdfDescription = (n: number) => `وصف الصنف ${n} كما طبعه المطعم في قائمته`;
const numberOf = (name: string) => Number(/صنف رقم (\d+)/.exec(name)?.[1]);
await test("DS-01 a 200-product menu: products the PDF describes publish as printed; the rest stay unpublished and say why; nothing is invented; the platform rule is unchanged", async () => {
  const seller = await register("مطعم القائمة الكبيرة");
  const started = Date.now();
  const created = await upload(seller, "large-menu.pdf", fixture("large-menu.pdf"));
  assert.equal(created.status, 201, created.raw);
  const extractedMs = Date.now() - started;
  let view = created.data;
  assert.equal(view.items.length, 200, `extracted ${view.items.length}`);
  const res0: any = await send(seller, view, { type: "SET_DEFAULTS", defaults: SETTINGS });
  view = res0.data.view;
  const described = view.items.filter((i: any) => (i.description ?? "").trim().length >= 10);
  // Every 3rd product printed a description (66); "حار" (every 10th, not 3rd) is too short.
  assert.equal(described.length, 66);
  for (const i of described) assert.equal(i.description, pdfDescription(numberOf(i.name)));
  const short = view.items.filter((i: any) => numberOf(i.name) % 10 === 0 && numberOf(i.name) % 3 !== 0);
  assert.ok(short.every((i: any) => i.blockers.includes("DESCRIPTION_TOO_SHORT")));
  const ready0 = view.items.filter((i: any) => !i.blockers.length);
  const t = Date.now();
  const res: any = await send(seller, view, { type: "APPROVE", sharePhone: true, itemIds: "ALL_VALID" });
  assert.equal(res.status, 200, res.raw);
  const approveMs = Date.now() - t;
  // Owner decision: a product with no photo in the PDF is kept as the merchant's draft, never public.
  assert.equal(res.data.report.published.length + res.data.report.saved.length, ready0.length);
  assert.equal(res.data.report.published.length, 0, "this menu has no product photos: nothing becomes public");
  const rows = await listingsOf(view.id);
  assert.equal(rows.length, ready0.length);
  // Kept text is exactly what the PDF printed: nothing generated, nothing padded.
  for (const row of rows) assert.equal((row.data as any).description, pdfDescription(numberOf((row.data as any).title)));
  const after = await reload(seller, view.id);
  const left = after.items.filter((i: any) => i.state === "PENDING");
  assert.equal(left.length, 200 - ready0.length);
  assert.ok(left.every((i: any) => i.blockers.length > 0));
  // Incomplete data stays blocked for its own reason, not only the description.
  assert.ok(left.some((i: any) => i.blockers.includes("MISSING_PRICE") || i.blockers.includes("PRICE_ON_REQUEST") || i.blockers.includes("PRICE_MISSING")), JSON.stringify(left.find((i: any) => numberOf(i.name) % 25 === 0)?.blockers));
  // The platform rule itself is unchanged: a listing with a 9-character description is refused.
  const direct = await request("/listings", "POST", { title: "منتج مباشر", description: "وصف قصير.", category: "أخرى", categoryId: "other", area: "خلدا", attributes: {}, unitPrice: "1.000", inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: "", imageUrls: [] }, seller.cookie);
  assert.equal(direct.status, 400, direct.raw);
  console.log(`DS-01 extracted=200 in ${extractedMs}ms; described=${described.length}; published=${ready0.length} in ${approveMs}ms; left=${left.length}`);
});

await db.execute(sql`DROP TRIGGER IF EXISTS ps_fail_import ON catalog_imports`);
await db.execute(sql`DROP TABLE IF EXISTS ps_fail_imports`);
server.close();
await pool.end();
