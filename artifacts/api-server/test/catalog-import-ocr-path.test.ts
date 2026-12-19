/**
 * One PDF path (owner decision 2026-12-19) — pure and offline, with an injected OCR port.
 *
 * A scanned page in catalog import is read by the OCR port, rebuilt into lines in page coordinates
 * and extracted like a digital page; pages with a text layer are never OCR'd; without a local
 * engine the scanned pages are reported unread and nothing is invented.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ocrScannedPages, scanLines } from "../src/lib/catalog-import/ocr-lines.ts";
import { extractProducts } from "../src/lib/catalog-import/extract.ts";
import type { OcrPort } from "../src/catalog/ocr-port.ts";
import type { RawPage } from "../src/lib/catalog-import/pdf-reader.ts";

// A4 page (595 × 842 pt) fully covered by a 1200 × 1700 px scan.
const scan = { x: 0, y: 0, w: 595, h: 842, width: 1200, height: 1700, png: new Uint8Array([1]) };
const word = (text: string, x0: number, y0: number) => ({ text, confidence: 0.92, bbox: { x0, y0, x1: x0 + 160, y1: y0 + 40 } });

const port = (calls: number[]): OcrPort => ({
  engine: "tesseract.js/local/ara+eng",
  languages: ["ara", "eng"],
  async recognize(_image, page) {
    calls.push(page);
    return {
      page,
      text: "",
      meanConfidence: 0.92,
      words: [word("Falafel", 100, 200), word("1.50 JD", 900, 200), word("Hummus", 100, 300), word("2.25 JD", 900, 300)],
    };
  },
});

test("OCR lines are placed in page coordinates, top line highest", () => {
  const lines = scanLines({ page: 1, scan }, [
    { text: "Top", x: 100, y: 200, width: 160, height: 40 },
    { text: "Bottom", x: 100, y: 1500, width: 160, height: 40 },
  ]);
  assert.equal(lines.length, 2);
  assert.ok(lines[0]!.y > lines[1]!.y, "PDF y grows upwards");
  assert.ok(lines[0]!.size > 10 && lines[0]!.size < 30);
});

test("only textless scanned pages are read, and they feed the same extractor", async () => {
  const calls: number[] = [];
  const pages: RawPage[] = [
    { page: 1, width: 595, height: 842, items: [], images: [], scan },
    { page: 2, width: 595, height: 842, items: [], images: [], scan },
  ];
  const result = await ocrScannedPages(pages, new Set([2]), { injected: port(calls) });
  assert.deepEqual(calls, [1]);
  assert.deepEqual(result.pages, [1]);
  const extraction = extractProducts(result.lines);
  const titles = extraction.items.map((item) => item.name);
  assert.ok(titles.some((title) => /Falafel/u.test(title)), JSON.stringify(titles));
  assert.ok(titles.some((title) => /Hummus/u.test(title)), JSON.stringify(titles));
});

test("without a local engine scanned pages are reported unread", async () => {
  const pages: RawPage[] = [{ page: 1, width: 595, height: 842, items: [], images: [], scan }];
  const result = await ocrScannedPages(pages, new Set(), { env: {} });
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.unread, [1]);
  assert.match(result.unavailableReason ?? "", /DINAR_OCR_TESSDATA/u);
});
