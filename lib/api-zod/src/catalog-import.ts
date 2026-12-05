/**
 * PDF-to-Product-Catalog contract (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md).
 *
 * A merchant's PDF becomes candidate products the merchant reviews in the conversation. Nothing is
 * saved before an explicit APPROVE; approved candidates become DRAFT listings (never published) and
 * their options go through the 1B options contract unchanged.
 */
import { z } from "zod";
import { OPTION_GROUP_KINDS } from "./product-options";

export const CATALOG_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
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
] as const;
export type CatalogImportBlocker = (typeof CATALOG_IMPORT_BLOCKERS)[number];

export const CatalogImportItemView = z.object({
  id: z.string(),
  state: z.enum(["PENDING", "REMOVED", "SAVED"]),
  name: z.string(),
  description: z.string().optional(),
  section: z.string().optional(),
  price: CatalogImportPrice.optional(),
  options: z.array(CatalogImportOptionGroup),
  hasImage: z.boolean(),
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
});
export type CatalogImportItemView = z.infer<typeof CatalogImportItemView>;

export const CatalogImportReport = z.object({
  saved: z.array(z.object({ itemId: z.string(), listingId: z.string(), title: z.string() })),
  skipped: z.array(z.object({ itemId: z.string(), name: z.string(), reasons: z.array(z.string()) })),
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
  lastReport: CatalogImportReport.optional(),
});
export type CatalogImportView = z.infer<typeof CatalogImportView>;

/** Merchant edits: every field optional; a price edit replaces the printed price. */
export const CatalogImportItemPatch = z
  .object({
    name: text(120).optional(),
    description: z.string().trim().max(2000).optional(),
    price: z.object({ amount: Amount, currency: Currency }).optional(),
    options: z.array(CatalogImportOptionGroup).max(8).optional(),
  })
  .strict();

export const CatalogImportEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("EDIT"), revision: z.number().int().min(0), itemId: z.string().max(40), patch: CatalogImportItemPatch }).strict(),
  z.object({ type: z.literal("REMOVE"), revision: z.number().int().min(0), itemId: z.string().max(40) }).strict(),
  z.object({ type: z.literal("RESTORE"), revision: z.number().int().min(0), itemId: z.string().max(40) }).strict(),
  /** One currency for every item that printed none or only "دينار"/"ريال"/"ليرة". */
  z.object({ type: z.literal("SET_CURRENCY"), revision: z.number().int().min(0), currency: Currency }).strict(),
  z.object({ type: z.literal("APPROVE"), revision: z.number().int().min(0), itemIds: z.union([z.literal("ALL_VALID"), z.array(z.string().max(40)).min(1).max(500)]) }).strict(),
  z.object({ type: z.literal("DISCARD"), revision: z.number().int().min(0) }).strict(),
]);
export type CatalogImportEvent = z.infer<typeof CatalogImportEvent>;
