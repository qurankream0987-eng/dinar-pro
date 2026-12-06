/**
 * Catalog extraction: reconstructed lines → products, tables and option lines.
 *
 * The parser is deterministic and conservative. It reads only what a line contains, records where
 * every value came from (page, line, exact cell text and character offsets), and when a value is
 * missing or not trusted it reports a typed issue instead of filling it in. Nothing here guesses a
 * price, a currency, a product or an option.
 */
import { currencyScale, decimalToMinor } from "@workspace/global";
import { detectColumns, hasArabic, normalizeArabicText, splitCells, type Cell, type TextLine } from "./text-layout";

export type CatalogSource = "PDF_TEXT" | "OCR";

export type FieldProvenance = {
  source: CatalogSource;
  page: number;
  lineIndex: number;
  /** The exact text the value was read from, before normalisation. */
  text: string;
  /** Offsets of that text inside the reconstructed line. */
  charStart: number;
  charEnd: number;
  /** 0..1 — OCR word confidence for a scan, 1 for an exact PDF text layer. */
  confidence: number;
  engine: string;
};

export type ExtractionIssue =
  | "NO_PRICE_FOUND"
  | "PRICE_UNREADABLE"
  | "CURRENCY_UNKNOWN"
  | "NEGATIVE_DELTA_REJECTED"
  | "OPTION_LINE_UNMATCHED"
  | "DUPLICATE_PRODUCT_NAME"
  | "LOW_CONFIDENCE";

export type ExtractedOptionValue = {
  label: string;
  /** Difference in minor units from the product's base price; null when the document's value was refused. */
  deltaMinor: number | null;
  provenance: FieldProvenance;
  issues: ExtractionIssue[];
};

export type ExtractedOptionGroup = {
  label: string;
  values: ExtractedOptionValue[];
  provenance: FieldProvenance;
};

export type ExtractedProduct = {
  /** Stable inside the document: page + normalized name. */
  key: string;
  name: string;
  priceMinor: number | null;
  currency: string | null;
  sku: string | null;
  page: number;
  lineIndex: number;
  options: ExtractedOptionGroup[];
  confidence: number;
  issues: ExtractionIssue[];
  provenance: { name: FieldProvenance; price: FieldProvenance | null };
};

export type ExtractedTable = {
  page: number;
  header: string[];
  rows: string[][];
};

export type ExtractedCatalog = {
  currency: string | null;
  products: ExtractedProduct[];
  tables: ExtractedTable[];
  warnings: string[];
  stats: { lines: number; pages: number; pagesWithoutText: number; optionLinesMatched: number; optionLinesUnmatched: number };
};

/** Currency words and symbols a merchant price list actually uses. */
const CURRENCY_TOKENS: Record<string, string> = {
  "د.أ": "JOD", "د.ا": "JOD", "دينار أردني": "JOD", JOD: "JOD", JD: "JOD",
  "د.ك": "KWD", "دينار كويتي": "KWD", KWD: "KWD", KD: "KWD",
  "ر.س": "SAR", "ريال سعودي": "SAR", SAR: "SAR", "SR": "SAR",
  "د.إ": "AED", "د.ا.": "AED", AED: "AED", "درهم": "AED",
  "ر.ع": "OMR", OMR: "OMR",
  "د.ب": "BHD", BHD: "BHD",
  "ر.ق": "QAR", QAR: "QAR",
  "ج.م": "EGP", EGP: "EGP",
  "$": "USD", USD: "USD", "€": "EUR", EUR: "EUR",
};

const HEADER_WORDS = new Set(["المنتج", "الصنف", "الاسم", "product", "item", "name", "السعر", "price", "amount", "المبلغ"]);

/** The document's declared currency ("العملة: د.أ" / "Currency: JOD"), else a price's own token. */
export function currencyOfToken(token: string | undefined): string | null {
  if (!token) return null;
  const key = normalizeArabicText(token).replace(/\s+/g, " ").trim();
  return CURRENCY_TOKENS[key] ?? CURRENCY_TOKENS[key.toUpperCase()] ?? null;
}

export type MoneyRead =
  | { ok: true; minor: number; currency: string | null; raw: string; token?: string }
  | { ok: false; reason: "NO_PRICE_FOUND" | "PRICE_UNREADABLE" | "CURRENCY_UNKNOWN" | "NEGATIVE"; raw: string; token?: string };

