/**
 * Rows of a supplier's price list to candidate products, by the column headings and nothing else.
 * A heading that is not known is named in the notes, never guessed; two price columns are refused
 * rather than one being chosen; a cost column is never read. No model call.
 */
import { asciiDigits, currencyOf, normalizeAmount, priceTokens, type ExtractedPrice, type IssueCode } from "./extract";
import type { Sheet } from "./sheet-reader";

/** What a wholesale row states beyond a retail product. Amounts are as printed, in the row's currency. */
export type TradeTerms = { tiers?: { minQuantity: number; unitPrice: string }[]; minOrder?: number; stock?: number; barcode?: string; sku?: string; unit?: string };
export type SheetProduct = { id: string; name: string; description?: string; section?: string; price?: ExtractedPrice; issues: IssueCode[]; source: { page: number; lines: string[] }; trade?: TradeTerms; /** The row's picture link, as written. */ photoUrl?: string; /** The description is the row's own words, not its columns put together. */ described?: boolean };
export type SheetNote = { code: "COLUMNS_IGNORED" | "ROWS_SKIPPED" | "WHOLESALE_NO_QUANTITY"; page?: number; text?: string; count?: number };
export type SheetProducts =
  | { ok: true; items: SheetProduct[]; notes: SheetNote[] }
  | { ok: false; code: "SHEET_NO_HEADINGS" | "SHEET_TWO_PRICES" | "NO_PRODUCTS"; columns?: string[] };

export const SHEET_MAX_PRODUCTS = 500;

type Field = "name" | "description" | "section" | "brand" | "pack" | "unit" | "price" | "wholesale" | "wholesaleFrom" | "minOrder" | "stock" | "barcode" | "sku" | "currency" | "cost" | "serial" | "photo";
const list = (words: string) => new Set(words.split("|"));
const HEADINGS: [Field, Set<string>][] = [
  ["cost", list("سعر التكلفه|التكلفه|الكلفه|سعر الكلفه|سعر الشراء|cost|cost price|purchase price|buying price")],
  ["name", list("اسم الصنف|اسم المنتج|الصنف|المنتج|البيان|اسم الماده|الماده|السلعه|اسم السلعه|الاسم|اسم|item|item name|product|product name|name")],
  ["description", list("الوصف|وصف|وصف المنتج|وصف الصنف|التفاصيل|description|details|item description")],
  ["section", list("التصنيف|الفئه|القسم|المجموعه|category|section|group|department")],
  ["brand", list("العلامه|العلامه التجاريه|الماركه|الشركه المصنعه|brand|manufacturer")],
  ["pack", list("التعبئه|العبوه|حجم العبوه|الحجم|الوزن|pack|packing|pack size|size|packaging")],
  ["unit", list("الوحده|وحده البيع|unit|uom|selling unit")],
  ["price", list("السعر|سعر|سعر الوحده|سعر القطعه|سعر الحبه|سعر البيع|سعر المفرق|سعر الكرتون|سعر الكرتونه|سعر الصندوق|سعر العلبه|price|unit price|sale price|selling price|retail price|carton price|price per unit|price per carton")],
  ["wholesale", list("سعر الجمله|الجمله|wholesale|wholesale price")],
  ["wholesaleFrom", list("كميه الجمله|اقل كميه للجمله|الحد الادني للجمله|حد الجمله|wholesale qty|wholesale quantity|wholesale minimum|wholesale min qty")],
  ["minOrder", list("الحد الادني|الحد الادني للطلب|اقل كميه|اقل كميه للطلب|اقل طلب|moq|min order|minimum order|min qty|minimum quantity|min order qty")],
  ["stock", list("المخزون|الكميه المتاحه|الكميه المتوفره|الكميه بالمخزون|الرصيد|stock|in stock|stock qty|available qty|available quantity|on hand")],
  ["barcode", list("الباركود|باركود|barcode|bar code|ean|gtin|upc")],
  ["sku", list("رمز الصنف|رمز المنتج|كود الصنف|كود المنتج|الرمز|الكود|كود|رقم الصنف|sku|code|item code|product code|item no")],
  ["currency", list("العمله|عمله|currency")],
  ["photo", list("رابط الصوره|رابط الصور|الصوره|صوره|صور|رابط صوره المنتج|image|image url|image link|photo|photo url|picture|picture url")],
  ["serial", list("م|ت|رقم|الرقم|تسلسل|no|serial|sn")],
];
/** Any heading about what the supplier pays is private, whatever else it says. */
const COST = /تكلفه|كلفه|شراء|cost|purchase|buying/;
const PRICE_WORDS = /(?:السعر|سعر|price|unit|الوحده|جمله|الجمله|wholesale)/g;
const normal = (text: string) =>
  asciiDigits(text).normalize("NFKC").toLowerCase().replace(/[ً-ٰٟـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}+]+/gu, " ").trim();

