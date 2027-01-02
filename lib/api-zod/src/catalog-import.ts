/**
 * PDF-to-Product-Catalog contract (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md).
 *
 * A merchant's PDF becomes candidate products the merchant reviews in the conversation. Nothing is
 * published before the merchant's explicit APPROVE. Approved candidates become ordinary published
 * listings through the one listing publication authority (createListingForActor, every check it
 * runs), their options through the 1B options contract unchanged. Unapproved, ambiguous or removed
 * candidates are never listed. Items approved by an earlier version stay "SAVED" (drafts).
 */
import { z } from "zod";
import { OPTION_GROUP_KINDS } from "./product-options";

export const CATALOG_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
/** Price-list files: Excel first, then CSV (DINAR_SHEET_IMPORT). */
export const SHEET_IMPORT_TYPES = ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv"] as const;
/** A ZIP of photos, with or without the price list in it (DINAR_SHEET_PHOTOS). */
export const PHOTO_ZIP_TYPE = "application/zip";
export const PHOTO_ZIP_MAX_BYTES = 40 * 1024 * 1024;
export const CATALOG_IMPORT_SURFACE = "CATALOG_IMPORT" as const;

/** A decimal amount as printed (ASCII digits, "." as the decimal point). */
const Amount = z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

export const CatalogImportPrice = z.object({
  /** The price exactly as the document printed it (kept for the merchant; never re-parsed). */
  raw: z.string().max(80),
  /** "" when the printed number cannot be read without guessing. */
  amount: z.union([Amount, z.literal("")]),
  currency: Currency.optional(),
  currencyRaw: z.string().max(40).optional(),
});
export type CatalogImportPrice = z.infer<typeof CatalogImportPrice>;

export const CatalogImportOptionGroup = z.object({
  kind: z.enum(OPTION_GROUP_KINDS),
  label: z.string().max(40),
  selection: z.enum(["SINGLE", "MULTI"]),
  required: z.boolean(),
  /** The values carry the product's own prices (base price = the cheapest value). */
  pricedVariants: z.boolean().optional(),
  values: z.array(z.object({ label: text(60), price: CatalogImportPrice.optional() })).min(1).max(24),
});
export type CatalogImportOptionGroup = z.infer<typeof CatalogImportOptionGroup>;

/** Why an item cannot be saved yet (the merchant fixes it in the card, or removes the item). */
export const CATALOG_IMPORT_BLOCKERS = [
  "NAME_MISSING",
  "PRICE_MISSING",
  "PRICE_ON_REQUEST",
  "PRICE_UNREADABLE",
  "MULTIPLE_PRICES",
  "CURRENCY_UNCLEAR",
  "CURRENCY_MISMATCH",
  "OPTION_PRICE_UNCLEAR",
  "OPTIONS_DISABLED",
  "PRICE_TOO_HIGH",
  "OPTION_PRICE_TOO_HIGH",
  // Publication needs what a listing needs (the seller form's rules); the merchant sets them in the card.
  "CATEGORY_MISSING",
  "AREA_MISSING",
  "FULFILMENT_MISSING",
  "DESCRIPTION_TOO_SHORT",
  // A price list's own columns.
  "WHOLESALE_INVALID",
  "OUT_OF_STOCK",
] as const;

export const CATALOG_IMPORT_FULFILMENT = ["PICKUP", "DELIVERY", "DIGITAL", "SERVICE"] as const;
/** The listing contract's minimum description (CreateListingBody). */
export const CATALOG_IMPORT_DESCRIPTION_MIN = 10;
export type CatalogImportBlocker = (typeof CATALOG_IMPORT_BLOCKERS)[number];

/** What a supplier's price list states beyond a retail product. */
export const CatalogImportTrade = z.object({
  tiers: z.array(z.object({ minQuantity: z.number().int(), unitPrice: z.string() })).optional(),
  minOrder: z.number().int().optional(),
  stock: z.number().int().optional(),
  barcode: z.string().optional(),
  sku: z.string().optional(),
  unit: z.string().optional(),
});
export type CatalogImportTrade = z.infer<typeof CatalogImportTrade>;

/** One existing product against one row of a price-update file. Prices are decimals in the market currency. */
export const CatalogImportUpdate = z.object({
  title: z.string(),
  price: z.object({ from: z.string().nullable(), to: z.string() }).optional(),
  /** null = the listing states no stock. */
  stock: z.object({ from: z.number().int().nullable(), to: z.number().int() }).optional(),
  /** The file's quantity prices or minimum differ from the listing's. */
  terms: z.boolean().optional(),
  /** The price moves by more than half: applied only when the merchant picks this row. */
  large: z.boolean().optional(),
  problem: z.enum(["PRICE_UNREADABLE", "CURRENCY_UNCLEAR", "CURRENCY_MISMATCH", "WHOLESALE_INVALID"]).optional(),
});
export type CatalogImportUpdate = z.infer<typeof CatalogImportUpdate>;

