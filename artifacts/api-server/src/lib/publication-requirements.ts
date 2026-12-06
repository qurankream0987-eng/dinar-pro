/**
 * Core readiness (contact-first release) — what every PUBLIC card must carry.
 *
 *   1. At least one real image: a stored listing photo (validated in object storage when it is
 *      published) or an https image the existing listing-image rule accepts. An empty string, a
 *      relative path that is not a stored photo, or any other form never counts.
 *   2. At least one public contact phone the owner consented to show (listings:
 *      `contactSharing.phone` with its server-stamped `grantedAt`; businesses: `phoneVisibility`
 *      PUBLIC with `phonePublicConsentAt`). The number is the owner's own; nothing is invented.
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
import { contactSharingOf } from "./listing-contact-consent";

export type PublicationGap = "IMAGE" | "PHONE";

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
  seller: { normalizedPhone: string | null } | undefined,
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

export function listingPublicationGaps(
  data: unknown,
  seller: { normalizedPhone: string | null } | undefined,
  marketId: string,
): PublicationGap[] {
  const gaps: PublicationGap[] = [];
  if (!listingImages(data).length) gaps.push("IMAGE");
  if (!listingPublicPhones(data, seller, marketId).length) gaps.push("PHONE");
  return gaps;
}

export function publicListingCompliant(
  offer: { data: unknown; marketId: string },
  seller: { normalizedPhone: string | null } | undefined,
): boolean {
  return listingPublicationGaps(offer.data, seller, offer.marketId).length === 0;
}

export const PUBLICATION_GAP_TEXT: Record<PublicationGap, string> = {
  IMAGE: "صورة حقيقية واحدة على الأقل للعرض",
  PHONE: "رقم هاتف عام توافق على إظهاره للمشترين",
};

export function publicationRequirementsError(gaps: PublicationGap[], subject = "العرض") {
  return Object.assign(
    new Error(`لا يمكن نشر ${subject} للعامة قبل إضافة: ${gaps.map((gap) => PUBLICATION_GAP_TEXT[gap]).join("، ")}. يمكنك حفظه مسودة حتى تكملها.`),
    { status: 409, code: "PUBLICATION_REQUIREMENTS", gaps, expose: true },
  );
}

export function assertListingPublicationRequirements(
  data: unknown,
  seller: { normalizedPhone: string | null } | undefined,
  marketId: string,
) {
  const gaps = listingPublicationGaps(data, seller, marketId);
  if (gaps.length) throw publicationRequirementsError(gaps);
}

/**
 * SQL superset of `publicListingCompliant` for candidate scans (the JavaScript predicate decides):
 * some image-shaped value and a phone consent with its grant time.
 */
export function publicListingCompliantSql(): SQL {
  return sql`(
    (coalesce(${offers.data}->>'imageUrl', '') <> ''
      OR (jsonb_typeof(${offers.data}->'imageUrls') = 'array' AND jsonb_array_length(${offers.data}->'imageUrls') > 0))
    AND ${offers.data}->'contactSharing'->>'phone' = 'true'
    AND coalesce(${offers.data}->'contactSharing'->>'grantedAt', '') <> ''
  )`;
}
