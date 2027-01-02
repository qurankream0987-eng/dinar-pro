/**
 * PDF-to-Product-Catalog service (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md).
 *
 * create  → validate the file, read it in the isolated worker, extract candidates, keep the source
 *           PDF and the embedded images privately, write the conversation card. Nothing is listed.
 * events  → the merchant edits / removes / restores / sets the currency / approves / discards,
 *           guarded by the import's revision (a stale card cannot overwrite a newer state).
 * approve → the merchant's explicit approval publishes each valid selected candidate as an
 *           ordinary listing: inside one savepoint per product, a draft row carries its 1B options
 *           (`setListingOptions`) and its sealed listing photo, then the one listing publication
 *           authority (`createListingForActor`, the seller form's checks: category, attributes,
 *           policies, contact text, photos, publication policy, seller eligibility) adopts and
 *           publishes it. A refusal rolls the savepoint back: nothing of that product is kept, the
 *           candidate stays in review and the report carries the authority's own message.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db, catalogImports, conversations, messages, aiUiBlocks, offers, users } from "@workspace/db";
import { decimalToMinor, currencyScale, minorToDecimal } from "@workspace/global";
import {
  CATALOG_IMPORT_DESCRIPTION_MIN,
  CATALOG_IMPORT_SURFACE,
  PHOTO_ZIP_TYPE,
  SHEET_IMPORT_TYPES,
  CatalogImportEvent,
  type CatalogImportBlocker,
  type CatalogImportItemView,
  type CatalogImportOptionGroup,
  type CatalogImportPrice,
  type CatalogImportReport,
  type CatalogImportTrade,
  type CatalogImportView,
  type CatalogPhotoResult,
} from "@workspace/api-zod/catalog-import";
import { MAX_OPTION_DELTA_MINOR } from "@workspace/api-zod/product-options";
import { ObjectStorageService } from "../objectStorage";
import { createPrivateListingPhotoSnapshot } from "../listing-photos";
import { productOptionsEnabled, setListingOptions } from "../product-options";
import { resolveMarketplaceCategory } from "../marketplace-categories";
import { createListingForActor } from "../../routes/marketplace";
import { findListingContactText, listingContactTextRefusal } from "../listing-contact";
import { readPdf, PDF_LIMITS, type RawImage, type PdfReadFailure } from "./pdf-reader";
import { normalizeLineText, pageLines } from "./lines";
import { ocrScannedPages } from "./ocr-lines";
import type { OcrPort } from "../../catalog/ocr-port";
import { extractProducts, looksLikeInvoice, type ExtractedItem } from "./extract";
import { readSheet, type SheetReadFailure } from "./sheet-reader";
import { sheetProducts } from "./sheet-products";
import { wholesaleTermsProblem } from "../offer-metadata";
import { sharedProductEnabled, sheetPhotosEnabled, sheetUpdateEnabled } from "./flag";
import { PHOTO_LIMITS, PHOTO_TYPES, READ_LABEL, cleanPhoto, fillCatalogPhotos, itemByPhotoName, itemsByPrintedWords, keepPhoto, openPhotoZip, photoLink, photoPending, placeZipPhotos, printedOn, sharedProducts, wantsPhoto, type PhotoZip } from "./photos";
import { Refused } from "./sheet-reader";
import { createVisualAnalyzer, visionModel, type VisualAnalyzer } from "../../ai/visual-search";
import { reserveAiUsage, settleAiUsage } from "../ai-usage";
import type { AiCallRecord } from "../ai-spend";
import { rasterType } from "../../connect/store-photo";
import { applyListingChange, changeOf, isLarge, knownListing, listingFinder, updateView, type KnownListing } from "./updates";
import type { marketFor } from "../markets";
import { catalogPhotoSnapshotPath, publishIntentPath, resolvePublishIntents } from "./retention";
import { logger } from "../logger";

type Market = { id: string; currencyCode: string };
type Row = typeof catalogImports.$inferSelect;
export type StoredItem = {
  id: string;
  /** SAVED = a draft from the earlier version of this feature; PUBLISHED = live listing. */
  state: "PENDING" | "REMOVED" | "SAVED" | "PUBLISHED" | "UPDATED";
  name: string;
  description?: string;
  section?: string;
  price?: CatalogImportPrice;
  options: CatalogImportOptionGroup[];
  imagePath?: string;
  /** Quantity prices, minimum, stock and codes from a price-list file. */
  trade?: CatalogImportTrade;
  /** Publication settings chosen by the merchant (never guessed from the document). */
  category?: { id: string; label: string };
  area?: string;
  fulfilmentType?: "PICKUP" | "DELIVERY" | "DIGITAL" | "SERVICE";
  source: { page: number; lines: string[] };
  /** Extraction issues still standing (an edit of the price clears the price ones). */
  issues: string[];
  edited: boolean;
  duplicate?: { kind: "EXISTING"; listingId: string; title: string } | { kind: "IN_FILE"; itemId: string };
  listingId?: string;
  /** The merchant's own product this row updates, as it was when the file was read. */
  current?: KnownListing;
  /** Waiting photos (photos.ts): the row's own link, or the listing of the same barcode to copy from. */
  photoUrl?: string;
  sharedFrom?: string;
  /** Something here came from another supplier's listing of the same barcode. */
  shared?: true;
};

const failure = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code, expose: true });

