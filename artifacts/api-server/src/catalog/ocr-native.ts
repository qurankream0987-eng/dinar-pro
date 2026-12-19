/**
 * Native Tesseract engine for scanned catalog pages (owner decision 2026-12-19: "أضف الثلاث الأولى").
 *
 * The `tesseract` binary installed in the image runs the float `tessdata_best` Arabic + English
 * models, which the WASM engine cannot. It is a local process: the page never leaves the machine,
 * there is no network, no provider and no model download at request time (the models are fetched
 * and sha256-checked at build time, `ocr/ocr-models.json`).
 *
 * Each page is prepared first (`ocr-image.ts`: ~300 DPI, clean background, deskew). Ruled tables
 * are read cell by cell (one batched process for every cell), the rest of the page is read as a
 * page, and every box is mapped back to the original scan's pixels.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OcrPage, OcrPort, OcrWord } from "./ocr-port";
import { blank, crop, encodeGray, findTables, inkCount, preparePage, rectToScan, resize, type Rect } from "./ocr-image";

export const NATIVE_ENGINE_PREFIX = "tesseract/local/";
const LANGUAGES = ["ara", "eng"] as const;
const ARABIC = /[\u0600-\u06FF]/;
const LATIN = /[A-Za-z]/;

export const NATIVE_LIMITS = {
  timeoutMs: 90_000,
  maxOutputBytes: 8 * 1024 * 1024,
  /** Tesseract's own threads per process; the catalog reader already runs one import at a time. */
  threads: "2",
  /** A cell needs this much ink to be worth reading (an empty price cell stays empty). */
  minCellInk: 12,
  maxCells: 400,
  /**
   * Tesseract reads one short line unevenly across sizes: on the Arabic fixture «عصير برتقال» came
   * back empty at 300 DPI and «2.500» as «2.0» (confidence 91) where ×0.66 read it right (97). Every
   * inked cell is therefore read at the first `cellComparedScales` scales and the more confident
   * read is kept; a cell still empty is retried at the rest. One batched process per pass.
   */
  cellScales: [1, 0.66, 0.5],
  cellComparedScales: 2,
  cellPad: 12,
};

type TsvWord = { page: number; block: number; line: number; left: number; top: number; width: number; height: number; conf: number; text: string };

export function parseTsv(tsv: string): TsvWord[] {
  const words: TsvWord[] = [];
  for (const row of tsv.split("\n")) {
    const cols = row.split("\t");
    if (cols.length < 12 || cols[0] !== "5") continue;
    const text = cols.slice(11).join("\t").trim();
    const conf = Number(cols[10]);
    if (!text || !Number.isFinite(conf) || conf < 0) continue;
    words.push({
      page: Number(cols[1]),
      block: Number(cols[2]),
      line: Number(cols[4]),
      left: Number(cols[6]),
      top: Number(cols[7]),
      width: Number(cols[8]),
      height: Number(cols[9]),
      conf,
      text,
    });
  }
  return words;
}

function run(binary: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        timeout: NATIVE_LIMITS.timeoutMs,
        maxBuffer: NATIVE_LIMITS.maxOutputBytes,
        // A clean environment: no proxy, no credentials, only what the engine needs.
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", OMP_THREAD_LIMIT: NATIVE_LIMITS.threads, LANG: "C.UTF-8" },
        windowsHide: true,
      },
      (error, stdout) => (error ? reject(Object.assign(new Error("OCR engine failed"), { code: "OCR_ENGINE_FAILED" })) : resolve(stdout)),
    );
  });
}

/** `tesseract --version` answered: the binary exists and runs. */
export async function nativeTesseractVersion(binary: string): Promise<string | undefined> {
  try {
    const out = await new Promise<string>((resolve, reject) =>
      execFile(binary, ["--version"], { timeout: 10_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }, (error, stdout, stderr) =>
        error ? reject(error) : resolve(`${stdout}${stderr}`),
      ),
    );
    return /tesseract\s+v?([\d.]+)/i.exec(out)?.[1];
  } catch {
    return undefined;
  }
}

export function nativeModelsPresent(directory: string): boolean {
  return LANGUAGES.every((language) => existsSync(path.join(directory, `${language}.traineddata`)));
}

