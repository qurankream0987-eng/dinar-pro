/**
 * Stronger scanned-page reading (owner decision 2026-12-19: «أضف الثلاث الأولى»), offline.
 *
 *  - Page preparation: upscale toward 300 DPI, clean a tinted background, straighten a skewed page.
 *  - Ruled-table detection: a drawn grid gives its rows and columns.
 *  - The extractor reads a table's bare amounts once the document states its currency, and never
 *    turns a year or model number into a price.
 *  - Engine choice: native Tesseract only when its binary runs and the best models are present;
 *    otherwise the WASM fallback; no other engine is ever accepted.
 *  - With the binary and `DINAR_OCR_TESSDATA_BEST` (the build has both), the scanned Arabic
 *    fixture and a skewed, tinted copy of it give the table's products. Skipped without them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  cleanBackground,
  decodeGray,
  encodeGray,
  estimateSkew,
  findTables,
  preparePage,
  rotate,
  type Gray,
} from "../src/catalog/ocr-image.ts";
import { parseTsv } from "../src/catalog/ocr-native.ts";
import { assertLocalOcrEngine, resolveOcrPort } from "../src/catalog/ocr-port.ts";
import { extractProducts } from "../src/lib/catalog-import/extract.ts";
import type { Line } from "../src/lib/catalog-import/lines.ts";
import { ocrScannedPages } from "../src/lib/catalog-import/ocr-lines.ts";
import { readPdf } from "../src/lib/catalog-import/pdf-reader.ts";

const paper = (width: number, height: number, value = 255): Gray => ({ width, height, data: new Uint8Array(width * height).fill(value) });
const fill = (image: Gray, x0: number, y0: number, x1: number, y1: number, value = 0) => {
  for (let y = y0; y < y1; y++) image.data.fill(value, y * image.width + x0, y * image.width + x1);
};
/** Text-like bars: rows of short dark dashes, like words on lines. */
const textBlock = (image: Gray, top: number, rows: number) => {
  for (let r = 0; r < rows; r++) for (let x = 100; x < image.width - 100; x += 70) fill(image, x, top + r * 40, x + 50, top + r * 40 + 14);
};

test("a tinted, uneven background becomes white paper while ink stays dark", () => {
  const image = paper(800, 600);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) image.data[y * image.width + x] = Math.round(150 + (80 * x) / image.width);
  fill(image, 300, 280, 500, 300, 20);
  const clean = cleanBackground(image);
  assert.equal(clean.data[10 * 800 + 10], 255, "dark corner of the paper is white");
  assert.equal(clean.data[10 * 800 + 790], 255, "light corner of the paper is white");
  assert.ok(clean.data[290 * 800 + 400]! < 80, "ink stays dark");
});

test("a page turned by 3° is straightened, and a straight page is left alone", () => {
  const straight = paper(1200, 900);
  textBlock(straight, 150, 12);
  assert.equal(estimateSkew(straight), 0);
  const skewed = rotate(straight, -3);
  const angle = estimateSkew(skewed);
  assert.ok(Math.abs(angle - 3) <= 0.4, `found ${angle}°`);
});

test("a low-resolution scan is upscaled toward 300 DPI, never past the caps", () => {
  const png = encodeGray(paper(600, 400));
  // 600 px across 595 pt ≈ 73 DPI → capped at ×3.
  assert.equal(preparePage(png, 595).scale, 3);
  // 2480 px across an A4 width is already 300 DPI.
  assert.equal(preparePage(encodeGray(paper(2480, 100)), 595).scale, 1);
  // No width given: taken as it is.
  assert.equal(preparePage(png).scale, 1);
});

test("a ruled grid is found as a table with its rows and columns; loose rules are not a table", () => {
  const image = paper(1400, 1000);
  const rows = [200, 280, 360, 440];
  const columns = [300, 700, 1100];
  for (const y of rows) fill(image, 300, y, 1102, y + 2);
  for (const x of columns) fill(image, x, 200, x + 2, 442);
  textBlock(image, 600, 4);
  const tables = findTables(image);
  assert.equal(tables.length, 1);
  assert.equal(tables[0]!.cells.length, 3, "three rows");
  assert.equal(tables[0]!.cells[0]!.length, 2, "two columns");
  const cell = tables[0]!.cells[1]![0]!;
  assert.ok(cell.x0 > 300 && cell.x1 < 700 && cell.y0 > 280 && cell.y1 < 360, "a cell sits inside its rules");

  const loose = paper(1400, 1000);
  fill(loose, 300, 200, 1100, 202);
  fill(loose, 300, 500, 1100, 502);
  assert.equal(findTables(loose).length, 0, "two separator lines are not a table");
});

test("Tesseract TSV: words only, with their page (one per batched cell)", () => {
  const tsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "1\t1\t0\t0\t0\t0\t0\t0\t100\t40\t-1\t",
    "5\t1\t1\t1\t1\t1\t10\t5\t60\t20\t91.5\tبرغر",
    "5\t1\t1\t1\t1\t2\t80\t5\t60\t20\t88\tكلاسيك",
    "5\t2\t1\t1\t1\t1\t10\t5\t60\t20\t96\t2.500",
    "5\t3\t1\t1\t1\t1\t10\t5\t60\t20\t-1\t ",
  ].join("\n");
  assert.deepEqual(
    parseTsv(tsv).map((word) => [word.page, word.text, word.conf]),
    [
      [1, "برغر", 91.5],
      [1, "كلاسيك", 88],
      [2, "2.500", 96],
    ],
  );
});