/** Merchant-facing explanation of each reading failure (honest about what was not done). */
const READ_FAILURES: Record<PdfReadFailure | SheetReadFailure | "SHEET_NO_HEADINGS" | "SHEET_TWO_PRICES" | "SHEET_NOTHING_NEW" | "SHEET_UNKNOWN_CODES" | "ZIP_TOO_LARGE" | "ZIP_NO_SHEET" | "ZIP_TWO_SHEETS" | "NOT_PDF" | "TOO_LARGE" | "NO_TEXT" | "NO_PRODUCTS" | "INVOICE", [number, string]> = {
  NOT_PDF: [415, "الملف ليس PDF. أرسل ملف PDF لقائمة منتجاتك."],
  TOO_LARGE: [413, "حجم الملف أكبر من 10 ميغابايت. قسّمه إلى ملفات أصغر وأرسلها واحدًا واحدًا."],
  PDF_ENCRYPTED: [422, "الملف محمي بكلمة مرور، فلا أستطيع قراءته. أرسل نسخة غير محمية منه. لا ترسل كلمة المرور في المحادثة."],
  PDF_MALFORMED: [422, "تعذرت قراءة الملف: يبدو تالفًا أو ليس PDF سليمًا. جرّب حفظه من جديد بصيغة PDF."],
  PDF_TOO_MANY_PAGES: [422, `الملف أطول من ${PDF_LIMITS.maxPages} صفحة. قسّمه وأرسل كل جزء وحده.`],
  PDF_TIMEOUT: [422, "استغرقت قراءة الملف وقتًا أطول من المسموح فأوقفتها. جرّب ملفًا أبسط أو أصغر."],
  PDF_TOO_COMPLEX: [422, "الملف معقد جدًا للقراءة الآمنة. جرّب ملفًا أبسط أو أصغر."],
  PDF_BUSY: [503, "أقرأ ملفات أخرى الآن. أعد إرسال الملف بعد دقيقة؛ لم يُحفظ منه شيء."],
  NO_TEXT: [422, "لم أجد نصًا قابلًا للقراءة في الملف، ولم أختلق أي منتج. إن كان صورًا ممسوحة ضوئيًا فقراءتها غير متاحة الآن أو الصورة غير واضحة؛ أرسل ملف PDF فيه نص أو صورًا أوضح، أو أضف المنتجات بالمحادثة."],
  INVOICE: [422, "هذا الملف فاتورة أو إيصال، لا قائمة منتجات للبيع، فلم أضف منه أي منتج. أرسل قائمة أسعارك بصيغة PDF."],
  SHEET_OLD_FORMAT: [415, "هذا ملف Excel قديم أو محمي بكلمة مرور. احفظه بصيغة xlsx بلا كلمة مرور وأرسله من جديد."],
  SHEET_MALFORMED: [422, "تعذرت قراءة الملف: يبدو تالفًا أو ليس Excel أو CSV سليمًا. احفظه من جديد بصيغة xlsx وأرسله."],
  SHEET_TOO_LARGE: [422, "الملف أكبر من أن أقرأه دفعة واحدة. قسّمه إلى ملفات أصغر وأرسلها واحدًا واحدًا."],
  SHEET_NO_HEADINGS: [422, "لم أجد صف العناوين. اجعل أول صف في الجدول أسماء الأعمدة، وفيها «اسم الصنف» و«السعر» على الأقل."],
  SHEET_NOTHING_NEW: [422, "الأسعار والكميات في الملف مطابقة لمنتجاتك، فلا شيء لتحديثه."],
  SHEET_UNKNOWN_CODES: [422, "لم أجد بين منتجاتك ما يطابق رموز هذا الملف. لإضافة منتجات جديدة أرسل ملفًا فيه «اسم الصنف» و«السعر»."],
  ZIP_TOO_LARGE: [413, "الملف المضغوط أكبر من 40 ميغابايت. قسّم الصور على ملفين."],
  ZIP_NO_SHEET: [422, "في الملف المضغوط صور بلا قائمة أسعار. أرسل ملف Excel أولًا ثم الصور، أو ضعهما معًا."],
  ZIP_TWO_SHEETS: [422, "في الملف المضغوط أكثر من قائمة أسعار. أبقِ واحدة."],
  SHEET_TWO_PRICES: [422, "في الملف أكثر من عمود سعر، ولا أختار عنك. أبقِ عمودًا واحدًا باسم «السعر»، وسمِّ أسعار الكميات مثل «سعر 10+»."],
  NO_PRODUCTS: [422, "قرأتُ الملف لكن لم أجد فيه منتجات بأسعار أو أسماء واضحة، ولم أختلق شيئًا. أرسل قائمة فيها اسم كل منتج وسعره."],
};
const readFailure = (code: keyof typeof READ_FAILURES) => {
  const [status, message] = READ_FAILURES[code];
  return failure(status, `CATALOG_${code}`, message);
};

const normalizeTitle = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

type FileKind = "PDF" | "XLSX" | "CSV" | "ZIP";
const SOURCE_TYPE: Record<FileKind, string> = { PDF: "application/pdf", XLSX: SHEET_IMPORT_TYPES[0], CSV: SHEET_IMPORT_TYPES[1], ZIP: PHOTO_ZIP_TYPE };
const sourcePath = (ownerId: string, importId: string, kind: FileKind) => `/objects/catalog-imports/${ownerId}/${importId}/source.${kind.toLowerCase()}`;
const imagePath = (ownerId: string, importId: string, itemId: string) => `/objects/catalog-imports/${ownerId}/${importId}/${itemId}.png`;

// ─── Rules on one item ──────────────────────────────────────────────────────────────────────────

const FAMILY = new Set(["DINAR", "RIYAL", "LIRA"]);
/** offers.unit_price_minor is a 32-bit integer; a larger price cannot be stored (review RV-04). */
const MAX_PRICE_MINOR = 2_147_483_647;
const priceCurrency = (price?: { currency?: string }) => (price?.currency && !FAMILY.has(price.currency) ? price.currency : undefined);

/** The base price and per-value deltas the item would be saved with, in the market currency. */
function pricing(item: StoredItem, market: Market) {
  const variants = item.options.find((group) => group.pricedVariants);
  const readable = (price?: CatalogImportPrice) => (price && price.amount !== "" ? price : undefined);
  const toMinor = (price: CatalogImportPrice) => {
    try {
      return decimalToMinor(price.amount, market.currencyCode);
    } catch {
      return undefined;
    }
  };
  let baseMinor: number | undefined;
  const base = readable(item.price);
  if (base) baseMinor = toMinor(base);
  else if (variants && variants.values.every((value) => readable(value.price))) {
    const mins = variants.values.map((value) => toMinor(value.price!));
    if (mins.every((value) => value !== undefined)) baseMinor = Math.min(...(mins as number[]));
  }
  return { baseMinor, variants };
}

export function blockersOf(item: StoredItem, market: Market, optionsOn = productOptionsEnabled()): CatalogImportBlocker[] {
  const blockers = new Set<CatalogImportBlocker>();
  if (!item.name.trim()) blockers.add("NAME_MISSING");
  if (item.issues.includes("PRICE_ON_REQUEST")) blockers.add("PRICE_ON_REQUEST");
  if (item.issues.includes("MULTIPLE_PRICES")) blockers.add("MULTIPLE_PRICES");
  const prices = [item.price, ...item.options.flatMap((group) => group.values.map((value) => value.price))].filter(Boolean) as CatalogImportPrice[];
  if (prices.some((price) => price.amount === "")) blockers.add("PRICE_UNREADABLE");
  for (const price of prices) {
    const currency = priceCurrency(price);
    if (!currency) blockers.add("CURRENCY_UNCLEAR");
    else if (currency !== market.currencyCode) blockers.add("CURRENCY_MISMATCH");
  }
  const { baseMinor } = pricing(item, market);
  if (baseMinor === undefined && !blockers.has("PRICE_ON_REQUEST") && !blockers.has("MULTIPLE_PRICES") && !blockers.has("PRICE_UNREADABLE")) blockers.add("PRICE_MISSING");
  if (baseMinor !== undefined && baseMinor < 1) blockers.add("PRICE_MISSING");
  if (baseMinor !== undefined && baseMinor > MAX_PRICE_MINOR) blockers.add("PRICE_TOO_HIGH");
  if (baseMinor !== undefined && baseMinor <= MAX_PRICE_MINOR && optionDeltas(item, market, baseMinor).some((delta) => delta === undefined || delta > MAX_OPTION_DELTA_MINOR || baseMinor + delta > MAX_PRICE_MINOR))
    blockers.add("OPTION_PRICE_TOO_HIGH");
  // An add-on or variant whose value carries no price is fine (delta 0); a priced value must be readable.
  if (item.options.some((group) => group.values.some((value) => value.price && priceCurrency(value.price) && value.price.amount === ""))) blockers.add("OPTION_PRICE_UNCLEAR");
  if (item.options.length && !optionsOn) blockers.add("OPTIONS_DISABLED");
  if (!item.category) blockers.add("CATEGORY_MISSING");
  if (!item.area?.trim()) blockers.add("AREA_MISSING");
  if (!item.fulfilmentType) blockers.add("FULFILMENT_MISSING");
  if ((item.description ?? "").trim().length < CATALOG_IMPORT_DESCRIPTION_MIN) blockers.add("DESCRIPTION_TOO_SHORT");
  if (item.trade?.stock === 0) blockers.add("OUT_OF_STOCK");
  if (baseMinor !== undefined && wholesaleTermsProblem({ tiers: item.trade?.tiers, minOrderQuantity: item.trade?.minOrder, pricingMode: "FIXED", unitPriceMinor: baseMinor, scale: currencyScale(market.currencyCode) })) blockers.add("WHOLESALE_INVALID");
  return [...blockers];
}

