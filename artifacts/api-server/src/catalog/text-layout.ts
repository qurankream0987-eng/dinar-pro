/**
 * Catalog PDF text reconstruction: positioned glyphs → logical lines.
 *
 * A PDF has no words, only absolutely positioned glyph runs (and Chrome's writer emits Arabic as
 * one presentation-form glyph per item, positioned in visual order). This module turns those runs
 * into logical lines without inventing characters: it normalises presentation forms to their base
 * letters (NFKC), orders a run by the run's own reading direction, and inserts a space only where
 * the measured gap is wider than a word gap. Everything downstream (tables, products, options)
 * reads these lines and nothing else.
 */

/** One positioned run, from pdfjs text items or from an OCR word box. */
export type PositionedRun = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** OCR engine confidence 0..1 for this word; absent for a PDF text layer. */
  confidence?: number;
};

export type TextLine = {
  page: number;
  /** Top-to-bottom index inside the page. */
  index: number;
  /** Baseline y in the source coordinate system (ascending y for PDF, descending for OCR). */
  y: number;
  text: string;
  /** True when the line carried Arabic letters (so it is read right-to-left). */
  rtl: boolean;
  /** Lowest per-word confidence on the line (1 for an exact PDF text layer). */
  confidence: number;
  runs: PositionedRun[];
};

export type LayoutOptions = {
  page?: number;
  /** "up" for PDF user space (y grows upwards), "down" for image space (y grows downwards). */
  yAxis?: "up" | "down";
};

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
/** Arabic-Indic and Persian digits → Latin, so one price parser covers every Arabic PDF. */
const DIGIT_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٫": ".", "٬": ",", "،": ",",
};
/** Arabic presentation forms that NFKC leaves alone (final/isolated variants of common letters). */
const EXTRA_FORMS: Record<string, string> = { "ﻻ": "لا", "ﻼ": "لا", "ـ": "" };

/** True when the text carries Arabic script. */
export const hasArabic = (text: string) => ARABIC.test(text);

/**
 * Canonical text for matching and parsing: presentation forms folded to base letters, Arabic
 * digits to Latin, tatweel and zero-width marks removed, whitespace collapsed. Reversible only in
 * the sense that the raw run text is kept in provenance — the normaliser never adds characters.
 */
export function normalizeArabicText(input: string): string {
  let text = input.normalize("NFKC");
  for (const [from, to] of Object.entries(EXTRA_FORMS)) text = text.split(from).join(to);
  text = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/[\u0640]/g, "")
    .replace(/[٠-٩۰-۹٫٬،]/g, (digit) => DIGIT_MAP[digit] ?? digit)
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  return text;
}

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

type Bucket = { y: number; height: number; runs: PositionedRun[] };

/** Groups runs into baselines: two runs share a line when their baselines are closer than a line. */
function groupIntoLines(runs: PositionedRun[], yAxis: "up" | "down"): Bucket[] {
  const usable = runs.filter((run) => run.text.trim().length > 0 && Number.isFinite(run.x) && Number.isFinite(run.y));
  const height = median(usable.map((run) => run.height).filter((value) => value > 0)) || 10;
  const tolerance = height * 0.6;
  const buckets: Bucket[] = [];
  for (const run of [...usable].sort((a, b) => (yAxis === "up" ? b.y - a.y : a.y - b.y))) {
    const bucket = buckets.find((candidate) => Math.abs(candidate.y - run.y) <= tolerance);
    if (bucket) {
      bucket.runs.push(run);
      bucket.y = median(bucket.runs.map((item) => item.y));
      bucket.height = median(bucket.runs.map((item) => item.height));
    } else buckets.push({ y: run.y, height: run.height || height, runs: [run] });
  }
  return buckets.sort((a, b) => (yAxis === "up" ? b.y - a.y : a.y - b.y));
}

/**
 * A minus/plus is written as its own glyph run next to a number. Left alone it would be ordered as a
 * neutral and land on the wrong side of the number («خصم- :0.250»); each sign is therefore folded
 * into the nearest number on the same baseline before the line is ordered.
 */
function attachSigns(runs: PositionedRun[], height: number): PositionedRun[] {
  const numbers = runs.filter((run) => /^\d[\d.,]*$/.test(run.text.trim()));
  if (!numbers.length) return runs;
  const merged = new Map<PositionedRun, string>();
  const replacements = new Map<PositionedRun, string | null>();
  for (const run of runs) {
    // A PDF may put the sign and the following punctuation in one run ("- :"); the sign belongs to
    // the number and the punctuation belongs to the words before it.
    const match = /^([+\-])\s*([:：،,.]?)$/.exec(run.text.trim());
    if (!match?.[1]) continue;
    const nearest = numbers
      .map((number) => ({ number, distance: Math.abs(run.x - (number.x + number.width)) }))
      .filter((candidate) => candidate.distance <= height * 2)
      .sort((a, b) => a.distance - b.distance)[0];
    if (!nearest || merged.has(nearest.number)) continue;
    merged.set(nearest.number, `${match[1]}${nearest.number.text.trim()}`);
    replacements.set(run, match[2] ? match[2] : null);
  }
  if (!merged.size) return runs;
  return runs.flatMap((run) => {
    if (merged.has(run)) return [{ ...run, text: merged.get(run)! }];
    if (replacements.has(run)) {
      const rest = replacements.get(run)!;
      return rest ? [{ ...run, text: rest }] : [];
    }
    return [run];
  });
}

