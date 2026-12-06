/**
 * PDF intake: validation, text-layer extraction, and the scanned-page path through the local OCR
 * port. No document is stored or sent anywhere; the bytes live for the duration of the request.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { extractCatalog, looksScanned, type ExtractedCatalog } from "./catalog-parse";
import { assertLocalOcrEngine, resolveOcrPort, type OcrPort } from "./ocr-port";
import { reconstructLines, type PositionedRun, type TextLine } from "./text-layout";

export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const MAX_PDF_PAGES = 40;

export type PdfIntakeError = Error & { status: number; code: string };
const reject = (status: number, code: string, message: string): PdfIntakeError =>
  Object.assign(new Error(message), { status, code });

export type PdfValidation = { pages: number; sha256: string; encrypted: boolean; byteSize: number };

/** Structural checks only: a file that is not a PDF, is too large, or is encrypted never reaches the parser. */
export function validatePdfBytes(bytes: Uint8Array): PdfValidation {
  if (!bytes.length) throw reject(400, "EMPTY_DOCUMENT", "الملف فارغ.");
  if (bytes.length > MAX_PDF_BYTES) throw reject(413, "DOCUMENT_TOO_LARGE", `حجم الملف يتجاوز الحد (${MAX_PDF_BYTES / 1024 / 1024} ميغابايت).`);
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  if (!head.includes("%PDF-")) throw reject(415, "NOT_A_PDF", "الملف ليس PDF صالحًا.");
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString("latin1");
  const encrypted = /\/Encrypt\b/.test(tail) || /\/Encrypt\b/.test(head);
  if (encrypted) throw reject(422, "ENCRYPTED_PDF", "الملف محمي بكلمة مرور؛ لا يمكن قراءته دون كلمة المرور.");
  return { pages: 0, sha256: createHash("sha256").update(bytes).digest("hex"), encrypted, byteSize: bytes.length };
}

type PdfPage = {
  getTextContent(): Promise<{ items: { str: string; width: number; height: number; transform: number[] }[] }>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
  objs: { get(id: string, callback?: (data: unknown) => void): unknown; has(id: string): boolean };
  cleanup(): void;
};

/** Minimal PNG encoder for an image XObject's raw pixels (no canvas, no native dependency). */
function encodePng(image: { width: number; height: number; kind: number; data: Uint8ClampedArray | Uint8Array }): Uint8Array {
  const { width, height, kind } = image;
  const source = image.data;
  const channels = kind === 3 ? 4 : kind === 2 ? 3 : 1;
  const raw = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * channels + 1);
    raw[rowStart] = 0; // no per-row filter
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * channels;
      const to = rowStart + 1 + x * channels;
      if (channels === 1) raw[to] = source[from]!;
      else {
        raw[to] = source[from]!;
        raw[to + 1] = source[from + 1]!;
        raw[to + 2] = source[from + 2]!;
        if (channels === 4) raw[to + 3] = source[from + 3]!;
      }
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed) >>> 0);
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 1 ? 0 : 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return new Uint8Array(png);
}

