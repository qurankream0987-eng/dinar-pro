/**
 * Publish rule, owner decisions 2026-12-19 — pure and offline.
 *
 * «السعر عند الطلب» (QUOTE_REQUIRED, no amount) publishes and stays out of paid ads; a business
 * catalog product publishes without a photo (placeholder) and stays out of paid ads; the phone
 * rule is unchanged (consent required, the account number is the default); everything else that
 * was refused before is still refused.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  listingCatalogPlaceholder,
  listingPriceOnRequest,
  listingPublicationGaps,
  paidAdsExclusion,
  publicListingCompliantSql,
} from "../src/lib/publication-requirements.ts";

const photo = "/objects/listing-photos/u1/a.jpg";
const consent = { phone: true, whatsapp: false, grantedAt: "2026-12-19T00:00:00.000Z" };
const seller = { normalizedPhone: "+962791234567" };
const quoteData = { imageUrl: photo, contactSharing: consent, priceRepresentation: "QUOTE_REQUIRED" };
const quote = { unitPriceMinor: null, pricingMode: "OPEN_TO_OFFERS" };

test("price on request publishes, open-to-offers without an amount does not", () => {
  assert.deepEqual(listingPublicationGaps(quoteData, seller, "JO", quote), []);
  assert.equal(listingPriceOnRequest(quoteData, quote), true);
  assert.deepEqual(listingPublicationGaps(quoteData, seller, "JO", { unitPriceMinor: null, pricingMode: "QUOTE_REQUIRED" }), []);
  const open = { imageUrl: photo, contactSharing: consent };
  assert.deepEqual(listingPublicationGaps(open, seller, "JO", quote), ["PRICE"]);
  // A caller that does not pass the pricing mode keeps the strict rule.
  assert.deepEqual(listingPublicationGaps(quoteData, seller, "JO", { unitPriceMinor: null }), ["PRICE"]);
});

test("a business catalog product publishes without a photo; a personal listing does not", () => {
  const data = { contactSharing: consent };
  const priced = { unitPriceMinor: 500, pricingMode: "FIXED" };
  assert.deepEqual(listingPublicationGaps(data, seller, "JO", { ...priced, businessProfileId: "b1" }), []);
  assert.equal(listingCatalogPlaceholder(data, { ...priced, businessProfileId: "b1" }), true);
  assert.deepEqual(listingPublicationGaps(data, seller, "JO", priced), ["IMAGE"]);
});

test("the phone rule is unchanged: consent is required, the account number is the default", () => {
  const priced = { unitPriceMinor: 500, pricingMode: "FIXED", businessProfileId: "b1" };
  assert.deepEqual(listingPublicationGaps({ imageUrl: photo }, seller, "JO", priced), ["PHONE"]);
  assert.deepEqual(listingPublicationGaps({ imageUrl: photo, contactSharing: consent }, seller, "JO", priced), []);
  assert.deepEqual(listingPublicationGaps({ imageUrl: photo, contactSharing: consent }, { normalizedPhone: null }, "JO", priced), ["PHONE"]);
});

test("paid ads exclude price on request and listings without a real photo", () => {
  assert.match(paidAdsExclusion(quoteData, quote) ?? "", /السعر عند الطلب/u);
  assert.ok(paidAdsExclusion({ contactSharing: consent }, { unitPriceMinor: 500, pricingMode: "FIXED", businessProfileId: "b1" }));
  assert.equal(paidAdsExclusion({ imageUrl: photo }, { unitPriceMinor: 500, pricingMode: "FIXED" }), undefined);
});

test("the SQL twin admits catalog products and price on request", () => {
  const text = new PgDialect().sqlToQuery(publicListingCompliantSql()).sql;
  assert.match(text, /"business_profile_id" IS NOT NULL/u);
  assert.match(text, /'QUOTE_REQUIRED'/u);
  assert.match(text, /->>'priceRepresentation' = 'QUOTE_REQUIRED'/u);
});
