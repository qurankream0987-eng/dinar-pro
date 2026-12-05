/**
 * PDF reading for the catalog import (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md §2).
 *
 * pdfjs-dist (Mozilla, Apache-2.0, no service, no cost) runs in a separate Worker thread with a
 * heap limit and a hard deadline; on overrun the worker is terminated, so a malformed, hostile or
 * huge PDF cannot block or exhaust the API process. pdfjs runs with eval off, no system fonts, no
 * font loading and no network. Only geometry, text and embedded raster images come back.
 *
 * Review fixes (docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md):
 * - The V8 heap limit does not cover ArrayBuffers (decompressed streams, decoded images), so a
 *   ~10 MB "decompression bomb" grew the process by 4.4 GB. A watchdog now terminates the worker
 *   as soon as the process grows more than `memoryMb` beyond where the read started.
 * - Only one document is read at a time per process (a short queue, then CATALOG_BUSY), so the
 *   memory budget is real and a burst of uploads cannot multiply it.
 * - Images are encoded to PNG inside the worker (it blocked the API's event loop for ~0.8 s per
 *   large image), under a total pixel budget per document.
 */
import { Worker } from "node:worker_threads";
// Namespace import: bundles add their own top-level `createRequire` banner.
import * as nodeModule from "node:module";

export type RawTextItem = { str: string; x: number; y: number; w: number; size: number; dir: "ltr" | "rtl" | "ttb" };
export type RawImage = { x: number; y: number; w: number; h: number; width: number; height: number; /** PNG bytes, encoded in the worker. */ png: Uint8Array };
export type RawPage = { page: number; width: number; height: number; items: RawTextItem[]; images: RawImage[] };
export type PdfReadFailure = "PDF_ENCRYPTED" | "PDF_MALFORMED" | "PDF_TOO_MANY_PAGES" | "PDF_TIMEOUT" | "PDF_TOO_COMPLEX" | "PDF_BUSY";
export type PdfReadResult = { ok: true; pageCount: number; pages: RawPage[] } | { ok: false; code: PdfReadFailure };