let crcTable: Uint32Array | undefined;
function crc32(buffer: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** pdfjs decodes an image object asynchronously; `get` throws until it is resolved, hence the callback. */
async function resolveImageObject(page: PdfPage, id: string): Promise<{ width?: number; height?: number; kind?: number; data?: Uint8ClampedArray } | undefined> {
  try {
    const immediate = page.objs.get(id) as { data?: unknown } | undefined;
    if (immediate?.data) return immediate as never;
  } catch {
    // not resolved yet — fall through to the callback form
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 15_000);
    try {
      page.objs.get(id, (data: unknown) => {
        clearTimeout(timer);
        resolve((data ?? undefined) as never);
      });
    } catch {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/** Largest embedded image of a page, as PNG bytes — the page's "scan" without rasterising it. */
async function pageImagePng(page: PdfPage): Promise<Uint8Array | undefined> {
  const operators = await page.getOperatorList();
  let best: { id: string; area: number } | undefined;
  const OPS_PAINT_IMAGE = new Set([82, 83, 84, 85]); // paintImageXObject family across pdfjs versions
  operators.fnArray.forEach((fn, index) => {
    if (!OPS_PAINT_IMAGE.has(fn)) return;
    const args = operators.argsArray[index] as [string, number, number];
    const id = args?.[0];
    if (typeof id !== "string") return;
    const area = Number(args[1] ?? 0) * Number(args[2] ?? 0);
    if (!best || area > best.area) best = { id, area };
  });
  if (!best) return undefined;
  const image = await resolveImageObject(page, best.id);
  if (!image?.data || !image.width || !image.height || !image.kind) return undefined;
  return encodePng({ width: image.width, height: image.height, kind: image.kind, data: image.data });
}

const itemsToRuns = (items: { str: string; width: number; height: number; transform: number[] }[]): PositionedRun[] =>
  items
    .filter((item) => typeof item.str === "string")
    .map((item) => ({
      text: item.str,
      x: Number(item.transform[4] ?? 0),
      y: Number(item.transform[5] ?? 0),
      width: Number(item.width ?? 0) || Math.max(1, item.str.length * 4),
      height: Number(item.height ?? 0) || Math.abs(Number(item.transform[3] ?? 0)) || 10,
    }));

export type PdfExtraction = {
  validation: PdfValidation & { pages: number };
  catalog: ExtractedCatalog;
  lines: TextLine[];
  /** How the text that was found was obtained (a scan nobody could read still says PDF_TEXT). */
  source: "PDF_TEXT" | "OCR" | "MIXED";
  /** What the document is: a page without a text layer makes it a scan, read or not. */
  documentKind: "PDF_TEXT" | "OCR" | "MIXED";
  engine: string;
  ocr?: { used: boolean; pages: number[]; reason?: string };
  warnings: string[];
};

/**
 * The whole intake: validate, read every page's text layer, OCR the pages that have none, then
 * parse. A page that cannot be read is reported, not approximated — a draft with no items is a
 * valid, honest outcome.
 */
export async function extractPdfCatalog(input: {
  bytes: Uint8Array;
  ocrPort?: OcrPort;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}): Promise<PdfExtraction> {
  const validation = validatePdfBytes(input.bytes);
  let pdfjs: any;
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs" as string);
  } catch {
    throw reject(503, "PDF_ENGINE_UNAVAILABLE", "محرّك قراءة PDF غير متوفر في هذه البيئة.");
  }
  // pdfjs may take ownership of the buffer it is given; the caller keeps its own copy either way.
  const loadingTask = pdfjs.getDocument({ data: Uint8Array.from(input.bytes), isEvalSupported: false, useSystemFonts: false });
  const document = await loadingTask.promise;
  const pages = Number(document.numPages ?? 0);
  if (!pages) throw reject(422, "EMPTY_PDF", "الملف بلا صفحات.");
  if (pages > MAX_PDF_PAGES) throw reject(413, "TOO_MANY_PAGES", `عدد الصفحات يتجاوز الحد (${MAX_PDF_PAGES}).`);

  const ocrResolution = await resolveOcrPort({ env: input.env, injected: input.ocrPort });
  const warnings: string[] = [];
  // OCR is only relevant when a page actually needs it, so an unconfigured engine is not a warning
  // on a digital PDF; the per-page branch below reports it where it matters.
  if (ocrResolution.available) assertLocalOcrEngine(ocrResolution.port.engine);

  const lines: TextLine[] = [];
  const ocrPages: number[] = [];
  let pagesWithoutText = 0;

  for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
    const page = (await document.getPage(pageNumber)) as PdfPage;
    const content = await page.getTextContent();
    const runs = itemsToRuns(content.items);
    let pageLines = reconstructLines(runs, { page: pageNumber, yAxis: "up" });
    if (looksScanned(pageLines)) {
      pagesWithoutText += 1;
      const available = ocrResolution.available ? ocrResolution.port : undefined;
      const image = available ? await pageImagePng(page) : undefined;
      if (available && image) {
        const result = await available.recognize(image, pageNumber);
        const words: PositionedRun[] = result.words.map((word) => ({
          text: word.text,
          x: word.bbox.x0,
          y: word.bbox.y0,
          width: Math.max(1, word.bbox.x1 - word.bbox.x0),
          height: Math.max(1, word.bbox.y1 - word.bbox.y0),
          confidence: word.confidence,
        }));
        pageLines = reconstructLines(words, { page: pageNumber, yAxis: "down" });
        ocrPages.push(pageNumber);
        if (!pageLines.length) warnings.push(`الصفحة ${pageNumber}: لم يُقرأ أي نص من الصورة.`);
      } else if (available) {
        warnings.push(`الصفحة ${pageNumber}: صورة غير قابلة للاستخراج لتحويلها إلى OCR.`);
      } else {
        warnings.push(`الصفحة ${pageNumber}: صفحة ممسوحة بلا نص مضمّن، وOCR غير متاح — تحتاج مراجعة يدوية.`);
      }
    }
    lines.push(...pageLines);
    page.cleanup();
  }
  // An engine this call resolved is this call's to shut down; an injected port belongs to the caller.
  if (!input.ocrPort && ocrResolution.available) {
    await (ocrResolution.port as OcrPort & { dispose?: () => Promise<void> }).dispose?.();
  }
  await loadingTask.destroy();

  const engine = ocrPages.length ? ocrResolution.available ? ocrResolution.port.engine : "none" : "pdfjs/text-layer";
  const catalog = extractCatalog({
    lines,
    source: ocrPages.length ? "OCR" : "PDF_TEXT",
    engine,
    pages,
    pagesWithoutText,
  });
  const source: PdfExtraction["source"] = !ocrPages.length ? "PDF_TEXT" : ocrPages.length === pages ? "OCR" : "MIXED";
  // A page with no text layer makes the document a scan: OCR read it, or nobody did (still "OCR",
  // because that is what the file is, and the warnings say it could not be read).
  const documentKind: PdfExtraction["documentKind"] = !pagesWithoutText
    ? "PDF_TEXT"
    : ocrPages.length === pages
      ? "OCR"
      : ocrPages.length > 0
        ? "MIXED"
        : "OCR";
  return {
    validation: { ...validation, pages },
    catalog: { ...catalog, warnings: [...catalog.warnings, ...warnings] },
    lines,
    source,
    documentKind,
    engine,
    ocr: {
      used: ocrPages.length > 0,
      pages: ocrPages,
      ...(ocrResolution.available ? {} : { reason: ocrResolution.reason }),
    },
    warnings,
  };
}
