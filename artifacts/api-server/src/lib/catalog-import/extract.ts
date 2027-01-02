/**
 * Deterministic product extraction from a PDF's lines (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md).
 *
 * Rules, not a model: every name, description and option label is a verbatim piece of one of the
 * document's own lines (leaders such as "....." trimmed). A value the text does not state clearly
 * is never guessed: the item carries an issue and the merchant decides. Prices keep their original
 * text, amount and currency; a "+" / "إضافة" line is an extra charge of the product above it, never
 * a product. Two products are never merged.
 */
import type { Line } from "./lines";
import type { RawImage } from "./pdf-reader";

export type ExtractedPrice = { raw: string; amount: string; currency?: string; currencyRaw?: string };
export type ExtractedOptionValue = { label: string; price?: ExtractedPrice };
export type ExtractedOptionGroup = {
  kind: "SIZE" | "COLOR" | "VARIANT" | "CAPACITY" | "MATERIAL" | "ADDON";
  label: string;
  selection: "SINGLE" | "MULTI";
  required: boolean;
  /** SIZE/VARIANT groups that carry the product's own prices (base = cheapest value). */
  pricedVariants?: boolean;
  values: ExtractedOptionValue[];
};
export type IssueCode =
  | "MISSING_PRICE"
  | "PRICE_ON_REQUEST"
  | "MULTIPLE_PRICES"
  | "CURRENCY_UNCLEAR"
  | "AMBIGUOUS_NUMBER";
export type ExtractedItem = {
  id: string;
  name: string;
  description?: string;
  section?: string;
  price?: ExtractedPrice;
  options: ExtractedOptionGroup[];
  image?: { page: number; index: number };
  source: { page: number; lines: string[] };
  issues: IssueCode[];
};
export type ExtractionNote = { code: "ADDONS_UNATTACHED" | "IMAGES_UNATTACHED" | "IMAGES_SKIPPED" | "NO_TEXT" | "OCR_PAGES" | "CURRENCY_STATEMENT"; page?: number; text?: string; count?: number };
export type Extraction = { items: ExtractedItem[]; notes: ExtractionNote[]; documentCurrency?: string };

// ─── Numbers and currencies ─────────────────────────────────────────────────────────────────────

const DIGITS: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9", "٫": ".", "٬": "," };
export const asciiDigits = (text: string) => text.replace(/[٠-٩۰-۹٫٬]/g, (c) => DIGITS[c] ?? c);

/** [ISO code or family, pattern]. Families (DINAR, RIYAL, POUND, LIRA) need the document to say which. */
const CURRENCIES: Array<[string, string]> = [
  ["JOD", "دينار\\s*[أا]ردني|دنانير\\s*[أا]ردنية|د\\.\\s?[أا]|JOD|JDs?"],
  ["KWD", "دينار\\s*كويتي|د\\.\\s?ك|KWD|KD"],
  ["IQD", "دينار\\s*عراقي|د\\.\\s?ع|IQD"],
  ["BHD", "دينار\\s*بحريني|د\\.\\s?ب|BHD|BD"],
  ["SAR", "ريال\\s*سعودي|ر\\.\\s?س|SAR|SR"],
  ["QAR", "ريال\\s*قطري|ر\\.\\s?ق|QAR|QR"],
  ["OMR", "ريال\\s*عماني|ريال\\s*عُماني|ر\\.\\s?ع|OMR"],
  ["AED", "درهم\\s*إماراتي|د\\.\\s?إ|AED|Dhs?|درهم"],
  ["EGP", "جنيه\\s*مصري|ج\\.\\s?م|EGP|LE"],
  ["SYP", "ليرة\\s*سورية|ل\\.\\s?س|SYP"],
  ["LBP", "ليرة\\s*لبنانية|ل\\.\\s?ل|LBP"],
  ["USD", "US\\$|\\$|USD|دولار(?:\\s*أمريكي)?"],
  ["EUR", "€|EUR|يورو"],
  ["GBP", "£|GBP|جنيه\\s*إسترليني"],
  ["DINAR", "دينار|دنانير|dinars?"],
  ["RIYAL", "ريال|ریال|riyals?|rials?"],
  ["LIRA", "ليرة|lira"],
];
const CURRENCY_ALT = CURRENCIES.map(([, pattern]) => `(?:${pattern})`).join("|");
export function currencyOf(raw: string): string | undefined {
  const text = raw.trim();
  for (const [code, pattern] of CURRENCIES) if (new RegExp(`^(?:${pattern})$`, "i").test(text)) return code;
  return undefined;
}
const FAMILY = new Set(["DINAR", "RIYAL", "LIRA"]);

