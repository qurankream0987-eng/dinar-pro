/**
 * Page-image preparation for the native OCR engine (owner decision 2026-12-19: "أضف الثلاث الأولى").
 *
 * Pure JavaScript on decoded pixels (pngjs, already a dependency): no image service, no model.
 *   1. Upscale toward 300 DPI (Tesseract's LSTM models read best at that size).
 *   2. Clean the background: divide by a smooth estimate of the paper so shadows, tints and
 *      uneven scans become white, then flatten near-white noise.
 *   3. Deskew: the rotation that makes text rows sharpest in a row projection.
 *   4. Find ruled tables (long horizontal and vertical rules forming a grid) so each cell can be
 *      read on its own instead of letting the page segmenter run columns together.
 *
 * Boxes come back to the scan's pixel scale through `rectToScan`, the space `ocr-lines.ts` expects.
 */
import { PNG } from "pngjs";

export type Gray = { width: number; height: number; data: Uint8Array };
export type Rect = { x0: number; y0: number; x1: number; y1: number };

export type PreparedPage = {
  image: Gray;
  scale: number;
  /** Degrees the scan was turned to straighten it (0 when it was already straight). */
  angle: number;
};

export type TableGrid = { bounds: Rect; rows: number[]; columns: number[]; cells: Rect[][] };

export const PREPARE_LIMITS = {
  targetDpi: 300,
  maxScale: 3,
  /** Prepared images are capped so a large page cannot exhaust memory (~16 MP of 8-bit gray). */
  maxPixels: 16_000_000,
  maxSkewDegrees: 5,
  skewStepDegrees: 0.2,
};

export function decodeGray(png: Uint8Array): Gray {
  const decoded = PNG.sync.read(Buffer.from(png));
  const { width, height, data } = decoded;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const alpha = data[p + 3]! / 255;
    const luma = 0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!;
    out[i] = Math.round(luma * alpha + 255 * (1 - alpha));
  }
  return { width, height, data: out };
}

export function encodeGray(image: Gray): Buffer {
  const png = new PNG({ width: image.width, height: image.height, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
  png.data = Buffer.from(image.data);
  return PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false });
}

function sample(image: Gray, x: number, y: number): number {
  if (x < 0 || y < 0 || x > image.width - 1 || y > image.height - 1) return 255;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const row0 = y0 * image.width;
  const row1 = y1 * image.width;
  const top = image.data[row0 + x0]! * (1 - fx) + image.data[row0 + x1]! * fx;
  const bottom = image.data[row1 + x0]! * (1 - fx) + image.data[row1 + x1]! * fx;
  return top * (1 - fy) + bottom * fy;
}

export function resize(image: Gray, scale: number): Gray {
  if (Math.abs(scale - 1) < 1e-3) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, (y + 0.5) / scale - 0.5);
    for (let x = 0; x < width; x++) data[y * width + x] = Math.round(sample(image, Math.min(image.width - 1, (x + 0.5) / scale - 0.5), Math.max(0, sy)));
  }
  return { width, height, data };
}

/** Divides out a smooth estimate of the paper (a per-block bright percentile, interpolated). */
export function cleanBackground(image: Gray): Gray {
  const block = Math.max(16, Math.round(Math.min(image.width, image.height) / 32));
  const bw = Math.ceil(image.width / block);
  const bh = Math.ceil(image.height / block);
  const grid = new Float32Array(bw * bh);
  const histogram = new Uint32Array(256);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      histogram.fill(0);
      let count = 0;
      for (let y = by * block; y < Math.min(image.height, (by + 1) * block); y++)
        for (let x = bx * block; x < Math.min(image.width, (bx + 1) * block); x++, count++) histogram[image.data[y * image.width + x]!]!++;
      // The 90th-percentile brightness of a block is paper unless the block is almost all ink.
      let seen = 0;
      let level = 255;
      for (let v = 255; v >= 0; v--) {
        seen += histogram[v]!;
        if (seen >= count * 0.1) {
          level = v;
          break;
        }
      }
      grid[by * bw + bx] = level;
    }
  }
  // A block that is almost all ink (a photo, a filled header) borrows its neighbours' paper level.
  const smooth = new Float32Array(grid.length);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      let best = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = bx + dx;
          const ny = by + dy;
          if (nx >= 0 && ny >= 0 && nx < bw && ny < bh) best = Math.max(best, grid[ny * bw + nx]!);
        }
      smooth[by * bw + bx] = best;
    }
  const paper = { width: bw, height: bh, data: Uint8Array.from(smooth, (v) => Math.max(1, Math.round(v))) };
  const out = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) {
    const gy = Math.max(0, Math.min(bh - 1, (y + 0.5) / block - 0.5));
    for (let x = 0; x < image.width; x++) {
      const gx = Math.max(0, Math.min(bw - 1, (x + 0.5) / block - 0.5));
      const background = Math.max(64, sample(paper, gx, gy));
      const value = Math.min(255, (image.data[y * image.width + x]! * 255) / background);
      out[y * image.width + x] = value >= 225 ? 255 : Math.round(value);
    }
  }
  return { width: image.width, height: image.height, data: out };
}

