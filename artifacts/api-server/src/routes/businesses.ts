/**
 * D3-A: the DINAR-hosted public business profile. Read-only and public — the same market
 * resolution as the listing pages, the active-policy search for its listings, and nothing
 * from the owner's private records (contact numbers, verification documents, analytics,
 * audit, internal notes) is exposed. A suspended, closed or unpublished business is a 404.
 */
import { approvedByCode } from "../lib/auto-review";
import { Router } from "express";
import { GetBusinessStorefrontResponse } from "@workspace/api-zod";
import { searchMarketplaceListings } from "../lib/marketplace-listings";
import { assertMarketActive, marketFor } from "../lib/markets";
import { businessPublicListingIds, publicStore } from "../lib/business-catalog";
import { d2BusinessIdentity } from "../lib/d2-business-identity";

const router = Router();
const fail = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

const TYPE_LABELS: Record<string, string> = {
  RESTAURANT: "مطعم",
  SHOP: "متجر",
  SERVICE_PROVIDER: "مزود خدمة",
  OTHER: "نشاط",
};

/** Only fields the business chose to publish; the rest of `profile` stays server-side. */
function publicProfile(profile: Record<string, unknown>) {
  return {
    area: typeof profile.area === "string" ? profile.area : undefined,
    fulfilment: typeof profile.fulfilment === "string" ? profile.fulfilment : undefined,
    hours: typeof profile.hours === "string" ? profile.hours : undefined,
    serviceAreas: Array.isArray(profile.serviceAreas)
      ? profile.serviceAreas.filter((value): value is string => typeof value === "string").slice(0, 12)
      : undefined,
  };
}

router.get("/businesses/:id/storefront", async (req, res) => {
  const market = await marketFor(req);
  assertMarketActive(market);
  const business = await publicStore(req.params.id, market.id);
  if (!business) throw fail(404, "النشاط غير موجود");
  // Only this business's linked, published listings; the search applies the same live
  // eligibility rules (policy, seller status, stock, suspension) the marketplace enforces.
  const linked = await businessPublicListingIds(business, market.id);
  const listings = linked.length
    ? await searchMarketplaceListings(market, {
        search: "",
        allowedIds: linked,
        limit: 48,
        sponsoredPlacement: false,
      })
    : [];
  const identity = business.d2BusinessId
    ? await d2BusinessIdentity.forBusiness(business.d2BusinessId, market.id)
    : null;
  if (
    identity?.verificationStatus !== "VERIFIED" ||
    identity.publicationEligibility !== "ELIGIBLE"
  ) throw fail(404, "النشاط غير موجود");
  // The storefront publishes the business, not the person behind the account: the canonical
  // listing record is reused as-is except for the seller identity shown on this page.
  const storefrontListings = listings.map((listing) => ({
    ...listing,
    sellerName: business.displayName,
    sellerAvatarObjectPath: null,
  }));
  res.json(GetBusinessStorefrontResponse.parse({
    id: business.id,
    name: business.displayName,
    description: business.description,
    businessType: business.businessType,
    businessTypeLabel: TYPE_LABELS[business.businessType] ?? "نشاط",
    operatingMode: business.operatingMode,
    marketId: market.id,
    currency: market.currencyCode,
    // Accepted by code, not by a person: shown as a business on Jassim, without the badge.
    verified: !(await approvedByCode([business.d2BusinessId!])).size,
    verificationStatus: "VERIFIED",
    profile: publicProfile(business.profile ?? {}),
    // Only published listings of an ACTIVE business; publicBusiness already enforced ACTIVE.
    listings: storefrontListings,
    listingCount: storefrontListings.length,
  }));
});

export default router;