/** Units: a number followed by one of these is a size, weight or spec — never a price. */
const UNIT = String.raw`(?:g|gm|gr|kg|mg|ml|cl|l|ltr|oz|lb|lbs|cm|mm|m|km|in|inch|inches|"|ft|gb|tb|mb|mah|w|kw|v|hz|mp|px|pcs?|pieces?|cups?|%|x|×|غ|غم|غرام|جرام|جم|كغ|كجم|كيلو|مل|لتر|ل|سم|مم|م|متر|انش|إنش|بوصة|جيجا|ميجا|قطع|قطعة|حبة|حبات|شخص|أشخاص|اشخاص|كوب|واط|فولت)`;
const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const LEADER = /[.…·_\-—–:|=]{1,}\s*$/;

export type PriceToken = ExtractedPrice & { start: number; end: number; strong: boolean };

/** Normalises a printed amount to a plain decimal; undefined when the separators are ambiguous. */
export function normalizeAmount(raw: string): string | undefined {
  const value = raw;
  const commas = (value.match(/,/g) ?? []).length;
  const dots = (value.match(/\./g) ?? []).length;
  if (commas && dots) {
    const decimal = value.lastIndexOf(",") > value.lastIndexOf(".") ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    const parts = value.split(decimal);
    if (parts.length !== 2) return undefined;
    return `${parts[0]!.split(thousands).join("")}.${parts[1]}`;
  }
  if (commas) {
    // "1,250": thousands or decimal? Ambiguous for 3-decimal currencies, so never guessed.
    if (/^\d{1,3}(,\d{3})+$/.test(value)) return undefined;
    if (commas === 1 && /^\d+,\d{1,2}$/.test(value)) return value.replace(",", ".");
    return undefined;
  }
  if (dots > 1) return /^\d{1,3}(\.\d{3})+$/.test(value) ? value.split(".").join("") : undefined;
  return value;
}

/** Every price-like number in a line: with an adjacent currency (strong) or after a leader (weak). */
export function priceTokens(printed: string): PriceToken[] {
  // Eastern digits («١٫٧٥٠») read as numbers; one character for one, so positions stay the same.
  const text = asciiDigits(printed);
  const tokens: PriceToken[] = [];
  const pattern = new RegExp(`(?:(${CURRENCY_ALT})\\s?)?(${NUMBER})(?:\\s?(${CURRENCY_ALT}))?`, "gi");
  for (const match of text.matchAll(pattern)) {
    const start = match.index!;
    const end = start + match[0].length;
    const before = text.slice(0, start);
    const after = text.slice(end);
    const [, preCurrency, number, postCurrency] = match;
    // Part of a word or model name (A54, iPhone15, 3D) or a dimension (120x60): not a price.
    if (/[A-Za-z؀-ۿ]$/.test(before) && !preCurrency) continue;
    if (/^[A-Za-z؀-ۿ]/.test(after) && !postCurrency && !new RegExp(`^\\s?(?:${CURRENCY_ALT})`, "i").test(after)) continue;
    if (!postCurrency && new RegExp(`^\\s?${UNIT}(?![A-Za-z؀-ۿ])`, "i").test(after)) continue;
    if (/[x×*]\s?$/i.test(before) || /^\s?[x×*]\s?\d/i.test(after)) continue;
    const currencyRaw = (preCurrency ?? postCurrency)?.trim();
    const strong = Boolean(currencyRaw);
    const weak = !strong && (LEADER.test(before) || /(?:السعر|سعر|price)\s*[:：]?\s*$/i.test(before));
    if (!strong && !weak) continue;
    // A phone number, a document number, a part code («BP-1020») or a year is not a price.
    if (!strong && (/^\+?\d{7,}$|^0\d+$/.test(number!) || /[A-Za-z]-$/.test(before) || /(?:هاتف|جوال|موبايل|واتس\S*|تلفون|فاكس|رقم|tel|phone|mobile|whatsapp|fax|no)\s*\.?\s*[:：]?\s*$/i.test(before))) continue;
    if (!strong && /^(?:19|20)\d\d$/.test(number!) && !/[.…·_]{2,}\s*$/.test(before) && !/(?:السعر|سعر|price)\s*[:：]?\s*$/i.test(before)) continue;
    const amount = normalizeAmount(number!);
    tokens.push({ raw: printed.slice(start, end).trim(), amount: amount ?? "", ...(currencyRaw ? { currencyRaw, currency: currencyOf(currencyRaw) } : {}), start, end, strong });
  }
  return tokens;
}

