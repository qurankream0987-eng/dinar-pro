import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
/**
 * P2 — the seller's explicit consent to show contact details on a listing (owner policy 04/12).
 *
 *   - Two scopes, never mixed (CONTACT-02): the number chosen in the draft or the form
 *     (`contactPhone`) reaches a buyer only in an order the seller accepted (order-settlement.ts);
 *     showing a number in the product card needs the separate consent here
 *     (`offers.data.contactSharing`), set only through the seller's own confirmed change
 *     («أظهر رقمي للمشترين» → review → «أكد»). No consent, no number in the card.
 *   - Shown only to a signed-in buyer who opened the listing; never in search results, never to
 *     the model as text it could repeat to someone else. A guest (visitor) sees it only under the
 *     seller's separate, later consent «أظهر رقمي للزوار أيضاً» (`visitors`, owner decision
 *     2026-12-20, behind DINAR_GUEST_SELLER_CONTACT). Consents given before that option existed
 *     covered registered buyers only and are never read as visitor consent.
 *   - Consent to share is not verification: `phoneVerified` is true only when the number shown is
 *     the account number and that account's phone ownership was verified. A listing-specific number
 *     is always shown as unverified. Nothing here sends an SMS or verifies anything.
 */
import { z } from "zod";

export const ContactSharingSchema = z.object({
  phone: z.boolean(),
  whatsapp: z.boolean(),
  grantedAt: z.string().max(40).nullable().optional(),
  /** Separate consent to show the same channels to visitors who are not signed in. */
  visitors: z.boolean().optional(),
  visitorsGrantedAt: z.string().max(40).nullable().optional(),
}).strict();
export type ContactSharing = z.infer<typeof ContactSharingSchema>;

export type SellerContact = {
  phone: string | null;
  whatsapp: string | null;
  /** Extra numbers the seller added, under the same phone consent (contact-first release). */
  additionalPhones?: string[];
  phoneVerified: boolean;
  consentedAt: string;
};