/** Each option value's delta from the base (undefined when its amount cannot be stored). */
function optionDeltas(item: StoredItem, market: Market, baseMinor: number) {
  return item.options.flatMap((group) =>
    group.values.map((value) => {
      if (!value.price || value.price.amount === "" || !priceCurrency(value.price)) return 0;
      try {
        const minor = decimalToMinor(value.price.amount, market.currencyCode);
        return group.pricedVariants ? minor - baseMinor : minor;
      } catch {
        return undefined;
      }
    }),
  );
}

/** 1B options input for one item: deltas are differences from the base price, never negative. */
function optionsInput(item: StoredItem, market: Market, baseMinor: number) {
  return {
    groups: item.options.map((group) => ({
      kind: group.kind,
      label: group.label || ({ SIZE: "الحجم", COLOR: "اللون", VARIANT: "النوع", CAPACITY: "السعة", MATERIAL: "الخامة", DIMENSION: "المقاس", ADDON: "إضافات" } as const)[group.kind],
      selection: group.selection,
      required: group.pricedVariants ? true : group.required,
      values: group.values.map((value) => {
        const minor = value.price && value.price.amount !== "" ? decimalToMinor(value.price.amount, market.currencyCode) : 0;
        const delta = group.pricedVariants ? minor - baseMinor : minor;
        if (delta < 0 || delta > MAX_OPTION_DELTA_MINOR) throw failure(400, "CATALOG_OPTION_PRICE", "سعر أحد الخيارات غير صالح");
        return { label: value.label.slice(0, 60), deltaMinor: delta };
      }),
    })),
  };
}

// ─── Views ──────────────────────────────────────────────────────────────────────────────────────

export function catalogImportView(row: Row, market: Market): CatalogImportView {
  const items = (row.items as StoredItem[]).map((item): CatalogImportItemView => ({
    id: item.id,
    state: item.state,
    name: item.name,
    ...(item.description ? { description: item.description } : {}),
    ...(item.section ? { section: item.section } : {}),
    ...(item.price ? { price: item.price } : {}),
    options: item.options,
    hasImage: Boolean(item.imagePath),
    ...(photoPending(item) ? { photoPending: true } : {}),
    ...(item.shared ? { shared: true } : {}),
    ...(item.trade ? { trade: item.trade } : {}),
    ...(item.category ? { category: item.category } : {}),
    ...(item.area ? { area: item.area } : {}),
    ...(item.fulfilmentType ? { fulfilmentType: item.fulfilmentType } : {}),
    source: item.source,
    edited: item.edited,
    blockers: item.state === "PENDING" && !item.current ? blockersOf(item, market) : [],
    ...(item.current ? { update: updateView(item, item.current, market.currencyCode) } : item.duplicate ? { duplicate: item.duplicate } : {}),
    ...(item.listingId ? { listingId: item.listingId } : {}),
  }));
  return {
    id: row.id,
    status: row.status as CatalogImportView["status"],
    revision: row.revision,
    fileName: row.fileName,
    pageCount: row.pageCount,
    marketCurrency: market.currencyCode,
    notes: row.notes as CatalogImportView["notes"],
    items,
    ...(sheetPhotosEnabled() ? { photos: true } : {}),
    ...(row.result ? { lastReport: row.result as CatalogImportReport } : {}),
  };
}

async function ownedImport(id: string, ownerId: string, marketId: string, tx: any = db, lock = false): Promise<Row> {
  const query = tx.select().from(catalogImports).where(eq(catalogImports.id, id));
  const [row] = await (lock ? query.for("update") : query);
  // Another merchant's import reads exactly like a missing one (no existence oracle).
  if (!row || row.ownerUserId !== ownerId || row.marketId !== marketId) throw failure(404, "CATALOG_IMPORT_NOT_FOUND", "الاستيراد غير موجود");
  return row;
}

export async function getCatalogImport(input: { id: string; ownerId: string; market: Market }) {
  const row = await ownedImport(input.id, input.ownerId, input.market.id);
  // Reading goes on after the card is shown, and resumes here after a restart.
  if (row.status === "REVIEW" && (row.items as StoredItem[]).some(photoPending)) void fillCatalogPhotos(row.id);
  return catalogImportView(row, input.market);
}

export async function catalogImportItemImage(input: { id: string; itemId: string; ownerId: string; market: Market }) {
  const row = await ownedImport(input.id, input.ownerId, input.market.id);
  const item = (row.items as StoredItem[]).find((candidate) => candidate.id === input.itemId);
  if (!item?.imagePath) throw failure(404, "CATALOG_IMAGE_NOT_FOUND", "لا توجد صورة لهذا المنتج");
  const file = await new ObjectStorageService().getObjectEntityFile(item.imagePath);
  const [bytes] = await file.download();
  return { bytes: bytes as Buffer, type: rasterType(bytes as Buffer) ?? "image/png" };
}

// ─── Create ─────────────────────────────────────────────────────────────────────────────────────

function itemsFrom(extracted: (ExtractedItem & { trade?: CatalogImportTrade })[], existing: { id: string; title: string; barcode?: string }[]): StoredItem[] {
  const byTitle = new Map(existing.map((row) => [normalizeTitle(row.title), row]));
  const byBarcode = new Map(existing.filter((row) => row.barcode).map((row) => [row.barcode!, row]));
  const seen = new Map<string, string>();
  return extracted.map((item) => {
    const key = normalizeTitle(item.name);
    const match = (item.trade?.barcode ? byBarcode.get(item.trade.barcode) : undefined) ?? (key ? byTitle.get(key) : undefined);
    const twin = key ? seen.get(key) : undefined;
    if (key && !twin) seen.set(key, item.id);
    const options: CatalogImportOptionGroup[] = item.options.map((group) => ({
      kind: group.kind,
      label: group.label.slice(0, 40),
      selection: group.selection,
      required: group.required,
      ...(group.pricedVariants ? { pricedVariants: true } : {}),
      values: group.values.slice(0, 24).map((value) => ({ label: value.label.slice(0, 60), ...(value.price ? { price: value.price } : {}) })),
    }));
    return {
      id: item.id,
      state: "PENDING",
      name: item.name.slice(0, 120),
      ...(item.description ? { description: item.description.slice(0, 2000) } : {}),
      ...(item.section ? { section: item.section.slice(0, 120) } : {}),
      ...(item.price ? { price: item.price } : {}),
      options: options.slice(0, 8),
      ...(item.trade ? { trade: item.trade } : {}),
      source: { page: item.source.page, lines: item.source.lines.slice(0, 12).map((line) => line.slice(0, 300)) },
      issues: [...item.issues],
      edited: false,
      ...(match ? { duplicate: { kind: "EXISTING" as const, listingId: match.id, title: match.title } } : twin ? { duplicate: { kind: "IN_FILE" as const, itemId: twin } } : {}),
    };
  });
}

/**
 * Rows that name a product the merchant already has become updates of it (updates.ts). A row that already
 * agrees with its product, or that gives only a code no product has, is counted in the notes and not shown.
 */
