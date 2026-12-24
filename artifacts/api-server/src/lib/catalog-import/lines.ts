/**
 * Text lines in reading order from a PDF page's positioned text items.
 *
 * PDFs store glyphs where they are drawn, not in reading order: Arabic often arrives glyph by glyph
 * in presentation forms (ﺑ ﺮ ﻏ), with lam-alef as one ligature, and mixed lines interleave
 * right-to-left and left-to-right runs. Here a line's base direction comes from its letters; items
 * are ordered visually and each opposite-direction run is turned back, then the text is NFKC
 * normalised (presentation forms and ligatures → letters). Nothing is added or guessed: a line's
 * text is only ever the document's own characters (plus spaces where the page has a gap).
 */
import type { RawTextItem } from "./pdf-reader";

export type Line = {
  page: number;
  /** Order on the page (top to bottom, then reading order across columns). */
  index: number;
  y: number;
  /** Median glyph size: headings are larger than product lines. */
  size: number;
  rtl: boolean;
  text: string;
  /** Left edge and width on the page, where known: they tell a table's columns apart. */
  x?: number;
  w?: number;
};

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
/** Arabic letters only (an Arabic comma inside Latin text does not make it Arabic). */
const ARABIC_LETTER = /[\u0621-\u064A\u0671-\u06D3\uFB50-\uFDFF\uFE70-\uFEFC]/;
const LATIN_OR_DIGIT = /[A-Za-z0-9٠-٩۰-۹]/;
/** A vowel mark on its own: it sits on its letter and never opens a gap. */
const MARK = /^[\u064B-\u065F\u0670]+$/;
const BIDI_CONTROLS = /[‎‏‪-‮⁦-⁩﻿]/g;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
};

/** Run class of one item: Arabic letters, Latin/digits, or neutral (dots, plus, bars…). */
function runOf(item: RawTextItem): "rtl" | "ltr" | "neutral" {
  if (!item.str.trim()) return "neutral";
  if (ARABIC.test(item.str)) return "rtl";
  if (LATIN_OR_DIGIT.test(item.str)) return "ltr";
  return "neutral";
}

export function normalizeLineText(text: string) {
  return text.normalize("NFKC").replace(BIDI_CONTROLS, "").replace(/\s+/g, " ").trim();
}

