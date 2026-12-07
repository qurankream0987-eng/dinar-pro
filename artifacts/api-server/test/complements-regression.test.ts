import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPLEMENT_RULES,
  complementRulesFor,
  extractBudgetCeilingMinor,
  isSameProductTypeOrAlternative,
  withTurnText,
} from "../src/lib/complements";

test("buyer intent: Arabic and English opt-out phrasings suppress all complements", () => {
  for (const phrase of [
    "شامبو فقط",
    "أريد شامبو بدون اقتراحات",
    "أبي جوال لحاله",
    "لابتوب بدون إضافات",
    "shampoo only",
    "iphone no extras",
  ]) {
    const rules = withTurnText(phrase, () => complementRulesFor("شامبو"));
    assert.equal(rules.length, 0, `expected 0 complements for "${phrase}"`);
  }
});

test("complement vs alternative & product type: rejects primary item even if title mentions complement", () => {
  const phoneRule = COMPLEMENT_RULES.find((r) => r.trigger.test("جوال"))!;
  const chargerItem = phoneRule.items.find((i) => i.search === "شاحن")!;

  assert.equal(
    isSameProductTypeOrAlternative(
      { title: "آيفون 15 برو مع شاحن أصلي", category: "جوالات", description: "هاتف ذكي" },
      chargerItem,
      "جوال",
    ),
    true,
    "a phone bundled with a charger is an alternative phone, not a charger complement",
  );

  assert.equal(
    isSameProductTypeOrAlternative(
      { title: "شاحن سريع 65 واط", category: "إكسسوارات", description: "شاحن USB-C" },
      chargerItem,
      "جوال",
    ),
    false,
    "a standalone charger is a valid complement",
  );
});

test("budget ceiling: extracts Arabic and English budget limits in minor units", () => {
  assert.equal(extractBudgetCeilingMinor("أبي شامبو تحت 15", 3), 15_000);
  assert.equal(extractBudgetCeilingMinor("جوال بحد أقصى 25.5", 3), 25_500);
  assert.equal(extractBudgetCeilingMinor("laptop under 200", 2), 20_000);
  assert.equal(extractBudgetCeilingMinor("شامبو للشعر الجاف", 3), null);
});