export const CatalogImportItemView = z.object({
  id: z.string(),
  state: z.enum(["PENDING", "REMOVED", "SAVED", "PUBLISHED", "UPDATED"]),
  name: z.string(),
  description: z.string().optional(),
  section: z.string().optional(),
  price: CatalogImportPrice.optional(),
  options: z.array(CatalogImportOptionGroup),
  hasImage: z.boolean(),
  /** The photo is still being read from its link or copied. */
  photoPending: z.boolean().optional(),
  /** The photo or description came from the same barcode at another supplier. */
  shared: z.boolean().optional(),
  trade: CatalogImportTrade.optional(),
  category: z.object({ id: z.string(), label: z.string() }).optional(),
  area: z.string().optional(),
  fulfilmentType: z.enum(CATALOG_IMPORT_FULFILMENT).optional(),
  source: z.object({ page: z.number().int(), lines: z.array(z.string()) }),
  edited: z.boolean(),
  blockers: z.array(z.enum(CATALOG_IMPORT_BLOCKERS)),
  duplicate: z
    .union([
      z.object({ kind: z.literal("EXISTING"), listingId: z.string(), title: z.string() }),
      z.object({ kind: z.literal("IN_FILE"), itemId: z.string() }),
    ])
    .optional(),
  listingId: z.string().optional(),
  /** What this row changes on a product the merchant already has; such a row is never a new listing. */
  update: CatalogImportUpdate.optional(),
});
export type CatalogImportItemView = z.infer<typeof CatalogImportItemView>;

export const CatalogImportReport = z.object({
  /** Published listings (live in discovery and shopping). */
  published: z.array(z.object({ itemId: z.string(), listingId: z.string(), title: z.string() })).default([]),
  /** Drafts saved by the earlier version of this feature (read-only history). */
  saved: z.array(z.object({ itemId: z.string(), listingId: z.string(), title: z.string() })).default([]),
  /** `message` is the listing authority's own refusal when publication was refused (nothing was kept). */
  /** Existing products whose price, stock or terms this file changed. */
  updated: z.array(z.object({ itemId: z.string(), listingId: z.string(), title: z.string() })).optional(),
  skipped: z.array(z.object({ itemId: z.string(), name: z.string(), reasons: z.array(z.string()), message: z.string().optional() })),
});
export type CatalogImportReport = z.infer<typeof CatalogImportReport>;

export const CatalogImportView = z.object({
  id: z.string(),
  status: z.enum(["REVIEW", "SAVED", "DISCARDED"]),
  revision: z.number().int(),
  fileName: z.string(),
  pageCount: z.number().int(),
  marketCurrency: Currency,
  notes: z.array(z.object({ code: z.string(), page: z.number().optional(), text: z.string().optional(), count: z.number().optional() })),
  items: z.array(CatalogImportItemView),
  /** The card may offer to add photos (DINAR_SHEET_PHOTOS). */
  photos: z.boolean().optional(),
  lastReport: CatalogImportReport.optional(),
});
export type CatalogImportView = z.infer<typeof CatalogImportView>;

/** What became of photos sent for a file under review. */
export const CatalogPhotoResult = z.object({
  view: CatalogImportView,
  placed: z.array(z.object({ itemId: z.string(), name: z.string() })),
  unmatched: z.array(z.string()),
  /** One photo that fits no row clearly: the rows it may be, best first. */
  close: z.array(z.string()).optional(),
});
export type CatalogPhotoResult = z.infer<typeof CatalogPhotoResult>;

/** Merchant edits: every field optional; a price edit replaces the printed price. */
export const CatalogImportItemPatch = z
  .object({
    name: text(120).optional(),
    description: z.string().trim().max(2000).optional(),
    price: z.object({ amount: Amount, currency: Currency }).optional(),
    options: z.array(CatalogImportOptionGroup).max(8).optional(),
    categoryId: z.string().trim().min(1).max(80).optional(),
    area: text(100).optional(),
    fulfilmentType: z.enum(CATALOG_IMPORT_FULFILMENT).optional(),
    /** Drops the photo found in the PDF (the product is published without it). */
    removeImage: z.literal(true).optional(),
    /** Publishes the product at its unit price only, without the file's quantity prices and minimum. */
    withoutWholesale: z.literal(true).optional(),
  })
  .strict();

/** Publication settings for every pending item at once (an item's own edit can still differ). */
export const CatalogImportDefaults = z
  .object({
    categoryId: z.string().trim().min(1).max(80).optional(),
    area: text(100).optional(),
    fulfilmentType: z.enum(CATALOG_IMPORT_FULFILMENT).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

export const CatalogImportEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("EDIT"), revision: z.number().int().min(0), itemId: z.string().max(40), patch: CatalogImportItemPatch }).strict(),
  z.object({ type: z.literal("REMOVE"), revision: z.number().int().min(0), itemId: z.string().max(40) }).strict(),
  z.object({ type: z.literal("RESTORE"), revision: z.number().int().min(0), itemId: z.string().max(40) }).strict(),
  /** One currency for every item that printed none or only "دينار"/"ريال"/"ليرة". */
  z.object({ type: z.literal("SET_CURRENCY"), revision: z.number().int().min(0), currency: Currency }).strict(),
  z.object({ type: z.literal("SET_DEFAULTS"), revision: z.number().int().min(0), defaults: CatalogImportDefaults }).strict(),
  /** The merchant's explicit approval: the chosen items are published. */
  z.object({ type: z.literal("APPROVE"), revision: z.number().int().min(0), itemIds: z.union([z.literal("ALL_VALID"), z.array(z.string().max(40)).min(1).max(500)]), /** The merchant's explicit consent to show their phone on these products (contact-first publication). */ sharePhone: z.literal(true).optional() }).strict(),
  /** The merchant's one tap on a price-update file; "ALL" leaves out the large changes. */
  z.object({ type: z.literal("APPLY_UPDATES"), revision: z.number().int().min(0), itemIds: z.union([z.literal("ALL"), z.array(z.string().max(40)).min(1).max(500)]) }).strict(),
  z.object({ type: z.literal("DISCARD"), revision: z.number().int().min(0) }).strict(),
]);
export type CatalogImportEvent = z.infer<typeof CatalogImportEvent>;