/**
 * Reads one price cell. The number's decimal separator is interpreted with the currency's own
 * minor-unit scale (2.500 JOD is 2 dinars 500 fils), so a price is never re-scaled by guesswork.
 */
export function readMoney(text: string, documentCurrency: string | null): MoneyRead {
  const raw = text.trim();
  if (!raw) return { ok: false, reason: "NO_PRICE_FOUND", raw };
  const tokenMatch = /(د\.أ|د\.ا|د\.ك|ر\.س|د\.إ|ر\.ع|د\.ب|ر\.ق|ج\.م|JOD|KWD|SAR|AED|OMR|BHD|QAR|EGP|USD|EUR|JD|KD|SR|\$|€)/i.exec(raw);
  const token = tokenMatch?.[0];
  const currency = currencyOfToken(token) ?? documentCurrency;
  const numberMatch = /(\d[\d.,\u066B\u066C]*)/.exec(raw);
  if (!numberMatch) return { ok: false, reason: "PRICE_UNREADABLE", raw, token };
  const digits = normalizeArabicText(numberMatch[1]!).replace(/\s/g, "");
  const negative = /-\s*\d/.test(raw) || /\(\s*\d[^)]*\)/.test(raw);
  if (!currency) return { ok: false, reason: "CURRENCY_UNKNOWN", raw, token };
  let scale: number;
  try { scale = currencyScale(currency); } catch { return { ok: false, reason: "CURRENCY_UNKNOWN", raw, token }; }
  const hasComma = digits.includes(","), hasDot = digits.includes(".");
  let amount: string;
  if (hasComma && hasDot) {
    const decimalSeparator = digits.lastIndexOf(",") > digits.lastIndexOf(".") ? "," : ".";
    const thousands = decimalSeparator === "," ? "." : ",";
    amount = digits.split(thousands).join("").replace(decimalSeparator, ".");
  } else if (hasComma) {
    // A single comma: decimals when it carries at most the currency's scale, otherwise a group mark.
    const [head, tail = ""] = digits.split(",");
    amount = tail.length === scale && tail.length !== 3 ? `${head}.${tail}` : tail.length <= scale ? `${head}.${tail}` : digits.split(",").join("");
    if (digits.split(",").length > 2) amount = digits.split(",").join("");
  } else amount = digits;
  if (amount.split(".").length > 2) amount = amount.split(".").join("");
  if (!/^\d+(?:\.\d+)?$/.test(amount)) return { ok: false, reason: "PRICE_UNREADABLE", raw, token };
  if (negative) return { ok: false, reason: "NEGATIVE", raw, token };
  try {
    return { ok: true, minor: decimalToMinor(amount, currency), currency, raw, token };
  } catch {
    return { ok: false, reason: "PRICE_UNREADABLE", raw, token };
  }
}

const provenanceOf = (input: {
  line: TextLine; text: string; source: CatalogSource; engine: string; confidence?: number;
}): FieldProvenance => {
  const start = input.line.text.indexOf(input.text);
  return {
    source: input.source,
    page: input.line.page,
    lineIndex: input.line.index,
    text: input.text,
    charStart: start >= 0 ? start : 0,
    charEnd: start >= 0 ? start + input.text.length : input.text.length,
    confidence: input.confidence ?? input.line.confidence,
    engine: input.engine,
  };
};

const keyOf = (page: number, name: string) => `${page}:${normalizeArabicText(name).replace(/\s+/g, " ").toLowerCase()}`;

const CURRENCY_TOKEN_PATTERN = /(د\.أ|د\.ا|د\.ك|ر\.س|د\.إ|ر\.ع|د\.ب|ر\.ق|ج\.م|JOD|KWD|SAR|AED|OMR|BHD|QAR|EGP|USD|EUR|JD|KD|SR|\$|€)/gi;

/** A price cell holds a number and at most a currency token — no words. */
function isBarePrice(cell: Cell | undefined): boolean {
  if (!cell) return false;
  const text = normalizeArabicText(cell.text).trim().replace(CURRENCY_TOKEN_PATTERN, "").replace(/\s/g, "");
  return text.length > 0 && /^[+-]?\d[\d.,]*$/.test(text);
}

type TableHit = { line: TextLine; name: string; priceCell: string; money: MoneyRead };

/**
 * Reads the price table.
 *
 * A line is a table row when it is the header row, when its second cell is a bare price, or when it
 * is a name-only line sitting in the table's own name column right after a priced row (a product
 * whose price the document left empty). An option line is never a table row: its second cell holds
 * words, not a bare price, so it ends the table instead of being read as a product.
 */
