/**
 * What a shared product or store link says about itself before any JavaScript runs: the title, the
 * description and the photo a chat app shows with the link. Only what the public page itself shows, read
 * in the item's own market. Undefined: no such public page (404).
 */
import { and, desc, eq } from "drizzle-orm";
import { businessProfiles, db, markets, offers, users } from "@workspace/db";
import { businessPublicListingIds, publicStore, storeMarketId } from "./business-catalog";
import { assertMarketLegalCapability } from "./d16-readiness";
import { listing, offerRowsByIds, searchMarketplaceListings } from "./marketplace-listings";
import { isMarketAvailable, resolveMarket } from "./markets";
import { listingPublic, listingReachable, publicListingGate } from "./public-listing";

export type SharePage = {
  title: string; description: string; imagePath?: string; marketId: string;
  /** The page's one address, when an item can be reached by more than one. */
  path: string;
  /** Only for a product with a price: what its page shows, for search engines. */
  product?: ProductFacts;
};
export type ProductFacts = { id: string; name: string; description: string; imagePaths: string[]; price: string; currency: string; inStock: boolean; condition?: "NEW" | "USED"; brand?: string; seller: { name: string; business: boolean } };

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
    const attributes = (item.attributes ?? {}) as Record<string, unknown>;
    const stated = [attributes.brand, attributes.make, attributes.manufacturer].find((value) => typeof value === "string" && value.trim());
    const condition = String(attributes.condition ?? "");
    const { offer } = row;
    return {
      path: `/listings/${offer.id}`,
      // A service is not a product, and a listing with no price has no offer to describe.
      ...(item.unitPrice && item.fulfilmentType !== "SERVICE" ? { product: {
        id: offer.id,
        name: item.title,
        description: item.description,
        imagePaths: [...new Set([item.imageUrl, ...(item.imageUrls ?? [])])].map(photo).filter((path): path is string => !!path),
        price: item.unitPrice,
        currency: item.currency,
        inStock: offer.inventoryMode !== "LIMITED" || (offer.availableQuantity ?? 0) > offer.reservedQuantity,
        // Said only when the seller said it.
        ...(/^(?:new$|جديد)/iu.test(condition) ? { condition: "NEW" as const } : /^(?:used$|مستعمل|مستخدم)/iu.test(condition) ? { condition: "USED" as const } : {}),
        ...(stated ? { brand: String(stated).trim().slice(0, 80) } : {}),
        seller: { name: item.sellerName, business: !!offer.businessProfileId },
      } } : {}),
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
    path: `/business/${store.id}`,
    title: store.displayName,
    description: line([store.description || "متجر على جاسم", products.length > 0 && products.slice(0, 3).map((item) => item.title).join("، ")]),
    imagePath: photo(products.find((item) => item.imageUrl)?.imageUrl),
    marketId: market.id,
  };
}

export type PublicLink = { path: string; lastmod: string };
/** Well under the 50,000 addresses one sitemap file may hold. */
const MAX_LINKS = 20_000;
const LINKS_MS = 60 * 60_000;
let links: { at: number; list: Promise<PublicLink[]> } | undefined;

/** Every product and store page a visitor can open, newest first. Read at most once an hour. */
export function publicLinks(now = Date.now()): Promise<PublicLink[]> {
  if (!links || now - links.at > LINKS_MS) {
    const list = readPublicLinks();
    links = { at: now, list };
    list.catch(() => { links = undefined; });
  }
  return links.list;
}

async function readPublicLinks(): Promise<PublicLink[]> {
  const day = (at: Date) => at.toISOString().slice(0, 10);
  const out: PublicLink[] = [];
  for (const { id } of await db.select({ id: markets.id }).from(markets)) {
    const market = await openMarket(id);
    if (!market) continue;
    const shown = await publicListingGate(market);
    const rows = await db.select({ offer: offers, seller: users }).from(offers).innerJoin(users, eq(users.id, offers.sellerId))
      .where(and(eq(offers.marketId, market.id), eq(offers.status, "PUBLISHED"), eq(users.status, "ACTIVE"))).orderBy(desc(offers.createdAt)).limit(MAX_LINKS);
    for (const row of rows) if (listingReachable(row, market) && shown(row)) out.push({ path: `/listings/${row.offer.id}`, lastmod: day(row.offer.updatedAt) });
    const stores = await db.select({ id: businessProfiles.id, updatedAt: businessProfiles.updatedAt }).from(businessProfiles)
      .where(and(eq(businessProfiles.marketId, market.id), eq(businessProfiles.publicationStatus, "PUBLISHED"), eq(businessProfiles.verificationStatus, "VERIFIED"))).limit(1_000);
    for (const row of stores) {
      const store = await publicStore(row.id, market.id);
      if (store) out.push({ path: `/business/${store.id}`, lastmod: day(row.updatedAt) });
    }
  }
  return out.sort((a, b) => b.lastmod.localeCompare(a.lastmod)).slice(0, MAX_LINKS);
}
