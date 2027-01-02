export const LISTING_REQUEST = "dinar:listing";
export type ListingRequest = { action: "BUY" | "OFFER"; listingId: string; title: string };

/** Asks the open conversation to act on one named listing. False when no conversation is on this page. */
export function requestListing(detail: ListingRequest): boolean {
  return !window.dispatchEvent(new CustomEvent(LISTING_REQUEST, { cancelable: true, detail }));
}
