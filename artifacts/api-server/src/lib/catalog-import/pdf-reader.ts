/**
 * PDF reading for the catalog import (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md §2).
 *
 * pdfjs-dist (Mozilla, Apache-2.0, no service, no cost) runs in a separate, short-lived child
 * process with a heap limit, a memory budget and a hard deadline; on overrun the child is killed,
 * so a malformed, hostile or huge PDF cannot block or exhaust the API process. pdfjs runs with eval
 * off, no system fonts, no font loading and no network. The child gets no environment (no secrets).
 * Only geometry, text and embedded raster images (as PNG) come back.
 *
 * Review fixes (docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md):
 * - The V8 heap limit does not cover ArrayBuffers (decompressed streams, decoded images), so a
 *   ~10 MB "decompression bomb" grew the process by 4.4 GB. The reader's own memory is now
 *   watched and the reader is killed past `memoryMb`.
 * - That budget is the child's own resident memory (/proc/<pid>/status on Linux, plus a self-check
 *   inside the child elsewhere). A first fix measured the whole API process, so memory used by
 *   unrelated requests during a read rejected valid PDFs (reproduced: 2 of 3 reads under 500 MB of
 *   unrelated allocation); a separate process makes the budget independent of server load.
 * - Only one document is read at a time per process (a short queue, then PDF_BUSY).
 * - Images are reduced (longer side ≤ maxImageSide) and encoded to PNG inside the reader, under a
 *   total PNG budget per document; photos left out are counted and reported to the merchant.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
// Namespace import: bundles add their own top-level `createRequire` banner.
import * as nodeModule from "node:module";

export type RawTextItem = { str: string; x: number; y: number; w: number; size: number; dir: "ltr" | "rtl" | "ttb" };
export type RawImage = { x: number; y: number; w: number; h: number; width: number; height: number; /** PNG bytes, encoded (and reduced) in the reader process. */ png: Uint8Array };
/**
 * A page with no text layer whose largest image covers most of it (a scanned page): that image at
 * OCR resolution (longer side ≤ maxScanSide), placed in page coordinates like a RawImage.
 */
export type RawScan = { x: number; y: number; w: number; h: number; width: number; height: number; png: Uint8Array };
export type RawPage = { page: number; width: number; height: number; items: RawTextItem[]; images: RawImage[]; scan?: RawScan };
export type PdfReadFailure = "PDF_ENCRYPTED" | "PDF_MALFORMED" | "PDF_TOO_MANY_PAGES" | "PDF_TIMEOUT" | "PDF_TOO_COMPLEX" | "PDF_BUSY";
export type PdfReadResult = { ok: true; pageCount: number; pages: RawPage[]; /** Product photos left out by the per-document limits (reported to the merchant). */ skippedImages: number } | { ok: false; code: PdfReadFailure };

export const PDF_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 40,
  maxTextItems: 80_000,
  maxImages: 80,
  /** Images smaller than this on either side are decoration (bullets, lines). */
  minImageSide: 24,
  maxImagePixels: 4_000_000,
  /** Photos are reduced to at most this many pixels on the longer side before encoding. */
  maxImageSide: 800,
  /** A scanned page's image is kept for OCR at this longer side (≈ 200 dpi for A4). */
  maxScanSide: 2400,
  /** A scanner's usual page is larger than a product photo: A4 at 300 dpi is 8.7 MP, at 400 dpi 15.5. */
  maxScanPixels: 16_000_000,
  /** A textless page's image counts as a scan when it covers at least this share of the page. */
  minScanCoverage: 0.3,
  maxPngBytes: 5 * 1024 * 1024,
  /** All kept images of one document together, as encoded PNG. */
  maxTotalPngBytes: 64 * 1024 * 1024,
  /** Measured: an 80-photo, 40-page catalog takes 12–17 s on one core; ordinary menus < 1 s. */
  timeoutMs: 45_000,
  heapMb: 256,
  /**
   * Resident memory of the reader process. Measured peaks: ordinary menus ≈ 120 MB, 80-photo
   * catalogs 300–450 MB; a decompression bomb or a page packed with 80 × 4 MP photos (pdfjs decodes a
   * page's images together) passes 2 GB and is stopped here.
   */
  memoryMb: 640,
  /** Documents read at the same time in this process, and how many may wait for a turn. */
  concurrent: 1,
  queue: 6,
  queueWaitMs: 30_000,
} as const;