/**
 * A table cell amount without currency or leader («برغر كلاسيك 2.500», or «2.500» alone in its
 * column). Counted only when the document stated its currency and only as a decimal amount ending
 * the line, so a year, a model number or a quantity never becomes a price.
 */
function tableAmount(printed: string): PriceToken[] {
  const text = asciiDigits(printed);
  const match = /(?:^|\s)(\d{1,6}[.,]\d{2,3}|\d{1,3}(?:,\d{3})+\.\d{2,3})\s*$/.exec(text);
  if (!match || /\d/.test(text.slice(0, match.index))) return [];
  const amount = normalizeAmount(match[1]!);
  if (!amount) return [];
  const start = match.index + match[0].indexOf(match[1]!);
  return [{ raw: match[1]!, amount, start, end: start + match[1]!.length, strong: false }];
}

// ─── Line classification ────────────────────────────────────────────────────────────────────────

const strip = (text: string) => text.replace(/^[\s.…·_\-—–:|=+،,]+|[\s.…·_\-—–:|=+،,]+$/g, "").replace(/\s*[.…·_]{2,}\s*/g, " ").replace(/\s+/g, " ").trim();
const hasLetters = (text: string) => /[A-Za-z؀-ۿ]/.test(text);

const ON_REQUEST = /(?:السعر\s*عند\s*الطلب|حسب\s*الطلب|اتصل\s*(?:لمعرفة\s*)?(?:بال)?سعر|price\s*on\s*request|call\s*for\s*price|ask\s*for\s*price|\bPOA\b)/i;
// Also a currency header line («العملة: د.أ», "Currency: JOD"), as price lists often state it once.
const CURRENCY_STATEMENT = new RegExp(`(?:(?:الأسعار|الاسعار|جميع\\s*الأسعار|كل\\s*الأسعار|all\\s*prices|prices)\\s*(?:\\S+\\s*){0,3}?(?:بال|ب|in)|^\\s*(?:العملة|العمله|currency)\\s*[:：])\\s*(${CURRENCY_ALT}(?:\\s*(?:الأردني|الاردني|الكويتي|العراقي|البحريني|السعودي|القطري|العماني|الإماراتي|المصري|السوري|اللبناني|الأمريكي))?)`, "i");
const ADDON_START = /^(?:[+＋]|(?:إضافة|اضافة|إضافات|اضافات|زيادة|extra|add-?ons?|add)\b\s*[:：]?)/i;
const OPTION_LIST: Array<[ExtractedOptionGroup["kind"], RegExp]> = [
  ["COLOR", /^(?:الألوان|الالوان|ألوان|الوان|اللون|الألوان\s*المتوفرة|colou?rs?|available\s*colou?rs?)\s*[:：\-–]\s*(.+)$/i],
  ["SIZE", /^(?:المقاسات|المقاس|مقاسات|القياسات|الأحجام|الاحجام|الحجم|sizes?)\s*[:：\-–]\s*(.+)$/i],
  ["CAPACITY", /^(?:السعة|السعات|سعة\s*التخزين|capacity|storage)\s*[:：\-–]\s*(.+)$/i],
  ["MATERIAL", /^(?:الخامة|الخامات|المادة|القماش|materials?|fabric)\s*[:：\-–]\s*(.+)$/i],
  ["ADDON", /^(?:الإضافات|الاضافات|إضافات|اضافات|add-?ons?|extras)\s*[:：\-–]\s*(.+)$/i],
];
const SIZE_WORD = /^(?:صغير|صغيرة|وسط|متوسط|متوسطة|كبير|كبيرة|عائلي|عائلية|جامبو|دبل|سنجل|نص|نصف|ربع|كامل|small|medium|large|regular|family|jumbo|double|single|half|full|xs|s|m|l|xl|xxl|\d+\s?(?:ml|مل|l|لتر|g|غ|غرام|kg|كغ|"|inch|انش|سم|cm))$/i;

/** Splits "صغير 1.500 | كبير 2.000" or "جبنة 0.350، بيكون 0.500" into labelled prices. */
function labelledPrices(text: string, tokens: PriceToken[]): Array<{ label: string; price: PriceToken }> | undefined {
  const out: Array<{ label: string; price: PriceToken }> = [];
  let cursor = 0;
  for (const token of tokens) {
    const label = strip(text.slice(cursor, token.start).split(/[|/،,;؛]/).pop() ?? "");
    if (!label || !hasLetters(label)) return undefined;
    out.push({ label, price: token });
    cursor = token.end;
  }
  if (hasLetters(text.slice(cursor))) return undefined;
  return new Set(out.map((entry) => entry.label)).size === out.length ? out : undefined;
}

const listValues = (text: string) => text.split(/[|/،,;؛]|\s+[-–]\s+|\s+(?:و|or|and)\s+/).map(strip).filter((value) => value && hasLetters(value) || /^\d+\s?\S*$/.test(value)).slice(0, 24);

const publicPrice = (token: PriceToken): ExtractedPrice => ({ raw: token.raw, amount: token.amount, ...(token.currency ? { currency: token.currency } : {}), ...(token.currencyRaw ? { currencyRaw: token.currencyRaw } : {}) });

// ─── Rows of a table and cards side by side ─────────────────────────────────────────────────────

const STRAY = /^[^\d؀-ۿ\s]{1,4}(?:\d?\s+|(?=\d))(?=\d)/;
/** The shop's own phone line at the foot of a page describes no product. */
const CONTACT_LINE = /(?:هاتف|جوال|موبايل|واتس|تلفون|فاكس|للتواصل|للطلب|tel|phone|mobile|whatsapp|call)\D{0,20}\+?\d[\d\s-]{6,}/i;

/** One product whose parts the page's layout already tells apart. */
type LaidOut = { name: string; description?: string; price?: ExtractedPrice; onRequest?: boolean; lines: string[]; at: Required<Pick<Line, "x" | "w">> };
type Structured = Line & { product?: LaidOut };

const PRICE_HEADER = /^(?:(?:ال)?(?:سعر|ثمن)|(?:unit\s+|sale\s+)?price)(?![\p{L}])[^\d٠-٩]{0,30}$/iu;
const isPriceHeader = (text: string) => PRICE_HEADER.test(text.trim()) && !ON_REQUEST.test(text) && !/[.…·_]{3,}/.test(text);
/** «السعر (دينار أردني)»: a column heading that also states the currency of its amounts. */
const headerCurrency = (text: string) => {
  if (!isPriceHeader(text)) return undefined;
  const raw = new RegExp(`(?:^|[\\s(\\[:–-])(${CURRENCY_ALT})\\s*[)\\]]?$`, "i").exec(text.trim())?.[1];
  return raw ? currencyOf(raw) : undefined;
};
const placed = (line: Line): line is Line & Required<Pick<Line, "x" | "w">> => line.x !== undefined && line.w !== undefined;
const centre = (at: { x: number; w: number }) => at.x + at.w / 2;
const overlaps = (a: { x: number; w: number }, b: { x: number; w: number }) => Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x);
/** «12», «BP-1020»: a row number or a part code, never a product's name. */
const isCode = (text: string) => !hasLetters(text) || (/\d/.test(text) && /^[A-Za-z0-9][A-Za-z0-9./_-]*$/.test(text) && text.length <= 20);

/**
 * Reads the page's own columns before the line rules run. Only what the layout settles is decided
 * here: a table row with one price cell, and a row of cards whose prices stand under their names.
 * Every other line goes on unchanged.
 */
function structure(lines: Line[], documentCurrency?: string): Structured[] {
  const rows: Line[][] = [];
  for (const line of lines) {
    const row = rows[rows.length - 1];
    if (row && row[0]!.page === line.page && Math.abs(row[0]!.y - line.y) < 1) row.push(line);
    else rows.push([line]);
  }
  const out: Structured[] = [];
  /** The price column named by a table's heading row; a continued table keeps it on the next page. */
  let priceColumn: { x: number; w: number; currency?: string } | undefined;
  /** Where the lines of the current band of cards begin in `out`. */
  let bandStart = 0;
  const priceOf = (line: Line, bare: boolean): PriceToken | undefined => {
    const letters = asciiDigits(bare ? line.text.replace(STRAY, "") : line.text).replace(new RegExp(CURRENCY_ALT, "gi"), "");
    if (hasLetters(letters)) return undefined;
    const strong = priceTokens(` ${line.text}`).filter((token) => token.strong);
    if (strong.length) return strong.length === 1 ? strong[0] : undefined;
    const amount = asciiDigits(line.text).trim();
    if (priceColumn && placed(line) && overlaps(line, priceColumn) && new RegExp(`^${NUMBER}$`).test(amount))
      return { raw: line.text.trim(), amount: normalizeAmount(amount) ?? "", ...(priceColumn.currency ? { currency: priceColumn.currency } : {}), start: 0, end: line.text.length, strong: false };
    // On a scan the currency sign beside an amount can come out as a stray mark or two («i.> 85.000»).
    if (bare) return tableAmount(line.text.replace(STRAY, ""))[0];
    return documentCurrency ? tableAmount(line.text)[0] : undefined;
  };
  for (const row of rows) {
    if (!row.every(placed) || row.length < 2) {
      out.push(...row);
      if (row.length === 1 && placed(row[0]!) && CURRENCY_STATEMENT.test(row[0]!.text)) bandStart = out.length;
      continue;
    }
    const cells = row as Array<Line & Required<Pick<Line, "x" | "w">>>;
    const header = cells.find((cell) => isPriceHeader(cell.text));
    if (header) {
      const currency = headerCurrency(header.text) ?? documentCurrency;
      priceColumn = { x: header.x, w: header.w, ...(currency ? { currency } : {}) };
      bandStart = out.length;
      continue;
    }
    const prices = cells.map((cell) => priceOf(cell, cells.every((other) => tableAmount(other.text.replace(STRAY, "")).length > 0)));
    const priced = prices.filter(Boolean).length;
    const texts = cells.filter((cell, i) => !prices[i] && hasLetters(cell.text));

    // A table row: one price cell, at the end of the row, and the name in a cell of its own.
    const last = cells.length - 1;
    const onRequest = priced === 0 && texts.length > 1 && strip(cells[last]!.text.replace(ON_REQUEST, "")) === "";
    if ((priced === 1 && prices[last]) || onRequest) {
      const named = (onRequest ? texts.slice(0, -1) : texts).filter((cell) => !isCode(cell.text.trim()));
      if (named.length && !ADDON_START.test(named[0]!.text) && !priceTokens(named[0]!.text).length) {
        const [name, ...rest] = named;
        const { start: _s, end: _e, strong: _w, ...price } = prices[last] ?? ({} as PriceToken);
        out.push({ ...name!, product: { name: strip(name!.text), ...(rest.length ? { description: rest.map((cell) => strip(cell.text)).filter(Boolean).join("\n") } : {}), ...(onRequest ? { onRequest } : { price }), lines: cells.map((cell) => cell.text), at: { x: Math.min(...cells.map((cell) => cell.x)), w: Math.max(...cells.map((cell) => cell.x + cell.w)) - Math.min(...cells.map((cell) => cell.x)) } } });
        bandStart = out.length;
        continue;
      }
    }

    // Cards side by side: a row of prices alone, each under the text of its own card.
    if (priced === cells.length) {
      const band = out.slice(bandStart).filter((line) => line.page === row[0]!.page && !line.product);
      const own = cells.map((): Line[] => []);
      const usual = median(band.map((line) => line.size));
      const spacing = Math.min(...cells.map((cell, i) => (i ? Math.abs(centre(cell) - centre(cells[i - 1]!)) : Infinity)));
      const taken = new Set<Line>();
      for (const line of band) {
        if (!placed(line) || !hasLetters(line.text) || line.w > spacing || line.size >= usual * 1.15) continue;
        const at = cells.reduce((best, cell, i) => (Math.abs(centre(cell) - centre(line)) < Math.abs(centre(cells[best]!) - centre(line)) ? i : best), 0);
        if (Math.abs(centre(cells[at]!) - centre(line)) > spacing / 2) continue;
        own[at]!.push(line);
        taken.add(line);
      }
      // An amount among the names means an earlier row of prices was not understood. Pairing what is
      // left could put one card's price on another, so this band gives no product at all.
      if (own.flat().some((line) => tableAmount(line.text).length || priceTokens(line.text).length)) {
        out.splice(bandStart, out.length - bandStart, ...out.slice(bandStart).filter((line) => !taken.has(line)));
        bandStart = out.length;
        continue;
      }
      // A card whose name could not be read is left out; its price goes to nobody.
      if (own.some((entries) => entries.length)) {
        const kept = out.slice(bandStart).filter((line) => !taken.has(line));
        out.splice(bandStart, out.length - bandStart, ...kept);
        cells.forEach((cell, i) => {
          const [name, ...rest] = own[i]!;
          if (!name) return;
          const { start: _s, end: _e, strong: _w, ...price } = prices[i]!;
          out.push({ ...cell, y: name.y, product: { name: strip(name.text), ...(rest.length ? { description: rest.map((line) => strip(line.text)).join("\n") } : {}), price, lines: [...own[i]!.map((line) => line.text), cell.text], at: { x: cell.x, w: cell.w } } });
        });
        bandStart = out.length;
        continue;
      }
    }
    out.push(...row);
  }
  return out;
}

/** An invoice or a receipt lists what was bought, not what is for sale: its lines are not products. */
export function looksLikeInvoice(lines: Line[]): boolean {
  const title = lines.slice(0, 8).some((line) => /رقم\s*(?:ال)?فاتورة|^(?:ال)?(?:فاتورة|إيصال|ايصال|سند\s*قبض)(?:\s|$)|^(?:tax\s+)?(?:invoice|receipt)\b/i.test(line.text.trim()));
  if (!title) return false;
  const signs = [/رقم\s*(?:ال)?فاتورة|invoice\s*(?:no|number|#)/i, /(?:المجموع|الإجمالي|الاجمالي|الصافي|sub\s*-?total|total|amount\s+due)/i, /ضريبة|\bVAT\b|\btax\b/i, /العميل|الزبون|bill(?:ed)?\s+to|customer/i];
  return signs.filter((sign) => lines.some((line) => sign.test(line.text))).length >= 2;
}

// ─── Extraction ─────────────────────────────────────────────────────────────────────────────────

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
};

export function extractProducts(lines: Line[], images: Array<RawImage & { page: number; index: number }> = []): Extraction {
  const notes: ExtractionNote[] = [];
  if (!lines.length) return { items: [], notes: [{ code: "NO_TEXT" }] };

  // Document currency, stated in words («الأسعار بالدينار الأردني», "All prices in USD").
  let documentCurrency: string | undefined;
  for (const line of lines) {
    const match = line.text.match(CURRENCY_STATEMENT);
    if (match) {
      const raw = match[1]!.replace(/^ال/, "");
      const specific = currencyOf(match[1]!) ?? currencyOf(raw) ?? currencyOf(raw.replace(/\s*ال/, " "));
      documentCurrency = specific;
      notes.push({ code: "CURRENCY_STATEMENT", page: line.page, text: line.text });
      break;
    }
  }

  documentCurrency ??= lines.map((line) => headerCurrency(line.text)).find(Boolean);

  // Column segments on one baseline: a price-only segment belongs to the text segment before it.
  const merged: Structured[] = [];
  for (const line of structure(lines, documentCurrency)) {
    const prev = merged[merged.length - 1];
    if (line.product || prev?.product) { merged.push(line); continue; }
    const priceOnly = !hasLetters(line.text.replace(new RegExp(CURRENCY_ALT, "gi"), "")) && (priceTokens(` ${line.text}`).some((token) => token.strong) || (documentCurrency !== undefined && tableAmount(line.text).length > 0));
    if (prev && prev.page === line.page && Math.abs(prev.y - line.y) < 1 && priceOnly && !priceTokens(prev.text).length) merged.push({ ...merged.pop()!, text: `${prev.text} ${line.text}` });
    else merged.push(line);
  }

  const priced = merged.filter((line) => line.product || priceTokens(line.text).length);
  const body = median((priced.length ? priced : merged).map((line) => line.size)) || 10;

  const items: ExtractedItem[] = [];
  let section: string | undefined;
  let current: ExtractedItem | undefined;
  let pending: Line[] = []; // text lines since the last product/heading: a name (and description) block
  const counters = new Map<number, number>();
  const newItem = (page: number, name: string, sourceLines: string[]): ExtractedItem => {
    const n = (counters.get(page) ?? 0) + 1;
    counters.set(page, n);
    return { id: `p${page}-${n}`, name: name.slice(0, 120), ...(section ? { section } : {}), options: [], source: { page, lines: sourceLines }, issues: [] };
  };
  const resolveCurrency = (price: ExtractedPrice): ExtractedPrice => {
    if (price.currency && !FAMILY.has(price.currency)) return price;
    if (documentCurrency && (!price.currency || (FAMILY.has(price.currency) && documentCurrencyFamily(documentCurrency) === price.currency))) return { ...price, currency: documentCurrency };
    const { currency: _drop, ...rest } = price;
    return rest;
  };
  const flagPrice = (item: ExtractedItem, price?: ExtractedPrice) => {
    if (!price) return;
    if (!price.amount) item.issues.push("AMBIGUOUS_NUMBER");
    if (!price.currency) item.issues.push("CURRENCY_UNCLEAR");
  };
  const flushPending = () => {
    // Text after a product (before the next product/heading) is that product's description.
    pending = pending.filter((line) => hasLetters(line.text) && !CONTACT_LINE.test(asciiDigits(line.text)));
    if (current && pending.length) {
      const extra = pending.map((line) => strip(line.text)).filter(Boolean);
      const description = [current.description, ...extra].filter(Boolean).join("\n").slice(0, 1000);
      if (description) current.description = description;
      current.source.lines.push(...pending.map((line) => line.text));
    }
    pending = [];
  };
  const unattachedAddons: string[] = [];

  const spots = new Map<string, LaidOut["at"] & { page: number; y: number }>();
  for (const line of merged) {
    const text = line.text;
    if (line.product) {
      const { name, description, price, onRequest, lines: sourceLines, at } = line.product;
      flushPending();
      current = newItem(line.page, name, sourceLines);
      if (description) current.description = description;
      if (onRequest) current.issues.push("PRICE_ON_REQUEST");
      else {
        current.price = resolveCurrency(price!);
        flagPrice(current, current.price);
      }
      spots.set(current.id, { ...at, page: line.page, y: line.y });
      items.push(current);
      continue;
    }
    if (CURRENCY_STATEMENT.test(text) && !priceTokens(text).some((token) => token.strong && token.amount)) continue;
    const stated = priceTokens(text);
    // Option and add-on lists keep their own price rules; only a product line takes a table amount.
    const tokens = stated.length || !documentCurrency || OPTION_LIST.some(([, pattern]) => pattern.test(text)) || ADDON_START.test(text) ? stated : tableAmount(text);

    // Option lists: «الألوان: أسود، أبيض», "Sizes: S, M, L", «الإضافات: جبنة 0.350، بيكون 0.500».
    const list = OPTION_LIST.map(([kind, pattern]) => ({ kind, match: text.match(pattern) })).find((entry) => entry.match);
    if (list && current) {
      const rest = list.match![1]!;
      const restTokens = priceTokens(rest);
      const priced = restTokens.length ? labelledPrices(rest, restTokens) : undefined;
      const values: ExtractedOptionValue[] = priced ? priced.map(({ label, price }) => ({ label, price: resolveCurrency(publicPrice(price)) })) : listValues(rest).map((label) => ({ label }));
      if (values.length) {
        const multi = list.kind === "ADDON";
        current.options.push({ kind: list.kind, label: strip(text.split(/[:：\-–]/)[0]!), selection: multi ? "MULTI" : "SINGLE", required: !multi, values });
        for (const value of values) flagPrice(current, value.price);
        current.source.lines.push(text);
        continue;
      }
    }

    // Extra charge lines: «+ جبنة إضافية 0.350 د.أ», "Add bacon $1.50".
    if (ADDON_START.test(text) && tokens.length) {
      const rest = text.replace(ADDON_START, "");
      const restTokens = priceTokens(rest);
      const priced = labelledPrices(rest, restTokens);
      if (priced && current) {
        let group = current.options.find((option) => option.kind === "ADDON");
        if (!group) current.options.push((group = { kind: "ADDON", label: "إضافات", selection: "MULTI", required: false, values: [] }));
        for (const { label, price } of priced) {
          const value = { label, price: resolveCurrency(publicPrice(price)) };
          group.values.push(value);
          flagPrice(current, value.price);
        }
        current.source.lines.push(text);
      } else unattachedAddons.push(text);
      continue;
    }

    // Price on request / missing price behind a leader: a product the merchant must price.
    if (!tokens.length && (ON_REQUEST.test(text) || /[.…·_]{3,}\s*$/.test(text) || /[.…·_]{3,}\s*[؟?\-–—]+\s*$/.test(text))) {
      flushPending();
      const name = strip(text.replace(ON_REQUEST, ""));
      if (!name) continue;
      current = newItem(line.page, name, [text]);
      current.issues.push(ON_REQUEST.test(text) ? "PRICE_ON_REQUEST" : "MISSING_PRICE");
      items.push(current);
      continue;
    }

    if (tokens.length) {
      const withoutPrices = strip(tokens.reduceRight((rest, token) => rest.slice(0, token.start) + " " + rest.slice(token.end), text));
      // A price line without its own name: the name (and description) are the text block above it.
      const block = pending;
      const nameFromBlock = !hasLetters(withoutPrices) || (tokens.length > 1 && labelledPrices(text, tokens) && block.length > 0 && !hasLetters(text.slice(0, tokens[0]!.start).split(/[|/،,;؛:]/).slice(0, -1).join("")));
      let name: string;
      let sourceLines: string[];
      let description: string | undefined;
      if (nameFromBlock && block.length) {
        name = strip(block[0]!.text);
        description = block.slice(1).map((entry) => strip(entry.text)).filter(Boolean).join("\n") || undefined;
        sourceLines = [...block.map((entry) => entry.text), text];
        pending = [];
      } else {
        flushPending();
        sourceLines = [text];
        name = "";
      }
      if (tokens.length === 1) {
        if (!name) name = withoutPrices;
        if (!name) continue;
        current = newItem(line.page, name, sourceLines);
        if (description) current.description = description;
        current.price = resolveCurrency(publicPrice(tokens[0]!));
        flagPrice(current, current.price);
        items.push(current);
        continue;
      }
      // Several prices on one line: labelled sizes/variants, or ambiguous (never one chosen).
      let labels = labelledPrices(text, tokens);
      let ownName = name;
      if (!ownName) {
        const head = text.slice(0, tokens[0]!.start);
        const split = head.match(/^(.*?)\s*[:：\-–]\s*([^:：\-–]*)$/);
        if (split && hasLetters(split[1]!)) {
          ownName = strip(split[1]!);
          labels = labelledPrices(split[2]! + text.slice(tokens[0]!.start), priceTokens(split[2]! + text.slice(tokens[0]!.start)));
        } else if (labels) {
          // "برغر لحم صغير 1.5 / كبير 2": the first label's last word is a size, the rest is the name.
          const first = labels[0]!.label.split(" ");
          if (first.length > 1 && SIZE_WORD.test(first[first.length - 1]!)) {
            ownName = first.slice(0, -1).join(" ");
            labels = [{ label: first[first.length - 1]!, price: labels[0]!.price }, ...labels.slice(1)];
          }
        }
      }
      if (!ownName) ownName = withoutPrices.replace(/\s*[|/]\s*/g, " ");
      current = newItem(line.page, ownName, sourceLines);
      if (description) current.description = description;
      if (labels && labels.length > 1) {
        const allSizes = labels.every((entry) => SIZE_WORD.test(entry.label));
        current.options.push({ kind: allSizes ? "SIZE" : "VARIANT", label: allSizes ? "الحجم" : "النوع", selection: "SINGLE", required: true, pricedVariants: true, values: labels.map(({ label, price }) => ({ label, price: resolveCurrency(publicPrice(price)) })) });
        for (const value of current.options[0]!.values) flagPrice(current, value.price);
      } else current.issues.push("MULTIPLE_PRICES");
      items.push(current);
      continue;
    }

    // A heading: larger than the product lines, or a short line ending with a colon.
    const heading = line.size >= body * 1.15 || (/[:：]\s*$/.test(text) && text.length <= 40);
    if (heading && hasLetters(text)) {
      flushPending();
      section = strip(text).slice(0, 80);
      current = undefined;
      continue;
    }
    pending.push(line);
  }
  flushPending();
  if (unattachedAddons.length) notes.push({ code: "ADDONS_UNATTACHED", text: unattachedAddons.slice(0, 5).join(" | "), count: unattachedAddons.length });

  // Embedded images: attached only when one product is unmistakably beside or right under the image.
  const lineY = new Map<string, { page: number; y: number }>();
  for (const item of items) {
    const spot = spots.get(item.id);
    if (spot) { lineY.set(item.id, spot); continue; }
    const first = merged.find((line) => line.page === item.source.page && item.source.lines.includes(line.text));
    if (first) lineY.set(item.id, { page: first.page, y: first.y });
  }
  let unattachedImages = 0;
  for (const image of images) {
    const candidates = items
      .filter((item) => !item.image && lineY.get(item.id)?.page === image.page)
      // Among cards side by side, a photo belongs to the card in its own column.
      .filter((item) => !spots.has(item.id) || overlaps(spots.get(item.id)!, image))
      .map((item) => {
        const y = lineY.get(item.id)!.y;
        const inside = y >= image.y - 4 && y <= image.y + image.h + 4;
        const below = y < image.y && image.y - y <= Math.max(image.h * 0.6, 24);
        return { item, distance: inside ? 0 : below ? image.y - y : Infinity };
      })
      .filter((entry) => Number.isFinite(entry.distance))
      .sort((a, b) => a.distance - b.distance);
    const [best, second] = candidates;
    if (best && (!second || second.distance > Math.max(best.distance * 1.5, 8))) best.item.image = { page: image.page, index: image.index };
    else unattachedImages++;
  }
  if (unattachedImages) notes.push({ code: "IMAGES_UNATTACHED", count: unattachedImages });
  for (const item of items) item.issues = [...new Set(item.issues)];
  return { items, notes, ...(documentCurrency ? { documentCurrency } : {}) };
}

function documentCurrencyFamily(code: string) {
  if (["JOD", "KWD", "IQD", "BHD"].includes(code)) return "DINAR";
  if (["SAR", "QAR", "OMR"].includes(code)) return "RIYAL";
  if (["SYP", "LBP"].includes(code)) return "LIRA";
  return undefined;
}