/** The stored consent, or undefined when absent or malformed (malformed is never consent). */
export function contactSharingOf(data: unknown): ContactSharing | undefined {
  const raw = (data as { contactSharing?: unknown } | null | undefined)?.contactSharing;
  const parsed = ContactSharingSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The consent as it will be stored: a grant is timestamped by the server (never by the caller),
 * an unchanged grant keeps its first timestamp, and a full withdrawal clears it.
 */
export function storedContactSharing(next: { phone: boolean; whatsapp: boolean; visitors?: boolean }, previous: ContactSharing | undefined, now = new Date()): ContactSharing {
  const granted = next.phone || next.whatsapp;
  const unchanged = previous && previous.phone === next.phone && previous.whatsapp === next.whatsapp;
  // Visitor consent is only ever the seller's explicit choice: an edit that does not mention it
  // keeps the earlier choice only while the channels stay the same (a newly shared channel is never
  // shown to visitors without asking again); a full withdrawal clears it; buyer consent never counts.
  const visitors = granted && (next.visitors ?? (Boolean(unchanged) && previous?.visitors === true));
  return {
    phone: next.phone,
    whatsapp: next.whatsapp,
    grantedAt: granted ? (unchanged && previous.grantedAt ? previous.grantedAt : now.toISOString()) : null,
    ...(visitors ? { visitors: true, visitorsGrantedAt: unchanged && previous?.visitors && previous.visitorsGrantedAt ? previous.visitorsGrantedAt : now.toISOString() } : {}),
  };
}

/** Whether the stored consent explicitly covers visitors (never true for older consents). */
export function visitorConsentOf(data: unknown): boolean {
  const sharing = contactSharingOf(data);
  return Boolean(sharing && (sharing.phone || sharing.whatsapp) && sharing.grantedAt && sharing.visitors === true && sharing.visitorsGrantedAt);
}

/**
 * What a viewer may see. Undefined unless the viewer is signed in (or is a visitor and the seller
 * gave the separate visitor consent), is not the seller, and the seller consented to a channel.
 */
export function consentedSellerContact(input: {
  data: unknown;
  sellerId: string;
  seller: { normalizedPhone: string | null; phoneVerified: boolean };
  viewerId: string | undefined;
  /** A visitor who is not signed in: sees a number only under the seller's visitor consent. */
  guestViewer?: boolean;
  /** The listing's market (ISO country): local numbers are shown in the same E.164 form (G-16). */
  countryCode?: string;
}): SellerContact | undefined {
  if (input.viewerId ? input.viewerId === input.sellerId : !(input.guestViewer && visitorConsentOf(input.data))) return undefined;
  const sharing = contactSharingOf(input.data);
  if (!sharing || (!sharing.phone && !sharing.whatsapp) || !sharing.grantedAt) return undefined;
  const listingPhone = (input.data as { contactPhone?: unknown }).contactPhone;
  const own = typeof listingPhone === "string" && listingPhone.trim() ? listingPhone.trim() : undefined;
  const raw = own ?? input.seller.normalizedPhone ?? undefined;
  if (!raw) return undefined;
  const number = displayPhone(raw, input.countryCode);
  const extras = sharing.phone && Array.isArray((input.data as { extraContactPhones?: unknown }).extraContactPhones)
    ? [...new Set((input.data as { extraContactPhones: unknown[] }).extraContactPhones.filter((value): value is string => typeof value === "string").map((value) => displayPhone(value, input.countryCode)))].filter((value) => value !== number).slice(0, 2)
    : [];
  return {
    phone: sharing.phone ? number : null,
    whatsapp: sharing.whatsapp ? number : null,
    ...(extras.length ? { additionalPhones: extras } : {}),
    // Only the verified account number counts as verified; any other number never does.
    phoneVerified: number === (input.seller.normalizedPhone ? displayPhone(input.seller.normalizedPhone, input.countryCode) : null) && input.seller.phoneVerified,
    consentedAt: sharing.grantedAt,
  };
}

/** Plain Arabic for the review card and the buyer's card. */
export function contactSharingLabel(sharing: { phone: boolean; whatsapp: boolean; visitors?: boolean } | undefined): string {
  if (!sharing || (!sharing.phone && !sharing.whatsapp)) return "لا يظهر أي رقم للمشترين (التواصل عبر محادثة جاسم فقط)";
  if (sharing.visitors) {
    if (sharing.phone && sharing.whatsapp) return "يظهر رقمك وواتساب للمشترين المسجلين وللزوار الذين يفتحون الإعلان";
    return sharing.phone ? "يظهر رقمك للمشترين المسجلين وللزوار الذين يفتحون الإعلان" : "يظهر واتساب للمشترين المسجلين وللزوار الذين يفتحون الإعلان";
  }
  if (sharing.phone && sharing.whatsapp) return "يظهر رقمك وواتساب للمشترين المسجلين الذين يفتحون الإعلان";
  return sharing.phone ? "يظهر رقمك للمشترين المسجلين الذين يفتحون الإعلان" : "يظهر واتساب للمشترين المسجلين الذين يفتحون الإعلان";
}

export const UNVERIFIED_PHONE_LABEL = "رقم غير متحقق منه";

/**
 * G-16: one phone format on the offer page. A valid number becomes E.164 (+9627…), read in the
 * listing's country when it is written locally (07…); anything unparseable is shown as stored.
 */
export function displayPhone(value: string, countryCode?: string): string {
  const digits = value.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const cleaned = digits.replace(/^00/, "+").replace(/[^\d+]/g, "");
  const parsed = parsePhoneNumberFromString(cleaned, (countryCode && /^[A-Z]{2}$/.test(countryCode) ? countryCode : undefined) as CountryCode | undefined);
  return parsed?.isValid() ? parsed.number : value.trim();
}
