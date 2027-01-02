/**
 * Price-list files (wholesale network, step 2, DINAR_SHEET_IMPORT): .xlsx and .csv to rows of cell
 * text. Written here rather than added as a dependency because only values are needed: no formulas
 * are run, no links or entities are followed, macros are never opened. Everything is bounded: the
 * unpacked size (a small file cannot expand into gigabytes), rows, columns and cell length. Hidden
 * sheets and rows are not read: a supplier may keep cost prices there.
 */
import { inflateRawSync } from "node:zlib";

export const SHEET_LIMITS = { maxPartBytes: 20 * 1024 * 1024, maxTotalBytes: 40 * 1024 * 1024, maxRows: 5_000, maxColumns: 60, maxCell: 500, maxSheets: 10 };
export type SheetReadFailure = "SHEET_OLD_FORMAT" | "SHEET_MALFORMED" | "SHEET_TOO_LARGE";
export type Sheet = { name: string; rows: string[][] };
export type SheetRead = { ok: true; sheets: Sheet[] } | { ok: false; code: SheetReadFailure };

export class Refused extends Error {
  constructor(readonly code: SheetReadFailure) {
    super(code);
  }
}

// ─── The zip container ──────────────────────────────────────────────────────────────────────────

/** A ZIP's names and, one at a time, its files' bytes; the unpacked size is bounded. Also used for a ZIP of photos. */
export function openZip(bytes: Buffer, limits: { maxPartBytes: number; maxTotalBytes: number } = SHEET_LIMITS) {
  const from = Math.max(0, bytes.length - 65_557);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < from || end + 22 > bytes.length) throw new Refused("SHEET_MALFORMED");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw new Refused("SHEET_MALFORMED");
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    entries.set(name, { method: bytes.readUInt16LE(at + 10), size: bytes.readUInt32LE(at + 20), offset: bytes.readUInt32LE(at + 42) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  let total = 0;
  const read = (name: string): Buffer | undefined => {
    const entry = entries.get(name);
    if (!entry) return undefined;
    const { offset, size, method } = entry;
    if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw new Refused("SHEET_MALFORMED");
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const packed = bytes.subarray(start, start + size);
    let data: Buffer;
    if (method === 0) data = packed;
    else if (method === 8) {
      try {
        data = inflateRawSync(packed, { maxOutputLength: limits.maxPartBytes });
      } catch (error) {
        throw new Refused((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "SHEET_TOO_LARGE" : "SHEET_MALFORMED");
      }
    } else throw new Refused("SHEET_MALFORMED");
    total += data.length;
    if (data.length > limits.maxPartBytes || total > limits.maxTotalBytes) throw new Refused("SHEET_TOO_LARGE");
    return data;
  };
  return { names: [...entries.keys()], read };
}

// ─── The few XML shapes a workbook uses ─────────────────────────────────────────────────────────

/** Each <tag> in order, by plain scanning: linear in the input, so a crafted file cannot stall it. */
function* elements(xml: string, tag: string): Generator<{ attrs: string; body: string }> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return;
    const next = xml[start + open.length];
    if (next === undefined) return;
    if (!/[\s/>]/.test(next)) {
      at = start + open.length;
      continue;
    }
    const head = xml.indexOf(">", start);
    if (head < 0) return;
    const attrs = xml.slice(start + open.length, head);
    if (attrs.endsWith("/")) {
      at = head + 1;
      yield { attrs: attrs.slice(0, -1), body: "" };
      continue;
    }
    const finish = xml.indexOf(close, head);
    if (finish < 0) return;
    at = finish + close.length;
    yield { attrs, body: xml.slice(head + 1, finish) };
  }
}
const attr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]{0,1000})"`).exec(attrs)?.[1];
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (xml: string) =>
  xml.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex, dec, name) => {
    if (name) return ENTITIES[String(name).toLowerCase()]!;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
/** A cell's text: its runs joined, without the phonetic guides some editors add. */
const runs = (xml: string) => {
  let text = "";
  for (const run of elements(xml.replace(/<rPh[\s\S]{0,2000}?<\/rPh>/g, ""), "t")) text += plain(run.body);
  return text;
};
const tidy = (text: string) => text.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim().slice(0, SHEET_LIMITS.maxCell);

/** «BC12» → 54 (zero-based). */
function columnOf(ref: string | undefined): number | undefined {
  const letters = /^([A-Z]{1,3})\d/.exec(ref ?? "")?.[1];
  if (!letters) return undefined;
  return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

/** Excel keeps 3.1 as 3.1000000000000001: fifteen digits are what it shows, and what we read. */
const numberText = (raw: string) => {
  const value = Number(raw);
  return raw.trim() !== "" && Number.isFinite(value) ? (Number.isInteger(value) && Math.abs(value) < 1e15 ? value.toFixed(0) : String(Number(value.toPrecision(15)))) : "";
};

function readXlsx(bytes: Buffer): Sheet[] {
  const zip = openZip(bytes);
  const part = (name: string) => zip.read(name)?.toString("utf8");
  const workbook = part("xl/workbook.xml");
  const rels = part("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new Refused("SHEET_MALFORMED");
  const targets = new Map<string, string>();
  for (const { attrs } of elements(rels, "Relationship")) {
    const id = attr(attrs, "Id");
    const target = attr(attrs, "Target");
    if (id && target && attr(attrs, "TargetMode") !== "External") targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const shared = [...elements(part("xl/sharedStrings.xml") ?? "", "si")].map((item) => tidy(runs(item.body)));
  const sheets: Sheet[] = [];
  for (const { attrs } of elements(workbook, "sheet")) {
    if (/hidden/i.test(attr(attrs, "state") ?? "") || sheets.length >= SHEET_LIMITS.maxSheets) continue;
    const xml = part(targets.get(attr(attrs, "r:id") ?? "") ?? "");
    if (!xml) continue;
    const rows: string[][] = [];
    for (const row of elements(xml, "row")) {
      if (/^(?:1|true)$/.test(attr(row.attrs, "hidden") ?? "")) continue;
      if (rows.length >= SHEET_LIMITS.maxRows) throw new Refused("SHEET_TOO_LARGE");
      const cells: string[] = [];
      let next = 0;
      for (const cell of elements(row.body, "c")) {
        const column = columnOf(attr(cell.attrs, "r")) ?? next;
        next = column + 1;
        if (column >= SHEET_LIMITS.maxColumns) continue;
        const type = attr(cell.attrs, "t") ?? "n";
        const value = [...elements(cell.body, "v")][0]?.body ?? "";
        cells[column] =
          type === "s" ? shared[Number(value)] ?? "" : type === "inlineStr" ? tidy(runs(cell.body)) : type === "str" ? tidy(plain(value)) : type === "n" ? numberText(value) : "";
      }
      rows.push(Array.from(cells, (cell) => cell ?? ""));
    }
    sheets.push({ name: tidy(plain(attr(attrs, "name") ?? "")), rows });
  }
  return sheets;
}

// ─── CSV ────────────────────────────────────────────────────────────────────────────────────────

function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Arabic Excel on Windows saves CSV in its own code page.
    return new TextDecoder("windows-1256").decode(bytes);
  }
}

function readCsv(bytes: Buffer): Sheet[] {
  const text = decodeText(bytes).replace(/^\ufeff/, "");
  if (text.includes("\u0000")) throw new Refused("SHEET_MALFORMED");
  const sample = text.slice(0, 5_000).replace(/"[^"]*"/g, "");
  const delimiter = ["\t", ";", ","].map((mark) => ({ mark, n: sample.split(mark).length })).reduce((best, one) => (one.n > best.n ? one : best)).mark;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    if (row.length < SHEET_LIMITS.maxColumns) row.push(tidy(cell.slice(0, 4 * SHEET_LIMITS.maxCell)));
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (rows.length >= SHEET_LIMITS.maxRows) throw new Refused("SHEET_TOO_LARGE");
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[i++];
      else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === delimiter) endCell();
    else if (char === "\n") endRow();
    else if (char !== "\r") cell += char;
  }
  if (cell || row.length) endRow();
  return [{ name: "", rows }];
}

export function readSheet(bytes: Buffer, kind: "XLSX" | "CSV"): SheetRead {
  // The old .xls, and any password-protected workbook, is this other container.
  if (bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return { ok: false, code: "SHEET_OLD_FORMAT" };
  const zip = bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (kind === "XLSX" && !zip) return { ok: false, code: "SHEET_MALFORMED" };
  try {
    return { ok: true, sheets: zip ? readXlsx(bytes) : readCsv(bytes) };
  } catch (error) {
    return { ok: false, code: error instanceof Refused ? error.code : "SHEET_MALFORMED" };
  }
}