/** «السعر (د.أ)», «Price JOD», «السعر بالدينار»: the currency a heading states, if any. */
function headingCurrency(heading: string): string | undefined {
  const inside = [...heading.matchAll(/[([]([^)\]]{1,30})[)\]]/g)].map((match) => match[1]!);
  const rest = heading.replace(/[([][^)\]]*[)\]]/g, " ").replace(/[أإآ]/g, (c) => c);
  const words = normal(rest).replace(PRICE_WORDS, " ").trim();
  for (const text of [...inside, words, words.replace(/(^| )(?:بال|ال|ب)/g, "$1")]) {
    const found = text.trim() ? currencyOf(text) : undefined;
    if (found) return found;
  }
  return undefined;
}

/** «سعر 10+», «من 50 كرتون», «price 100+»: a price for that many and more. */
function tierFrom(heading: string): number | undefined {
  const words = normal(heading.replace(/[([][^)\]]*[)\]]/g, " ")).replace(/ ?\+ ?/g, "+ ").trim();
  const match = /^((?:سعر |الجمله |جمله |price |wholesale |من |from )*)(\d{1,6}) ?(\+|فاكثر|فما فوق|(?:قطعه|قطع|حبه|حبات|كرتونه|كرتون|كراتين|صندوق|pcs|pieces|units|cartons)(?: فاكثر| فما فوق|\+)?)?$/u.exec(words);
  if (!match || (!match[1] && !match[3])) return undefined;
  const quantity = Number(match[2]);
  if (!match[3] && /^(?:19|20)\d\d$/.test(match[2]!)) return undefined; // «سعر 2026» is a year
  return quantity >= 2 && quantity <= 100_000 ? quantity : undefined;
}

type Column = { index: number; heading: string } & ({ field: Field } | { tier: number } | { unknown: true });
function columnsOf(row: string[]): Column[] {
  return row.flatMap((heading, index): Column[] => {
    if (!heading) return [];
    const tier = COST.test(normal(heading)) ? undefined : tierFrom(heading);
    if (tier) return [{ index, heading, tier }];
    const bare = normal(heading.replace(/[([][^)\]]*[)\]]/g, " "));
    const field = HEADINGS.find(([, words]) => words.has(bare))?.[0] ?? (COST.test(bare) ? "cost" : /^(?:السعر|سعر|price)(?: |$)/.test(bare) ? "price" : undefined);
    return [field ? { index, heading, field } : { index, heading, unknown: true }];
  });
}
const has = (columns: Column[], field: Field) => columns.some((column) => "field" in column && column.field === field);

const ON_REQUEST = /(?:عند\s*الطلب|حسب\s*الطلب|اتصل|on\s*request|call|\bPOA\b)/i;
const TOTAL = /^(?:المجموع|الاجمالي|اجمالي|المجموع الكلي|total|grand total|subtotal)$/;

function amountOf(cell: string, currency: string | undefined): { price?: ExtractedPrice; issue?: IssueCode } {
  if (!cell) return { issue: "MISSING_PRICE" };
  const text = asciiDigits(cell);
  const bare = /^\d+(?:[.,]\d+)*$/.test(text);
  const tokens = bare ? [] : priceTokens(cell);
  if (!bare && tokens.length !== 1) return { issue: tokens.length > 1 ? "MULTIPLE_PRICES" : ON_REQUEST.test(cell) ? "PRICE_ON_REQUEST" : "MISSING_PRICE" };
  const read = bare ? normalizeAmount(text) : tokens[0]!.amount;
  const amount = read && /^\d{1,9}(?:\.\d{1,3})?$/.test(read) ? read : "";
  const stated = bare ? currency : tokens[0]!.currency ?? currency;
  return { price: { raw: cell.slice(0, 80), amount, ...(stated ? { currency: stated } : {}) }, ...(amount ? (stated ? {} : { issue: "CURRENCY_UNCLEAR" }) : { issue: "AMBIGUOUS_NUMBER" }) };
}
const whole = (cell: string) => {
  const match = /^(\d{1,7})(?:\.0+)?(?:\s*\D{0,20})?$/.exec(asciiDigits(cell).trim());
  return match ? Number(match[1]) : undefined;
};

/**
 * `codes`: a file may also name its products by barcode or code alone and state only a price or only a
 * stock (DINAR_SHEET_UPDATE). The caller matches those rows to products that exist; a row without a name
 * is never a new product.
 */
