/**
 * Who may see one listing by its direct address: the same rules for the listing API and for the public
 * page a shared link opens. A listing that fails any of them does not exist for anyone but its owner.
 */
import { listMarketplaceCategories } from "./marketplace-categories";
import { inactiveBusinessListingIds, type offerRowsByIds } from "./marketplace-listings";
import { activePolicyRules, offerPolicyViolation } from "./publication-policy";
import { publicListingCompliant } from "./publication-requirements";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Row = Awaited<ReturnType<typeof offerRowsByIds>>[number];

/** The gates the owner is held to as well: an active account and a category this market allows. */
export const listingReachable = ({ offer, seller }: Row, market: Market) =>
  seller.status === "ACTIVE" &&
  !market.restrictedCategories.includes(String(offer.data.category ?? "")) &&
  !market.restrictedCategories.includes(String(offer.data.categoryId ?? ""));

/** The gates everyone else is held to on top of them, read once for any number of the market's listings. */
export async function publicListingGate(market: Market): Promise<(row: Row) => boolean> {
  const [inactive, categories, rules] = await Promise.all([inactiveBusinessListingIds(market.id), listMarketplaceCategories(true), activePolicyRules(market.id)]);
  const categoriesById = new Map(categories.map((item) => [item.id, item]));
  return (row) =>
    row.offer.status === "PUBLISHED" &&
    // A suspended or closed business's listings are not public, even by direct id.
    !inactive.has(row.offer.id) &&
    // Published before the contact-first rule without a photo or a consented phone: not public.
    publicListingCompliant(row.offer, row.seller) &&
    !offerPolicyViolation(rules, row.offer, categoriesById);
}
export const listingPublic = async (row: Row, market: Market): Promise<boolean> => (await publicListingGate(market))(row);