const line = (text: string, y: number): Line => ({ page: 1, index: 0, y, size: 12, rtl: /[؀-ۿ]/.test(text), text });

test("a table's bare amounts are prices once the document states its currency", () => {
  const extraction = extractProducts([
    line("العملة: د.أ", 800),
    line("المنتج السعر", 760),
    line("برغر كلاسيك 2.500", 740),
    line("بيتزا مشكل 3.750", 720),
  ]);
  assert.deepEqual(
    extraction.items.map((item) => [item.name, item.price?.amount, item.price?.currency]),
    [
      ["برغر كلاسيك", "2.500", "JOD"],
      ["بيتزا مشكل", "3.750", "JOD"],
    ],
  );
});

test("without a stated currency, or for a year or model number, a bare number is not a price", () => {
  assert.equal(extractProducts([line("برغر كلاسيك 2.500", 740)]).items.length, 0, "no currency stated");
  const stated = extractProducts([line("العملة: د.أ", 800), line("موديل 2020", 740), line("هاتف A54 128", 720)]);
  assert.equal(stated.items.length, 0, "a year or a model number stays text");
});

test("only local engines are accepted; native Tesseract is chosen only when it runs", async () => {
  assert.doesNotThrow(() => assertLocalOcrEngine("tesseract/local/ara+eng/best"));
  assert.doesNotThrow(() => assertLocalOcrEngine("tesseract.js/local/ara+eng"));
  assert.throws(() => assertLocalOcrEngine("cloud-vision/ara"), /EXTERNAL_OCR_FORBIDDEN|خارجي/);
  // Best models configured but no binary: not the native engine (falls back or reports unavailable).
  const missingBinary = await resolveOcrPort({ env: { DINAR_OCR_TESSDATA_BEST: process.env.DINAR_OCR_TESSDATA_BEST ?? "/nonexistent", DINAR_OCR_TESSERACT_BIN: "/nonexistent/tesseract" } });
  assert.ok(!missingBinary.available || !missingBinary.port.engine.startsWith("tesseract/local/"));
  const nothing = await resolveOcrPort({ env: {} });
  assert.equal(nothing.available, false);
});

const bestDirectory = process.env.DINAR_OCR_TESSDATA_BEST;
const nativeReady = (() => {
  if (!bestDirectory || !existsSync(path.join(bestDirectory, "ara.traineddata"))) return false;
  try {
    execFileSync("tesseract", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("native engine: the scanned Arabic fixture, clean and skewed, gives the table's products", { skip: nativeReady ? false : "needs the tesseract binary and DINAR_OCR_TESSDATA_BEST" }, async () => {
  const resolution = await resolveOcrPort({ env: { DINAR_OCR_TESSDATA_BEST: bestDirectory } });
  assert.ok(resolution.available && resolution.port.engine === "tesseract/local/ara+eng/best");
  const read = await readPdf(readFileSync(new URL("../test/fixtures/catalog/ar-scanned.pdf", import.meta.url)));
  assert.ok(read.ok);
  const page = read.pages[0]!;
  assert.ok(page.scan);

  const clean = await ocrScannedPages([page], new Set(), { injected: resolution.port });
  const cleanItems = extractProducts(clean.lines).items;
  for (const [name, amount] of [
    ["برغر كلاسيك", "2.500"],
    ["عصير برتقال", "1.250"],
  ])
    assert.ok(
      cleanItems.some((item) => item.name === name && item.price?.amount === amount && item.price.currency === "JOD"),
      `«${name}» ${amount} JOD; got ${cleanItems.map((item) => `${item.name} ${item.price?.amount}`).join(" / ")}`,
    );
  assert.ok(cleanItems.some((item) => item.price?.amount === "3.750"), "the pizza row's price");

  // The same page turned by 3° on a tinted, uneven background.
  const gray = rotate(decodeGray(page.scan.png), -3);
  for (let y = 0; y < gray.height; y++)
    for (let x = 0; x < gray.width; x++) gray.data[y * gray.width + x] = Math.round(gray.data[y * gray.width + x]! * (0.62 + (0.25 * x) / gray.width));
  const skewed = { ...page, scan: { ...page.scan, png: new Uint8Array(encodeGray(gray)) } };
  const degraded = await ocrScannedPages([skewed], new Set(), { injected: resolution.port });
  const degradedItems = extractProducts(degraded.lines).items;
  const got = () => `got ${degradedItems.map((item) => `${item.name} ${item.price?.amount}`).join(" / ")}; lines: ${degraded.lines.map((l) => l.text).join(" | ")}`;
  assert.ok(degradedItems.some((item) => item.name === "برغر كلاسيك" && item.price?.amount === "2.500"), got());
  assert.ok(degradedItems.some((item) => item.name === "عصير برتقال" && item.price?.amount === "1.250"), got());
});
