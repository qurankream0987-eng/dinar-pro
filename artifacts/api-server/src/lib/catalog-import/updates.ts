/**
 * A file of new prices or quantities for products the supplier already has (DINAR_SHEET_UPDATE).
 *
 * A row is matched to one of the supplier's own listings by barcode, then by their own code, then by the
 * exact title; never to anyone else's. What would change is shown as before and after, and one tap applies
 * it through the same listing authority as an edit by hand. A price that moves by more than half is left
 * for the merchant to pick: a carton price in a piece's row looks exactly like that. A stock of 0 pauses
 * the product, and only a product paused that way comes back by itself when a file states stock again.
 * No model call.
 */
import { eq } from "drizzle-orm";
import { offers } from "@workspace/db";
import { currencyScale, decimalToMinor, minorToDecimal } from "@workspace/global";
import type { CatalogImportPrice, CatalogImportTrade, CatalogImportUpdate } from "@workspace/api-zod/catalog-import";
import { buildListingUpdateBody, changeOwnedListingStatus, updateOwnedListing } from "../listing-management";
import { wholesaleTermsProblem } from "../offer-metadata";
import type { marketFor } from "../markets";

type FullMarket = Awaited<ReturnType<typeof marketFor>>;
type Tier = { minQuantity: number; unitPrice: string };
/** The listing as it was when the file was read; the change is shown against it. */
export type KnownListing = { listingId: string; title: string; barcode?: string; sku?: string; priceMinor: number | null; stock: number | null; paused?: true; tiers: Tier[]; minOrder?: number };

type OfferRow = Pick<typeof offers.$inferSelect, "id" | "status" | "unitPriceMinor" | "inventoryMode" | "availableQuantity"> & { data: Record<string, any> };
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

export function knownListing(row: OfferRow): KnownListing {
  const trace = (row.data.catalogImport ?? {}) as Record<string, unknown>;
  const barcode = text(trace.barcode);
  const sku = text(trace.sku);
  return {
    listingId: row.id,
    title: String(row.data.title ?? ""),
    ...(barcode ? { barcode } : {}),
    ...(sku ? { sku } : {}),
    priceMinor: row.unitPriceMinor,
    stock: row.inventoryMode === "LIMITED" ? row.availableQuantity : null,
    ...(trace.soldOutByFile === true ? { paused: true as const } : {}),
    tiers: Array.isArray(row.data.wholesaleTiers) ? (row.data.wholesaleTiers as Tier[]) : [],
    ...(typeof row.data.minOrderQuantity === "number" ? { minOrder: row.data.minOrderQuantity } : {}),
  };
}

/** Finds the one listing a row means. Two listings that answer equally well are no answer. */
export function listingFinder(known: KnownListing[], normalize: (title: string) => string) {
  const index = (key: (one: KnownListing) => string | undefined) => {
    const map = new Map<string, KnownListing | null>();
    for (const one of known) {
      const value = key(one);
      if (value) map.set(value, map.has(value) ? null : one);
    }
    return map;
  };
  const code = (value: string) => value.toLowerCase();
  const byBarcode = index((one) => one.barcode);
  const bySku = index((one) => one.sku && code(one.sku));
  const byTitle = index((one) => normalize(one.title));
  return (row: { name: string; barcode?: string; sku?: string }): KnownListing | undefined => {
    const sure = (row.barcode && byBarcode.get(row.barcode)) || (row.sku && bySku.get(code(row.sku))) || undefined;
    if (sure) return sure;
    const title = normalize(row.name);
    const same = title ? byTitle.get(title) : undefined;
    // The same words with another barcode is another product (a second size, say).
    return same && !(row.barcode && same.barcode) ? same : undefined;
  };
}

type FileRow = { price?: CatalogImportPrice; trade?: CatalogImportTrade; issues?: string[] };
export type Change = { priceMinor?: number; stock?: number; tiers?: Tier[]; minOrder?: number };

const FAMILY = new Set(["DINAR", "RIYAL", "LIRA"]);
const minorOf = (amount: string, currency: string) => {
  try {
    return decimalToMinor(amount, currency);
  } catch {
    return undefined;
  }
};
const tierKey = (tiers: Tier[], currency: string) => JSON.stringify(tiers.map((tier) => [tier.minQuantity, minorOf(tier.unitPrice, currency)]).sort((a, b) => a[0]! - b[0]!));

