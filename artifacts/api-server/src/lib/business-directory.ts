/**
 * Buyer-facing business discovery: «أبي عيادة أسنان في حولي», «find a restaurant».
 *
 * Read-only and public. A business appears only when every existing publication rule holds — the
 * D3-A operating profile is ACTIVE and `publicBusiness` (business-catalog) confirms its D2 identity
 * is VERIFIED, PUBLISHED, same owner and same market. Its offerings are its own published listings
 * through the marketplace search (same policy, stock and suspension rules as the storefront).
 *
 * Privacy: the only contact detail ever returned is a phone its owner made PUBLIC with consent
 * (business-profiles.publicBusinessPhone). Email, website, address line, legal and registration
 * data stay private. Nothing here writes, and nothing is invented: a missing price stays missing.
 */
import { approvedByCode } from "./auto-review";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { businessOperatingProfiles, businessProfiles, db, users } from "@workspace/db";
import type { EntityCardInput, EntityKind } from "@workspace/api-zod/entity-card";
import { BUSINESS_CATEGORIES, businessPhotos, publicBusinessPhones } from "./business-profiles";
import { businessPublicListingIds, publicBusiness } from "./business-catalog";
import { searchMarketplaceListings } from "./marketplace-listings";

type Market = Parameters<typeof searchMarketplaceListings>[0];

/** Kind of card per stored category; unknown categories fall back to the operating type. */
const CATEGORY_KIND: Record<string, EntityKind> = {
  CLINIC: "CLINIC",
  MEDICAL_CENTER: "CLINIC",
  MEDICAL_SERVICES: "MEDICAL_SERVICE",
  RESTAURANT: "RESTAURANT",
  GRILL_RESTAURANT: "RESTAURANT",
  CAFE: "RESTAURANT",
  BAKERY: "RESTAURANT",
  GROCERY: "STORE",
  RETAIL: "STORE",
  FASHION: "STORE",
  ELECTRONICS: "STORE",
  BEAUTY: "SERVICE_PROVIDER",
  AUTOMOTIVE: "SERVICE_PROVIDER",
  HOME_SERVICES: "SERVICE_PROVIDER",
  SERVICES: "SERVICE_PROVIDER",
  OTHER: "OTHER",
};
const TYPE_KIND: Record<string, EntityKind> = { RESTAURANT: "RESTAURANT", SHOP: "STORE", SERVICE_PROVIDER: "SERVICE_PROVIDER", OTHER: "OTHER" };

/** Words that name a kind of business, and the stored categories they mean. Arabic stems match only
 *  at the start of a word (after an optional «ال/بال/لل/وال»), so «طبي» never matches inside
 *  «قرطبية». For a conversation request the kind word must also head what is asked for (after an
 *  optional «أقرب/أفضل/مركز…»): «أبي مختبر تحاليل» is a business, «ابحث عن كيبل مختبر» is a product. */
const arabicWordStart = (stems: string) => `(?:^|[\\s«"(،,])(?:ال|بال|لل|وال|و)?(?:${stems})`;
const kindPattern = (arabicStems: string, english: string) =>
  new RegExp(`${arabicWordStart(arabicStems)}|${english.split("|").map((word) => `\\b${word}`).join("|")}`, "iu");
const HEAD_QUALIFIER = "(?:(?:أقرب|اقرب|أفضل|افضل|أحسن|احسن|أرخص|ارخص|مركز|مراكز|best|nearest|closest|good|cheap|a|an|the)\\s+)*";
const headPattern = (arabicStems: string, english: string) =>
  new RegExp(`^${HEAD_QUALIFIER}(?:(?:ال|بال|لل|وال|و)?(?:${arabicStems})|(?:${english})\\b)`, "iu");
const kindEntry = (arabicStems: string, english: string, categories: string[], kind: EntityKind) =>
  ({ pattern: kindPattern(arabicStems, english), head: headPattern(arabicStems, english), categories, kind });