function sortUpdates(items: StoredItem[], known: KnownListing[], market: Market) {
  const counts = { ROWS_UNCHANGED: 0, ROWS_UNKNOWN: 0, ROWS_REPEATED: 0 };
  const find = listingFinder(known, normalizeTitle);
  const taken = new Set<string>();
  const kept = items.filter((item) => {
    const match = find({ name: item.name, barcode: item.trade?.barcode, sku: item.trade?.sku });
    if (!match) {
      // A new product needs at least a name and something about its price.
      if (item.name && (item.price || item.issues.length)) return true;
      counts.ROWS_UNKNOWN++;
      return false;
    }
    if (taken.has(match.listingId)) {
      counts.ROWS_REPEATED++;
      return false;
    }
    taken.add(match.listingId);
    const { change, problem } = changeOf(item, match, market.currencyCode);
    if (!problem && !Object.keys(change).length) {
      counts.ROWS_UNCHANGED++;
      return false;
    }
    item.current = match;
    item.name ||= match.title.slice(0, 120);
    delete item.duplicate;
    return true;
  });
  return { items: kept, counts };
}

type ReadProducts = { extraction: { items: (ExtractedItem & { trade?: CatalogImportTrade })[]; notes: { code: string; page?: number; text?: string; count?: number }[] }; images: (ref: { page: number; index: number }) => Buffer | undefined; pageCount: number };

function readSheetProducts(bytes: Buffer, kind: "XLSX" | "CSV"): ReadProducts {
  const read = readSheet(bytes, kind);
  if (!read.ok) throw readFailure(read.code);
  const found = sheetProducts(read.sheets, { codes: sheetUpdateEnabled(), photos: sheetPhotosEnabled() });
  if (!found.ok) throw readFailure(found.code);
  return { extraction: { items: found.items.map((item) => ({ ...item, options: [] })), notes: found.notes }, images: () => undefined, pageCount: read.sheets.length };
}

async function readPdfProducts(bytes: Buffer, ocrPort?: OcrPort): Promise<ReadProducts> {
  const read = await readPdf(bytes);
  if (!read.ok) throw readFailure(read.code);
  const textLines = read.pages.flatMap((page) => pageLines(page.page, page.items, page.width));
  // Scanned pages go through the local OCR port, then the same extractor (one PDF path).
  const scanned = await ocrScannedPages(read.pages, new Set(textLines.map((line) => line.page)), { injected: ocrPort });
  const lines = [...textLines, ...scanned.lines.map((line) => ({ ...line, text: normalizeLineText(line.text) }))]
    .filter((line) => line.text)
    .sort((a, b) => a.page - b.page);
  if (looksLikeInvoice(lines)) throw readFailure("INVOICE");
  const images = read.pages.flatMap((page) => page.images.map((image, index) => ({ ...image, page: page.page, index })));
  const extraction = extractProducts(lines, images);
  if (scanned.pages.length) extraction.notes.push({ code: "OCR_PAGES", count: scanned.pages.length, text: scanned.pages.join("، ") });
  if (scanned.unread.length) extraction.notes.push({ code: "NO_TEXT", count: scanned.unread.length, text: scanned.unread.join("، ") });
  if (!lines.length) throw readFailure("NO_TEXT");
  if (!extraction.items.length) throw readFailure("NO_PRODUCTS");
  // Photos left out by the per-document limits are said, never dropped silently.
  if (read.skippedImages > 0) extraction.notes.push({ code: "IMAGES_SKIPPED", count: read.skippedImages });
  return {
    extraction,
    images: (ref) => {
      const image = read.pages[ref.page - 1]?.images[ref.index];
      return image ? Buffer.from(image.png) : undefined;
    },
    pageCount: read.pageCount,
  };
}

/**
 * The family currency of the document ("دينار" alone) is the market's own currency only when the
 * merchant says so (SET_CURRENCY); here an item keeps exactly what its line printed.
 */
export async function createCatalogImport(input: { ownerId: string; market: Market; conversationId?: string; fileName: string; bytes: Buffer; kind?: FileKind; /** Tests only: a local OCR port. */ ocrPort?: OcrPort }) {
  const { ownerId, market } = input;
  let { bytes } = input;
  let kind = input.kind ?? "PDF";
  let sentName = input.fileName;
  let photos: PhotoZip["photos"] = [];
  if (kind === "ZIP") {
    if (bytes.length > PHOTO_LIMITS.zipBytes) throw readFailure("ZIP_TOO_LARGE");
    const zip = readZip(bytes);
    if (zip.sheets > 1) throw readFailure("ZIP_TWO_SHEETS");
    if (!zip.sheet) {
      // Photos alone belong to the file the merchant is reviewing now.
      const [open] = await db.select().from(catalogImports).where(and(eq(catalogImports.ownerUserId, ownerId), eq(catalogImports.marketId, market.id), eq(catalogImports.status, "REVIEW"))).orderBy(desc(catalogImports.createdAt)).limit(1);
      if (!open || !zip.photos.length) throw readFailure("ZIP_NO_SHEET");
      const { view } = await addCatalogPhotos({ id: open.id, ownerId, market, bytes, type: PHOTO_ZIP_TYPE, fileName: input.fileName });
      return { view, created: false };
    }
    // From here on it is the price list; only the list is kept as the source file.
    ({ bytes, kind } = zip.sheet);
    sentName = zip.sheet.name;
    photos = zip.photos;
  }
  if (bytes.length > PDF_LIMITS.maxBytes) throw readFailure("TOO_LARGE");
  if (kind === "PDF" && (bytes.length < 8 || bytes.subarray(0, 5).toString("latin1") !== "%PDF-")) throw readFailure("NOT_PDF");
  const fileName = (sentName.normalize("NFKC").replace(/[\u0000-\u001f\u007f/\\]+/g, " ").trim() || `catalog.${kind.toLowerCase()}`).slice(0, 255);
  if (input.conversationId) {
    const [conversation] = await db.select().from(conversations).where(eq(conversations.id, input.conversationId));
    if (!conversation || conversation.kind !== "AI" || conversation.ownerUserId !== ownerId || conversation.marketId !== market.id)
      throw failure(404, "CONVERSATION_NOT_FOUND", "المحادثة غير موجودة");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // The same file already under review: the same import comes back (no second copy).
  const [open] = await db
    .select()
    .from(catalogImports)
    .where(and(eq(catalogImports.ownerUserId, ownerId), eq(catalogImports.sourceSha256, sha256), eq(catalogImports.status, "REVIEW")));
  if (open && open.marketId === market.id) {
    const view = catalogImportView(open, market);
    // Sent from another conversation, its card belongs there too: without it the file vanished unanswered.
    // The stored conversation moves with it, so a repeated upload of the same press adds nothing.
    const here = input.conversationId;
    if (here && open.conversationId !== here)
      await db.transaction(async (tx) => {
        const moved = await tx
          .update(catalogImports)
          .set({ conversationId: here })
          .where(and(eq(catalogImports.id, open.id), sql`${catalogImports.conversationId} IS DISTINCT FROM ${here}`))
          .returning({ id: catalogImports.id });
        if (moved.length) await writeConversation(tx, here, view, fileName);
      });
    return { view, created: false };
  }
  // The open-import index is per owner and file (not per market): the same file under review in
  // another market is named instead of failing on the unique index (review finding).
  if (open) throw failure(409, "CATALOG_IMPORT_OTHER_MARKET", "هذا الملف قيد المراجعة في سوق آخر لديك. أكمل تلك المراجعة أو ألغها أولًا.");

  const { extraction, images, pageCount } = kind === "PDF" ? await readPdfProducts(bytes, input.ocrPort) : readSheetProducts(bytes, kind);

  const existing = await db
    .select({ id: offers.id, data: offers.data, status: offers.status, unitPriceMinor: offers.unitPriceMinor, inventoryMode: offers.inventoryMode, availableQuantity: offers.availableQuantity })
    .from(offers)
    .where(and(eq(offers.sellerId, ownerId), eq(offers.marketId, market.id), ne(offers.status, "ARCHIVED")))
    .limit(2000);
  let items = itemsFrom(
    extraction.items.slice(0, 500),
    existing.map((row) => ({ id: row.id, title: String(row.data?.title ?? ""), barcode: (row.data as { catalogImport?: { barcode?: string } })?.catalogImport?.barcode })).filter((row) => row.title),
  );
  if (kind !== "PDF" && sheetUpdateEnabled()) {
    const sorted = sortUpdates(items, existing.filter((row) => ["DRAFT", "PUBLISHED", "PAUSED"].includes(row.status)).map(knownListing), market);
    items = sorted.items;
    for (const [code, count] of Object.entries(sorted.counts)) if (count) extraction.notes.push({ code, count });
    if (!items.length) throw readFailure(sorted.counts.ROWS_UNCHANGED ? "SHEET_NOTHING_NEW" : "SHEET_UNKNOWN_CODES");
  }
  if (kind !== "PDF") await readyPhotos(items, extraction.items, market, ownerId);
  const id = randomUUID();
  const storage = new ObjectStorageService();
  const written: string[] = [];
  try {
    if (photos.length) {
      const { placed, unmatched } = await placeZipPhotos(items, photos, { ownerId, importId: id });
      written.push(...placed.values());
      for (const item of items) if (placed.has(item.id)) setPhoto(item, placed.get(item.id)!);
      if (unmatched.length) extraction.notes.push(unmatchedNote(unmatched));
    }
    await storage.saveObjectEntityFromBuffer(sourcePath(ownerId, id, kind), bytes, SOURCE_TYPE[kind]);
    written.push(sourcePath(ownerId, id, kind));
    for (const item of items) {
      const ref = extraction.items.find((candidate) => candidate.id === item.id)?.image;
      const png = ref ? images(ref) : undefined;
      if (!png || png.length > PDF_LIMITS.maxPngBytes) continue;
      const path = imagePath(ownerId, id, item.id);
      await storage.saveObjectEntityFromBuffer(path, png, "image/png");
      written.push(path);
      item.imagePath = path;
    }
    const view = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(catalogImports)
        .values({
          id,
          ownerUserId: ownerId,
          marketId: market.id,
          conversationId: input.conversationId ?? null,
          sourceObjectPath: sourcePath(ownerId, id, kind),
          sourceSha256: sha256,
          fileName,
          byteSize: bytes.length,
          pageCount,
          items,
          notes: extraction.notes,
        })
        .returning();
      const view = catalogImportView(row!, market);
      if (input.conversationId) await writeConversation(tx, input.conversationId, view, fileName);
      return view;
    });
    if (items.some(photoPending)) void fillCatalogPhotos(id);
    return { view, created: true };
  } catch (error) {
    // Nothing half-made stays behind: the stored copies go when the import is not recorded.
    await removeObjects(written);
    if ((error as { code?: string })?.code === "23505") {
      const [raced] = await db.select().from(catalogImports).where(and(eq(catalogImports.ownerUserId, ownerId), eq(catalogImports.sourceSha256, sha256), eq(catalogImports.status, "REVIEW")));
      if (raced && raced.marketId === market.id) return { view: catalogImportView(raced, market), created: false };
    }
    throw error;
  }
}

