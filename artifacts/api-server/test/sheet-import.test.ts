/**
 * Price-list files (wholesale network, step 2, DINAR_SHEET_IMPORT): .xlsx and .csv through the same
 * review as a PDF. supplier-list.xlsx was written by openpyxl, not by this repository. Invented
 * products only; storage in memory, no network, no model.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { catalogImports, db, offers, pool } from "@workspace/db";
import { CatalogImportView, SHEET_IMPORT_TYPES } from "@workspace/api-zod/catalog-import";
import { ObjectStorageService, ObjectNotFoundError } from "../src/lib/objectStorage";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, installMemoryUploadEndpoint, resolveUploadedPhotos } from "./listing-photo-fixture";
process.env.DINAR_CATALOG_IMPORT = "true";
process.env.DINAR_SHEET_IMPORT = "true";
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
async function request(path: string, method = "GET", body?: unknown, cookie = "", raw?: { bytes: Buffer; name?: string; type?: string }, extra: Record<string, string> = {}) {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: {
      ...extra,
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
const phoneBase = 51_650_000 + ((Date.now() + process.pid + 17) % 150_000);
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
const upload = (actor: { cookie: string }, name: string, conversationId?: string, bytes = fixture(name), type: string = name.endsWith(".csv") ? SHEET_IMPORT_TYPES[1] : SHEET_IMPORT_TYPES[0]) =>
  request(`/catalog-imports${conversationId ? `?conversationId=${conversationId}` : ""}`, "POST", undefined, actor.cookie, { bytes, name, type });
const send = (actor: { cookie: string }, view: { id: string; revision: number }, event: Record<string, unknown>) =>
  request(`/catalog-imports/${view.id}/events`, "POST", { revision: view.revision, ...event }, actor.cookie);
const item = (view: any, name: string, nth = 0) => {
  const found = view.items.filter((candidate: any) => candidate.name === name)[nth];
  assert.ok(found, `missing ${name}`);
  return found;
};

const { readSheet } = await import("../src/lib/catalog-import/sheet-reader");
const { sheetProducts } = await import("../src/lib/catalog-import/sheet-products");
const csv = (text: string) => {
  const read = readSheet(Buffer.from(text), "CSV");
  assert.ok(read.ok);
  return sheetProducts(read.sheets);
};
const products = (text: string) => {
  const found = csv(text);
  assert.ok(found.ok, JSON.stringify(found));
  return found;
};

await test("SH-01 a real workbook: prices, tiers, minimum, stock and barcode as written; hidden rows and sheets are not read", () => {
  const read = readSheet(fixture("supplier-list.xlsx"), "XLSX");
  assert.ok(read.ok);
  const found = sheetProducts(read.sheets);
  assert.ok(found.ok);
  assert.deepEqual(found.items.map((one) => one.name), ["مياه تجريبية 12×1.5 لتر", "عصير تجريبي 24×200 مل", "شاي تجريبي 100 ظرف", "قهوة تجريبية كيلو"]);
  const [water, juice, tea, coffee] = found.items;
  assert.deepEqual(water!.price, { raw: "3.1", amount: "3.1", currency: "JOD" });
  assert.equal(water!.section, "مشروبات");
  assert.deepEqual(water!.trade, { tiers: [{ minQuantity: 10, unitPrice: "2.9" }, { minQuantity: 50, unitPrice: "2.7" }], minOrder: 5, stock: 200, barcode: "6250000000011" });
  assert.equal(juice!.trade!.stock, 0);
  assert.equal(tea!.trade!.barcode, undefined, "«ABC» is not a barcode");
  assert.deepEqual(coffee!.issues, ["PRICE_ON_REQUEST"]);
  assert.deepEqual(found.notes, [{ code: "COLUMNS_IGNORED", page: 1, text: "ملاحظات داخلية" }]);
  assert.ok(!JSON.stringify(found).includes("سري"), "a hidden cost sheet stays private");
});

await test("SH-02 CSV: separators, quotes, Eastern digits, Arabic Windows encoding; nothing unclear is guessed", () => {
  const found = products("Item;Price (JOD);MOQ;Cost price\n\"Rice; 5 kg\";٤٫٥٠٠;١٠;3\nSugar;1,250;;1\n").items;
  assert.deepEqual([found[0]!.name, found[0]!.price!.amount, found[0]!.trade], ["Rice; 5 kg", "4.500", { minOrder: 10 }]);
  assert.deepEqual([found[1]!.price!.amount, found[1]!.issues], ["", ["AMBIGUOUS_NUMBER"]], "1,250 is thousands or decimals");
  assert.ok(!JSON.stringify(found).includes('"3"'), "the cost column is not read");
  const plain = products("الصنف,السعر,سعر الجملة\nأرز,5,4\n");
  assert.deepEqual([plain.items[0]!.issues, plain.items[0]!.trade], [["CURRENCY_UNCLEAR"], undefined]);
  assert.deepEqual(plain.notes, [{ code: "WHOLESALE_NO_QUANTITY", page: 1, count: 1 }]);
  assert.deepEqual(products("الصنف,السعر بالدينار الأردني,سعر الجملة,كمية الجملة\nأرز,5,4,12\n").items[0]!.trade, { tiers: [{ minQuantity: 12, unitPrice: "4" }] });
  // «صنف,سعر» then «رز,5» in windows-1256.
  const windows = readSheet(Buffer.from([0xc7, 0xe1, 0xd5, 0xe4, 0xdd, 0x2c, 0xc7, 0xe1, 0xd3, 0xda, 0xd1, 0x0a, 0xd1, 0xd2, 0x2c, 0x35, 0x0a]), "CSV");
  assert.ok(windows.ok);
  assert.deepEqual(windows.sheets[0]!.rows, [["الصنف", "السعر"], ["رز", "5"]]);
  assert.deepEqual(csv("الصنف,سعر الحبة,سعر الكرتونة\nرز,1,10\n"), { ok: false, code: "SHEET_TWO_PRICES", columns: ["سعر الحبة", "سعر الكرتونة"] });
  assert.deepEqual(csv("الصنف,السعر شامل الضريبة,السعر بلا ضريبة\nرز,1.16,1\n").ok, false, "two prices by any name");
  assert.ok(!JSON.stringify(products("الصنف,السعر,سعر التكلفة مع الشحن\nرز,5,3.777\n")).includes("3.777"));
  assert.deepEqual(csv("رز,5\nسكر,4\n"), { ok: false, code: "SHEET_NO_HEADINGS" });
  assert.equal(csv("الصنف,السعر,سعر 2026\nرز,1,9\n").ok, false, "a year is not a quantity, so these are two prices");
});

await test("SH-03 hostile files stop quickly: a zip bomb, a broken archive, an old workbook, endless tags", () => {
  const zip = (parts: [string, Buffer][]) => {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, data] of parts) {
      const packed = deflateRawSync(data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(8, 10);
      entry.writeUInt32LE(packed.length, 20);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(offset, 42);
      locals.push(local, Buffer.from(name), packed);
      central.push(entry, Buffer.from(name));
      offset += 30 + name.length + packed.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(parts.length, 10);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
  };
  const book = (sheet: Buffer) =>
    zip([
      ["xl/workbook.xml", Buffer.from('<workbook><sheets><sheet name="a" r:id="r1"/></sheets></workbook>')],
      ["xl/_rels/workbook.xml.rels", Buffer.from('<Relationships><Relationship Id="r1" Target="worksheets/s.xml"/></Relationships>')],
      ["xl/worksheets/s.xml", sheet],
    ]);
  const started = Date.now();
  assert.deepEqual(readSheet(book(Buffer.alloc(200 * 1024 * 1024)), "XLSX"), { ok: false, code: "SHEET_TOO_LARGE" });
  assert.deepEqual(readSheet(book(Buffer.from("<row>".repeat(2_000_000))), "XLSX"), { ok: true, sheets: [{ name: "a", rows: [] }] });
  assert.deepEqual(readSheet(book(Buffer.from("<row/>".repeat(6_000))), "XLSX"), { ok: false, code: "SHEET_TOO_LARGE" });
  assert.deepEqual(readSheet(fixture("supplier-list.xlsx").subarray(0, 3000), "XLSX"), { ok: false, code: "SHEET_MALFORMED" });
  assert.deepEqual(readSheet(Buffer.from("d0cf11e0a1b11ae1", "hex"), "XLSX"), { ok: false, code: "SHEET_OLD_FORMAT" });
  assert.ok(Date.now() - started < 10_000);
});

const merchant = await register("مورد الملف");
const conversationId = (await request("/ai/conversations", "POST", {}, merchant.cookie)).data.id as string;
let view: any;

await test("SH-04 the file opens the same review card; what conflicts is a blocker the merchant settles", async () => {
  const created = await upload(merchant, "supplier-list.xlsx", conversationId);
  assert.equal(created.status, 201, created.raw);
  view = CatalogImportView.parse(created.data);
  assert.equal((await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).length, 0, "nothing is listed");
  const [row] = await db.select().from(catalogImports).where(eq(catalogImports.id, view.id));
  assert.match(row!.sourceObjectPath, /source\.xlsx$/);
  const set = await send(merchant, view, { type: "SET_DEFAULTS", defaults: { categoryId: "other", area: "خلدا", fulfilmentType: "DELIVERY" } });
  view = set.data.view;
  assert.deepEqual(view.items.map((one: any) => one.blockers), [[], ["OUT_OF_STOCK"], ["WHOLESALE_INVALID"], ["PRICE_ON_REQUEST", "DESCRIPTION_TOO_SHORT"].filter((b) => view.items[3].blockers.includes(b))]);
  const tea = item(view, "شاي تجريبي 100 ظرف");
  view = (await send(merchant, view, { type: "EDIT", itemId: tea.id, patch: { withoutWholesale: true } })).data.view;
  assert.deepEqual(item(view, "شاي تجريبي 100 ظرف").blockers, []);
});

await test("SH-05 approval keeps the supplier's terms on the product, and adding its photo publishes them", async () => {
  const water = item(view, "مياه تجريبية 12×1.5 لتر");
  const approved = await send(merchant, view, { type: "APPROVE", itemIds: [water.id], sharePhone: true });
  assert.equal(approved.data.report.saved.length, 1, approved.raw);
  const id = approved.data.report.saved[0].listingId;
  const [draft] = await db.select().from(offers).where(eq(offers.id, id));
  assert.deepEqual([draft!.status, draft!.unitPriceMinor, draft!.inventoryMode, draft!.availableQuantity], ["DRAFT", 3_100, "LIMITED", 200]);
  assert.deepEqual([draft!.data.wholesaleTiers, draft!.data.minOrderQuantity], [[{ minQuantity: 10, unitPrice: "2.9" }, { minQuantity: 50, unitPrice: "2.7" }], 5]);
  assert.equal((draft!.data.catalogImport as any).barcode, "6250000000011");
  const done = await request("/listings", "POST", { title: draft!.data.title, description: draft!.data.description, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "3.100", inventoryMode: "LIMITED", availableQuantity: 200, fulfilmentType: "DELIVERY", pricingMode: "FIXED", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }}, merchant.cookie, undefined, { "Idempotency-Key": id });
  assert.equal(done.status, 200, done.raw);
  const shown = (await request(`/listings/${id}`, "GET", undefined, merchant.cookie)).data;
  assert.equal(shown.status, "PUBLISHED");
  assert.deepEqual(shown.offerSummary.wholesaleTiers.map((tier: any) => [tier.minQuantity, tier.unitPriceMinor]), [[10, 2_900], [50, 2_700]]);
  const again = await upload(merchant, "renamed.csv", conversationId, Buffer.from("اسم الصنف,السعر (د.أ),باركود\nاسم آخر للمياه,3.2,6250000000011\n"));
  assert.equal(again.data.items[0].duplicate?.listingId, id, "the same barcode is the same product");
});

await test("SH-06 bad files are refused in words; off, a sheet is not accepted and PDFs are unaffected", async () => {
  const two = await upload(merchant, "two.csv", conversationId, Buffer.from("الصنف,سعر الحبة,سعر الكرتونة\nرز,1,10\n"));
  assert.deepEqual([two.status, two.data.code], [422, "CATALOG_SHEET_TWO_PRICES"], two.raw);
  process.env.DINAR_SHEET_IMPORT = "false";
  try {
    assert.ok((await upload(merchant, "supplier-list.xlsx", conversationId)).status >= 400);
    assert.equal((await request("/auth/me", "GET", undefined, merchant.cookie)).data.sheetImport, false);
    assert.equal((await upload(merchant, "ar-menu.pdf", conversationId, fixture("ar-menu.pdf"), "application/pdf")).status, 201);
  } finally {
    process.env.DINAR_SHEET_IMPORT = "true";
  }
});

await test("SH-07 the ready file: its headings are read as they are, with the market's currency; chat offers it", async () => {
  const off = await request("/catalog-imports/template", "GET", undefined, merchant.cookie);
  assert.equal(off.status, 404);
  process.env.DINAR_SHEET_TEMPLATE = "true";
  const file = await request("/catalog-imports/template", "GET", undefined, merchant.cookie);
  assert.equal(file.status, 200);
  const read = readSheet(file.buffer, "XLSX");
  assert.ok(read.ok);
  assert.equal(read.sheets.length, 2);
  assert.deepEqual(sheetProducts(read.sheets), { ok: false, code: "NO_PRODUCTS" }, "the help sheet is not read as products");
  read.sheets[0]!.rows.push(["6250000000028", "سكر تجريبي", "", "كيس", "2.000", "1.800", "10", "5", "40", "S-1"]);
  const filled = sheetProducts(read.sheets);
  assert.ok(filled.ok);
  assert.deepEqual([filled.items[0]!.price, filled.items[0]!.trade, filled.notes], [
    { raw: "2.000", amount: "2.000", currency: "JOD" },
    { tiers: [{ minQuantity: 10, unitPrice: "1.800" }], minOrder: 5, stock: 40, barcode: "6250000000028", sku: "S-1", unit: "كيس" },
    [],
  ]);
  const { asksForTemplate } = await import("../src/ai/sheet-template-turn");
  const { normalizeControlText } = await import("../src/ai/product-control-turn");
  const asks = (message: string) => asksForTemplate(normalizeControlText(message));
  for (const yes of ["أعطني قالب Excel", "بدي ملف اكسل جاهز للأسعار", "نموذج للمنتجات لو سمحت", "ابي قالب اضافة المنتجات", "ممكن ملف إكسل فاضي؟"]) assert.ok(asks(yes), yes);
  for (const no of ["ابحث عن قالب كيك", "بدي ملف", "بيع قالب سيليكون", "أرسلت ملف اكسل"]) assert.ok(!asks(no), no);
});

await test("SH-08 a file of codes and prices updates the supplier's own products after one tap, and nobody else's", async () => {
  process.env.DINAR_SHEET_UPDATE = "true";
  const mine = (await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).find((row) => (row.data.catalogImport as any)?.barcode === "6250000000011")!;
  const now = async () => (await db.select().from(offers).where(eq(offers.id, mine.id)))[0]!;
  const other = await register("مورد آخر");
  const strangers = await upload(other, "codes.csv", undefined, Buffer.from("باركود,السعر (د.أ)\n6250000000011,1\n"));
  assert.deepEqual([strangers.status, strangers.data.code], [422, "CATALOG_SHEET_UNKNOWN_CODES"], strangers.raw);

  const sent = await upload(merchant, "prices.csv", conversationId, Buffer.from("باركود,السعر (د.أ),المخزون\n6250000000011,3.300,150\n9990000000017,1,1\n"));
  assert.equal(sent.status, 201, sent.raw);
  let update = CatalogImportView.parse(sent.data);
  assert.equal(update.items.length, 1);
  assert.deepEqual(update.items[0]!.update, { title: "مياه تجريبية 12×1.5 لتر", price: { from: "3.100", to: "3.300" }, stock: { from: 200, to: 150 } });
  assert.deepEqual(update.items[0]!.blockers, []);
  assert.deepEqual(update.notes, [{ code: "ROWS_UNKNOWN", count: 1 }]);
  assert.equal((await now()).unitPriceMinor, 3_100, "nothing changes before the tap");
  const published = await send(merchant, update, { type: "APPROVE", itemIds: [update.items[0]!.id], sharePhone: true });
  assert.equal(published.data.report.published.length + published.data.report.saved.length, 0, "an update is never a second listing");
  const applied = await send(merchant, published.data.view, { type: "APPLY_UPDATES", itemIds: "ALL" });
  assert.equal(applied.data.report.updated.length, 1, applied.raw);
  assert.equal(applied.data.view.status, "SAVED");
  const after = await now();
  assert.deepEqual([after.status, after.unitPriceMinor, after.availableQuantity], ["PUBLISHED", 3_300, 150]);
  assert.deepEqual([(after.data.wholesaleTiers as any[]).length, after.data.minOrderQuantity], [2, 5], "what the file does not mention stays");

  const same = await upload(merchant, "same.csv", conversationId, Buffer.from("باركود,السعر\n6250000000011,3.3\n"));
  assert.equal(same.data.code, "CATALOG_SHEET_NOTHING_NEW", same.raw);

  const jump = CatalogImportView.parse((await upload(merchant, "jump.csv", conversationId, Buffer.from("باركود,السعر (د.أ)\n6250000000011,33\n"))).data);
  assert.equal(jump.items[0]!.update!.large, true);
  const held = await send(merchant, jump, { type: "APPLY_UPDATES", itemIds: "ALL" });
  assert.deepEqual(held.data.report.skipped[0].reasons, ["LARGE_CHANGE"]);
  assert.equal((await now()).unitPriceMinor, 3_300);
  const chosen = await send(merchant, held.data.view, { type: "APPLY_UPDATES", itemIds: [jump.items[0]!.id] });
  assert.equal(chosen.data.report.updated.length, 1);
  assert.equal((await now()).unitPriceMinor, 33_000);
  update = CatalogImportView.parse((await upload(merchant, "back.csv", conversationId, Buffer.from("باركود,السعر (د.أ)\n6250000000011,3.300\n"))).data);
  await send(merchant, update, { type: "APPLY_UPDATES", itemIds: [update.items[0]!.id] });
});

await test("SH-09 stock 0 stops the product and new stock brings it back, but never one the supplier stopped by hand", async () => {
  const mine = (await db.select().from(offers).where(eq(offers.sellerId, merchant.id))).find((row) => (row.data.catalogImport as any)?.barcode === "6250000000011")!;
  const now = async () => (await db.select().from(offers).where(eq(offers.id, mine.id)))[0]!;
  const file = async (name: string, stock: number) => {
    const sent = CatalogImportView.parse((await upload(merchant, name, conversationId, Buffer.from(`باركود,المخزون\n6250000000011,${stock}\n`))).data);
    return (await send(merchant, sent, { type: "APPLY_UPDATES", itemIds: "ALL" })).data.report;
  };
  assert.equal((await file("out.csv", 0)).updated.length, 1);
  assert.equal((await now()).status, "PAUSED");
  assert.equal((await file("in.csv", 80)).updated.length, 1);
  assert.deepEqual([(await now()).status, (await now()).availableQuantity], ["PUBLISHED", 80]);
  assert.equal((await request(`/listings/${mine.id}/status`, "PATCH", { action: "PAUSE" }, merchant.cookie)).status, 200);
  assert.equal((await file("more.csv", 90)).updated.length, 1);
  assert.deepEqual([(await now()).status, (await now()).availableQuantity], ["PAUSED", 90]);
  delete process.env.DINAR_SHEET_UPDATE;
  delete process.env.DINAR_SHEET_TEMPLATE;
  const before = await upload(merchant, "off.csv", conversationId, Buffer.from("باركود,المخزون\n6250000000011,5\n"));
  assert.equal(before.data.code, "CATALOG_SHEET_NO_HEADINGS", "off: as before");
});

// ─── Photos and shared products ──────────────────────────────────────────────

const { itemByPhotoName, itemsByPrintedWords, isGtin, photoLink, fillCatalogPhotos, photoNetwork } = await import("../src/lib/catalog-import/photos");
const { ConnectNetwork } = await import("../src/connect/network");
const { PNG } = await import("pngjs");
const picture = (shade: number) => {
  const png = new PNG({ width: 8, height: 8 });
  png.data.fill(shade);
  return PNG.sync.write(png);
};
const storedZip = (parts: [string, Buffer][]) => {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const [name, data] of parts) {
    const label = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(label.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(label.length, 28);
    entry.writeUInt32LE(at, 42);
    locals.push(local, label, data);
    central.push(entry, label);
    at += 30 + label.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
};
const LIST = "باركود,رمز الصنف,اسم الصنف,السعر (د.أ),رابط الصورة\n6251111111114,A-1,أرز تجريبي 5 كيلو,4.000,\n6251111111121,A-2,زيت تجريبي ذرة 1.8 لتر,3.000,\n,A-3,شاي الواحة تجريبي 100 ظرف,2.000,\n,A-4,قهوة تجريبية كيلو,5.000,https://photos.example.com/missing.png\n,A-5,سكر تجريبي 2 كيلو,1.500,https://photos.example.com/sugar.png?size=large\n";
const linksRead: string[] = [];
photoNetwork.open = () => new ConnectNetwork({
  dns: { lookup: async () => [{ address: "93.184.216.34", family: 4 }], resolveTxt: async () => [] },
  transport: async (input) => {
    linksRead.push(input.url);
    return input.url.includes("sugar") ? new Response(new Uint8Array(picture(60)), { headers: { "content-type": "image/png" } }) : new Response("no", { status: 404 });
  },
});

await test("SH-10 which product a photo is: its name decides, printed words need a clear winner, shop codes never join", () => {
  const items = [
    { id: "1", state: "PENDING", name: "أرز تجريبي 5 كيلو", trade: { barcode: "6251111111114", sku: "A-1" } },
    { id: "2", state: "PENDING", name: "أرز تجريبي 10 كيلو", trade: { sku: "A-2" } },
    { id: "3", state: "PENDING", name: "شاي الواحة 100 ظرف" },
  ];
  for (const [name, id] of [["6251111111114.jpg", "1"], ["photos/a-2 (2).PNG", "2"], ["6251111111114-1.webp", "1"], ["شاى الواحة 100 ظرف.jpg", "3"], ["IMG_2041.jpg", undefined], ["A-1", "1"]] as const) assert.equal(itemByPhotoName(items, name)?.id, id, name);
  assert.equal(itemsByPrintedWords(items, "الواحة شاي فاخر 100 ظرف").match?.id, "3");
  const unclear = itemsByPrintedWords(items, "أرز تجريبي");
  assert.equal(unclear.match, undefined, "two sizes of the same rice");
  assert.deepEqual(unclear.close.map((one) => one.id), ["1", "2"]);
  assert.deepEqual(["6251111111114", "6251111111117", "2000000000015", "96385074"].map(isGtin), [true, false, false, true]);
  assert.equal(photoLink("http://photos.example.com/a.jpg"), "https://photos.example.com/a.jpg");
  for (const bad of ["a.jpg", "https://10.0.0.1/a.jpg", "https://localhost/a.jpg", "javascript:alert(1)", "https://user:pass@photos.example.com/a.jpg"]) assert.equal(photoLink(bad), undefined, bad);
});

await test("SH-11 a ZIP with the list and photos, a link, and phone photos: each lands on its product or is given back", async () => {
  const zip = storedZip([["list.csv", Buffer.from(LIST)], ["img/6251111111114.png", picture(10)], ["img/IMG_1.png", picture(20)], ["__MACOSX/img/._6251111111114.png", Buffer.from("x")]]);
  const refused = await upload(merchant, "all.zip", conversationId, zip, "application/zip");
  assert.ok(refused.status >= 400, "off: a ZIP is not taken");
  process.env.DINAR_SHEET_PHOTOS = "true";
  const sent = await upload(merchant, "all.zip", conversationId, zip, "application/zip");
  assert.equal(sent.status, 201, sent.raw);
  let now = CatalogImportView.parse(sent.data);
  assert.equal(now.fileName, "list.csv");
  assert.deepEqual(now.items.map((one) => one.hasImage), [true, false, false, false, false]);
  assert.deepEqual(now.notes.find((note) => note.code === "PHOTOS_UNMATCHED"), { code: "PHOTOS_UNMATCHED", count: 1, text: "IMG_1.png" });
  // The server reads the two links: one is a photo, the other fails, is said, and is not tried again.
  await fillCatalogPhotos(now.id);
  await fillCatalogPhotos(now.id);
  assert.deepEqual(linksRead.sort(), ["https://photos.example.com/missing.png", "https://photos.example.com/sugar.png?size=large"]);
  const read = async () => CatalogImportView.parse((await request(`/catalog-imports/${now.id}`, "GET", undefined, merchant.cookie)).data);
  now = await read();
  assert.equal(now.items.some((one) => one.photoPending), false);
  assert.equal(now.notes.find((note) => note.code === "PHOTO_LINKS_FAILED")?.count, 1);

  let asked = 0;
  app.locals.visualAnalyzer = { analyze: async () => { asked++; return { status: "ANALYZED", analysis: { isProduct: true, brand: "الواحة", keywords: ["شاي", "ظرف", "100"], confidence: 0.9 } }; } };
  const photo = (name: string, bytes: Buffer, query = "") => request(`/catalog-imports/${now.id}/photos${query}`, "POST", undefined, merchant.cookie, { bytes, name, type: "image/png" });
  const byName = await photo("a-2.png", picture(30));
  assert.deepEqual(byName.data.placed.map((one: any) => one.name), ["زيت تجريبي ذرة 1.8 لتر"], byName.raw);
  assert.equal(asked, 0, "a photo named by its code costs no call");
  const byLabel = await photo("IMG_7.png", picture(40));
  assert.deepEqual([byLabel.data.placed.map((one: any) => one.name), asked], [["شاي الواحة تجريبي 100 ظرف"], 1], byLabel.raw);
  const unknown = await photo("IMG_8.png", picture(50));
  assert.deepEqual([unknown.data.placed, unknown.data.unmatched], [[], ["IMG_8.png"]]);
  const coffee = now.items[3]!;
  const chosen = await photo("IMG_8.png", picture(50), `?itemId=${coffee.id}`);
  assert.equal(chosen.data.placed[0].itemId, coffee.id);
  assert.equal(asked, 2, "the merchant's own choice costs no call");
  assert.equal((await photo("x.png", Buffer.from("not a picture"))).status, 415);
  const stranger = await register("غريب الصور");
  assert.equal((await request(`/catalog-imports/${now.id}/photos`, "POST", undefined, stranger.cookie, { bytes: picture(1), name: "a.png", type: "image/png" })).status, 404);
  now = await read();
  assert.deepEqual(now.items.map((one) => one.hasImage), [true, true, true, true, true]);
  const shown = await request(`/catalog-imports/${now.id}/items/${now.items[0]!.id}/image`, "GET", undefined, merchant.cookie);
  assert.deepEqual([shown.contentType, shown.buffer.equals(picture(10))], ["image/png", true]);

  const set = await send(merchant, now, { type: "SET_DEFAULTS", defaults: { categoryId: "other", area: "خلدا", fulfilmentType: "DELIVERY" } });
  const done = await send(merchant, set.data.view, { type: "APPROVE", itemIds: "ALL_VALID", sharePhone: true });
  assert.equal(done.data.report.published.length, 5, done.raw);
});

await test("SH-12 a second supplier of the same barcode starts from its photo and description, and gives only the price", async () => {
  const second = await register("مورد ثان");
  const list = Buffer.from("باركود,اسم الصنف,السعر (د.أ)\n6251111111114,أرز بالجملة,3.800\n6251111111121,زيت ذرة,2.900\n");
  const plain = CatalogImportView.parse((await upload(second, "second.csv", undefined, list)).data);
  assert.equal(plain.items.some((one) => one.shared), false, "off: as before");
  await send(second, plain, { type: "DISCARD" });
  process.env.DINAR_SHARED_PRODUCT = "true";
  const sent = CatalogImportView.parse((await upload(second, "second.csv", undefined, list)).data);
  await fillCatalogPhotos(sent.id);
  const now = CatalogImportView.parse((await request(`/catalog-imports/${sent.id}`, "GET", undefined, second.cookie)).data);
  assert.deepEqual(now.items.map((one) => [one.hasImage, one.shared, one.category?.id, one.name, one.price?.amount]), [[true, true, "other", "أرز بالجملة", "3.800"], [true, true, "other", "زيت ذرة", "2.900"]]);
  const copy = await request(`/catalog-imports/${sent.id}/items/${now.items[0]!.id}/image`, "GET", undefined, second.cookie);
  assert.ok(copy.buffer.equals(picture(10)));
  const set = await send(second, now, { type: "SET_DEFAULTS", defaults: { area: "ماركا", fulfilmentType: "DELIVERY" } });
  const done = await send(second, set.data.view, { type: "APPROVE", itemIds: "ALL_VALID", sharePhone: true });
  assert.equal(done.data.report.published.length, 2, done.raw);
  const [listed] = await db.select().from(offers).where(eq(offers.id, done.data.report.published[0].listingId));
  assert.ok(String(listed!.data.imageUrl).startsWith(`/objects/listing-photos/${second.id}/`), "the copy is the second supplier's own file");
  delete process.env.DINAR_SHARED_PRODUCT;
  delete process.env.DINAR_SHEET_PHOTOS;
});

await closeUploads();
server.close();
await pool.end();
