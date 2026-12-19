/**
 * Read-only audit (owner decision 05/12: hide at read time, change no data). Counts published
 * listings and businesses that the contact-first publication rule now hides from the public
 * because they lack a real image or a consented public phone. Only SELECTs; returns counts and
 * gap totals per market — never a phone number, a name or an id.
 */
import { eq } from "drizzle-orm";
import { businessProfiles, db, offers, users } from "@workspace/db";
import { listingPublicationGaps } from "./publication-requirements";
import { publicationRequirements } from "./business-profiles";

export type PublicationAudit = {
  listings: { published: number; hidden: number; missingImage: number; missingPhone: number; missingPrice?: number; byMarket: Record<string, number> };
  businesses: { published: number; hidden: number; missingImage: number; missingPhone: number; missingPrice?: number; byMarket: Record<string, number> };
};

export async function auditPublicationRequirements(): Promise<PublicationAudit> {
  const audit: PublicationAudit = {
    listings: { published: 0, hidden: 0, missingImage: 0, missingPhone: 0, byMarket: {} },
    businesses: { published: 0, hidden: 0, missingImage: 0, missingPhone: 0, byMarket: {} },
  };
  const listings = await db
    .select({ data: offers.data, marketId: offers.marketId, unitPriceMinor: offers.unitPriceMinor, pricingMode: offers.pricingMode, businessProfileId: offers.businessProfileId, normalizedPhone: users.normalizedPhone })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(eq(offers.status, "PUBLISHED"));
  for (const row of listings) {
    audit.listings.published += 1;
    const gaps = listingPublicationGaps(row.data, { normalizedPhone: row.normalizedPhone }, row.marketId, row);
    if (!gaps.length) continue;
    audit.listings.hidden += 1;
    if (gaps.includes("IMAGE")) audit.listings.missingImage += 1;
    if (gaps.includes("PHONE")) audit.listings.missingPhone += 1;
    if (gaps.includes("PRICE")) audit.listings.missingPrice = (audit.listings.missingPrice ?? 0) + 1;
    audit.listings.byMarket[row.marketId] = (audit.listings.byMarket[row.marketId] ?? 0) + 1;
  }
  const businesses = await db
    .select({ categoryKey: businessProfiles.categoryKey, contact: businessProfiles.contact, photos: businessProfiles.photos, marketId: businessProfiles.marketId })
    .from(businessProfiles)
    .where(eq(businessProfiles.publicationStatus, "PUBLISHED"));
  for (const row of businesses) {
    audit.businesses.published += 1;
    const missing = publicationRequirements(row as Parameters<typeof publicationRequirements>[0]);
    if (!missing.length) continue;
    audit.businesses.hidden += 1;
    if (missing.some((text) => text.includes("صورة"))) audit.businesses.missingImage += 1;
    if (missing.some((text) => text.includes("هاتف"))) audit.businesses.missingPhone += 1;
    audit.businesses.byMarket[row.marketId] = (audit.businesses.byMarket[row.marketId] ?? 0) + 1;
  }
  return audit;
}