function readZip(bytes: Buffer): PhotoZip {
  try {
    return openPhotoZip(bytes);
  } catch (error) {
    throw error instanceof Refused ? readFailure(error.code) : error;
  }
}

function setPhoto(item: StoredItem, path: string) {
  item.imagePath = path;
  delete item.photoUrl;
  delete item.sharedFrom;
}
const unmatchedNote = (names: string[]) => ({ code: "PHOTOS_UNMATCHED", count: names.length, text: names.slice(0, 5).join("، ") });

/**
 * Marks where each new product's photo will come from: its row's own link, else the same barcode at another
 * supplier (sharedProducts). What the file itself states always wins: only a description it did not give,
 * and the category as a starting choice, are taken from there.
 */
async function readyPhotos(items: StoredItem[], rows: { id: string; photoUrl?: string; described?: boolean }[], market: Market, ownerId: string) {
  const fresh = items.filter(wantsPhoto);
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  if (sheetPhotosEnabled())
    for (const item of fresh) {
      const url = photoLink(rowOf.get(item.id)?.photoUrl ?? "");
      if (url) item.photoUrl = url;
    }
  if (!sharedProductEnabled()) return;
  const known = await sharedProducts(market as Awaited<ReturnType<typeof marketFor>>, ownerId, fresh.flatMap((item) => item.trade?.barcode ?? []));
  const categories = new Map<string, StoredItem["category"]>();
  for (const item of fresh) {
    const same = item.trade?.barcode ? known.get(item.trade.barcode) : undefined;
    if (!same) continue;
    item.sharedFrom = same.listingId;
    item.shared = true;
    if (!rowOf.get(item.id)?.described && same.description.length >= CATALOG_IMPORT_DESCRIPTION_MIN) item.description = same.description.slice(0, 2000);
    if (!same.categoryId) continue;
    if (!categories.has(same.categoryId)) {
      const category = await resolveMarketplaceCategory(same.categoryId, undefined);
      categories.set(same.categoryId, category ? { id: category.id, label: category.label } : undefined);
    }
    const category = categories.get(same.categoryId);
    if (category) item.category = category;
  }
}

/**
 * Photos for a file under review (DINAR_SHEET_PHOTOS): a ZIP, or one photo from the phone. One photo is
 * placed by the product the merchant chose, by its name, or by the barcode their phone read on it; only
 * when none says is the configured vision model asked what is printed on the package, once.
 */
export async function addCatalogPhotos(input: { id: string; ownerId: string; market: Market; bytes: Buffer; type: string; fileName: string; itemId?: string; code?: string; analyzer?: VisualAnalyzer }): Promise<CatalogPhotoResult> {
  const { ownerId, market, bytes } = input;
  const row = await ownedImport(input.id, ownerId, market.id);
  if (row.status !== "REVIEW") throw failure(409, "CATALOG_IMPORT_CLOSED", "انتهت مراجعة هذا الملف");
  const items = row.items as StoredItem[];
  let placed = new Map<string, string>();
  let unmatched: string[] = [];
  let close: string[] | undefined;
  if (input.type === PHOTO_ZIP_TYPE) {
    if (bytes.length > PHOTO_LIMITS.zipBytes) throw readFailure("ZIP_TOO_LARGE");
    ({ placed, unmatched } = await placeZipPhotos(items, readZip(bytes).photos, { ownerId, importId: row.id }));
  } else {
    const photo = cleanPhoto(bytes);
    if (!photo) throw failure(415, "CATALOG_PHOTO_INVALID", "الصورة غير صالحة أو أكبر من 5 ميغابايت. أرسلها بصيغة JPG أو PNG أو WebP.");
    const without = items.filter(wantsPhoto);
    const named = input.code ? itemByPhotoName(without, `${input.code}.jpg`) : undefined;
    let item = input.itemId ? items.find((one) => one.id === input.itemId && one.state === "PENDING" && !one.current) : named ?? itemByPhotoName(without, input.fileName);
    if (!item && !input.itemId && without.length) {
      const printed = await readPrinted({ ownerId, market, importId: row.id, photo, analyzer: input.analyzer });
      const found = printed ? itemsByPrintedWords(without, printed) : { close: [] };
      item = found.match;
      close = found.close.map((one) => one.id);
    }
    if (item) placed.set(item.id, await keepPhoto(ownerId, row.id, item.id, photo));
    else unmatched = [input.fileName.slice(0, 60)];
  }
  const dropped: string[] = [];
  const view = await db.transaction(async (tx) => {
    const now = await ownedImport(row.id, ownerId, market.id, tx, true);
    const next = structuredClone(now.items as StoredItem[]);
    for (const [itemId, path] of placed) {
      const item = next.find((one) => one.id === itemId);
      const takes = item && now.status === "REVIEW" && item.state === "PENDING" && (!item.imagePath || input.itemId === itemId);
      if (!takes) {
        if (item?.imagePath !== path) dropped.push(path);
        placed.delete(itemId);
        continue;
      }
      if (item.imagePath && item.imagePath !== path) dropped.push(item.imagePath);
      setPhoto(item, path);
    }
    const notes = (now.notes as { code: string }[]).filter((note) => note.code !== "PHOTOS_UNMATCHED");
    if (input.type === PHOTO_ZIP_TYPE && unmatched.length) notes.push(unmatchedNote(unmatched));
    // The revision stays: a photo never makes the card the merchant is editing stale.
    const [updated] = await tx.update(catalogImports).set({ items: next, notes, updatedAt: new Date() }).where(eq(catalogImports.id, row.id)).returning();
    return catalogImportView(updated!, market);
  });
  if (dropped.length) await removeObjects(dropped);
  return { view, placed: [...placed.keys()].map((itemId) => ({ itemId, name: view.items.find((item) => item.id === itemId)!.name })), unmatched, ...(close ? { close } : {}) };
}