/** Degrees to turn the image (positive = clockwise on screen) so that text rows are level. */
export function estimateSkew(image: Gray, limits = PREPARE_LIMITS): number {
  const step = Math.max(1, Math.round(Math.max(image.width, image.height) / 900));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < image.height; y += step)
    for (let x = 0; x < image.width; x += step)
      if (image.data[y * image.width + x]! < 128) {
        xs.push(x);
        ys.push(y);
      }
  if (xs.length < 50) return 0;
  const score = (degrees: number) => {
    const radians = (degrees * Math.PI) / 180;
    const sin = Math.sin(radians);
    const cos = Math.cos(radians);
    const bins = new Map<number, number>();
    for (let i = 0; i < xs.length; i++) {
      const row = Math.round((xs[i]! * sin + ys[i]! * cos) / step);
      bins.set(row, (bins.get(row) ?? 0) + 1);
    }
    let total = 0;
    for (const [row, count] of bins) {
      const next = bins.get(row + 1) ?? 0;
      total += (count - next) ** 2;
    }
    return total;
  };
  let best = 0;
  let bestScore = score(0);
  for (let degrees = -limits.maxSkewDegrees; degrees <= limits.maxSkewDegrees + 1e-9; degrees += limits.skewStepDegrees) {
    const value = score(degrees);
    if (value > bestScore * 1.0001) {
      best = degrees;
      bestScore = value;
    }
  }
  return Math.abs(best) < limits.skewStepDegrees / 2 ? 0 : Math.round(best * 100) / 100;
}

/** Rotates about the centre, keeping the size; uncovered corners become paper. */
export function rotate(image: Gray, degrees: number): Gray {
  if (!degrees) return image;
  const radians = (degrees * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const cx = (image.width - 1) / 2;
  const cy = (image.height - 1) / 2;
  const data = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      data[y * image.width + x] = Math.round(sample(image, cx + dx * cos + dy * sin, cy - dx * sin + dy * cos));
    }
  return { width: image.width, height: image.height, data };
}

/**
 * Prepares a scan for OCR. `widthPoints` is the page width the image covers (PDF points), used to
 * work out its resolution; without it the image is taken as it is.
 */
export function preparePage(png: Uint8Array, widthPoints?: number, limits = PREPARE_LIMITS): PreparedPage {
  const source = decodeGray(png);
  let scale = 1;
  if (widthPoints && widthPoints > 0) {
    const dpi = source.width / (widthPoints / 72);
    scale = Math.min(limits.maxScale, Math.max(1, limits.targetDpi / dpi));
  }
  // Never past the pixel cap (which can also shrink an oversized scan).
  scale = Math.min(scale, Math.sqrt(limits.maxPixels / (source.width * source.height)));
  const cleaned = cleanBackground(resize(source, scale));
  const angle = estimateSkew(cleaned, limits);
  return { image: rotate(cleaned, angle), scale, angle };
}

/**
 * A prepared-image rectangle in the scan's pixel scale. Boxes stay in the straightened frame (only
 * the upscale is undone): a skewed row then keeps one baseline, which is what line reconstruction
 * needs; the page position moves by at most sin(5°) of the distance from the centre.
 */
export function rectToScan(page: PreparedPage, rect: Rect): Rect {
  return { x0: rect.x0 / page.scale, y0: rect.y0 / page.scale, x1: rect.x1 / page.scale, y1: rect.y1 / page.scale };
}

type Rule = { at: number; thickness: number; from: number; to: number };

/** Long dark runs along one axis, merged across adjacent scanlines into rules. */
function findRules(image: Gray, horizontal: boolean, minLength: number): Rule[] {
  const outer = horizontal ? image.height : image.width;
  const inner = horizontal ? image.width : image.height;
  const dark = (o: number, i: number) => (horizontal ? image.data[o * image.width + i]! : image.data[i * image.width + o]!) < 140;
  const segments: { at: number; from: number; to: number }[] = [];
  for (let o = 0; o < outer; o++) {
    let start = -1;
    let gap = 0;
    for (let i = 0; i <= inner; i++) {
      if (i < inner && dark(o, i)) {
        if (start < 0) start = i;
        gap = 0;
      } else if (start >= 0) {
        gap++;
        if (gap > 2 || i === inner) {
          const end = i - gap;
          if (end - start + 1 >= minLength) segments.push({ at: o, from: start, to: end });
          start = -1;
          gap = 0;
        }
      }
    }
  }
  const rules: Rule[] = [];
  for (const segment of segments) {
    const open = rules.find(
      (rule) => rule.at + rule.thickness === segment.at && Math.min(rule.to, segment.to) - Math.max(rule.from, segment.from) > 0.8 * (segment.to - segment.from),
    );
    if (open) {
      open.thickness++;
      open.from = Math.min(open.from, segment.from);
      open.to = Math.max(open.to, segment.to);
    } else rules.push({ at: segment.at, thickness: 1, from: segment.from, to: segment.to });
  }
  // A thick dark band is a filled area (a header bar, a photo edge), not a ruling.
  return rules.filter((rule) => rule.thickness <= Math.max(6, Math.round(inner / 250)));
}

