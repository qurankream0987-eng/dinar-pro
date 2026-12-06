/**
 * Catalog PDF extraction, against the committed fixtures (synthetic price lists generated locally
 * with Chrome's print-to-PDF; see test/fixtures/catalog/README.md). Arabic and English both go
 * through the same pipeline, and everything the document does not state stays missing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractPdfCatalog } from "../src/catalog/pdf-intake";

const fixture = (name: string) => readFile(new URL(`../test/fixtures/catalog/${name}`, import.meta.url));
const arabic = await extractPdfCatalog({ bytes: new Uint8Array(await fixture("ar-price-list.pdf")) });
const english = await extractPdfCatalog({ bytes: new Uint8Array(await fixture("en-price-list.pdf")) });

const productNamed = (extraction: typeof arabic, name: string) => {
  const product = extraction.catalog.products.find((candidate) => candidate.name.includes(name));
  assert.ok(product, `product «${name}» was extracted; got ${extraction.catalog.products.map((p) => p.name).join(" / ")}`);
  return product;
};

test("the digital Arabic price list is read as text, not as a scan", () => {
  assert.equal(arabic.source, "PDF_TEXT");
  assert.equal(arabic.validation.pages, 1);
  assert.equal(arabic.catalog.stats.pagesWithoutText, 0);
  assert.equal(arabic.ocr?.used, false);
  assert.ok(arabic.lines.length >= 8, `lines: ${arabic.lines.length}`);
});

test("Arabic glyph runs are normalised: no presentation forms, words restored right-to-left", () => {
  const text = arabic.lines.map((line) => line.text).join("\n");
  assert.doesNotMatch(text, /[\uFE70-\uFEFF]/u, "presentation forms are folded to base letters");
  assert.match(text, /قائمة أسعار مقهى الديوان/);
  assert.match(text, /برغر كلاسيك/);
  assert.ok(arabic.lines.some((line) => line.rtl), "the Arabic lines are marked right-to-left");
});

test("the declared currency is used and every price is read with its own minor-unit scale", () => {
  assert.equal(arabic.catalog.currency, "JOD");
  assert.equal(productNamed(arabic, "برغر كلاسيك").priceMinor, 2500);
  assert.equal(productNamed(arabic, "بيتزا مشكل").priceMinor, 3750);
  assert.equal(productNamed(arabic, "عصير برتقال").priceMinor, 1250);
});

test("a row with no price stays without a price and is reported, never invented", () => {
  const salad = productNamed(arabic, "سلطة سيزر");
  assert.equal(salad.priceMinor, null);
  assert.equal(salad.currency, "JOD");
  assert.ok(salad.issues.includes("NO_PRICE_FOUND"), `issues: ${salad.issues.join(",")}`);
});

test("options are attached to the product their own line names, with their differences", () => {
  const burger = productNamed(arabic, "برغر كلاسيك");
  const size = burger.options.find((group) => group.label === "الحجم");
  const addons = burger.options.find((group) => group.label === "إضافات");
  assert.ok(size && addons, `groups: ${burger.options.map((g) => g.label).join(",")}`);
  assert.deepEqual(size.values.map((value) => [value.label, value.deltaMinor]), [["صغير", 0], ["كبير", 1250]]);
  assert.deepEqual(addons.values.map((value) => [value.label, value.deltaMinor]), [["جبنة شيدر", 350], ["صوص خاص", 150]]);
  const pizza = productNamed(arabic, "بيتزا مشكل");
  assert.deepEqual(pizza.options[0]?.values.map((value) => [value.label, value.deltaMinor]), [["وسط", 0], ["عائلي", 2000]]);
});

test("a negative difference is refused with an issue, because the options engine forbids it", () => {
  const juice = productNamed(arabic, "عصير برتقال");
  const discount = juice.options[0];
  assert.ok(discount, "the discount line is still reported as an option line");
  assert.equal(discount.values[0]?.deltaMinor, null);
  assert.ok(discount.values[0]?.issues.includes("NEGATIVE_DELTA_REJECTED"));
});

test("every price remembers the page, line and exact text it came from", () => {
  const burger = productNamed(arabic, "برغر كلاسيك");
  const price = burger.provenance.price;
  assert.ok(price);
  assert.equal(price.source, "PDF_TEXT");
  assert.equal(price.page, 1);
  assert.match(price.text, /2\.500/);
  assert.equal(price.confidence, 1);
  assert.ok(price.lineIndex >= 0);
  assert.ok(price.charEnd > price.charStart);
});

test("the English price list goes through the same pipeline and reads the same numbers", () => {
  assert.equal(english.source, "PDF_TEXT");
  assert.equal(english.catalog.currency, "JOD");
  assert.equal(productNamed(english, "Classic Burger").priceMinor, 2500);
  assert.equal(productNamed(english, "Mixed Pizza").priceMinor, 3750);
  assert.equal(productNamed(english, "Caesar Salad").priceMinor, null);
  const burger = productNamed(english, "Classic Burger");
  assert.deepEqual(burger.options[0]?.values.map((value) => [value.label, value.deltaMinor]), [["Small", 0], ["Large", 1250]]);
  assert.equal(productNamed(english, "Orange Juice").options[0]?.values[0]?.deltaMinor, null);
});

test("the product table is also exposed as rows, header included", () => {
  const table = arabic.catalog.tables[0];
  assert.ok(table, "a table was detected");
  assert.deepEqual(table.header, ["المنتج", "السعر"]);
  assert.ok(table.rows.some((row) => row[0]?.includes("بيتزا مشكل")), JSON.stringify(table.rows));
});

test("the scanned fixture is recognised as having no text layer and reports OCR honestly", async () => {
  const scanned = await extractPdfCatalog({ bytes: new Uint8Array(await fixture("ar-scanned.pdf")), env: {} });
  assert.equal(scanned.catalog.stats.pagesWithoutText, 1);
  assert.equal(scanned.ocr?.used, false);
  assert.equal(scanned.ocr?.reason !== undefined, true, "the reason OCR did not run is reported");
  assert.equal(scanned.catalog.products.length, 0, "a scan without OCR yields no invented products");
  assert.ok(scanned.warnings.some((warning) => warning.includes("OCR")));
});