/** What the vision model reads on the package, on the merchant's own image allowance; undefined when it cannot. */
async function readPrinted(input: { ownerId: string; market: Market; importId: string; photo: { bytes: Buffer; type: string }; analyzer?: VisualAnalyzer }): Promise<string | undefined> {
  const calls: AiCallRecord[] = [];
  const expectedModel = input.analyzer ? undefined : visionModel();
  if (!input.analyzer && !expectedModel) return undefined;
  const hash = createHash("sha256").update(input.photo.bytes).digest("hex").slice(0, 32);
  const reserved = expectedModel
    ? await reserveAiUsage({ owner: { kind: "USER", userId: input.ownerId, market: input.market as Awaited<ReturnType<typeof marketFor>> }, resource: "IMAGE_UNDERSTANDING", idempotencyKey: `catalog-photo:${input.importId}:${hash}`, expectedModel }).catch(() => undefined)
    : undefined;
  if (expectedModel && !reserved?.ok) return undefined;
  const analyzer = input.analyzer ?? createVisualAnalyzer(process.env, fetch, (call) => calls.push(call));
  const read = await analyzer.analyze({ contentType: input.photo.type, bytes: input.photo.bytes }, READ_LABEL, "SEARCH").catch(() => ({ status: "FAILED" as const, reason: "ANALYZER_ERROR" }));
  if (reserved?.ok)
    await settleAiUsage(reserved.reservation.id, { outcome: read.status === "ANALYZED" ? "SUCCESS" : "PROVIDER_FAILED", providerCalls: calls.length, calls }).catch((error) => logger.error({ err: error, event: "vision_usage_settlement_failed" }, "Catalog photo usage settlement failed"));
  return read.status === "ANALYZED" ? printedOn(read.analysis) : undefined;
}

async function removeObjects(paths: string[]) {
  const storage = new ObjectStorageService();
  for (const path of paths) {
    try {
      const file = await storage.getObjectEntityFile(path);
      await file.delete({ ignoreNotFound: true });
    } catch {
      /* already gone */
    }
  }
}

export function summaryText(view: CatalogImportView) {
  const updates = view.items.filter((item) => item.update);
  const pending = view.items.filter((item) => item.state === "PENDING" && !item.update);
  if (updates.length) {
    const prices = updates.filter((item) => item.update!.price).length;
    const out = updates.filter((item) => item.update!.stock?.to === 0).length;
    const same = view.notes.find((note) => note.code === "ROWS_UNCHANGED")?.count ?? 0;
    const said = [prices && `${prices} يتغير سعره`, out && `${out} نفد`, same && `${same} بلا تغيير`].filter(Boolean).join("، ");
    return [
      `قرأتُ «${view.fileName}»: فيه ${updates.length} من منتجاتك يحتاج تحديثًا${said ? ` (${said})` : ""}.`,
      "راجع الأرقام قبل وبعد ثم اضغط «حدّث الكل». لن يتغير شيء قبل ذلك.",
      pending.length ? `وفيه ${pending.length} ليس عندك، تجده تحتها كمنتجات جديدة للمراجعة.` : "",
    ].filter(Boolean).join(" ");
  }
  const ready = pending.filter((item) => !item.blockers.length).length;
  const unclear = pending.length - ready;
  const duplicates = pending.filter((item) => item.duplicate).length;
  return [
    `قرأتُ «${view.fileName}» (${view.pageCount} ${/\.(?:xlsx|csv)$/i.test(view.fileName) ? "ورقة" : view.pageCount === 1 ? "صفحة" : "صفحات"}) ووجدتُ ${pending.length} منتجًا.`,
    ready ? `${ready} جاهز للنشر.` : "",
    unclear ? `${unclear} يحتاج منك توضيحًا أو إكمالًا قبل النشر (سعر أو عملة أو تصنيف أو منطقة أو وصف).` : "",
    duplicates ? `${duplicates} يشبه منتجًا لديك أو مكررًا في الملف؛ لم أدمج شيئًا، راجعه.` : "",
    "راجع بطاقات المنتجات وعدّل ما يلزم. لن يُنشر أي منتج قبل موافقتك الصريحة، وما توافق عليه يُنشر في متجرك ويظهر للمشترين.",
  ].filter(Boolean).join(" ");
}

async function writeConversation(tx: any, conversationId: string, view: CatalogImportView, fileName: string) {
  const now = Date.now();
  await tx.insert(messages).values({
    id: randomUUID(),
    conversationId,
    senderId: null,
    actor: "USER",
    contentType: "TEXT",
    body: `📄 ${fileName}`,
    metadata: { catalogImportId: view.id, attachment: "PDF" },
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });
  const [assistant] = await tx
    .insert(messages)
    .values({
      id: randomUUID(),
      conversationId,
      senderId: null,
      actor: "ASSISTANT",
      contentType: "TEXT",
      body: summaryText(view),
      metadata: { catalogImportId: view.id },
      createdAt: new Date(now + 1),
      updatedAt: new Date(now + 1),
    })
    .returning();
  await tx.insert(aiUiBlocks).values({
    id: randomUUID(),
    conversationId,
    messageId: assistant.id,
    blockType: "SURFACE",
    version: 1,
    // The conversation's block shape (resultSetId + listings) with no listings: the card reads the
    // live import by id, so the block holds no product data of its own.
    payload: { surface: CATALOG_IMPORT_SURFACE, importId: view.id, resultSetId: view.id, listings: [] },
    ordinal: 0,
  });
  await tx.update(conversations).set({ updatedAt: new Date(now + 1) }).where(eq(conversations.id, conversationId));
}

// ─── Events ─────────────────────────────────────────────────────────────────────────────────────

const PRICE_ISSUES = ["MISSING_PRICE", "PRICE_ON_REQUEST", "MULTIPLE_PRICES", "CURRENCY_UNCLEAR", "AMBIGUOUS_NUMBER"];