const KIND_WORDS: Array<{ pattern: RegExp; head: RegExp; categories: string[]; kind: EntityKind }> = [
  kindEntry("عياد|طبي|طبيب|دكتور|اسنان|أسنان|مستوصف|مختبر", "clinic|doctor|dentist|dental|medical", ["CLINIC", "MEDICAL_CENTER", "MEDICAL_SERVICES"], "CLINIC"),
  kindEntry("مطعم|مطاعم|مشاوي|مقهى|كافيه|كوفي|مخبز|حلويات", "restaurant|cafe|bakery", ["RESTAURANT", "GRILL_RESTAURANT", "CAFE", "BAKERY"], "RESTAURANT"),
  kindEntry("متجر|متاجر|محل|محلات|بقالة|تموينات", "store|shop", ["RETAIL", "FASHION", "ELECTRONICS", "GROCERY"], "STORE"),
  kindEntry("مزود خدم|مقدم خدم|صيانة|سباك|كهربائي|تنظيف|صالون|ورشة", "provider|plumber|electrician|cleaning|repair", ["HOME_SERVICES", "SERVICES", "BEAUTY", "AUTOMOTIVE"], "SERVICE_PROVIDER"),
];
/** The explicit phrases that open this directory from the conversation (not every search). */
const DIRECTORY_REQUEST =
  /^(?:جاسم[،,\s]+|دينار[،,\s]+)?(?:(?:ابحث|أبحث|دور|دوّر|دلني|دلّني|أبي|ابي|أبغى|ابغى|أريد|اريد|وين|أين|ابغي|محتاج)\s+(?:لي\s+)?(?:عن\s+|على\s+)?|(?:find|show|search for|looking for|where is|i need)\s+(?:me\s+)?(?:a\s+|an\s+)?)(.{2,120})$/iu;
const STOP_WORDS = new Set(["في", "فى", "ب", "قريب", "قريبة", "مني", "منّي", "عن", "على", "لي", "a", "an", "the", "in", "near", "me", "for", "عيادة", "عيادات", "مطعم", "مطاعم", "متجر", "محل", "مركز", "طبي", "طبية", "دكتور", "طبيب", "clinic", "restaurant", "store", "shop", "doctor"]);

export type DirectoryRequest = { query: string; kind?: EntityKind; categories: string[]; health: boolean };

/** Recognises an explicit request to find a business; null leaves the message to other routes. */
export function businessDirectoryRequest(message: string): DirectoryRequest | null {
  const match = DIRECTORY_REQUEST.exec(message.trim().replace(/[؟?!.]+$/u, ""));
  if (!match) return null;
  const query = match[1]!.trim();
  const kind = KIND_WORDS.find((entry) => entry.head.test(query));
  if (!kind) return null;
  return { query, kind: kind.kind, categories: kind.categories, health: kind.kind === "CLINIC" };
}

function directoryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[«»"“”،,؟?!.؛;:()]/gu, " ")
    .split(/\s+/u)
    .map((word) => word.replace(/^(?:ال|بال|وال)(?=.{3,})/u, ""))
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word))
    .slice(0, 5);
}
const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

function priceText(listing: { unitPrice: string | null; currency: string; pricingMode: string }): string | null {
  if (!listing.unitPrice || listing.pricingMode === "OPEN_TO_OFFERS") return null;
  return `${listing.unitPrice} ${listing.currency}`.slice(0, 60);
}

/**
 * Published, verified businesses of this market matching the request, as entity cards (≤ 6).
 * The category filter comes from the request's kind words; extra words narrow by name/description
 * when they match, and are ignored when they do not (a misspelt area never hides every clinic).
 */