export function sheetProducts(sheets: Sheet[], { codes = false, photos = false, max = SHEET_MAX_PRODUCTS }: { codes?: boolean; photos?: boolean; max?: number } = {}): SheetProducts {
  const items: SheetProduct[] = [];
  const notes: SheetNote[] = [];
  let over = 0;
  let headed = false;
  for (const [sheetIndex, sheet] of sheets.entries()) {
    const page = sheetIndex + 1;
    // The heading row: the first of the top rows that names a product and a price.
    let at = -1;
    let columns: Column[] = [];
    for (let i = 0; i < Math.min(sheet.rows.length, 20); i++) {
      const read = columnsOf(sheet.rows[i]!);
      const named = has(read, "name") || has(read, "description");
      const priced = has(read, "price") || has(read, "wholesale");
      if ((named && priced) || (codes && (named || has(read, "barcode") || has(read, "sku")) && (priced || has(read, "stock")))) {
        at = i;
        columns = read;
        break;
      }
    }
    if (at < 0) continue;
    headed = true;
    const first = (field: Field) => columns.find((column) => "field" in column && column.field === field);
    const prices = columns.filter((column) => "field" in column && column.field === "price");
    if (prices.length > 1) return { ok: false, code: "SHEET_TWO_PRICES", columns: prices.map((column) => column.heading) };
    const nameColumn = first("name") ?? first("description");
    const priceColumn = prices[0] ?? first("wholesale");
    const wholesale = prices[0] ? first("wholesale") : undefined;
    const from = first("wholesaleFrom");
    const tiers = columns.filter((column): column is Column & { tier: number } => "tier" in column);
    const picture = photos ? first("photo") : undefined;
    const ignored = columns.filter((column) => "unknown" in column || (!photos && "field" in column && column.field === "photo")).map((column) => column.heading.slice(0, 40));
    if (ignored.length) notes.push({ code: "COLUMNS_IGNORED", page, text: ignored.slice(0, 12).join("، ") });
    const stated = priceColumn && headingCurrency(priceColumn.heading);
    // What was not used, a cost above all, is not copied into the review either.
    const dropped = new Set(columns.filter((column) => "unknown" in column || ("field" in column && (column.field === "cost" || column.field === "photo"))).map((column) => column.index));
    let section = "";
    let noQuantity = 0;
    for (const row of sheet.rows.slice(at + 1)) {
      const cell = (column: Column | undefined) => (column ? (row[column.index] ?? "") : "");
      const filled = row.filter(Boolean);
      const name = cell(nameColumn);
      const coded = codes && Boolean(cell(first("barcode")) || cell(first("sku")));
      if (!filled.length || (!name && !coded) || TOTAL.test(normal(name))) continue;
      if (filled.length === 1 && name) {
        section = name; // a title across the table, such as «مشروبات»
        continue;
      }
      if (items.length >= max) {
        over++;
        continue;
      }
      const currency = (cell(first("currency")) && currencyOf(cell(first("currency")))) || stated;
      const { price, issue } = priceColumn ? amountOf(cell(priceColumn), currency) : {};
      const trade: TradeTerms = {};
      const steps: { minQuantity: number; unitPrice: string }[] = [];
      const step = (minQuantity: number | undefined, value: string) => {
        if (!value) return;
        const read = amountOf(value, currency).price?.amount;
        if (minQuantity !== undefined && minQuantity >= 2 && read) steps.push({ minQuantity, unitPrice: read });
        else noQuantity++;
      };
      for (const column of tiers) step(column.tier, cell(column));
      if (wholesale) step(whole(cell(from)), cell(wholesale));
      if (steps.length) trade.tiers = steps.sort((a, b) => a.minQuantity - b.minQuantity).slice(0, 6);
      const minOrder = whole(cell(first("minOrder")));
      if (minOrder !== undefined && minOrder >= 2) trade.minOrder = minOrder;
      const stock = whole(cell(first("stock")));
      if (stock !== undefined) trade.stock = stock;
      const barcode = asciiDigits(cell(first("barcode"))).replace(/\s+/g, "");
      if (/^\d{8,14}$/.test(barcode)) trade.barcode = barcode;
      if (cell(first("sku"))) trade.sku = cell(first("sku")).slice(0, 40);
      if (cell(first("unit"))) trade.unit = cell(first("unit")).slice(0, 40);
      const pack = cell(first("pack"));
      const full = (pack && !normal(name).includes(normal(pack)) ? `${name} ${pack}` : name).slice(0, 120);
      const written = nameColumn && nameColumn === first("description") ? "" : cell(first("description"));
      const brand = cell(first("brand"));
      // Only what the row says: a seller's own words, or its columns side by side.
      const description = written.length >= 10 ? written : [full, written, brand && `العلامة: ${brand}`, trade.unit && `وحدة البيع: ${trade.unit}`].filter(Boolean).join(" · ");
      items.push({
        id: `s${items.length + 1}`,
        name: full,
        description,
        ...(cell(first("section")) || section ? { section: (cell(first("section")) || section).slice(0, 120) } : {}),
        ...(price ? { price } : {}),
        issues: issue ? [issue] : [],
        source: { page, lines: [row.filter((value, index) => value && !dropped.has(index)).join(" | ").slice(0, 300)] },
        ...(Object.keys(trade).length ? { trade } : {}),
        ...(cell(picture) ? { photoUrl: cell(picture) } : {}),
        ...(written.length >= 10 ? { described: true } : {}),
      });
    }
    if (noQuantity) notes.push({ code: "WHOLESALE_NO_QUANTITY", page, count: noQuantity });
  }
  if (!headed) return { ok: false, code: "SHEET_NO_HEADINGS" };
  if (!items.length) return { ok: false, code: "NO_PRODUCTS" };
  if (over) notes.push({ code: "ROWS_SKIPPED", count: over });
  return { ok: true, items, notes };
}
