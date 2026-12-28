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

/** The gates everyone else is held to on top of them. */
export async function listingPublic(row: Row, market: Market): Promise<boolean> {
  if (row.offer.status !== "PUBLISHED") return false;
  // A suspended or closed business's listings are not public, even by direct id.
  if ((await inactiveBusinessListingIds(market.id)).has(row.offer.id)) return false;
  // Published before the contact-first rule without a photo or a consented phone: not public.
  if (!publicListingCompliant(row.offer, row.seller)) return false;
  const categoriesById = new Map((await listMarketplaceCategories(true)).map((item) => [item.id, item]));
  return !offerPolicyViolation(await activePolicyRules(market.id), row.offer, categoriesById);
}