function centre(rule: Rule) {
  return rule.at + (rule.thickness - 1) / 2;
}

/** Ruled tables: at least 3 horizontal rules sharing a span and 3 vertical rules crossing it. */
export function findTables(image: Gray): TableGrid[] {
  const horizontals = findRules(image, true, Math.max(60, Math.round(image.width * 0.08)));
  const verticals = findRules(image, false, Math.max(40, Math.round(image.height * 0.03)));
  const tolerance = Math.max(4, Math.round(image.width / 300));
  const used = new Set<Rule>();
  const tables: TableGrid[] = [];
  for (const seed of horizontals) {
    if (used.has(seed)) continue;
    const group = horizontals.filter(
      (rule) => !used.has(rule) && Math.abs(rule.from - seed.from) <= tolerance * 3 && Math.abs(rule.to - seed.to) <= tolerance * 3,
    );
    if (group.length < 3) continue;
    group.sort((a, b) => a.at - b.at);
    const top = centre(group[0]!);
    const bottom = centre(group[group.length - 1]!);
    const left = Math.min(...group.map((rule) => rule.from));
    const right = Math.max(...group.map((rule) => rule.to));
    const columns = verticals
      .filter(
        (rule) =>
          centre(rule) >= left - tolerance &&
          centre(rule) <= right + tolerance &&
          rule.from <= top + tolerance * 2 &&
          rule.to >= bottom - tolerance * 2,
      )
      .map(centre)
      .sort((a, b) => a - b)
      .filter((x, index, all) => index === 0 || x - all[index - 1]! > tolerance * 2);
    if (columns.length < 3) continue;
    for (const rule of group) used.add(rule);
    const rows = group.map(centre);
    const inset = tolerance;
    const cells = rows.slice(0, -1).map((y, r) =>
      columns.slice(0, -1).map((x, c) => ({ x0: Math.round(x + inset), y0: Math.round(y + inset), x1: Math.round(columns[c + 1]! - inset), y1: Math.round(rows[r + 1]! - inset) })),
    );
    tables.push({ bounds: { x0: columns[0]!, y0: top, x1: columns[columns.length - 1]!, y1: bottom }, rows, columns, cells });
  }
  return tables;
}

export function crop(image: Gray, rect: Rect, pad = 12): Gray {
  const x0 = Math.max(0, Math.floor(rect.x0));
  const y0 = Math.max(0, Math.floor(rect.y0));
  const x1 = Math.min(image.width, Math.ceil(rect.x1));
  const y1 = Math.min(image.height, Math.ceil(rect.y1));
  const width = Math.max(1, x1 - x0) + pad * 2;
  const height = Math.max(1, y1 - y0) + pad * 2;
  const data = new Uint8Array(width * height).fill(255);
  for (let y = y0; y < y1; y++) data.set(image.data.subarray(y * image.width + x0, y * image.width + x1), (y - y0 + pad) * width + pad);
  return { width, height, data };
}

/** Share of ink in a rectangle: an empty cell is not sent to the engine. */
export function inkCount(image: Gray, rect: Rect): number {
  let count = 0;
  for (let y = Math.max(0, Math.floor(rect.y0)); y < Math.min(image.height, Math.ceil(rect.y1)); y++)
    for (let x = Math.max(0, Math.floor(rect.x0)); x < Math.min(image.width, Math.ceil(rect.x1)); x++) if (image.data[y * image.width + x]! < 128) count++;
  return count;
}

export function blank(image: Gray, rects: Rect[], margin = 4): Gray {
  const data = Uint8Array.from(image.data);
  for (const rect of rects)
    for (let y = Math.max(0, Math.floor(rect.y0 - margin)); y < Math.min(image.height, Math.ceil(rect.y1 + margin)); y++)
      data.fill(255, y * image.width + Math.max(0, Math.floor(rect.x0 - margin)), y * image.width + Math.min(image.width, Math.ceil(rect.x1 + margin)));
  return { width: image.width, height: image.height, data };
}
