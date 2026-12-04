import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildLiveSuggestions,
  restoreSearchReturnState,
  saveSearchReturnState,
  sliceProgressiveResults,
  toggleCompareSelection,
} from "../src/features/search/search-ux-state";
import { SearchCompareDrawer } from "../src/features/search/SearchCompareDrawer";

test("G-UX-02.1 Query and dynamic filters persist and restore cleanly when returning from a result", () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  };
  try {
    saveSearchReturnState({
      query: "مندي لحم",
      category: "المطاعم",
      fulfilment: "DELIVERY",
      city: "عمّان",
      inStock: true,
      sort: "PRICE_ASC",
    });
    const restored = restoreSearchReturnState();
    assert.deepEqual(restored, {
      query: "مندي لحم",
      category: "المطاعم",
      fulfilment: "DELIVERY",
      city: "عمّان",
      inStock: true,
      sort: "PRICE_ASC",
    });
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test("G-UX-02.2 buildLiveSuggestions derives suggestions strictly from real categories, recent queries, and real titles", () => {
  const suggestions = buildLiveSuggestions({
    query: "هاتف",
    categories: ["إكسسوارات هاتف", "ملابس"],
    recent: ["هاتف مستعمل عمّان"],
    listingTitles: ["هاتف جالكسي S24", "هاتف"],
  });
  assert.deepEqual(
    suggestions.map((s) => `${s.kind}:${s.label}`),
    ["CATEGORY:إكسسوارات هاتف", "RECENT:هاتف مستعمل عمّان", "LISTING:هاتف جالكسي S24"],
  );
});

test("G-UX-02.3 toggleCompareSelection caps at 4 items and sliceProgressiveResults paginates long lists", () => {
  let ids: string[] = [];
  for (const id of ["a", "b", "c", "d", "e"]) ids = toggleCompareSelection(ids, id);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
  ids = toggleCompareSelection(ids, "b");
  assert.deepEqual(ids, ["a", "c", "d"]);

  const many = Array.from({ length: 60 }, (_, i) => i);
  const page1 = sliceProgressiveResults(many, 24);
  assert.equal(page1.visible.length, 24);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.remaining, 36);
});

test("G-UX-02.4 SearchCompareDrawer keeps distinct stores/sources clearly badged and exposes Ask Jassim bridge", () => {
  const html = renderToStaticMarkup(
    <SearchCompareDrawer
      items={[
        {
          id: "o1",
          title: "سماعة لاسلكية",
          sellerName: "متجر النور",
          provenance: "NATIVE_STORE",
          priceLabel: "45.00 د.أ",
          city: "عمّان",
          available: true,
        },
        {
          id: "o2",
          title: "سماعة احترافية",
          sellerName: "شريك سلة",
          provenance: "CONNECT_PARTNER",
          priceLabel: "52.00 د.أ",
          city: "إربد",
          available: true,
        },
      ]}
      onRemove={() => undefined}
      onClear={() => undefined}
      onAskJassim={() => undefined}
      dir="rtl"
    />,
  );
  assert.match(html, /data-provenance="NATIVE_STORE"/);
  assert.match(html, /data-provenance="CONNECT_PARTNER"/);
  assert.match(html, /search-compare-ask-jassim/);
  assert.match(html, /اسأل جاسم عن هذه المقارنة/);
});

test("G-UX-02.5 SearchCompareDrawer shows no source badge when the server did not state one", () => {
  const html = renderToStaticMarkup(
    <SearchCompareDrawer
      items={[
        { id: "o3", title: "كرسي مكتب", sellerName: "بائع", priceLabel: "30.00 د.أ", available: true },
      ]}
      onRemove={() => undefined}
      onClear={() => undefined}
      onAskJassim={() => undefined}
      dir="rtl"
    />,
  );
  assert.doesNotMatch(html, /data-provenance=/);
  assert.doesNotMatch(html, /متجر ذكي في جاسم/);
});
