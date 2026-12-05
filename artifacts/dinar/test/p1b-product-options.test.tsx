/**
 * 1B — product options in the browser: the card shows what the server sent (availability, the
 * group's rule, differences) and computes nothing; the cart keeps each choice as its own line;
 * checkout sends value ids and the shown total, never a price per option.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { SmartStoreCardView } from "../src/features/ai/smart-store/SmartStoreCardView";
import { getCartTotalMinor, hasSelectionIssue, lineKeyOf, setCartEntryQuantity, addCartEntry, type CartEntry } from "../src/cart/cart-domain";
import { checkoutFingerprint } from "../src/features/checkout-request";

const jod = (minor: number) => ({ minor, currency: "JOD", scale: 3, label: `${(minor / 1000).toFixed(3)} د.أ` });
const burger = SmartStoreCard.parse({
  cardId: "c1",
  revision: 3,
  vertical: "FOOD",
  store: { name: "مطعم", kind: "INDIVIDUAL", sponsored: false, verified: false, mode: "SELL_INSIDE_JASSIM" },
  sections: [
    { kind: "PRODUCT_DETAIL", productId: "l1", title: "برغر كلاسيك", price: jod(2500), media: [] },
    { kind: "VARIANT_PICKER", groupId: "gsize", label: "الحجم", style: "SIZE", options: [{ id: "vs", label: "صغير", available: true, selected: false }, { id: "vl", label: "كبير", delta: jod(1250), available: true, selected: true }, { id: "vx", label: "عائلي", delta: jod(3000), available: false, selected: false }] },
    { kind: "CUSTOMIZER", groupId: "gadd", label: "إضافات", multi: true, required: false, max: 2, options: [{ id: "vc", label: "جبنة شيدر", delta: jod(350), available: true, selected: true }, { id: "vo", label: "بصل مكرمل", delta: jod(200), available: false, selected: false }, { id: "vp", label: "صوص خاص", delta: jod(150), available: true, selected: false }] },
    { kind: "VARIANT_PICKER", groupId: "qty", label: "الكمية", style: "STEPPER", options: [{ id: "q1", label: "1", available: true, selected: true }] },
  ],
  primaryAction: { kind: "ADD_TO_CART", label: "أضف الطلب إلى السلة" },
  status: "READY",
  quote: { total: jod(4100), lines: [{ label: "برغر كلاسيك", amount: jod(2500) }, { label: "الحجم: كبير", amount: jod(1250) }, { label: "إضافات: جبنة شيدر", amount: jod(350) }], final: true },
});

test("P1B-1 the card shows the server's availability, rule and differences; the total is the server's", () => {
  const html = renderToStaticMarkup(<Router ssrPath="/"><SmartStoreCardView card={burger} onEvent={() => undefined} /></Router>);
  assert.match(html, /data-available="false"[^>]*>[\s\S]*?بصل مكرمل/, "a sold-out add-on is marked unavailable");
  assert.match(html, /بصل مكرمل — غير متاح/, "and announced as such");
  assert.match(html, /حتى 2/, "the add-on maximum comes from the server");
  assert.match(html, /عائلي — غير متاح/, "an unavailable size is announced");
  assert.ok(html.includes("4.100"), "the total shown is the server quote");
  assert.ok(!html.includes("4.300") && !html.includes("6.750"), "no client-side arithmetic of unavailable values");
});

const line = (over: Partial<CartEntry>): CartEntry => ({
  listingId: "l1", title: "برغر", imageUrl: "", sellerId: "s", sellerName: "مطعم", unitPrice: "2.500", currency: "JOD", quantity: 1,
  fulfilmentType: "PICKUP", inventoryMode: "LIMITED", availableQuantity: 10, ...over,
});

test("P1B-2 cart lines: one listing with two choices is two lines; quantity changes touch one line only", () => {
  const large = line({ lineKey: "l1:aaa", selectionKey: "aaa", selection: ["vl", "vc"], unitPrice: "4.100", chosenOptions: [{ groupLabel: "الحجم", valueLabel: "كبير", delta: "1.250", deltaMinor: 1250 }] });
  const small = line({ lineKey: "l1:bbb", selectionKey: "bbb", selection: ["vs"], quantity: 2 });
  const plain = line({ listingId: "l2", unitPrice: "7.000" });
  assert.equal(lineKeyOf(plain), "l2", "a line without options keeps the listing id as its key");
  const items = [large, small, plain];
  const changed = setCartEntryQuantity(items, "l1:bbb", 3);
  assert.ok(changed.ok);
  assert.deepEqual(changed.ok && changed.items.map((item) => item.quantity), [1, 3, 1]);
  const added = addCartEntry(items, { ...large }, 1);
  assert.ok(added.ok && added.items.length === 3 && added.items[0]!.quantity === 2, "the same choice merges into its own line");
  assert.equal(getCartTotalMinor(items), 4100 + 5000 + 7000, "the sum of the server's line prices");
  assert.equal(hasSelectionIssue([...items, line({ lineKey: "l1:ccc", selectionIssue: { code: "VALUE_UNAVAILABLE", message: "x" } })]), true);
});

test("P1B-3 checkout intent: other options or another shown price is another request; plain lines keep their key", () => {
  const plain = [{ listingId: "l2", quantity: 1, fulfilmentType: "PICKUP" }];
  assert.equal(checkoutFingerprint(plain, ""), "l2:1:PICKUP#", "unchanged for carts without options");
  const a = checkoutFingerprint([{ listingId: "l1", quantity: 1, fulfilmentType: "PICKUP", selectionKey: "aaa", unitPrice: "4.100" }], "");
  const b = checkoutFingerprint([{ listingId: "l1", quantity: 1, fulfilmentType: "PICKUP", selectionKey: "bbb", unitPrice: "4.100" }], "");
  const c = checkoutFingerprint([{ listingId: "l1", quantity: 1, fulfilmentType: "PICKUP", selectionKey: "aaa", unitPrice: "4.600" }], "");
  assert.notEqual(a, b);
  assert.notEqual(a, c);
});

test("P1B-4 the stage never offers a sold-out value: a layer the seller marked unavailable is disabled and announced", () => {
  const staged = SmartStoreCard.parse({
    ...burger,
    presentation: { stage: "LAYERED_STACK", size: "WIDE" },
    sections: [
      ...burger.sections,
      { kind: "STAGE", mode: "LAYERED_STACK", layers: [
        { groupId: "gadd", optionId: "vc", label: "جبنة شيدر", category: "cheese", color: "#f2b84b", required: false, active: true },
        { groupId: "gadd", optionId: "vo", label: "بصل مكرمل", category: "onion", color: "#7c3aed", required: false, active: false },
      ] },
    ],
  });
  const html = renderToStaticMarkup(<Router ssrPath="/"><SmartStoreCardView card={staged} onEvent={() => undefined} /></Router>);
  const onion = html.match(/<button[^>]*data-testid="stage-layer-vo"[^>]*>/)?.[0] ?? "";
  assert.ok(onion, "the layer is drawn");
  assert.match(onion, /disabled=""/, "and cannot be chosen");
  assert.match(onion, /aria-label="بصل مكرمل — غير متاح"/);
  const cheese = html.match(/<button[^>]*data-testid="stage-layer-vc"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(cheese, /disabled=""/, "an available layer stays a control");
});