export async function searchPublicBusinesses(market: Market, request: { query: string; categories?: string[]; kind?: EntityKind }, limit = 6): Promise<EntityCardInput[] & { broadened?: boolean }> {
  const categories = request.categories?.length ? request.categories : KIND_WORDS.find((entry) => entry.pattern.test(request.query))?.categories ?? [];
  const terms = directoryTerms(request.query);
  if (!categories.length && !terms.length) return [];
  let broadened = false;
  const base: SQL[] = [
    eq(businessOperatingProfiles.marketId, market.id),
    eq(businessOperatingProfiles.status, "ACTIVE"),
    eq(businessProfiles.verificationStatus, "VERIFIED"),
    eq(businessProfiles.publicationStatus, "PUBLISHED"),
    eq(users.status, "ACTIVE"),
  ];
  if (categories.length) base.push(inArray(businessProfiles.categoryKey, categories));
  const termMatch = (term: string) => {
    const pattern = `%${likeEscape(term)}%`;
    return sql`(${businessOperatingProfiles.displayName} ILIKE ${pattern} OR ${businessOperatingProfiles.description} ILIKE ${pattern} OR ${businessProfiles.address}->>'area' ILIKE ${pattern} OR ${businessProfiles.address}->>'city' ILIKE ${pattern})`;
  };
  const textMatch = terms.length ? or(...terms.map(termMatch)) : undefined;
  // More of the user's words matched ranks first («أسنان» + «عمان» before «عمان» alone).
  // (Never a bare constant: «ORDER BY 0» would name a column position.)
  const score = terms.length ? sql`(${sql.join(terms.map((term) => sql`(CASE WHEN ${termMatch(term)} THEN 1 ELSE 0 END)`), sql` + `)})` : undefined;
  const select = (where: SQL[]) =>
    db
      .select({ operating: businessOperatingProfiles, identity: businessProfiles })
      .from(businessOperatingProfiles)
      .innerJoin(businessProfiles, and(
        eq(businessProfiles.id, businessOperatingProfiles.d2BusinessId),
        eq(businessProfiles.ownerUserId, businessOperatingProfiles.ownerUserId),
        eq(businessProfiles.marketId, businessOperatingProfiles.marketId),
      ))
      .innerJoin(users, eq(users.id, businessOperatingProfiles.ownerUserId))
      .where(and(...where))
      .orderBy(...(score ? [sql`${score} DESC`] : []), businessOperatingProfiles.displayName, businessOperatingProfiles.id)
      .limit(limit);
  let rows = textMatch ? await select([...base, textMatch]) : [];
  if (!rows.length && categories.length) {
    rows = await select(base);
    // The extra words matched nothing: the card says these are the same kind, not exact matches.
    broadened = terms.length > 0 && rows.length > 0;
  }
  const cards: EntityCardInput[] & { broadened?: boolean } = [];
  if (broadened) cards.broadened = true;
  const byCode = await approvedByCode(rows.map((row) => row.identity.id));
  for (const row of rows) {
    // The storefront's own gate, re-checked per business (identity, owner, market, ACTIVE).
    const business = await publicBusiness(row.operating.id, market.id);
    if (!business) continue;
    const ids = await businessPublicListingIds(business, market.id);
    const listings = ids.length ? await searchMarketplaceListings(market, { search: "", allowedIds: ids, limit: 12, sponsoredPlacement: false }) : [];
    const profile = (row.operating.profile ?? {}) as Record<string, unknown>;
    const address = row.identity.address ?? {};
    const phones = publicBusinessPhones(row.identity.contact);
    // Contact-first release: a public card needs a real image and a consented phone. Businesses
    // published before the rule without them are skipped (never shown with a placeholder).
    const images = [...businessPhotos(row.identity), ...listings.map((listing) => listing.imageUrl)]
      .filter((src, index, all): src is string => typeof src === "string" && /^(?:\/(?!\/)|https:\/\/)/.test(src) && all.indexOf(src) === index)
      .slice(0, 6);
    if (!phones.length || !images.length) continue;
    const area = typeof address.area === "string" && address.area ? address.area : typeof profile.area === "string" && profile.area ? profile.area : undefined;
    const city = typeof address.city === "string" && address.city ? address.city : undefined;
    const description = (row.operating.description || row.identity.description || "").trim();
    cards.push({
      version: 1,
      kind: CATEGORY_KIND[row.identity.categoryKey] ?? TYPE_KIND[row.operating.businessType] ?? "OTHER",
      id: row.operating.id,
      name: row.operating.displayName,
      typeLabel: BUSINESS_CATEGORIES[row.identity.categoryKey] ?? undefined,
      ...(typeof profile.specialty === "string" && profile.specialty.trim() ? { specialty: profile.specialty.trim().slice(0, 80) } : {}),
      ...(description ? { description: description.slice(0, 700) } : {}),
      services: listings.slice(0, 12).map((listing) => ({ key: listing.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "item", name: listing.title.slice(0, 120), price: priceText(listing) })),
      images: images.map((src) => ({ src, alt: "" })),
      ...(area || city ? { location: { ...(city ? { city } : {}), ...(area ? { area } : {}) } } : {}),
      phone: phones[0]!,
      additionalPhones: phones.slice(1, 3),
      ...(typeof profile.hours === "string" && profile.hours.trim() ? { hours: profile.hours.trim().slice(0, 120) } : {}),
      profilePath: `/business/${row.operating.id}`,
      verified: !byCode.has(row.identity.id),
    });
  }
  return cards;
}