/** What the row asks to change on the listing, and why it cannot yet; an empty change means the two already agree. */
export function changeOf(row: FileRow, known: KnownListing, currencyCode: string): { change: Change; problem?: CatalogImportUpdate["problem"] } {
  const change: Change = {};
  let problem: CatalogImportUpdate["problem"];
  const { price, trade } = row;
  const minor = price?.amount ? minorOf(price.amount, currencyCode) : undefined;
  if (row.issues?.some((issue) => issue === "MULTIPLE_PRICES" || issue === "AMBIGUOUS_NUMBER") || (price && (minor === undefined || minor < 1 || minor > 2_147_483_647))) problem = "PRICE_UNREADABLE";
  else if (minor !== undefined && minor !== known.priceMinor) change.priceMinor = minor;
  if (trade?.stock !== undefined && (trade.stock === 0 ? !known.paused : trade.stock !== known.stock || known.paused)) change.stock = trade.stock;
  if (trade?.tiers?.length && tierKey(trade.tiers, currencyCode) !== tierKey(known.tiers, currencyCode)) change.tiers = trade.tiers;
  if (trade?.minOrder !== undefined && trade.minOrder !== known.minOrder) change.minOrder = trade.minOrder;
  if (!problem && price && (change.priceMinor !== undefined || change.tiers)) {
    if (!price.currency || FAMILY.has(price.currency)) problem = "CURRENCY_UNCLEAR";
    else if (price.currency !== currencyCode) problem = "CURRENCY_MISMATCH";
  }
  const base = change.priceMinor ?? known.priceMinor;
  if (!problem && (change.tiers || change.minOrder) && base !== null && wholesaleTermsProblem({ tiers: change.tiers, minOrderQuantity: change.minOrder, pricingMode: "FIXED", unitPriceMinor: base, scale: currencyScale(currencyCode) }))
    problem = "WHOLESALE_INVALID";
  return { change, ...(problem ? { problem } : {}) };
}

export const isLarge = (from: number | null, to: number | undefined) => from !== null && from > 0 && to !== undefined && Math.abs(to - from) / from > 0.5;

export function updateView(row: FileRow, known: KnownListing, currencyCode: string): CatalogImportUpdate {
  const { change, problem } = changeOf(row, known, currencyCode);
  return {
    title: known.title,
    ...(change.priceMinor !== undefined ? { price: { from: known.priceMinor === null ? null : minorToDecimal(known.priceMinor, currencyCode), to: minorToDecimal(change.priceMinor, currencyCode) } } : {}),
    ...(change.stock !== undefined ? { stock: { from: known.paused ? 0 : known.stock, to: change.stock } } : {}),
    ...(change.tiers || change.minOrder !== undefined ? { terms: true } : {}),
    ...(isLarge(known.priceMinor, change.priceMinor) ? { large: true } : {}),
    ...(problem ? { problem } : {}),
  };
}

/** Applies one change to the supplier's own listing, inside the caller's savepoint. */
export async function applyListingChange(tx: any, input: { listingId: string; ownerId: string; market: FullMarket; change: Change; source?: "PROVIDER" }) {
  const { listingId, ownerId, market, change } = input;
  const [row] = await tx.select().from(offers).where(eq(offers.id, listingId)).for("update");
  if (!row || row.sellerId !== ownerId || row.marketId !== market.id) throw Object.assign(new Error("العرض غير موجود"), { status: 404 });
  const stock = change.stock ? { inventoryMode: "LIMITED" as const, availableQuantity: change.stock } : {};
  const terms = { ...(change.tiers ? { wholesaleTiers: change.tiers } : {}), ...(change.minOrder ? { minOrderQuantity: change.minOrder } : {}) };
  const mark = async (soldOut: boolean) => {
    const [now] = await tx.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
    const { soldOutByFile: _old, ...trace } = (now.data.catalogImport ?? {}) as Record<string, unknown>;
    await tx.update(offers).set({ data: { ...now.data, catalogImport: { ...trace, ...(soldOut ? { soldOutByFile: true } : {}) } } }).where(eq(offers.id, listingId));
  };
  if (row.status === "DRAFT") {
    // Not public yet: every rule is checked when it is published.
    await tx
      .update(offers)
      .set({ ...(change.priceMinor !== undefined ? { unitPriceMinor: change.priceMinor } : {}), ...stock, data: { ...row.data, ...terms }, updatedAt: new Date() })
      .where(eq(offers.id, listingId));
    return;
  }
  if (change.priceMinor !== undefined || change.stock || change.tiers || change.minOrder)
    await updateOwnedListing(
      {
        listingId,
        ownerId,
        market,
        body: { ...buildListingUpdateBody(row, market), ...(change.priceMinor !== undefined ? { unitPrice: minorToDecimal(change.priceMinor, market.currencyCode) } : {}), ...stock, ...terms },
        ...(input.source ? { source: input.source } : {}),
      },
      tx,
    );
  if (change.stock === 0 && row.status === "PUBLISHED") {
    await changeOwnedListingStatus({ listingId, ownerId, market, action: "PAUSE" }, tx);
    await mark(true);
  } else if (change.stock && row.data.catalogImport?.soldOutByFile === true) {
    await mark(false);
    if (row.status === "PAUSED") await changeOwnedListingStatus({ listingId, ownerId, market, action: "RESUME" }, tx);
  }
}
