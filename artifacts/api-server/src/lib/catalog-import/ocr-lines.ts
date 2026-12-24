/**
 * Scanned pages in the one catalog-import path (owner decision 2026-12-19: one PDF path).
 *
 * A page without a text layer whose image covers most of it (`RawPage.scan`, kept by the reader at
 * OCR resolution) is read by the local OCR port (`catalog/ocr-port.ts`, no cloud engine and no
 * download at request time), rebuilt into reading-order lines by `catalog/text-layout.ts`, and
 * turned into the same `Line` the digital path produces, in page coordinates, so the product
 * extractor and the photo attachment treat both alike.
 */
import { assertLocalOcrEngine, resolveOcrPort, type OcrPort } from "../../catalog/ocr-port";
import { reconstructLines, joinLineRuns, type PositionedRun } from "../../catalog/text-layout";
import type { Line } from "./lines";
import type { RawPage } from "./pdf-reader";

export type ScanOcrResult = {
  lines: Line[];
  /** Pages read by OCR. */
  pages: number[];
  /** Scanned pages that could not be read, and why (OCR not configured, or no text found). */
  unread: number[];
  unavailableReason?: string;
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
};

/** OCR words (image pixels, y down) → lines in the page's PDF coordinates (y up), like `pageLines`. */
export function scanLines(page: Pick<RawPage, "page" | "scan">, words: PositionedRun[]): Line[] {
  const scan = page.scan;
  if (!scan || !words.length) return [];
  const sx = scan.w / scan.width;
  const sy = scan.h / scan.height;
  return reconstructLines(words, { page: page.page, yAxis: "down" })
    .filter((line) => line.text.trim())
    .flatMap((line) => {
      const height = Math.max(1, median(line.runs.map((run) => run.height)));
      // Column segments, like a page with a text layer: a wide gap separates two cells.
      const byX = [...line.runs].sort((a, b) => a.x - b.x);
      const segments: PositionedRun[][] = [];
      for (const run of byX) {
        const last = segments[segments.length - 1];
        const end = last ? Math.max(...last.map((entry) => entry.x + entry.width)) : 0;
        if (last && run.x - end <= height * 2) last.push(run);
        else segments.push([run]);
      }
      return (line.rtl ? segments.reverse() : segments).map((runs) => {
        const x = Math.min(...runs.map((run) => run.x));
        return {
          page: page.page,
          index: 0,
          y: scan.y + scan.h - line.y * sy,
          size: height * Math.max(sx, sy),
          rtl: line.rtl,
          text: segments.length === 1 ? line.text : joinLineRuns(runs),
          x: scan.x + x * sx,
          w: (Math.max(...runs.map((run) => run.x + run.width)) - x) * sx,
        };
      });
    })
    .filter((line) => line.text.trim())
    .map((line, index) => ({ ...line, index }));
}

export async function ocrScannedPages(
  pages: RawPage[],
  /** Pages that already produced text lines from their text layer. */
  pagesWithText: ReadonlySet<number>,
  options: { injected?: OcrPort; env?: NodeJS.ProcessEnv } = {},
): Promise<ScanOcrResult> {
  const scanned = pages.filter((page) => page.scan && !pagesWithText.has(page.page));
  if (!scanned.length) return { lines: [], pages: [], unread: [] };
  const resolution = await resolveOcrPort({ env: options.env, injected: options.injected });
  if (!resolution.available)
    return { lines: [], pages: [], unread: scanned.map((page) => page.page), unavailableReason: resolution.reason };
  assertLocalOcrEngine(resolution.port.engine);
  const result: ScanOcrResult = { lines: [], pages: [], unread: [] };
  try {
    for (const page of scanned) {
      const read = await resolution.port.recognize(page.scan!.png, page.page, { widthPoints: page.scan!.w });
      const words: PositionedRun[] = read.words.map((word) => ({
        text: word.text,
        x: word.bbox.x0,
        y: word.bbox.y0,
        width: Math.max(1, word.bbox.x1 - word.bbox.x0),
        height: Math.max(1, word.bbox.y1 - word.bbox.y0),
        confidence: word.confidence,
      }));
      const lines = scanLines(page, words);
      if (lines.length) {
        result.lines.push(...lines);
        result.pages.push(page.page);
      } else result.unread.push(page.page);
    }
  } finally {
    // An engine this call resolved is this call's to shut down; an injected port belongs to the caller.
    if (!options.injected) await (resolution.port as OcrPort & { dispose?: () => Promise<void> }).dispose?.();
  }
  return result;
}