const READER_SOURCE = String.raw`
const parentPort = { postMessage: (message) => process.send(message) };
process.once("message", (workerData) => (async () => {
  const { pdfjsUrl, pngjsPath, bytes, limits } = workerData;
  // Self-check (every platform): stop before the parent has to kill the process.
  setInterval(() => { if (process.memoryUsage.rss() > limits.memoryMb * 1024 * 1024) process.exit(3); }, 20).unref();
  const { PNG } = require(pngjsPath);
  // pdfjs ImageKind 1: 1-bit gray, 2: RGB, 3: RGBA → PNG bytes (undefined for anything else),
  // reduced (box average) so the longer side is at most limits.maxImageSide.
  const encode = (img, maxSide = limits.maxImageSide, gray = false) => {
    const { width, height, kind, data } = img;
    const rowBytes = (width + 7) >> 3;
    if (kind === 3 ? data.length < width * height * 4 : kind === 2 ? data.length < width * height * 3 : kind === 1 ? data.length < rowBytes * height : true) return undefined;
    const scale = Math.max(1, Math.max(width, height) / maxSide);
    const w = Math.max(1, Math.round(width / scale));
    const h = Math.max(1, Math.round(height / scale));
    // One fixed filter and a mid compression level: adaptive filtering tripled the encoding time.
    const png = new PNG({ width: w, height: h, filterType: 4, deflateLevel: 6 });
    const out = png.data;
    const step = kind === 3 ? 4 : 3;
    const sums = new Float64Array(w * 4);
    const counts = new Uint32Array(w);
    const colOf = new Uint32Array(width);
    for (let x = 0; x < width; x++) colOf[x] = Math.min(w - 1, Math.floor(x * w / width));
    let ty = 0;
    for (let y = 0; y < height; y++) {
      const target = Math.min(h - 1, Math.floor(y * h / height));
      if (target !== ty) { flush(ty); ty = target; }
      if (kind === 1) {
        for (let x = 0; x < width; x++) {
          const v = ((data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) ? 255 : 0;
          const c = colOf[x] * 4;
          sums[c] += v; sums[c + 1] += v; sums[c + 2] += v; sums[c + 3] += 255; counts[colOf[x]]++;
        }
      } else {
        for (let x = 0, i = y * width * step; x < width; x++, i += step) {
          const c = colOf[x] * 4;
          sums[c] += data[i]; sums[c + 1] += data[i + 1]; sums[c + 2] += data[i + 2]; sums[c + 3] += step === 4 ? data[i + 3] : 255; counts[colOf[x]]++;
        }
      }
    }
    flush(ty);
    function flush(row) {
      for (let x = 0; x < w; x++) {
        const n = counts[x] || 1, o = (row * w + x) * 4, c = x * 4;
        out[o] = sums[c] / n; out[o + 1] = sums[c + 1] / n; out[o + 2] = sums[c + 2] / n; out[o + 3] = sums[c + 3] / n;
      }
      sums.fill(0); counts.fill(0);
    }
    return gray ? PNG.sync.write(png, { colorType: 0, filterType: 4, deflateLevel: 6 }) : PNG.sync.write(png);
  };
  // A scan is read, not shown: gray is enough, and a grainy page that is still too large is reduced
  // step by step (never below about 130 dpi for A4) instead of being dropped.
  const encodeScan = (img, room) => {
    for (const side of [limits.maxScanSide, 1900, 1500]) {
      const png = encode(img, side, true);
      if (!png) return undefined;
      if (png.length <= Math.min(limits.maxPngBytes, room)) {
        const scale = Math.max(1, Math.max(img.width, img.height) / side);
        return { width: Math.max(1, Math.round(img.width / scale)), height: Math.max(1, Math.round(img.height / scale)), png: new Uint8Array(png.buffer, png.byteOffset, png.length).slice() };
      }
    }
    return undefined;
  };
  // One glyph can stand for several Arabic letters («بز» in «خبز»). pdfjs turns a right-to-left run
  // around letter by letter, which also turns the letters inside such a glyph («خزب»). The drawn
  // glyphs say what was meant: a word is put right only when its letters and its width both match.
  const RTL = /^[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFC]+$/;
  const flip = (text) => [...text].reverse().join("");
  const orderLigatures = (items, ops, OPS) => {
    const words = new Map();
    const letters = (glyph) => {
      const plain = glyph.unicode.normalize("NFKC");
      return plain.length > 1 ? plain : glyph.unicode;
    };
    const close = (glyphs) => {
      if (!glyphs.some((glyph) => letters(glyph).length > 1)) return;
      const wrong = flip(glyphs.map(letters).join(""));
      const right = [...glyphs].reverse().map(letters).join("");
      if (wrong === right) return;
      const known = words.get(wrong) || { right, widths: [] };
      known.widths.push(glyphs.reduce((sum, glyph) => sum + (glyph.width || 0), 0) / 1000);
      words.set(wrong, known);
    };
    for (let i = 0; i < ops.fnArray.length; i++) {
      if (ops.fnArray[i] !== OPS.showText) continue;
      let word = [];
      for (const glyph of ops.argsArray[i][0] || []) {
        if (typeof glyph === "number") continue;
        if (glyph && typeof glyph.unicode === "string" && RTL.test(glyph.unicode)) word.push(glyph);
        else { close(word); word = []; }
      }
      close(word);
    }
    if (!words.size) return;
    for (const item of items) {
      if (!item.str.trim() || !item.size) continue;
      const alone = !/\s/.test(item.str);
      item.str = item.str.split(/(\s+)/).map((part) => {
        const known = words.get(part);
        if (!known) return part;
        const width = item.w / item.size;
        // Inside a longer run the width of one word is unknown; two letters alone are not proof.
        const fits = alone ? known.widths.some((expected) => Math.abs(expected - width) <= expected * 0.08) : part.length > 2;
        return fits ? known.right : part;
      }).join("");
    }
  };
  let pngBytes = 0;
  let skippedImages = 0;
  const pdfjs = await import(pdfjsUrl);
  const open = (maxImageSize) => pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    isOffscreenCanvasSupported: false,
    isImageDecodeSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    stopAtErrors: false,
    maxImageSize,
    verbosity: 0,
  }).promise;
  const imageOf = (page, fn, args) => fn === pdfjs.OPS.paintInlineImageXObject ? args[0] : new Promise((resolve) => {
    const store = args[0].startsWith("g_") ? doc.commonObjs : page.objs;
    try { store.get(args[0], resolve); } catch { resolve(undefined); }
  });
  let doc;
  // A page with neither text nor a usable picture may be a scan above the photo limit, which pdfjs
  // left out. That one page is opened again with the scan limit; only its one large image is kept.
  let largeDoc;
  const largeScan = async (n, pageArea) => {
    largeDoc = largeDoc || await open(limits.maxScanPixels);
    const page = await largeDoc.getPage(n);
    const ops = await page.getOperatorList();
    const drawn = ops.fnArray.map((fn, i) => [fn, ops.argsArray[i]]).filter(([fn]) => fn === pdfjs.OPS.paintImageXObject);
    // One picture is the page; several are photos, and those keep the photo limit.
    if (drawn.length !== 1 || drawn[0][1][0].startsWith("g_")) { page.cleanup(); return undefined; }
    const at = ops.fnArray.indexOf(pdfjs.OPS.paintImageXObject);
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    for (let i = 0; i < at; i++) {
      if (ops.fnArray[i] === pdfjs.OPS.save) stack.push(ctm);
      else if (ops.fnArray[i] === pdfjs.OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (ops.fnArray[i] === pdfjs.OPS.transform) ctm = mul(ctm, ops.argsArray[i]);
    }
    const placed = place(ctm);
    const img = placed.w * placed.h >= pageArea * limits.minScanCoverage ? await imageOf(page, ...drawn[0]) : undefined;
    const kept = img && img.data && img.width * img.height <= limits.maxScanPixels ? encodeScan(img, limits.maxTotalPngBytes - pngBytes) : undefined;
    page.cleanup();
    if (typeof gc === "function") gc();
    if (!kept) return undefined;
    pngBytes += kept.png.length;
    return { ...placed, ...kept };
  };
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const place = (ctm) => {
    const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
    const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  try {
    doc = await open(limits.maxImagePixels);
  } catch (error) {
    parentPort.postMessage({ ok: false, code: error && error.name === "PasswordException" ? "PDF_ENCRYPTED" : "PDF_MALFORMED" });
    return;
  }
  if (doc.numPages > limits.maxPages) { parentPort.postMessage({ ok: false, code: "PDF_TOO_MANY_PAGES", pageCount: doc.numPages }); return; }
  const pages = [];
  let textItems = 0;
  let images = 0;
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
    let scan;
    let scanPhoto = -1;
    const pageArea = Math.max(1, (view[2] - view[0]) * (view[3] - view[1]));
    const ops = await page.getOperatorList();
    if (items.length) orderLigatures(items, ops, pdfjs.OPS);
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === pdfjs.OPS.save) stack.push(ctm);
      else if (fn === pdfjs.OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === pdfjs.OPS.transform) ctm = mul(ctm, args);
      else if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
        if (images >= limits.maxImages) { skippedImages++; continue; }
        const img = await imageOf(page, fn, args);
        if (!img || !img.data || !img.width || !img.height) continue;
        if (img.width < limits.minImageSide || img.height < limits.minImageSide) continue;
        if (img.width * img.height > limits.maxImagePixels) { skippedImages++; continue; }
        const encoded = encode(img);
        if (!encoded) continue;
        if (encoded.length > limits.maxPngBytes || pngBytes + encoded.length > limits.maxTotalPngBytes) { skippedImages++; continue; }
        pngBytes += encoded.length;
        // Decoding and encoding leave large temporary buffers: reclaim them before the next photo.
        if (typeof gc === "function") gc();
        const png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.length).slice();
        images++;
        const placed = place(ctm);
        found.push({ ...placed, width: img.width, height: img.height, png });
        const photo = found.length - 1;
        // Scanned page: no text layer and one image over most of the page. Keep it at OCR resolution.
        if (!items.length && placed.w * placed.h >= pageArea * limits.minScanCoverage && (!scan || placed.w * placed.h > scan.w * scan.h)) {
          const large = encodeScan(img, limits.maxTotalPngBytes - pngBytes);
          if (large) {
            pngBytes += large.png.length;
            scan = { ...placed, ...large };
            scanPhoto = photo;
            if (typeof gc === "function") gc();
          }
        }
      }
    }
    if (!items.length && !scan) scan = await largeScan(n, pageArea);
    // The picture of a scanned page is the page itself, never a product photo.
    if (scan && scanPhoto >= 0) found.splice(scanPhoto, 1);
    pages.push({ page: n, width: view[2] - view[0], height: view[3] - view[1], items, images: found, ...(scan ? { scan } : {}) });
    page.cleanup();
    // Decoded images of this page are garbage now: give the memory back before the next page.
    if (typeof gc === "function") gc();
  }
  await doc.destroy();
  if (largeDoc) await largeDoc.destroy();
  parentPort.postMessage({ ok: true, pageCount: pages.length, pages, skippedImages });
})().catch(() => parentPort.postMessage({ ok: false, code: "PDF_MALFORMED" })));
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
    return await readInChild(bytes, limits);
  } finally {
    release();
  }
}

/** The reader's own resident memory in bytes (Linux); undefined where /proc is not available. */
function residentBytes(pid: number): number | undefined {
  try {
    const kb = /VmRSS:\s+(\d+)\s+kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb ? Number(kb) * 1024 : undefined;
  } catch {
    return undefined;
  }
}

let peakReaderBytes = 0;
/** Largest reader memory seen in this process (for tests and diagnostics). */
export const readerMemoryPeak = () => peakReaderBytes;

function readInChild(bytes: Buffer, limits: typeof PDF_LIMITS): Promise<PdfReadResult> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(process.execPath, [`--max-old-space-size=${limits.heapMb}`, "--max-semi-space-size=16", "--expose-gc", "-e", READER_SOURCE], {
      // No inherited environment: the reader never sees the server's settings or secrets.
      env: {},
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
    });
    const finish = (result: PdfReadResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      child.kill("SIGKILL");
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "PDF_TIMEOUT" }), limits.timeoutMs);
    // Buffers outside the V8 heap (decompressed streams, decoded images) count here; nothing else does.
    const watchdog = setInterval(() => {
      const used = child.pid ? residentBytes(child.pid) : undefined;
      if (used === undefined) return;
      peakReaderBytes = Math.max(peakReaderBytes, used);
      if (used > limits.memoryMb * 1024 * 1024) finish({ ok: false, code: "PDF_TOO_COMPLEX" });
    }, 20);
    child.once("message", (message: any) => {
      if (message?.ok === true) finish({ ok: true, pageCount: message.pageCount, pages: message.pages, skippedImages: Number(message.skippedImages) || 0 });
      else finish({ ok: false, code: (["PDF_ENCRYPTED", "PDF_MALFORMED", "PDF_TOO_MANY_PAGES", "PDF_TOO_COMPLEX"] as const).includes(message?.code) ? message.code : "PDF_MALFORMED" });
    });
    // A crash (including V8 heap exhaustion, which aborts the process) means too complex or broken.
    child.once("error", () => finish({ ok: false, code: "PDF_MALFORMED" }));
    child.once("exit", (code, signal) => finish({ ok: false, code: signal || (code !== null && code !== 0) ? "PDF_TOO_COMPLEX" : "PDF_MALFORMED" }));
    child.send({ ...resolveModules(), bytes: new Uint8Array(bytes), limits });
  });
}