function scanPriceTable(lines: TextLine[], currency: string | null): { hits: TableHit[]; tables: ExtractedTable[] } {
  const columns = detectColumns(lines);
  const hits: TableHit[] = [];
  const tables: ExtractedTable[] = [];
  let header: string[] = [];
  const tableRows: string[][] = [];
  let nameColumn: number | undefined;
  let lastPriceY: number | undefined;
  let lastHeight = 10;

  const closeTable = (page: number) => {
    if (tableRows.length) tables.push({ page, header, rows: [...tableRows] });
    header = [];
    tableRows.length = 0;
    nameColumn = undefined;
    lastPriceY = undefined;
  };

  for (const line of lines) {
    const cells = splitCells(line, columns);
    const height = line.runs[0]?.height || 10;
    const isHeader = cells.length >= 2 && cells.every((cell) => HEADER_WORDS.has(normalizeArabicText(cell.text).toLowerCase()));
    if (isHeader) {
      if (header.length) closeTable(line.page);
      header = cells.map((cell) => cell.text);
      continue;
    }
    const priceCell = cells[1];
    const priced = cells.length >= 2 && isBarePrice(priceCell);
    const nearLastPrice = lastPriceY !== undefined && Math.abs(lastPriceY - line.y) <= lastHeight * 3.2;
    if (priced) {
      if (lastPriceY !== undefined && !nearLastPrice) closeTable(line.page);
      nameColumn ??= cells[0]?.x;
      hits.push({ line, name: cells[0]?.text ?? "", priceCell: priceCell?.text ?? "", money: readMoney(priceCell?.text ?? "", currency) });
      tableRows.push(cells.map((cell) => cell.text));
      lastPriceY = line.y;
      lastHeight = height;
      continue;
    }
    const inNameColumn = nameColumn !== undefined && cells.length === 1 && Math.abs((cells[0]?.x ?? 0) - nameColumn) <= 18;
    if (inNameColumn && nearLastPrice && cells[0]?.text) {
      hits.push({ line, name: cells[0]!.text, priceCell: "", money: readMoney("", currency) });
      tableRows.push([cells[0]!.text]);
      continue;
    }
    if (tableRows.length) closeTable(line.page);
  }
  if (tableRows.length) closeTable(lines[lines.length - 1]?.page ?? 1);
  return { hits, tables };
}

const OPTION_LINE = /^(?<product>[^—–:]{2,60}?)\s*(?:—|–|-{1,2})\s*(?<group>[^:]{1,40}):\s*(?<values>.+)$/;
const VALUE_PAIR = /(?<label>[^+\-\d,،]{2,40}?)\s*(?<delta>[+-]\s*\d[\d.,]*)\s*(?<token>د\.أ|د\.ا|د\.ك|ر\.س|د\.إ|JOD|KWD|SAR|AED|USD)?/g;

export type ParseInput = {
  lines: TextLine[];
  source: CatalogSource;
  engine: string;
  pages: number;
  pagesWithoutText?: number;
};

/**
 * Document currency: an explicit "العملة: …" / "Currency: …" line wins; otherwise the first price
 * cell that carries its own currency token. Both are recorded, never assumed.
 */
function findDocumentCurrency(lines: TextLine[]): string | null {
  for (const line of lines) {
    const declared = /(?:العملة|currency)\s*[:：]\s*(\S+)/i.exec(line.text);
    const fromDeclaration = currencyOfToken(declared?.[1]);
    if (fromDeclaration) return fromDeclaration;
    for (const cell of splitCells(line)) {
      const token = /(د\.أ|د\.ا|د\.ك|ر\.س|د\.إ|JOD|KWD|SAR|AED|USD|EUR|\$|€)/i.exec(cell.text);
      const fromCell = currencyOfToken(token?.[0]);
      if (fromCell) return fromCell;
    }
  }
  return null;
}

