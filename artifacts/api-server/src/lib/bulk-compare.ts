/**
 * Bulk price comparison across suppliers (item 8, DINAR_BULK_COMPARE). «قارن أسعار الجملة لـ 50 كرسي»: the same
 * search the buyer would run, then, per supplier, the unit price at that quantity from the seller's own wholesale
 * tiers, the total, the minimum they sell, and whether the stock covers it. Only published listings with a price;
 * the buyer's own listings and paid placements are left out, so the order is by price alone. No model call.
 */
import type { ListingRecord } from "./dinar-data";
import { searchMarketplaceListings } from "./marketplace-listings";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
export const bulkCompareOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_BULK_COMPARE?.trim().toLowerCase() === "true";

export type BulkQuote = { listingId: string; title: string; seller: string; area: string; unit: string; total: string; currency: string; tier: boolean; minimum: number; short: number | null; delivery: boolean };

const decimalsOf = (price: string) => price.split(".")[1]?.length ?? 0;
/** Pure: what one supplier charges for this many, by its own tiers; null when it shows no usable price. */
export function quoteAt(listing: Pick<ListingRecord, "id" | "title" | "sellerName" | "area" | "city" | "unitPrice" | "currency" | "offerSummary" | "inventoryMode" | "availableQuantity" | "reservedQuantity" | "fulfilmentType">, quantity: number): BulkQuote | null {
  if (!listing.unitPrice || !Number(listing.unitPrice)) return null;
  const tiers = [...(listing.offerSummary?.wholesaleTiers ?? [])].filter((tier) => tier.minQuantity <= quantity).sort((a, b) => b.minQuantity - a.minQuantity);
  const running = listing.offerSummary?.temporaryOffer && !listing.offerSummary.expired ? listing.offerSummary.temporaryOffer.price : null;
  const base = running && Number(running) < Number(listing.unitPrice) ? running : listing.unitPrice;
  const unit = tiers[0] && Number(tiers[0].unitPrice) < Number(base) ? tiers[0].unitPrice : base;
  const places = Math.max(decimalsOf(unit), decimalsOf(listing.unitPrice));
  const free = listing.inventoryMode === "LIMITED" && listing.availableQuantity !== null ? Math.max(0, listing.availableQuantity - listing.reservedQuantity) : null;
  return {
    listingId: listing.id, title: listing.title, seller: listing.sellerName, area: listing.area || listing.city || "",
    unit: Number(unit).toFixed(places), total: (Number(unit) * quantity).toFixed(places), currency: listing.currency,
    tier: unit === tiers[0]?.unitPrice, minimum: Math.max(1, listing.offerSummary?.minOrderQuantity ?? 1),
    short: free !== null && free < quantity ? free : null, delivery: listing.fulfilmentType === "DELIVERY",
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

export async function bulkCompare(input: { market: Market; viewerId: string; query: string; quantity: number }) {
  const found = await searchMarketplaceListings(input.market as never, { search: input.query, conversational: true, sponsoredPlacement: false, limit: 24, viewerId: input.viewerId });
  const listings = found.filter((listing) => listing.status === "PUBLISHED" && listing.sellerId !== input.viewerId && !listing.isSponsored);
  const quotes = listings.map((listing) => quoteAt(listing, input.quantity)).filter((quote): quote is BulkQuote => Boolean(quote));
  const sellerOf = new Map(listings.map((listing) => [listing.id, listing.sellerId]));
  return { ranked: rankQuotes(quotes, sellerOf, input.quantity).slice(0, 5), looked: listings.length, tradersOnly: listings.some((listing) => listing.offerSummary?.tradersOnly) };
}