export async function applyCatalogImportEvent(input: { id: string; ownerId: string; market: Market; event: unknown }) {
  const event = CatalogImportEvent.parse(input.event);
  const { market, ownerId } = input;
  const removeAfter: string[] = [];
  // Photos this approval sealed, by intent: resolved once the transaction is over, whatever its outcome.
  const intents: string[] = [];
  const result = await db.transaction(async (tx) => {
    const row = await ownedImport(input.id, ownerId, market.id, tx, true);
    if (row.status !== "REVIEW") throw failure(409, "CATALOG_IMPORT_CLOSED", "انتهت مراجعة هذا الملف");
    if (event.revision !== row.revision) throw failure(409, "CATALOG_IMPORT_STALE", "تغيّرت المراجعة منذ آخر عرض. حدّث البطاقة ثم أعد المحاولة.");
    const items = structuredClone(row.items as StoredItem[]);
    const find = (itemId: string) => {
      const item = items.find((candidate) => candidate.id === itemId);
      if (!item) throw failure(404, "CATALOG_ITEM_NOT_FOUND", "المنتج غير موجود في هذا الملف");
      if (item.state === "SAVED") throw failure(409, "CATALOG_ITEM_SAVED", "حُفظ هذا المنتج مسودة؛ عدّله من منتجاتك");
      if (item.state === "UPDATED") throw failure(409, "CATALOG_ITEM_UPDATED", "حُدّث هذا المنتج؛ عدّله من منتجاتك");
      if (item.state === "PUBLISHED") throw failure(409, "CATALOG_ITEM_PUBLISHED", "نُشر هذا المنتج؛ عدّله من منتجاتك");
      return item;
    };
    const category = async (categoryId: string) => {
      const row = await resolveMarketplaceCategory(categoryId, undefined, tx);
      if (!row) throw failure(400, "CATALOG_CATEGORY_INVALID", "التصنيف غير صالح أو غير نشط");
      return { id: row.id, label: row.label };
    };
    let status: Row["status"] = "REVIEW";
    let report: CatalogImportReport | undefined;
    switch (event.type) {
      case "EDIT": {
        const item = find(event.itemId);
        const { patch } = event;
        if (patch.name !== undefined) item.name = patch.name;
        if (patch.description !== undefined) {
          if (patch.description) item.description = patch.description;
          else delete item.description;
        }
        if (patch.price) {
          item.price = { raw: item.price?.raw ?? "", amount: patch.price.amount, currency: patch.price.currency };
          item.issues = item.issues.filter((issue) => !PRICE_ISSUES.includes(issue));
          // A product with its own price no longer takes it from a priced size list.
          item.options = item.options.map((group) => ({ ...group, pricedVariants: undefined }));
        }
        if (patch.options) item.options = patch.options;
        if (patch.categoryId) item.category = await category(patch.categoryId);
        if (patch.area) item.area = patch.area;
        if (patch.fulfilmentType) item.fulfilmentType = patch.fulfilmentType;
        if (patch.withoutWholesale && item.trade) {
          delete item.trade.tiers;
          delete item.trade.minOrder;
        }
        if (patch.removeImage && item.imagePath) {
          removeAfter.push(item.imagePath);
          delete item.sharedFrom;
          delete item.imagePath;
        }
        item.edited = true;
        break;
      }
      case "SET_DEFAULTS": {
        const { defaults } = event;
        const chosen = defaults.categoryId ? await category(defaults.categoryId) : undefined;
        for (const item of items) {
          if (item.state !== "PENDING" || item.current) continue;
          if (chosen) item.category = chosen;
          if (defaults.area) item.area = defaults.area;
          if (defaults.fulfilmentType) item.fulfilmentType = defaults.fulfilmentType;
        }
        break;
      }
      case "REMOVE":
        find(event.itemId).state = "REMOVED";
        break;
      case "RESTORE": {
        const item = find(event.itemId);
        if (item.state === "REMOVED") item.state = "PENDING";
        break;
      }
      case "SET_CURRENCY": {
        // Only fills what the document left open (no currency, or only "دينار"/"ريال"/"ليرة").
        const fill = (price?: CatalogImportPrice) => {
          if (price && !priceCurrency(price)) price.currency = event.currency;
        };
        for (const item of items) {
          if (item.state !== "PENDING") continue;
          fill(item.price);
          for (const group of item.options) for (const value of group.values) fill(value.price);
          if (item.issues.includes("CURRENCY_UNCLEAR")) item.issues = item.issues.filter((issue) => issue !== "CURRENCY_UNCLEAR");
        }
        break;
      }
      case "DISCARD":
        status = "DISCARDED";
        // Nothing was approved: the merchant's file and images are not kept.
        if (!items.some((item) => item.state === "SAVED" || item.state === "PUBLISHED")) removeAfter.push(row.sourceObjectPath);
        for (const item of items) if (item.imagePath && item.state !== "SAVED" && item.state !== "PUBLISHED") removeAfter.push(item.imagePath);
        break;
      case "APPLY_UPDATES": {
        report = await applyUpdates(tx, { items, market, ownerId, itemIds: event.itemIds });
        if (items.every((item) => item.state !== "PENDING")) status = "SAVED";
        break;
      }
      case "APPROVE": {
        report = await approve(tx, { row, items, market, ownerId, itemIds: event.itemIds, sharePhone: event.sharePhone === true, intents });
        if (items.every((item) => item.state !== "PENDING")) status = "SAVED";
        break;
      }
    }
    const [updated] = await tx
      .update(catalogImports)
      .set({ items, status, revision: row.revision + 1, ...(report ? { result: report } : {}), updatedAt: new Date() })
      .where(eq(catalogImports.id, row.id))
      .returning();
    return { view: catalogImportView(updated!, market), report };
  }).finally(async () => {
    // Committed or rolled back, the listing rows are now final: a photo whose row does not exist (a
    // refused product, or every product of a rolled-back approval) is made private and removed. If
    // this fails, the sweep resolves the same intents (retention.ts).
    if (intents.length)
      await resolvePublishIntents(intents, undefined, { settled: true }).catch((error) =>
        logger.warn({ err: error }, "Catalog import: publication intents left for the sweep"),
      );
  });
  if (removeAfter.length) await removeObjects(removeAfter);
  return result;
}

/** The one tap on a price-update file: each product in its own savepoint, through the ordinary listing edit. */
async function applyUpdates(tx: any, input: { items: StoredItem[]; market: Market; ownerId: string; itemIds: "ALL" | string[] }): Promise<CatalogImportReport> {
  const report: CatalogImportReport = { published: [], saved: [], updated: [], skipped: [] };
  const all = input.itemIds === "ALL";
  for (const item of input.items) {
    if (!item.current || item.state !== "PENDING" || (!all && !input.itemIds.includes(item.id))) continue;
    const { change, problem } = changeOf(item, item.current, input.market.currencyCode);
    if (problem || (all && isLarge(item.current.priceMinor, change.priceMinor))) {
      report.skipped.push({ itemId: item.id, name: item.name, reasons: [problem ?? "LARGE_CHANGE"] });
      continue;
    }
    try {
      await tx.transaction((one: any) => applyListingChange(one, { listingId: item.current!.listingId, ownerId: input.ownerId, market: input.market as Awaited<ReturnType<typeof marketFor>>, change }));
    } catch (error) {
      const refusal = error as { status?: number; message?: string };
      const message = refusal?.status && refusal.status < 500 && refusal.message ? refusal.message.slice(0, 300) : undefined;
      report.skipped.push({ itemId: item.id, name: item.name, reasons: [message ? "UPDATE_REFUSED" : "UPDATE_FAILED"], ...(message ? { message } : {}) });
      continue;
    }
    item.state = "UPDATED";
    item.listingId = item.current.listingId;
    report.updated!.push({ itemId: item.id, listingId: item.listingId, title: item.current.title });
  }
  return report;
}

