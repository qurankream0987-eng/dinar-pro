/**
 * Bulk price comparison across suppliers (item 8, DINAR_BULK_COMPARE). «قارن أسعار الجملة لـ 50 كرسي»: the same
 * search the buyer would run, then, per supplier, the unit price at that quantity from the seller's own wholesale
 * tiers, the total, the minimum they sell, and whether the stock covers it. Only published listings with a price;
 * the buyer's own listings and paid placements are left out, so the order is by price alone. No model call.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import type { ListingRecord } from "./dinar-data";
import { listing as listingRecord, offerRowsByIds, searchMarketplaceListings } from "./marketplace-listings";
import { listingReachable, publicListingGate } from "./public-listing";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
export const bulkCompareOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_BULK_COMPARE?.trim().toLowerCase() === "true";

/**
 * Wholesale network, step 4 (DINAR_SUPPLIER_COMPARE, off by default, needs the switch above): the unit
 * word is not part of the product's name, the same barcode finds the same product under another title,
 * and a seller who did not state a stock is said to have not stated it.
 */
export const supplierCompareOn = (env: NodeJS.ProcessEnv = process.env) => bulkCompareOn(env) && env.DINAR_SUPPLIER_COMPARE?.trim().toLowerCase() === "true";

export type BulkQuote = { listingId: string; title: string; seller: string; area: string; unit: string; total: string; currency: string; tier: boolean; minimum: number; short: number | null; delivery: boolean; stockUnstated?: true; barcode?: string };

const decimalsOf = (price: string) => price.split(".")[1]?.length ?? 0;
/** Pure: what one supplier charges for this many, by its own tiers; null when it shows no usable price. */
export function quoteAt(listing: Pick<ListingRecord, "id" | "title" | "sellerName" | "area" | "city" | "unitPrice" | "currency" | "offerSummary" | "inventoryMode" | "availableQuantity" | "reservedQuantity" | "fulfilmentType">, quantity: number): BulkQuote | null {
  if (!listing.unitPrice || !Number(listing.unitPrice)) return null;
  const tiers = [...(listing.offerSummary?.wholesaleTiers ?? [])].filter((tier) => tier.minQuantity <= quantity).sort((a, b) => b.minQuantity - a.minQuantity);
  const running = listing.offerSummary?.temporaryOffer && !listing.offerSummary.expired ? listing.offerSummary.temporaryOffer.price : null;
  const base = running && Number(running) < Number(listing.unitPrice) ? running : listing.unitPrice;
  // The cheapest price reached, as the order charges it (unitPriceAt in wholesale-orders.ts).
  const best = tiers.reduce<(typeof tiers)[number] | undefined>((held, tier) => (held && Number(held.unitPrice) <= Number(tier.unitPrice) ? held : tier), undefined);
  const unit = best && Number(best.unitPrice) < Number(base) ? best.unitPrice : base;
  const places = Math.max(decimalsOf(unit), decimalsOf(listing.unitPrice));
  const free = listing.inventoryMode === "LIMITED" && listing.availableQuantity !== null ? Math.max(0, listing.availableQuantity - listing.reservedQuantity) : null;
  return {
    listingId: listing.id, title: listing.title, seller: listing.sellerName, area: listing.area || listing.city || "",
    unit: Number(unit).toFixed(places), total: (Number(unit) * quantity).toFixed(places), currency: listing.currency,
    tier: unit === best?.unitPrice, minimum: Math.max(1, listing.offerSummary?.minOrderQuantity ?? 1),
    short: free !== null && free < quantity ? free : null, delivery: listing.fulfilmentType === "DELIVERY",
    ...(free === null ? { stockUnstated: true as const } : {}),
  };
}

/** Pure: one line per supplier (their cheapest listing); those who can supply this many first, then by total. */
export function rankQuotes(quotes: BulkQuote[], sellerOf: Map<string, string>, quantity: number): BulkQuote[] {
  const best = new Map<string, BulkQuote>();
  for (const quote of quotes) {
    const seller = sellerOf.get(quote.listingId) ?? quote.seller;
    const held = best.get(seller);
    if (!held || Number(quote.total) < Number(held.total)) best.set(seller, quote);
  }
  const cannot = (quote: BulkQuote) => Number(quote.short !== null || quote.minimum > quantity);
  return [...best.values()].sort((a, b) => cannot(a) - cannot(b) || Number(a.total) - Number(b.total));
}

const BARCODE = sql<string>`${offers.data} #>> '{catalogImport,barcode}'`;
/** Every public listing with a barcode one of these has (or the one asked for), under whatever title. */
async function sameProduct(market: Market, listingIds: string[], code: string | null): Promise<{ record: ListingRecord; barcode: string }[]> {
  const published = and(eq(offers.marketId, market.id), eq(offers.status, "PUBLISHED"));
  const codes = code
    ? [code]
    : listingIds.length
      ? [...new Set((await db.select({ barcode: BARCODE }).from(offers).where(and(published, inArray(offers.id, listingIds), sql`${BARCODE} is not null`))).map((row) => row.barcode))]
      : [];
  if (!codes.length) return [];
  const rows = await db.select({ id: offers.id, barcode: BARCODE }).from(offers).where(and(published, inArray(BARCODE, codes))).limit(60);
  const [records, isPublic] = await Promise.all([offerRowsByIds(market.id, rows.map((row) => row.id)), publicListingGate(market)]);
  const barcodeOf = new Map(rows.map((row) => [row.id, row.barcode]));
  return records
    .filter((row) => listingReachable(row, market) && isPublic(row))
    .map((row) => ({ record: listingRecord(row.offer, row.seller, market), barcode: barcodeOf.get(row.offer.id)! }));
}

export async function bulkCompare(input: { market: Market; viewerId: string; query: string; quantity: number }) {
  const suppliers = supplierCompareOn();
  const code = suppliers && /^\d{8,14}$/.test(input.query) ? input.query : null;
  const found = code ? [] : await searchMarketplaceListings(input.market as never, { search: input.query, conversational: true, sponsoredPlacement: false, limit: 24, viewerId: input.viewerId });
  const barcodes = new Map<string, string>();
  if (suppliers) for (const same of await sameProduct(input.market, found.map((listing) => listing.id), code)) {
    barcodes.set(same.record.id, same.barcode);
    if (!found.some((listing) => listing.id === same.record.id)) found.push(same.record);
  }
  const listings = found.filter((listing) => listing.status === "PUBLISHED" && listing.sellerId !== input.viewerId && !listing.isSponsored);
  const quotes = listings.map((listing) => quoteAt(listing, input.quantity)).filter((quote): quote is BulkQuote => Boolean(quote))
    .map((quote) => (barcodes.has(quote.listingId) ? { ...quote, barcode: barcodes.get(quote.listingId)! } : quote));
  const sellerOf = new Map(listings.map((listing) => [listing.id, listing.sellerId]));
  return { ranked: rankQuotes(quotes, sellerOf, input.quantity).slice(0, 5), looked: listings.length, tradersOnly: listings.some((listing) => listing.offerSummary?.tradersOnly) };
}
