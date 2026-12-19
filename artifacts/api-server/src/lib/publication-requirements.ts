/**
 * Core readiness (contact-first release) — what every PUBLIC card must carry.
 *
 *   1. At least one photo uploaded to Jassim (a business catalog product may instead show a
 *      placeholder image, owner decision 2026-12-19; it then stays out of paid ads) (`/objects/listing-photos/...`, validated in object
 *      storage for its owner when it is published). Owner decision 2026-12-12: an external https
 *      image may be shown as an extra image but never satisfies the requirement on its own.
 *   2. At least one public contact phone the owner consented to show (listings:
 *      `contactSharing.phone` with its server-stamped `grantedAt`; businesses: `phoneVisibility`
 *      PUBLIC with `phonePublicConsentAt`). Owner decision 2026-12-12: at launch the seller may
 *      show any valid number they choose (no SMS verification is required to publish).
 *   3. A fixed price (`unit_price_minor` >= 1) in the market currency, or «السعر عند الطلب»
 *      (QUOTE_REQUIRED with no amount; owner decision 2026-12-19: shown with that label, out of
 *      price sorting and paid ads). "Open to offers" or "starting from" without an amount is not.
 *
 * Enforced on the server: by the one listing create-and-publish authority (createListingForActor,
 * used by the seller form, the conversation, business catalogs, catalog imports and provider sync),
 * by RESUME, and by business publication. Records published before this rule that lack either are
 * not changed: every public read excludes them (`publicListingCompliant` / the SQL twin) until the
 * owner fixes them, and the owner's own views list the gaps.
 */
import { sql, type SQL } from "drizzle-orm";
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { offers } from "@workspace/db";
import { priceRepresentationOf } from "@workspace/api-zod/listing-pricing";
import { contactSharingOf } from "./listing-contact-consent";

export type PublicationGap = "IMAGE" | "PHONE" | "PRICE";

/** The seller field the rule reads: the account number (used when the listing names none). */
export type PublicationSeller = { normalizedPhone: string | null };
/**
 * The listing's stored price (minor units of the market currency; null when it has no amount), its
 * pricing mode (to recognise «السعر عند الطلب») and its business link (catalog products).
 */
export type PublicationPrice = { unitPriceMinor: number | null; pricingMode?: string | null; businessProfileId?: string | null };

const IMAGE_FORM = /^(?:https:\/\/[^\s"'<>]{4,1990}|\/objects\/listing-photos\/[A-Za-z0-9/_.-]{3,400})$/u;
export const MAX_EXTRA_CONTACT_PHONES = 2;

/** The listing's images in order (main first), only in a form that can be a real image. */
export function listingImages(data: unknown): string[] {
  const record = (data ?? {}) as { imageUrl?: unknown; imageUrls?: unknown };
  const all = [record.imageUrl, ...(Array.isArray(record.imageUrls) ? record.imageUrls : [])];
  const seen = new Set<string>();
  const images: string[] = [];
  for (const value of all) {
    if (typeof value !== "string") continue;
    const url = value.trim();
    if (!IMAGE_FORM.test(url) || seen.has(url)) continue;
    seen.add(url);
    images.push(url);
  }
  return images;
}

/** A phone as E.164 plus an international display form, for the given market; undefined if invalid. */
export function publicPhoneOf(raw: unknown, marketId: string): { e164: string; display: string } | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const ascii = raw.trim().replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) >= 0x06f0 ? digit.charCodeAt(0) - 0x06f0 : digit.charCodeAt(0) - 0x0660));
  const region = /^[A-Z]{2}$/u.test(marketId) ? (marketId as CountryCode) : undefined;
  const parsed = parsePhoneNumberFromString(ascii, region);
  if (!parsed?.isValid()) return undefined;
  return { e164: parsed.number, display: parsed.formatInternational() };
}

/**
 * The numbers a listing may show publicly, in order: the listing's own number (or the seller's
 * account number), then up to two extra numbers the seller added. Empty without phone consent.
 */
export function listingPublicPhones(
  data: unknown,
  seller: PublicationSeller | undefined,
  marketId: string,
): Array<{ e164: string; display: string }> {
  const sharing = contactSharingOf(data);
  if (!sharing?.phone || !sharing.grantedAt) return [];
  const record = (data ?? {}) as { contactPhone?: unknown; extraContactPhones?: unknown };
  const primary = typeof record.contactPhone === "string" && record.contactPhone.trim() ? record.contactPhone : seller?.normalizedPhone;
  const extras = Array.isArray(record.extraContactPhones) ? record.extraContactPhones.slice(0, MAX_EXTRA_CONTACT_PHONES) : [];
  const phones: Array<{ e164: string; display: string }> = [];
  for (const raw of [primary, ...extras]) {
    const phone = publicPhoneOf(raw, marketId);
    if (phone && !phones.some((known) => known.e164 === phone.e164)) phones.push(phone);
  }
  return phones;
}