async function approve(tx: any, input: { row: Row; items: StoredItem[]; market: Market; ownerId: string; itemIds: "ALL_VALID" | string[]; sharePhone: boolean; intents: string[] }): Promise<CatalogImportReport> {
  const { items, market, ownerId, row } = input;
  const all = input.itemIds === "ALL_VALID";
  const requested = all ? items.filter((item) => item.state === "PENDING" && !item.current).map((item) => item.id) : [...new Set(input.itemIds)];
  const report: CatalogImportReport = { published: [], saved: [], skipped: [] };
  currencyScale(market.currencyCode);
  // The listing authority takes the account row itself (as the seller form and the conversation do).
  const [actor] = await tx.select().from(users).where(eq(users.id, ownerId));
  if (!actor) throw failure(404, "CATALOG_IMPORT_NOT_FOUND", "الاستيراد غير موجود");
  for (const itemId of requested) {
    const item = items.find((candidate) => candidate.id === itemId);
    if (!item) {
      report.skipped.push({ itemId, name: "", reasons: ["NOT_FOUND"] });
      continue;
    }
    if (item.state !== "PENDING" || item.current) {
      report.skipped.push({ itemId, name: item.name, reasons: [item.state === "UPDATED" || item.current ? "POSSIBLE_DUPLICATE" : item.state === "PUBLISHED" ? "ALREADY_PUBLISHED" : item.state === "SAVED" ? "ALREADY_SAVED" : "REMOVED"] });
      continue;
    }
    const blockers = blockersOf(item, market);
    if (blockers.length) {
      report.skipped.push({ itemId, name: item.name, reasons: blockers });
      continue;
    }
    // «Publish all valid» never decides on a likely duplicate: the merchant picks it explicitly (RV-03).
    if (all && item.duplicate) {
      report.skipped.push({ itemId, name: item.name, reasons: ["POSSIBLE_DUPLICATE"] });
      continue;
    }
    const { baseMinor } = pricing(item, market);
    const { tiers, minOrder, stock: counted, barcode, sku, unit } = item.trade ?? {};
    // A file that does not state stock is published without a quantity limit; the merchant can set one later.
    const stock = counted ? { inventoryMode: "LIMITED" as const, availableQuantity: counted } : { inventoryMode: "UNLIMITED" as const, availableQuantity: null };
    const terms = { ...(tiers?.length ? { wholesaleTiers: tiers } : {}), ...(minOrder ? { minOrderQuantity: minOrder } : {}) };
    const codes = { ...(barcode ? { barcode } : {}), ...(sku ? { sku } : {}), ...(unit ? { unit } : {}) };
    const listingId = randomUUID();
    let photo: string | undefined;
    if (item.imagePath) {
      try {
        const storage = new ObjectStorageService();
        const file = await storage.getObjectEntityFile(item.imagePath);
        const [bytes] = (await file.download()) as [Buffer];
        const type = rasterType(bytes) ?? "image/png";
        const sealed = catalogPhotoSnapshotPath(ownerId, listingId, PHOTO_TYPES[type]);
        // The publication authority makes this photo public inside the savepoint, before the approval
        // commits. The intent is written first, so a rollback (or a crash) can always find and remove it.
        const intent = publishIntentPath(ownerId, row.id, listingId);
        await storage.saveObjectEntityFromBuffer(intent, Buffer.from(sealed), "text/plain");
        input.intents.push(intent);
        photo = await createPrivateListingPhotoSnapshot(ownerId, type, bytes, sealed);
      } catch {
        photo = undefined; // Kept as a draft; the report says the image was not kept.
      }
    }
    // Each product in its own savepoint: one that is refused leaves nothing behind, the others stand (RV-04).
    try {
      // A draft obeys the same text rule as a listing: no phone or link in the title or description.
      if (!photo && findListingContactText(`${item.name}\n${item.description ?? ""}`, market.id)) throw listingContactTextRefusal();
      await tx.transaction(async (one: any) => {
        // Internal persistence only: the draft row carries the 1B options and the import trace into
        // the publication authority's adoption path, and is published in this same savepoint.
        await one.insert(offers).values({
          id: listingId,
          sellerId: ownerId,
          marketId: market.id,
          status: "DRAFT",
          unitPriceMinor: baseMinor!,
          pricingMode: "FIXED",
          ...stock,
          data: {
            title: item.name,
            description: item.description ?? "",
            category: item.category!.label,
            categoryId: item.category!.id,
            attributes: {},
            pricingMode: "FIXED",
            ...(photo ? { imageUrl: photo, imageUrls: [] } : {}),
            // A draft keeps what the merchant already confirmed, so finishing it needs only a photo.
            ...(photo ? {} : { area: item.area, fulfilmentType: item.fulfilmentType, ...(input.sharePhone ? { contactSharing: { phone: true, whatsapp: false } } : {}) }),
            ...terms,
            rating: 0,
            reviewCount: 0,
            catalogImport: { importId: row.id, itemId: item.id, page: item.source.page, ...(item.section ? { section: item.section } : {}), ...codes },
          },
        });
        if (item.options.length) await setListingOptions({ listingId, ownerId, marketId: market.id, options: optionsInput(item, market, baseMinor!) }, one);
        // Owner decision: publication needs a real photo. A product without one is kept as the
        // merchant's draft (exact price, options, import trace); they add a photo and publish it.
        if (!photo) return;
        await createListingForActor(
          actor,
          {
            title: item.name,
            description: item.description ?? "",
            category: item.category!.label,
            categoryId: item.category!.id,
            area: item.area,
            attributes: {},
            unitPrice: minorToDecimal(baseMinor!, market.currencyCode),
            pricingMode: "FIXED",
            ...stock,
            ...terms,
            fulfilmentType: item.fulfilmentType,
            imageUrl: photo ?? "",
            imageUrls: [],
            contactPhone: null,
            // Publication shows the merchant's phone only with their consent, given on this approval;
            // without it the listing authority refuses and the item is reported, not published.
            ...(input.sharePhone ? { contactSharing: { phone: true, whatsapp: false } } : {}),
          },
          listingId,
          { tx: one },
        );
      });
    } catch (error) {
      const refusal = error as { name?: string; status?: number; message?: string };
      const message =
        refusal?.name === "ZodError"
          ? "بيانات المنتج لا تطابق شروط العرض (الاسم أو الوصف أو السعر)."
          : refusal?.status && refusal.status < 500 && typeof refusal.message === "string"
            ? refusal.message.slice(0, 300)
            : undefined;
      report.skipped.push({ itemId, name: item.name, reasons: [message ? "PUBLISH_REFUSED" : "PUBLISH_FAILED"], ...(message ? { message } : {}) });
      continue;
    }
    item.listingId = listingId;
    if (!photo) {
      item.state = "SAVED";
      report.saved.push({ itemId: item.id, listingId, title: item.name });
      if (item.imagePath) report.skipped.push({ itemId: item.id, name: item.name, reasons: ["IMAGE_NOT_KEPT"] });
      continue;
    }
    item.state = "PUBLISHED";
    report.published.push({ itemId: item.id, listingId, title: item.name });
  }
  return report;
}
