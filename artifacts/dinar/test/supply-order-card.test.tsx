import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SupplyOrderCard, supplyKey, unitAt, type SupplyOrder } from "../src/features/ai/SupplyOrderCard";

const PLAN = "11111111-1111-4111-8111-111111111111";
const choice = { listingId: "w1", title: "ماء تجريبي", imageUrl: null, sellerId: "s1", sellerName: "مورد أول", unitPriceMinor: 5_000, tiers: [{ minQuantity: 10, unitPriceMinor: 4_000 }, { minQuantity: 50, unitPriceMinor: 3_500 }], min: 5, max: 200, stockStated: true, fulfilment: "PICKUP" as const, place: "خلدا", payments: ["CASH_IN_PERSON" as const, "CLIQ" as const] };
const plan: SupplyOrder = {
  kind: "SUPPLY_ORDER", currency: "JOD", expired: false, phone: "+962790000555", place: null, method: null,
  lines: [
    { ref: "r0", name: "ماء", quantity: 50, state: "READY", choices: [choice, { ...choice, listingId: "w2", sellerId: "s2", sellerName: "مورد ثان", tiers: [] }] },
    { ref: "r1", name: "عصير", quantity: 10, state: "READY", choices: [{ ...choice, listingId: "j1", title: "عصير تجريبي", sellerId: "s2", sellerName: "مورد ثان", tiers: [], unitPriceMinor: 2_000, min: 1, max: 1000, stockStated: false, fulfilment: "DELIVERY", payments: ["CASH_IN_PERSON"] }] },
    { ref: "r2", name: "شاي", quantity: 5, state: "NONE" },
    { ref: "r3", name: "سكر", quantity: 3, state: "SENT", order: { id: "o1", status: "CREATED", title: "سكر تجريبي", sellerName: "مورد ثالث", totalMinor: 9_000 } },
  ],
};
function html(data: SupplyOrder) {
  const client = new QueryClient();
  client.setQueryData(supplyKey(PLAN), data);
  return renderToStaticMarkup(<QueryClientProvider client={client}><SupplyOrderCard planId={PLAN} /></QueryClientProvider>);
}
const count = (text: string, id: string) => text.split(`data-testid="${id}"`).length - 1;

test("the card groups products by supplier with the price each order is charged", () => {
  const card = html(plan);
  assert.deepEqual([unitAt(choice, 9), unitAt(choice, 10), unitAt(choice, 50)], [5_000, 4_000, 3_500]);
  assert.deepEqual([count(card, "supply-supplier"), count(card, "supply-line"), count(card, "supply-sent"), count(card, "supply-choice")], [2, 2, 1, 2]);
  assert.match(card, /data-testid="supply-total"[^>]*>[^<]*195\.000/, "175 + 20; the sent line is not counted again");
  assert.match(card, /لم يذكر المخزون/);
  assert.match(card, /5 شاي/);
  assert.match(card, /بانتظار قبول البائع/);
  assert.match(card, /supply-city/, "a delivered product needs the shop's address");
  assert.match(card, /جاسم لا يستلم أي مبلغ/);
});

test("nothing left to send shows no button", () => {
  const card = html({ ...plan, lines: plan.lines.slice(2) });
  assert.doesNotMatch(card, /supply-submit/);
});
