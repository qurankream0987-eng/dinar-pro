import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DirectOrderForm } from "../src/features/ai/DirectOrderCard";

const TIERS = [{ minQuantity: 10, unitPriceMinor: 4_000 }, { minQuantity: 50, unitPriceMinor: 3_500 }];
function card(listing: object, quantity?: number) {
  const client = new QueryClient();
  client.setQueryData(["direct-order-form", "l1", "ref-12345"], {
    kind: "FORM", ...(quantity ? { quick: true, quantity } : {}),
    listing: { id: "l1", title: "كرتون مياه", imageUrl: null, sellerName: "مورد تجريبي", unitPriceMinor: 5_000, agreedPrice: false, minQuantity: 1, scale: 3, currency: "JOD", available: 200, fulfilment: "PICKUP", pickupPlace: null, options: [], ...listing },
    payments: [{ code: "CASH_IN_PERSON", label: "نقدًا عند التسليم" }], phone: null, place: null, method: null, saved: false,
  });
  return renderToStaticMarkup(<QueryClientProvider client={client}><DirectOrderForm listingId="l1" cardRef="ref-12345" /></QueryClientProvider>);
}
const at = (html: string, id: string) => new RegExp(`data-testid="${id}"[^>]*>([^<]*)`).exec(html)?.[1] ?? "";

test("the card prices the quantity by the tier it reaches and lets it be typed", () => {
  const html = card({ minQuantity: 5, tiers: TIERS }, 50);
  assert.match(at(html, "direct-order-unit"), /3\.500/);
  assert.match(at(html, "direct-order-total"), /175\.000/);
  assert.match(html, /<input[^>]*value="50"[^>]*data-testid="direct-order-quantity"|<input[^>]*data-testid="direct-order-quantity"[^>]*value="50"/);
  assert.match(html, /أقل كمية للطلب: 5/);
  assert.match(at(card({ minQuantity: 5, tiers: TIERS }), "direct-order-total"), /25\.000/, "below the first tier: the listed price");
});

test("without tiers or a minimum the card is as before", () => {
  const html = card({});
  assert.doesNotMatch(html, /direct-order-tiers/);
  assert.match(html, /<span[^>]*data-testid="direct-order-quantity">1</);
});
