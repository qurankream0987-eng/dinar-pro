/**
 * PDF reading for the catalog import (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md §2).
 *
 * pdfjs-dist (Mozilla, Apache-2.0, no service, no cost) runs in a separate Worker thread with a
 * heap limit and a hard deadline; on overrun the worker is terminated, so a malformed, hostile or
 * huge PDF cannot block or exhaust the API process. pdfjs runs with eval off, no system fonts, no
 * font loading and no network. Only geometry, text and embedded raster images come back.
 */
import { Worker } from "node:worker_threads";
// Namespace import: bundles add their own top-level `createRequire` banner.
import * as nodeModule from "node:module";

export type RawTextItem = { str: string; x: number; y: number; w: number; size: number; dir: "ltr" | "rtl" | "ttb" };
export type RawImage = { x: number; y: number; w: number; h: number; width: number; height: number; kind: number; data: Uint8Array };
export type RawPage = { page: number; width: number; height: number; items: RawTextItem[]; images: RawImage[] };
export type PdfReadFailure = "PDF_ENCRYPTED" | "PDF_MALFORMED" | "PDF_TOO_MANY_PAGES" | "PDF_TIMEOUT" | "PDF_TOO_COMPLEX";
export type PdfReadResult = { ok: true; pageCount: number; pages: RawPage[] } | { ok: false; code: PdfReadFailure };

export const PDF_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 40,
  maxTextItems: 80_000,
  maxImages: 80,
  /** Images smaller than this on either side are decoration (bullets, lines). */
  minImageSide: 24,
  maxImagePixels: 4_000_000,
  timeoutMs: 20_000,
  heapMb: 256,
} as const;

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { pdfjsUrl, bytes, limits } = workerData;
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
        const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
        const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
        const data = new Uint8Array(img.data);
        transfer.push(data.buffer);
        images++;
        found.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), width: img.width, height: img.height, kind: img.kind, data });
      }
    }
    pages.push({ page: n, width: view[2] - view[0], height: view[3] - view[1], items, images: found });
    page.cleanup();
  }
  await doc.destroy();
  parentPort.postMessage({ ok: true, pageCount: pages.length, pages }, transfer);
})().catch(() => parentPort.postMessage({ ok: false, code: "PDF_MALFORMED" }));
`;

let pdfjsUrl: string | undefined;
function resolvePdfjs() {
  if (!pdfjsUrl) pdfjsUrl = "file://" + nodeModule.createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsUrl;
}

/** Reads a PDF in an isolated worker. Never throws for bad input: returns a failure code. */
export function readPdf(bytes: Buffer, limits: typeof PDF_LIMITS = PDF_LIMITS): Promise<PdfReadResult> {
  if (bytes.length < 8 || bytes.length > limits.maxBytes || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return Promise.resolve({ ok: false, code: "PDF_MALFORMED" });
  const copy = new Uint8Array(bytes).buffer;
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { pdfjsUrl: resolvePdfjs(), bytes: copy, limits },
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
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "PDF_TIMEOUT" }), limits.timeoutMs);
    worker.once("message", (message: any) => {
      if (message?.ok === true) finish({ ok: true, pageCount: message.pageCount, pages: message.pages });
      else finish({ ok: false, code: (["PDF_ENCRYPTED", "PDF_MALFORMED", "PDF_TOO_MANY_PAGES", "PDF_TOO_COMPLEX"] as const).includes(message?.code) ? message.code : "PDF_MALFORMED" });
    });
    // Heap exhaustion (ERR_WORKER_OUT_OF_MEMORY) or any crash: the document is too complex or broken.
    worker.once("error", (error: any) => finish({ ok: false, code: error?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "PDF_TOO_COMPLEX" : "PDF_MALFORMED" }));
    worker.once("exit", () => finish({ ok: false, code: "PDF_MALFORMED" }));
  });
}
