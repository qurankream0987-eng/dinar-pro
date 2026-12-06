/**
 * The scanned-page path.
 *
 * Two different questions, two different tests:
 *   1. plumbing — does a page with no text layer go to OCR and come back as real products with
 *      provenance? Tested with an injected engine so the result is deterministic and offline.
 *   2. the real engine — does the locally installed Arabic+English model read a real scanned PDF?
 *      Only runs when DINAR_OCR_TESSDATA points at local models; it never downloads anything and
 *      never calls a service.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractPdfCatalog } from "../src/catalog/pdf-intake";
import type { OcrPort } from "../src/catalog/ocr-port";

const scanned = new Uint8Array(await readFile(new URL("../test/fixtures/catalog/ar-scanned.pdf", import.meta.url)));

/** Word boxes exactly as an engine returns them (image space, top-left origin). */
const injected: OcrPort = {
  engine: "tesseract.js/local/ara+eng",
  languages: ["ara", "eng"],
  async recognize(_image, page) {
    return {
      page,
      text: "العملة: د.أ برغر كلاسيك 2.500",
      meanConfidence: 0.93,
      words: [
        { text: "العملة:", confidence: 0.95, bbox: { x0: 400, y0: 40, x1: 470, y1: 58 } },
        { text: "د.أ", confidence: 0.93, bbox: { x0: 340, y0: 40, x1: 392, y1: 58 } },
        { text: "برغر كلاسيك", confidence: 0.9, bbox: { x0: 320, y0: 120, x1: 460, y1: 140 } },
        { text: "2.500", confidence: 0.92, bbox: { x0: 200, y0: 120, x1: 260, y1: 140 } },
      ],
    };
  },
};

test("a page with no text layer goes to the OCR port and yields a product with provenance", async () => {
  const extraction = await extractPdfCatalog({ bytes: scanned, ocrPort: injected, env: {} });
  assert.equal(extraction.source, "OCR");
  assert.equal(extraction.ocr?.used, true);
  assert.deepEqual(extraction.ocr?.pages, [1]);
  assert.equal(extraction.engine, injected.engine);
  const product = extraction.catalog.products.find((candidate) => candidate.name.includes("برغر"));
  assert.ok(product, `products: ${extraction.catalog.products.map((p) => p.name).join(",")}`);
  assert.equal(product.priceMinor, 2500);
  assert.equal(product.currency, "JOD");
  assert.equal(product.provenance.price?.source, "OCR");
  assert.equal(product.provenance.price?.engine, injected.engine);
  // The line's confidence is the lowest word on it, and it is the engine's, not the text layer's 1.
  assert.equal(product.provenance.price?.confidence, 0.9);
});

test("an injected engine is never shut down by the intake that borrowed it", async () => {
  let disposed = 0;
  const port: OcrPort = { ...injected, dispose: async () => { disposed += 1; } } as OcrPort;
  await extractPdfCatalog({ bytes: scanned, ocrPort: port, env: {} });
  assert.equal(disposed, 0);
});

const models = process.env.DINAR_OCR_TESSDATA;

// Recognising a full page with the real engine takes seconds, not milliseconds.
test("the local Arabic+English model reads a real scanned page", { skip: models ? false : "DINAR_OCR_TESSDATA is not set; no OCR model is installed", timeout: 300_000 }, async () => {
  const extraction = await extractPdfCatalog({ bytes: scanned, env: process.env });
  assert.equal(extraction.source, "OCR");
  assert.equal(extraction.ocr?.used, true);
  assert.match(extraction.engine, /^tesseract\.js\/local\//);
  const text = extraction.lines.map((line) => line.text).join("\n");
  // The heading and the currency line are the document's own words, matched by the model.
  assert.match(text, /قائمة أسعار/);
  assert.match(text, /الديوان/);
  assert.match(text, /العملة/);
  assert.equal(extraction.catalog.currency, "JOD");
  // Confidence is real engine output, per line, and is carried with every value read from it.
  for (const line of extraction.lines) assert.ok(line.confidence > 0 && line.confidence <= 1);
  assert.ok(extraction.lines.some((line) => line.confidence < 1), "OCR confidence is not the text-layer's 1");
  // Nothing is invented: any price that comes out of a scan is one the document actually shows.
  const allowed = new Set([2500, 3750, 1250]);
  for (const product of extraction.catalog.products) {
    if (product.priceMinor !== null) assert.ok(allowed.has(product.priceMinor), `${product.name}: ${product.priceMinor}`);
  }
});