/** The full extraction: products with their options, the tables they came from, and warnings. */
export function extractCatalog(input: ParseInput): ExtractedCatalog {
  const { lines, source, engine } = input;
  const currency = findDocumentCurrency(lines);
  const warnings: string[] = [];
  if (!currency) warnings.push("لم تُعلن العملة في المستند؛ لن تُقرأ أي أسعار بلا عملة.");
  const { hits, tables } = scanPriceTable(lines, currency);
  const seen = new Map<string, number>();

  const products: ExtractedProduct[] = hits.filter((hit) => hit.name.trim().length > 0).map((hit) => {
    const issues: ExtractionIssue[] = [];
    if (!hit.money.ok) {
      issues.push(hit.money.reason === "NO_PRICE_FOUND" ? "NO_PRICE_FOUND" : hit.money.reason === "CURRENCY_UNKNOWN" ? "CURRENCY_UNKNOWN" : "PRICE_UNREADABLE");
    }
    const key = keyOf(hit.line.page, hit.name);
    if (seen.has(key)) issues.push("DUPLICATE_PRODUCT_NAME");
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (hit.line.confidence < 0.75) issues.push("LOW_CONFIDENCE");
    return {
      key,
      name: hit.name,
      priceMinor: hit.money.ok ? hit.money.minor : null,
      currency: hit.money.ok ? hit.money.currency : currency,
      sku: null,
      page: hit.line.page,
      lineIndex: hit.line.index,
      options: [],
      confidence: hit.money.ok ? Math.min(hit.line.confidence, 1) : hit.line.confidence * 0.8,
      issues,
      provenance: {
        name: provenanceOf({ line: hit.line, text: hit.name, source, engine }),
        price: hit.priceCell ? provenanceOf({ line: hit.line, text: hit.priceCell, source, engine }) : null,
      },
    };
  });

  // Option lines name their product explicitly; a line that names no known product is reported,
  // never attached to the nearest one.
  let matched = 0, unmatched = 0;
  for (const line of lines) {
    const match = OPTION_LINE.exec(line.text);
    if (!match?.groups) continue;
    const productName = normalizeArabicText(match.groups.product!).trim();
    const groupLabel = normalizeArabicText(match.groups.group!).trim();
    const valuesText = match.groups.values!;
    const product = products.find((candidate) => normalizeArabicText(candidate.name) === productName)
      ?? products.find((candidate) => normalizeArabicText(candidate.name).startsWith(productName) && productName.length >= 3);
    if (!product || !groupLabel) { unmatched += 1; warnings.push(`خيار غير مرتبط بمنتج معروف: ${line.text}`); continue; }
    const values: ExtractedOptionValue[] = [];
    for (const pair of valuesText.matchAll(VALUE_PAIR)) {
      const label = normalizeArabicText(pair.groups?.label ?? "").trim();
      const rawDelta = (pair.groups?.delta ?? "").replace(/\s/g, "");
      if (!label) continue;
      const issues: ExtractionIssue[] = [];
      const negative = rawDelta.startsWith("-");
      let deltaMinor: number | null = null;
      if (negative) issues.push("NEGATIVE_DELTA_REJECTED");
      else {
        try {
          deltaMinor = decimalToMinor(rawDelta.replace(/^\+/, ""), product.currency ?? currency ?? "JOD");
        } catch {
          deltaMinor = null;
          issues.push("PRICE_UNREADABLE");
        }
      }
      values.push({ label, deltaMinor, provenance: provenanceOf({ line, text: `${label} ${rawDelta}`, source, engine }), issues });
    }
    if (!values.length) { unmatched += 1; warnings.push(`سطر خيارات بلا قيم مقروءة: ${line.text}`); continue; }
    const existing = product.options.find((group) => group.label === groupLabel);
    const group: ExtractedOptionGroup = {
      label: groupLabel,
      values,
      provenance: provenanceOf({ line, text: groupLabel, source, engine }),
    };
    if (existing) existing.values.push(...values);
    else product.options.push(group);
    matched += 1;
  }

  return {
    currency,
    products,
    tables,
    warnings,
    stats: {
      lines: lines.length,
      pages: input.pages,
      pagesWithoutText: input.pagesWithoutText ?? 0,
      optionLinesMatched: matched,
      optionLinesUnmatched: unmatched,
    },
  };
}

/** True when a page yielded no text at all — the signal that a page must go through OCR. */
export const looksScanned = (lines: TextLine[]) => lines.every((line) => line.text.replace(/\s/g, "").length < 2);

/** Rough language split of an extraction, used by the report and the review UI. */
export function scriptSummary(catalog: ExtractedCatalog) {
  const names = catalog.products.map((product) => product.name);
  const arabic = names.filter((name) => hasArabic(name)).length;
  return { products: names.length, arabic, latin: names.length - arabic };
}