function assemble(items: RawTextItem[], rtl: boolean): string {
  // Visual order along the reading direction.
  const visual = [...items].sort((a, b) => (rtl ? b.x + b.w - (a.x + a.w) : a.x - b.x));
  // Group consecutive items of the opposite direction and turn each group back.
  const opposite = rtl ? "ltr" : "rtl";
  const ordered: RawTextItem[] = [];
  for (let i = 0; i < visual.length; ) {
    if (runOf(visual[i]!) !== opposite) {
      ordered.push(visual[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < visual.length && runOf(visual[j]!) === opposite) j++;
    ordered.push(...visual.slice(i, j).reverse());
    i = j;
  }
  // Spaces where the page shows a gap between neighbouring items.
  // The page's own space characters are kept. A gap adds a space only where the PDF has none:
  // between Arabic glyphs only for a wide gap (non-joining letters such as ر ا leave small gaps).
  let text = "";
  for (let k = 0; k < ordered.length; k++) {
    const item = ordered[k]!;
    if (!item.str.trim()) {
      if (text && !text.endsWith(" ")) text += " ";
      continue;
    }
    const prev = ordered[k - 1];
    if (prev && prev.str.trim()) {
      const gap = Math.max(prev.x, item.x) - Math.min(prev.x + prev.w, item.x + item.w);
      const size = Math.max(prev.size, item.size, 1);
      const arabicPair = ARABIC.test(prev.str) && ARABIC.test(item.str);
      if (gap > size * (arabicPair ? 0.6 : 0.15) && !text.endsWith(" ") && !MARK.test(prev.str) && !MARK.test(item.str)) text += " ";
    }
    text += item.str;
  }
  // Brackets are stored as drawn: in a right-to-left line «(دينار)» arrives as «)دينار(».
  if (rtl && /^[^()]*\)[^()]*\(/.test(text)) text = text.replace(/[()]/g, (c) => (c === "(" ? ")" : "("));
  return normalizeLineText(text);
}

/**
 * Groups a page's items into lines (same baseline within half a glyph), splits a line at a wide
 * gap into column segments, and returns lines top to bottom.
 */
/**
 * pdfjs sometimes returns one item mixing an Arabic word with spaces and neutrals ("........ اء").
 * Such an item is cut at its spaces into pieces placed proportionally along its width: pieces of
 * an ltr item run left to right, of an rtl item right to left (pdfjs gives rtl text in logical order).
 */
function splitMixed(item: RawTextItem): RawTextItem[] {
  if (!/\s/.test(item.str.trim()) || !ARABIC_LETTER.test(item.str)) return [item];
  const parts = item.str.split(/(\s+)/).filter(Boolean);
  const total = item.str.length;
  const out: RawTextItem[] = [];
  let offset = 0;
  for (const part of parts) {
    const w = (item.w * part.length) / total;
    const x = item.dir === "rtl" ? item.x + item.w - ((offset + part.length) * item.w) / total : item.x + (offset * item.w) / total;
    out.push({ ...item, str: part, x, w });
    offset += part.length;
  }
  return out;
}

export function pageLines(page: number, items: RawTextItem[], pageWidth = 0): Line[] {
  const sorted = items.flatMap(splitMixed).filter((item) => item.str && item.dir !== "ttb").sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: RawTextItem[][] = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    const anchor = row?.[0];
    if (row && anchor && Math.abs(anchor.y - item.y) <= Math.max(1.5, 0.45 * Math.max(anchor.size, item.size))) row.push(item);
    else rows.push([item]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    const letters = row.map((item) => item.str).join("");
    const arabic = (letters.match(new RegExp(ARABIC.source, "g")) ?? []).length;
    const latin = (letters.match(/[A-Za-z]/g) ?? []).length;
    // Base direction: the letters decide; on a tie-break the paragraph's alignment does (a
    // right-aligned line in an Arabic document stays right-to-left even with more Latin letters).
    const visible = row.filter((item) => item.str.trim());
    if (!visible.length) continue;
    const xMin = Math.min(...visible.map((item) => item.x));
    const xMax = Math.max(...visible.map((item) => item.x + item.w));
    const rtl = arabic > 0 && (arabic >= latin || (pageWidth > 0 && pageWidth - xMax < xMin));
    const size = median(row.map((item) => item.size));
    // Column segments: a gap wider than three glyphs separates independent texts on one baseline.
    // A blank stretched across the gap is the gap itself, not text that bridges two columns.
    // A blank of no width beside a vowel mark is how the mark is placed; it separates nothing.
    const marks = row.filter((item) => MARK.test(item.str));
    const byX = row
      .filter((item) => item.str.trim() || (item.w <= Math.max(size, 1) * 3 && !(item.w < 0.5 && marks.some((mark) => Math.abs(mark.x - item.x) < size * 0.6))))
      .sort((a, b) => a.x - b.x);
    const segments: RawTextItem[][] = [[byX[0]!]];
    for (let i = 1; i < byX.length; i++) {
      const prev = byX[i - 1]!;
      const item = byX[i]!;
      if (item.x - (prev.x + prev.w) > Math.max(size, 1) * 3) segments.push([item]);
      else segments[segments.length - 1]!.push(item);
    }
    const ordered = rtl ? segments.reverse() : segments;
    for (const segment of ordered) {
      const text = assemble(segment, rtl);
      const drawn = segment.filter((item) => item.str.trim());
      const x = Math.min(...drawn.map((item) => item.x));
      if (text) lines.push({ page, index: lines.length, y: row[0]!.y, size, rtl, text, x, w: Math.max(...drawn.map((item) => item.x + item.w)) - x });
    }
  }
  return lines;
}
