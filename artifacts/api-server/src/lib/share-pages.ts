/**
 * What a shared product or store link says about itself before any JavaScript runs: the title, the
 * description and the photo a chat app shows with the link. Only what the public page itself shows, read
 * in the item's own market. Undefined: no such public page (404).
 */
import { eq } from "drizzle-orm";
import { db, markets, offers } from "@workspace/db";
import { businessPublicListingIds, publicStore, storeMarketId } from "./business-catalog";
import { assertMarketLegalCapability } from "./d16-readiness";
import { listing, offerRowsByIds, searchMarketplaceListings } from "./marketplace-listings";
import { isMarketAvailable, resolveMarket } from "./markets";
import { listingPublic, listingReachable } from "./public-listing";

export type SharePage = { title: string; description: string; imagePath?: string; marketId: string };

async function openMarket(marketId: string | undefined) {
  if (!marketId) return undefined;
  const [row] = await db.select().from(markets).where(eq(markets.id, marketId));
  const market = row && (await resolveMarket(row));
  if (!market || !isMarketAvailable(market)) return undefined;
  const allowed = await assertMarketLegalCapability(market.id, "BROWSING").then(() => true, () => false);
  return allowed ? market : undefined;
}

const line = (parts: (string | undefined | null | false)[]) =>
  parts.filter(Boolean).join(" · ").replace(/\s+/gu, " ").trim().slice(0, 200);
const photo = (path: string | undefined) => (path?.startsWith("/objects/") ? `/api/storage${path}` : undefined);

export async function sharePage(kind: "listings" | "business", id: string): Promise<SharePage | undefined> {
  if (kind === "listings") {
    const [found] = await db.select({ marketId: offers.marketId }).from(offers).where(eq(offers.id, id));
    const market = await openMarket(found?.marketId);
    if (!market) return undefined;
    const [row] = await offerRowsByIds(market.id, [id]);
    if (!row || !listingReachable(row, market) || !(await listingPublic(row, market))) return undefined;
    const item = listing(row.offer, row.seller, market);
    return {
      title: item.title,
      description: line([item.unitPrice && `${item.unitPrice} ${item.currency}`, item.city || item.area, item.description]),
      imagePath: photo(item.imageUrl || item.imageUrls?.[0]),
      marketId: market.id,
    };
  }
  const market = await openMarket(await storeMarketId(id));
  const store = market && (await publicStore(id, market.id));
  if (!store) return undefined;
  const ids = await businessPublicListingIds(store, market.id);
  const products = ids.length ? await searchMarketplaceListings(market, { search: "", allowedIds: ids, limit: 12, sponsoredPlacement: false }) : [];
  return {
    title: store.displayName,
    description: line([store.description || "متجر على جاسم", products.length > 0 && products.slice(0, 3).map((item) => item.title).join("، ")]),
    imagePath: photo(products.find((item) => item.imageUrl)?.imageUrl),
    marketId: market.id,
  };
}