export const PDF_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 40,
  maxTextItems: 80_000,
  maxImages: 80,
  /** Images smaller than this on either side are decoration (bullets, lines). */
  minImageSide: 24,
  maxImagePixels: 4_000_000,
  /** All kept images of one document together (decoded RGBA ≈ 4 bytes per pixel). */
  maxTotalImagePixels: 24_000_000,
  maxPngBytes: 5 * 1024 * 1024,
  timeoutMs: 20_000,
  heapMb: 256,
  /** Process growth (RSS) allowed while one document is read: heap + buffers + decoded images. */
  memoryMb: 384,
  /** Documents read at the same time in this process, and how many may wait for a turn. */
  concurrent: 1,
  queue: 6,
  queueWaitMs: 30_000,
} as const;

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { pdfjsUrl, pngjsPath, bytes, limits } = workerData;
  const { PNG } = require(pngjsPath);
  // pdfjs ImageKind 1: 1-bit gray, 2: RGB, 3: RGBA → PNG bytes (undefined for anything else).
  const encode = (img) => {
    const { width, height, kind, data } = img;
    const png = new PNG({ width, height });
    const out = png.data;
    if (kind === 3 && data.length >= width * height * 4) out.set(data.subarray(0, width * height * 4));
    else if (kind === 2 && data.length >= width * height * 3) {
      for (let i = 0, j = 0; i < width * height; i++, j += 3) { out[i * 4] = data[j]; out[i * 4 + 1] = data[j + 1]; out[i * 4 + 2] = data[j + 2]; out[i * 4 + 3] = 255; }
    } else if (kind === 1) {
      const rowBytes = (width + 7) >> 3;
      if (data.length < rowBytes * height) return undefined;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const v = ((data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) ? 255 : 0;
        const o = (y * width + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
      }
    } else return undefined;
    return PNG.sync.write(png);
  };
  let pixels = 0;
  const pdfjs = await import(pdfjsUrl);
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      isOffscreenCanvasSupported: false,
      isImageDecodeSupported: false,
      disableAutoFetch: true,
      disableStream: true,
      stopAtErrors: false,
      maxImageSize: limits.maxImagePixels,
      verbosity: 0,
    }).promise;
  } catch (error) {
    parentPort.postMessage({ ok: false, code: error && error.name === "PasswordException" ? "PDF_ENCRYPTED" : "PDF_MALFORMED" });
    return;
  }
  if (doc.numPages > limits.maxPages) { parentPort.postMessage({ ok: false, code: "PDF_TOO_MANY_PAGES", pageCount: doc.numPages }); return; }
  const pages = [];
  let textItems = 0;
  let images = 0;
  const transfer = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const view = page.view;
    const items = [];
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (typeof item.str !== "string" || !item.str) continue;
      if (++textItems > limits.maxTextItems) { parentPort.postMessage({ ok: false, code: "PDF_TOO_COMPLEX" }); return; }
      items.push({ str: item.str, x: item.transform[4], y: item.transform[5], w: item.width, size: Math.abs(item.height || item.transform[3] || 0), dir: item.dir || "ltr" });
    }
    const found = [];
    const ops = await page.getOperatorList();
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === pdfjs.OPS.save) stack.push(ctm);
      else if (fn === pdfjs.OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === pdfjs.OPS.transform) ctm = mul(ctm, args);
      else if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
        if (images >= limits.maxImages) continue;
        let img;
        if (fn === pdfjs.OPS.paintInlineImageXObject) img = args[0];
        else {
          const id = args[0];
          img = await new Promise((resolve) => {
            const store = id.startsWith("g_") ? doc.commonObjs : page.objs;
            try { store.get(id, resolve); } catch { resolve(undefined); }
          });
        }
        if (!img || !img.data || !img.width || !img.height) continue;
        if (img.width < limits.minImageSide || img.height < limits.minImageSide) continue;
        if (img.width * img.height > limits.maxImagePixels) continue;
        if (pixels + img.width * img.height > limits.maxTotalImagePixels) continue;
        const encoded = encode(img);
        if (!encoded || encoded.length > limits.maxPngBytes) continue;
        pixels += img.width * img.height;
        const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
        const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
        const png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.length).slice();
        transfer.push(png.buffer);
        images++;
        found.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), width: img.width, height: img.height, png });
      }
    }
    pages.push({ page: n, width: view[2] - view[0], height: view[3] - view[1], items, images: found });
    page.cleanup();
  }
  await doc.destroy();
  parentPort.postMessage({ ok: true, pageCount: pages.length, pages }, transfer);
})().catch(() => parentPort.postMessage({ ok: false, code: "PDF_MALFORMED" }));
`;

let resolved: { pdfjsUrl: string; pngjsPath: string } | undefined;
function resolveModules() {
  if (!resolved) {
    const require = nodeModule.createRequire(import.meta.url);
    resolved = { pdfjsUrl: "file://" + require.resolve("pdfjs-dist/legacy/build/pdf.mjs"), pngjsPath: require.resolve("pngjs") };
  }
  return resolved;
}

// ─── One reader at a time (process-wide), a short queue, then CATALOG_BUSY ─────────────────────
let running = 0;
let maxRunning = 0;
const waiting: Array<() => void> = [];
export const readerStats = () => ({ limit: PDF_LIMITS.concurrent, running, maxRunning, queued: waiting.length });
async function acquire(limits: typeof PDF_LIMITS): Promise<boolean> {
  if (running < limits.concurrent) {
    running++;
    maxRunning = Math.max(maxRunning, running);
    return true;
  }
  if (waiting.length >= limits.queue) return false;
  return new Promise<boolean>((resolve) => {
    const turn = () => {
      clearTimeout(timer);
      running++;
      maxRunning = Math.max(maxRunning, running);
      resolve(true);
    };
    const timer = setTimeout(() => {
      const index = waiting.indexOf(turn);
      if (index >= 0) waiting.splice(index, 1);
      resolve(false);
    }, limits.queueWaitMs);
    waiting.push(turn);
  });
}
function release() {
  running--;
  waiting.shift()?.();
}

/** Reads a PDF in an isolated worker. Never throws for bad input: returns a failure code. */
export async function readPdf(bytes: Buffer, limits: typeof PDF_LIMITS = PDF_LIMITS): Promise<PdfReadResult> {
  if (bytes.length < 8 || bytes.length > limits.maxBytes || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { ok: false, code: "PDF_MALFORMED" };
  if (!(await acquire(limits))) return { ok: false, code: "PDF_BUSY" };
  try {
    return await readInWorker(bytes, limits);
  } finally {
    release();
  }
}

function readInWorker(bytes: Buffer, limits: typeof PDF_LIMITS): Promise<PdfReadResult> {
  const copy = new Uint8Array(bytes).buffer;
  const startRss = process.memoryUsage.rss();
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { ...resolveModules(), bytes: copy, limits },
      transferList: [copy],
      resourceLimits: { maxOldGenerationSizeMb: limits.heapMb, maxYoungGenerationSizeMb: 32 },
      stdout: true,
      stderr: true,
    });
    // pdfjs warnings stay inside the worker (never logged with document text).
    worker.stdout?.resume();
    worker.stderr?.resume();
    const finish = (result: PdfReadResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "PDF_TIMEOUT" }), limits.timeoutMs);
    // Buffers outside the V8 heap (decompressed streams, decoded images) are watched here.
    const watchdog = setInterval(() => {
      if (process.memoryUsage.rss() - startRss > limits.memoryMb * 1024 * 1024) finish({ ok: false, code: "PDF_TOO_COMPLEX" });
    }, 20);
    worker.once("message", (message: any) => {
      if (message?.ok === true) finish({ ok: true, pageCount: message.pageCount, pages: message.pages });
      else finish({ ok: false, code: (["PDF_ENCRYPTED", "PDF_MALFORMED", "PDF_TOO_MANY_PAGES", "PDF_TOO_COMPLEX"] as const).includes(message?.code) ? message.code : "PDF_MALFORMED" });
    });
    // Heap exhaustion (ERR_WORKER_OUT_OF_MEMORY) or any crash: the document is too complex or broken.
    worker.once("error", (error: any) => finish({ ok: false, code: error?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "PDF_TOO_COMPLEX" : "PDF_MALFORMED" }));
    worker.once("exit", () => finish({ ok: false, code: "PDF_MALFORMED" }));
  });
}