const STORED_PHOTO = /^\/objects\/listing-photos\//u;

/** The listing's photos uploaded to Jassim (the images that satisfy the publication rule). */
export function listingStoredPhotos(data: unknown): string[] {
  return listingImages(data).filter((url) => STORED_PHOTO.test(url));
}

/**
 * Owner decision 2026-12-19: «السعر عند الطلب» (QUOTE_REQUIRED, no stored amount) is publishable.
 * It shows that label instead of a price and stays out of price sorting and paid ads.
 */
export function listingPriceOnRequest(data: unknown, price: PublicationPrice): boolean {
  return Boolean(price.pricingMode) && price.unitPriceMinor === null &&
    priceRepresentationOf({ pricingMode: price.pricingMode as string, unitPriceMinor: null, data }) === "QUOTE_REQUIRED";
}

/**
 * Owner decision 2026-12-19: a business catalog product (listing linked to a business) may publish
 * without a photo; it shows a placeholder image and stays out of paid ads.
 */
export function listingCatalogPlaceholder(data: unknown, price: PublicationPrice): boolean {
  return Boolean(price.businessProfileId) && !listingStoredPhotos(data).length;
}

/** Why a public listing cannot carry a paid ad, or undefined when it can. */
export function paidAdsExclusion(data: unknown, price: PublicationPrice): string | undefined {
  if (listingPriceOnRequest(data, price)) return "لا يمكن ترويج عرض «السعر عند الطلب»؛ أضف سعرًا محددًا أولًا";
  if (!listingStoredPhotos(data).length) return "أضف صورة حقيقية للعرض قبل ترويجه";
  return undefined;
}

export function listingPublicationGaps(
  data: unknown,
  seller: PublicationSeller | undefined,
  marketId: string,
  price: PublicationPrice,
): PublicationGap[] {
  const gaps: PublicationGap[] = [];
  if (!listingStoredPhotos(data).length && !price.businessProfileId) gaps.push("IMAGE");
  if (!listingPublicPhones(data, seller, marketId).length) gaps.push("PHONE");
  if (!(Number.isSafeInteger(price.unitPriceMinor) && (price.unitPriceMinor as number) >= 1) && !listingPriceOnRequest(data, price))
    gaps.push("PRICE");
  return gaps;
}

export function publicListingCompliant(
  offer: { data: unknown; marketId: string } & PublicationPrice,
  seller: PublicationSeller | undefined,
): boolean {
  return listingPublicationGaps(offer.data, seller, offer.marketId, offer).length === 0;
}

export const PUBLICATION_GAP_TEXT: Record<PublicationGap, string> = {
  IMAGE: "صورة حقيقية واحدة على الأقل ترفعها إلى جاسم",
  PHONE: "رقم هاتف عام توافق على إظهاره للمشترين",
  PRICE: "سعر محدد بعملة السوق أو اختيار «السعر عند الطلب»",
};

export function publicationRequirementsError(gaps: PublicationGap[], subject = "العرض") {
  return Object.assign(
    new Error(`لا يمكن نشر ${subject} للعامة قبل إضافة: ${gaps.map((gap) => PUBLICATION_GAP_TEXT[gap]).join("، ")}. يمكنك حفظه مسودة حتى تكملها.`),
    { status: 409, code: "PUBLICATION_REQUIREMENTS", gaps, expose: true },
  );
}

export function assertListingPublicationRequirements(
  data: unknown,
  seller: PublicationSeller | undefined,
  marketId: string,
  price: PublicationPrice,
) {
  const gaps = listingPublicationGaps(data, seller, marketId, price);
  if (gaps.length) throw publicationRequirementsError(gaps);
}

/**
 * SQL superset of `publicListingCompliant` for candidate scans (the JavaScript predicate decides):
 * some uploaded-photo-shaped value (or a business catalog product), a phone consent with its grant
 * time, and a stored price (or «السعر عند الطلب» with no amount).
 */
export function publicListingCompliantSql(): SQL {
  return sql`(
    (coalesce(${offers.data}->>'imageUrl', '') LIKE '/objects/listing-photos/%'
      OR (jsonb_typeof(${offers.data}->'imageUrls') = 'array' AND (${offers.data}->'imageUrls')::text LIKE '%"/objects/listing-photos/%')
      OR ${offers.businessProfileId} IS NOT NULL)
    AND ${offers.data}->'contactSharing'->>'phone' = 'true'
    AND coalesce(${offers.data}->'contactSharing'->>'grantedAt', '') <> ''
    AND (
      (${offers.unitPriceMinor} IS NOT NULL AND ${offers.unitPriceMinor} >= 1)
      OR (${offers.unitPriceMinor} IS NULL AND (
        ${offers.pricingMode} = 'QUOTE_REQUIRED'
        OR (${offers.pricingMode} = 'OPEN_TO_OFFERS' AND ${offers.data}->>'priceRepresentation' = 'QUOTE_REQUIRED')))
    )
  )`;
}