/**
 * Joins one baseline's runs into a logical string.
 *
 * RTL lines are read from the rightmost run leftwards (that is how the glyphs were laid out);
 * LTR lines from the leftmost rightwards. A space is inserted only when the gap between two
 * neighbouring runs exceeds a word gap for that line's type size — Arabic PDF glyph runs are
 * contiguous inside a word, so this recovers word boundaries without guessing letters.
 */
export function joinLineRuns(input: PositionedRun[]): string {
  if (!input.length) return "";
  const height = median(input.map((run) => run.height).filter((value) => value > 0)) || 10;
  const runs = attachSigns(input, height);
  const rtl = hasArabic(runs.map((run) => run.text).join(""));
  const ordered = [...runs].sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
  // One glyph advance is narrower than the type size, and a word space is about a quarter of it:
  // anything wider than that fraction is a word boundary, anything narrower is inside the word.
  const wordGap = height * 0.16;
  let text = "";
  let previous: PositionedRun | undefined;
  for (const run of ordered) {
    const piece = run.text;
    if (!piece) continue;
    if (previous) {
      const gap = rtl ? previous.x - (run.x + run.width) : run.x - (previous.x + previous.width);
      const pieceStartsTight = /^[.,;:!?%)\]}]/u.test(piece) || /[(\[{]$/u.test(previous.text);
      if (gap > wordGap && !pieceStartsTight && !/\s$/.test(text) && !/^\s/.test(piece)) text += " ";
    }
    text += piece;
    previous = run;
  }
  return normalizeArabicText(text);
}

/** Positioned runs → logical lines, keeping page order and per-line confidence. */
export function reconstructLines(runs: PositionedRun[], options: LayoutOptions = {}): TextLine[] {
  const yAxis = options.yAxis ?? "up";
  const page = options.page ?? 1;
  return groupIntoLines(runs, yAxis).map((bucket, index) => {
    const text = joinLineRuns(bucket.runs);
    const confidences = bucket.runs.map((run) => run.confidence).filter((value): value is number => typeof value === "number");
    return {
      page,
      index,
      y: bucket.y,
      text,
      rtl: hasArabic(text),
      confidence: confidences.length ? Math.min(...confidences) : 1,
      runs: bucket.runs,
    };
  }).filter((line) => line.text.length > 0);
}

export type Cell = { text: string; x: number; width: number; startRun: number };

/**
 * Splits one line into cell candidates at wide gaps (a table's column separators). A line with
 * fewer than two cells is not a table row; the caller decides what a single cell means.
 */
export function splitCells(line: TextLine, columns: number[] = []): Cell[] {
  const height = median(line.runs.map((run) => run.height).filter((value) => value > 0)) || 10;
  const rtl = line.rtl;
  const ordered = [...line.runs].sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
  const cells: Cell[] = [];
  let current: PositionedRun[] = [];
  for (const run of ordered) {
    const previous = current[current.length - 1];
    if (previous) {
      const gap = rtl ? previous.x - (run.x + run.width) : run.x - (previous.x + previous.width);
      if (gap > height * 1.1) {
        cells.push(cellOf(current));
        current = [];
      }
    }
    current.push(run);
  }
  if (current.length) cells.push(cellOf(current));
  if (columns.length && cells.length > 1) {
    // Snap each cell to the nearest detected column so a row with a missing middle cell still
    // reports the right column instead of shifting its neighbour.
    const snapped = cells.map((cell) => {
      const nearest = columns.reduce((best, column) => (Math.abs(column - cell.x) < Math.abs(best - cell.x) ? column : best), columns[0]!);
      return { ...cell, column: nearest };
    });
    return snapped.sort((a, b) => (rtl ? b.column - a.column : a.column - b.column));
  }
  return cells;
}

const cellOf = (runs: PositionedRun[]): Cell => ({
  text: joinLineRuns(runs),
  x: Math.min(...runs.map((run) => run.x)),
  width: Math.max(...runs.map((run) => run.x + run.width)) - Math.min(...runs.map((run) => run.x)),
  startRun: 0,
});

/** Left edges of the columns shared by at least `minRows` lines — used to detect table layout. */
export function detectColumns(lines: TextLine[], minRows = 3): number[] {
  const edges: number[] = [];
  for (const line of lines) {
    const cells = splitCells(line);
    if (cells.length < 2) continue;
    for (const cell of cells) edges.push(Math.round(cell.x));
  }
  if (!edges.length) return [];
  const clusters: { at: number; hits: number }[] = [];
  for (const edge of edges.sort((a, b) => a - b)) {
    const cluster = clusters.find((candidate) => Math.abs(candidate.at - edge) <= 8);
    if (cluster) { cluster.hits += 1; cluster.at = (cluster.at * (cluster.hits - 1) + edge) / cluster.hits; }
    else clusters.push({ at: edge, hits: 1 });
  }
  return clusters.filter((cluster) => cluster.hits >= minRows).map((cluster) => Math.round(cluster.at)).sort((a, b) => a - b);
}
