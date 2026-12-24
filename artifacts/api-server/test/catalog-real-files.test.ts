/**
 * Files shaped like the ones merchants send (Chromium-made, Arabic fonts with ligatures): a ruled
 * price table, cards side by side with photos, a part-code list, a menu with Eastern digits and an
 * invoice; and the same pages as skewed, grainy scans. No network, no model, no database.
 * The scans need the local OCR binary and models (the image has both); skipped without them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractProducts, looksLikeInvoice, priceTokens } from "../src/lib/catalog-import/extract.ts";
import { normalizeLineText, pageLines, type Line } from "../src/lib/catalog-import/lines.ts";
import { ocrScannedPages } from "../src/lib/catalog-import/ocr-lines.ts";
import { readPdf } from "../src/lib/catalog-import/pdf-reader.ts";
import { resolveOcrPort } from "../src/catalog/ocr-port.ts";

async function read(name: string) {
  const result = await readPdf(readFileSync(fileURLToPath(new URL(`../test/fixtures/catalog-import/${name}.pdf`, import.meta.url))));
  assert.ok(result.ok, name);
  const text = result.pages.flatMap((page) => pageLines(page.page, page.items, page.width));
  const scanned = await ocrScannedPages(result.pages, new Set(text.map((line) => line.page)));
  const lines = [...text, ...scanned.lines.map((line) => ({ ...line, text: normalizeLineText(line.text) }))].filter((line) => line.text);
  const images = result.pages.flatMap((page) => page.images.map((image, index) => ({ ...image, page: page.page, index })));
  return { lines, images, pages: result.pages, ...extractProducts(lines, images) };
}
const priced = (items: Awaited<ReturnType<typeof read>>["items"]) => items.map((item) => [item.name, item.price?.amount, item.price?.currency]);
const TABLE = [["شاي أخضر", "1.250"], ["قهوة عربية محمصة", "4.750"], ["عسل سدر طبيعي", "12.000"], ["زيت زيتون بكر", "68.500"], ["تمر سكري فاخر", "6.250"]] as const;

test("a ruled Arabic table: each row is one product, its middle cell the description, the phone line nothing", async () => {
  const { items } = await read("real-table");
  assert.deepEqual(priced(items), TABLE.map(([name, amount]) => [name, amount, "JOD"]));
  assert.deepEqual(items.map((item) => item.description), ["عبوة 25 ظرف", "كيس 500 غرام", "برطمان 1 كغ", "تنكة 16 لتر", "علبة 3 كغ"]);
});

test("a currency stated only in the price heading applies to the column; row numbers are not names", async () => {
  assert.deepEqual(priced((await read("real-table-header-currency")).items), TABLE.map(([name, amount]) => [name, amount, "JOD"]));
});

test("cards side by side keep their own price, second line and photo", async () => {
  const { items } = await read("real-grid");
  assert.deepEqual(items.map((item) => [item.name, item.description, item.price?.amount]), [
    ["كرسي مكتب مريح", "Ergo Chair X2", "85.000"], ["طاولة اجتماعات", "Meeting Table", "240.000"], ["خزانة ملفات", "File Cabinet", "60.500"],
    ["مصباح مكتب LED", "Desk Lamp", "14.750"], ["رف كتب خشبي", "Bookshelf", "49.900"], ["أريكة استقبال", "Lobby Sofa", "310.000"],
  ]);
  assert.equal(new Set(items.map((item) => item.image?.index)).size, 6);
});

test("part codes and model years are not prices; a thousands price is", async () => {
  assert.deepEqual(priced((await read("real-en")).items), [["Brake pad set", "18.500", "JOD"], ["Oil filter", "3.250", "JOD"], ["Air filter Toyota 2019", "1250.000", "JOD"]]);
});

test("letters drawn as one glyph keep their order, and Eastern digits are read", async () => {
  const { items, lines } = await read("real-list");
  const text = lines.map((line) => line.text).join("\n");
  for (const word of ["خبز", "المشروبات", "صغير", "كبير"]) assert.ok(text.includes(word), word);
  const lemon = items.find((item) => item.name === "ليمون بالنعناع");
  assert.deepEqual([lemon?.price?.amount, lemon?.price?.currency, lemon?.price?.raw], ["1.750", "JOD", "١٫٧٥٠ د.أ"]);
});

test("an invoice is recognised as one; a price list is not", async () => {
  assert.equal(looksLikeInvoice((await read("real-invoice")).lines), true);
  for (const list of ["real-table", "real-list", "real-grid", "real-en", "ar-menu", "mixed", "en-catalog"]) assert.equal(looksLikeInvoice((await read(list)).lines), false, list);
});

test("phone numbers and years never become prices, a price after a leader still does", () => {
  for (const text of ["هاتف: 0790000000", "BP-1020", "كتالوج: 2026", "رقم: 77"]) assert.deepEqual(priceTokens(text), [], text);
  assert.equal(priceTokens("كنافة ........ 2000")[0]?.amount, "2000");
});

test("a band of cards with an unread price row pairs no name with another card's price", () => {
  const at = (text: string, x: number, y: number): Line => ({ page: 1, index: 0, y, size: 10, rtl: true, text, x, w: 60 });
  const lines = [at("كرسي", 300, 500), at("طاولة", 100, 500), at("?? 85.000", 300, 480), at("Meeting 240.000", 100, 480), at("رف", 300, 400), at("مصباح", 100, 400), at("49.900", 300, 380), at("14.750", 100, 380)];
  for (const item of extractProducts(lines).items) assert.ok(!["كرسي", "طاولة"].includes(item.name) || !["49.900", "14.750"].includes(item.price?.amount ?? ""), JSON.stringify(item));
});

const ocr = await resolveOcrPort({});
if (ocr.available) await (ocr.port as { dispose?: () => Promise<void> }).dispose?.();
test("a skewed, grainy scan: the page is read whole and never used as a product photo", async () => {
  const result = await readPdf(readFileSync(fileURLToPath(new URL("../test/fixtures/catalog-import/real-table-scan.pdf", import.meta.url))));
  assert.ok(result.ok && result.pages[0]!.scan, "a grainy page is reduced, not dropped");
  assert.equal(result.pages[0]!.images.length, 0);
});
test("the scanned table gives the table's products and the scanned invoice none", { skip: ocr.available ? false : "no local OCR engine" }, async () => {
  const { items } = await read("real-table-scan");
  assert.deepEqual(items.map((item) => item.price?.amount), TABLE.map(([, amount]) => amount));
  TABLE.forEach(([name], i) => assert.ok(items[i]!.name.includes(name), items[i]!.name));
  assert.equal(looksLikeInvoice((await read("real-invoice-scan")).lines), true);
});
