import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  OutfitComposerSection,
  type OutfitPieceItem,
} from "../src/features/ai/smart-store/OutfitComposerSection";
import { SizeGuideSheet } from "../src/features/ai/smart-store/SizeGuideSheet";

const OUTFIT: OutfitPieceItem[] = [
  {
    slotId: "outerwear",
    slotLabel: "الجاكيت",
    productId: "sku-j1",
    title: "جاكيت صوف كحلي",
    priceLabel: "42.00 د.أ",
    colorLabel: "كحلي",
    selectedSize: "M",
    availableSizes: [
      { size: "S", available: false },
      { size: "M", available: true },
      { size: "L", available: true },
    ],
    inStock: true,
  },
  {
    slotId: "bottom",
    slotLabel: "البنطال",
    productId: "sku-b1",
    title: "بنطال تشينو بيج",
    priceLabel: "28.00 د.أ",
    colorLabel: "بيج",
    selectedSize: "32",
    availableSizes: [{ size: "32", available: true }],
    inStock: true,
  },
];

test("SS04.1 OutfitComposerSection renders university winter outfit under 100 JOD, real size guide, and honest TRY_ON guard", () => {
  const html = renderToStaticMarkup(
    <OutfitComposerSection
      cardId="outfit-1"
      revision={2}
      storeName="دار الأناقة"
      outfitTitle="طقم جامعي شتوي"
      pieces={OUTFIT}
      serverTotalLabel="92.00 د.أ"
      budgetLabel="100 د.أ"
      withinBudget
      sizeGuide={{
        columns: ["الصدر (سم)", "الطول (سم)"],
        rows: [{ size: "M", measurements: { "الصدر (سم)": "100", "الطول (سم)": "70" } }],
      }}
      onSwapPiece={() => undefined}
      onAddOutfitToCart={() => undefined}
      dir="rtl"
    />,
  );
  assert.match(html, /ضمن 100 د\.أ/);
  assert.match(html, /92\.00 د\.أ/);
  assert.match(html, /outfit-swap-outerwear/);
  assert.match(html, /size-guide-sheet/);
  assert.match(html, /outfit-tryon-guard/);
  assert.match(html, /التجربة الافتراضية غير مفعّلة/);
});

test("SS04.2 SizeGuideSheet shows honest unavailable state when store has no size chart", () => {
  const html = renderToStaticMarkup(<SizeGuideSheet columns={[]} rows={[]} dir="rtl" />);
  assert.match(html, /size-guide-unavailable/);
});
