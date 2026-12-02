import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createInitialCompositionState,
  reduceComposition,
  type CompositionSlot,
} from "../src/features/ai/smart-store/composition-reducer";
import { MealComposerSection } from "../src/features/ai/smart-store/MealComposerSection";

const MANDI_SLOTS: CompositionSlot[] = [
  {
    slotId: "rice",
    label: "قاعدة الأرز",
    required: true,
    options: [
      { id: "mandi-rice", label: "أرز مندي مدخن", available: true },
      { id: "madghout-rice", label: "أرز مضغوط", available: true },
    ],
  },
  {
    slotId: "protein",
    label: "اللحم / الدجاج",
    required: true,
    options: [
      { id: "lamb", label: "مندي لحم بلدي", available: true, priceLabel: "8.00 د.أ" },
      { id: "chicken", label: "مندي دجاج محمّر", available: true, priceLabel: "5.50 د.أ" },
      { id: "kingfish", label: "سمك كنعد مشوي", available: false },
    ],
  },
  {
    slotId: "addons",
    label: "الإضافات والمشروبات",
    required: false,
    multi: true,
    options: [
      { id: "pepsi", label: "بيبسي بارد", available: true, priceLabel: "+0.75 د.أ" },
      { id: "salad", label: "سلطة وسحاوق", available: true, priceLabel: "+1.00 د.أ" },
    ],
  },
];

test("SS03.1 Partial slot patch ('غيّر اللحم إلى دجاج') preserves rice, Pepsi, salad, and quantity", () => {
  let state = createInitialCompositionState(
    "meal-card-1",
    1,
    MANDI_SLOTS,
    { rice: ["mandi-rice"], protein: ["lamb"], addons: ["pepsi", "salad"] },
    2,
  );
  // Swap ONLY protein from lamb -> chicken
  state = reduceComposition(state, { type: "PATCH_SLOT", slotId: "protein", optionId: "chicken" }, MANDI_SLOTS);
  assert.deepEqual(state.selectedBySlot.protein, ["chicken"]);
  assert.deepEqual(state.selectedBySlot.rice, ["mandi-rice"]);
  assert.deepEqual(state.selectedBySlot.addons, ["pepsi", "salad"]);
  assert.equal(state.quantity, 2);
  assert.equal(state.lastError, null);
});

test("SS03.2 Requesting unavailable item ('سمك كنعد مشوي') refuses selection and preserves existing meal", () => {
  const initial = createInitialCompositionState(
    "meal-card-1",
    1,
    MANDI_SLOTS,
    { rice: ["mandi-rice"], protein: ["lamb"], addons: ["pepsi"] },
    1,
  );
  const next = reduceComposition(
    initial,
    { type: "PATCH_SLOT", slotId: "protein", optionId: "kingfish" },
    MANDI_SLOTS,
  );
  assert.deepEqual(next.selectedBySlot.protein, ["lamb"]);
  assert.deepEqual(next.selectedBySlot.addons, ["pepsi"]);
  assert.match(next.lastError ?? "", /غير متاح/);

  const html = renderToStaticMarkup(
    <MealComposerSection
      storeName="مطعم أرض السعيدة"
      mealTitle="وجبة مندي يمني"
      slots={MANDI_SLOTS}
      state={next}
      serverTotalLabel="8.75 د.أ"
      isFixturePreview
      dir="rtl"
    />,
  );
  assert.match(html, /meal-composer-error/);
  assert.match(html, /8\.75 د\.أ/);
  assert.match(html, /meal-fixture-notice/);
});