export function nativeTesseractPort(binary: string, modelDirectory: string): OcrPort {
  const common = ["-l", LANGUAGES.join("+"), "--tessdata-dir", modelDirectory, "-c", "tessedit_create_tsv=1", "-c", "tessedit_create_txt=0"];
  return {
    engine: `${NATIVE_ENGINE_PREFIX}${LANGUAGES.join("+")}/best`,
    languages: LANGUAGES,
    async recognize(image: Uint8Array, page: number, hint?: { widthPoints?: number }): Promise<OcrPage> {
      const prepared = preparePage(image, hint?.widthPoints);
      const tables = findTables(prepared.image);
      const directory = await mkdtemp(path.join(os.tmpdir(), "dinar-ocr-"));
      try {
        const words: OcrWord[] = [];
        const word = (text: string, conf: number, rect: Rect) => {
          const box = rectToScan(prepared, rect);
          words.push({ text, confidence: Math.max(0, Math.min(1, conf / 100)), bbox: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 } });
        };

        // 1. The page outside the tables, read as a page.
        const rest = blank(prepared.image, tables.map((table) => table.bounds));
        const restFile = path.join(directory, "page.png");
        await writeFile(restFile, encodeGray(rest));
        for (const found of parseTsv(await run(binary, [restFile, "stdout", ...common, "--psm", "3"])))
          word(found.text, found.conf, { x0: found.left, y0: found.top, x1: found.left + found.width, y1: found.top + found.height });

        // 2. Every inked table cell, read on its own as one block; all cells of a pass in one process.
        type CellRead = { text: string; conf: number; box: Rect };
        let batch = 0;
        const readCells = async (cells: Rect[], scale: number, languages: string): Promise<Map<number, CellRead>> => {
          const tag = batch++;
          const files: string[] = [];
          for (const [index, cell] of cells.entries()) {
            const file = path.join(directory, `cell-${tag}-${index}.png`);
            await writeFile(file, encodeGray(resize(crop(prepared.image, cell, NATIVE_LIMITS.cellPad), scale)));
            files.push(file);
          }
          const list = path.join(directory, `cells-${tag}.txt`);
          await writeFile(list, `${files.join("\n")}\n`);
          const args = [list, "stdout", ...common.map((arg, i) => (common[i - 1] === "-l" ? languages : arg)), "--psm", "6"];
          const byCell = new Map<number, TsvWord[]>();
          for (const found of parseTsv(await run(binary, args))) byCell.set(found.page - 1, [...(byCell.get(found.page - 1) ?? []), found]);
          const reads = new Map<number, CellRead>();
          for (const [index, found] of byCell) {
            const cell = cells[index];
            if (!cell) continue;
            // A cell is one value: its words in Tesseract's reading order, boxed by their own extent
            // (not the cell's) so the cells of one row share a baseline.
            const left = Math.floor(cell.x0) - NATIVE_LIMITS.cellPad;
            const top = Math.floor(cell.y0) - NATIVE_LIMITS.cellPad;
            reads.set(index, {
              text: found.map((w) => w.text).join(" "),
              conf: found.reduce((sum, w) => sum + w.conf, 0) / found.length,
              box: {
                x0: left + Math.min(...found.map((w) => w.left)) / scale,
                y0: top + Math.min(...found.map((w) => w.top)) / scale,
                x1: left + Math.max(...found.map((w) => w.left + w.width)) / scale,
                y1: top + Math.max(...found.map((w) => w.top + w.height)) / scale,
              },
            });
          }
          return reads;
        };

        const inked = tables
          .flatMap((table) => table.cells.flat())
          .filter((cell) => inkCount(prepared.image, cell) >= NATIVE_LIMITS.minCellInk)
          .slice(0, NATIVE_LIMITS.maxCells);
        const results = new Map<Rect, CellRead & { scale: number }>();
        for (const [pass, scale] of NATIVE_LIMITS.cellScales.entries()) {
          // The first passes read every cell (the more confident read wins); later ones only the empty.
          const pending = pass < NATIVE_LIMITS.cellComparedScales ? inked : inked.filter((cell) => !results.has(cell));
          if (!pending.length) break;
          const reads = await readCells(pending, scale, LANGUAGES.join("+"));
          for (const [index, read] of reads) {
            const previous = results.get(pending[index]!);
            if (!previous || read.conf > previous.conf) results.set(pending[index]!, { ...read, scale });
          }
        }
        // An Arabic cell with stray Latin letters («So بيتزا» for «بيتزا مشكل») is the English model
        // winning a word: read it again with Arabic alone and keep that read only if it is all Arabic.
        const mixed = inked.filter((cell) => {
          const read = results.get(cell);
          return read && ARABIC.test(read.text) && LATIN.test(read.text);
        });
        if (mixed.length) {
          const byScale = new Map<number, Rect[]>();
          for (const cell of mixed) byScale.set(results.get(cell)!.scale, [...(byScale.get(results.get(cell)!.scale) ?? []), cell]);
          for (const [scale, cells] of byScale) {
            const reads = await readCells(cells, scale, "ara");
            for (const [index, read] of reads) if (!LATIN.test(read.text)) results.set(cells[index]!, { ...read, scale });
          }
        }
        for (const cell of inked) {
          const read = results.get(cell);
          if (read) word(read.text, read.conf, read.box);
        }
        const meanConfidence = words.length ? words.reduce((sum, w) => sum + w.confidence, 0) / words.length : 0;
        return { page, text: words.map((w) => w.text).join(" "), words, meanConfidence };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
