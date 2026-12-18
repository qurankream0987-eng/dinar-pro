/**
 * Jassim Ads — what Jassim says about the catalog (owner directive, phase A §3–§4).
 *
 * Pure and offline: the amounts come from the rows this test passes, like the server reads them.
 * It proves the benefits, the prices, the honest limits (no guarantee, not-on-sale) and the routing
 * that keeps a question away from the campaign builder.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adviceIntent,
  answerCatalogQuestion,
  comparePlacements,
  optionsCard,
  placementNamed,
  placementPrices,
} from "../src/lib/ads/ads-advice.ts";
import type { CatalogRow } from "../src/lib/ads/conversational-campaign.ts";

const row = (placement: string, days: number, jod: number, available = true): CatalogRow => ({
  productId: `${placement}-${days}`,
  placement,
  subjectKinds: ["LISTING"],
  pricingUnit: "PERIOD",
  priceMinor: jod * 1000,
  durationDays: days,
  currencyCode: "JOD",
  available,
});

const ROWS: CatalogRow[] = [
  row("HERO", 3, 8),
  row("HERO", 7, 15),
  row("HERO", 14, 27),
  row("SIDEBAR", 7, 4),
  row("SIDEBAR", 14, 7),
  row("TOP_BAR", 3, 3),
  row("TOP_BAR", 7, 6),
  row("FEATURED", 3, 2),
  row("FEATURED", 7, 4),
  row("FEATURED_STORE", 7, 15),
  row("SPONSORED_SEARCH", 1, 1),
];

const INPUT = { rows: ROWS, minorUnitScale: 3, currencyCode: "JOD" };

test("ADV-01: the options card lists only placements the catalog prices, in catalog amounts", () => {
  const card = optionsCard(INPUT);
  assert.equal(card.title, "خيارات الترويج المتاحة");
  const hero = card.items.find((item) => item.id === "HERO")!;
  assert.deepEqual(hero.prices, ["3 يومًا: 8 JOD", "7 يومًا: 15 JOD", "14 يومًا: 27 JOD"]);
  assert.equal(hero.forSale, true);
  assert.ok(!card.items.some((item) => item.id === "STORE_BOOST"));
});

test("ADV-02: Product Boost and Featured Store are both on sale now that each has a surface", () => {
  // 2026-12-15: Product Boost has its own placement, served in the labelled search and
  // recommendation slots, so no priced placement is left without a surface (was: not on sale).
  const card = optionsCard({ ...INPUT, rows: [...ROWS, row("PRODUCT_BOOST", 7, 4), row("FEATURED_STORE", 7, 15)] });
  const productBoost = card.items.find((item) => item.id === "PRODUCT_BOOST")!;
  assert.equal(productBoost.forSale, true);
  assert.ok(!productBoost.note?.includes("غير مهيأ"));
  assert.equal(card.items.find((item) => item.id === "FEATURED_STORE")!.forSale, true);
});

test("ADV-03: the benefit question names the benefit and the approved prices", () => {
  const answer = answerCatalogQuestion("ما فائدة الإعلان الجانبي؟", INPUT)!;
  assert.equal(answer.kind, "BENEFIT");
  assert.ok(answer.text.includes("الموضع الجانبي"));
  assert.ok(answer.text.includes("7 يومًا: 4 JOD"));
});

test("ADV-04: comparing two placements names both, their prices and no winner", () => {
  const answer = answerCatalogQuestion("ما الفرق بين الإعلان الرئيسي و Product Boost؟", INPUT)!;
  assert.equal(answer.kind, "COMPARE");
  assert.ok(answer.text.includes("الإعلان الرئيسي"));
  assert.ok(answer.text.includes("ترويج منتج"));
  assert.ok(answer.text.includes("ليس أحدهما أفضل"));
});

test("ADV-05: the price is never a promise of sales", () => {
  const answer = answerCatalogQuestion("هل السعر يضمن المبيعات؟", INPUT)!;
  assert.equal(answer.kind, "NO_GUARANTEE");
  assert.ok(answer.text.startsWith("لا."));
  assert.ok(answer.text.includes("لا يضمن"));
});

test("ADV-06: fixed period and per-click are explained as two different charges", () => {
  const answer = answerCatalogQuestion("ما الفرق بين الدفع مقابل مدة والدفع مقابل النقرة؟", INPUT)!;
  assert.equal(answer.kind, "PRICING_MODE");
  assert.ok(answer.text.includes("مقابل مدة ثابتة"));
  assert.ok(answer.text.includes("النقرة المؤهلة"));
});

test("ADV-07: the daily budget question answers with the catalog budgets, and fixed ads have none", () => {
  const answer = answerCatalogQuestion("ما الحد الأدنى للميزانية اليومية؟", INPUT)!;
  assert.equal(answer.kind, "DAILY_BUDGET");
  assert.ok(answer.text.includes("1 JOD"));
  assert.ok(answer.text.includes("لا تحتاج ميزانية يومية"));
});

test("ADV-08: stopping, several types and duration changes are answered from the real rules", () => {
  assert.equal(answerCatalogQuestion("هل أستطيع إيقاف الحملة؟", INPUT)!.kind, "CAN_STOP");
  assert.equal(answerCatalogQuestion("هل يمكنني تشغيل أكثر من نوع إعلان؟", INPUT)!.kind, "MULTIPLE");
  const duration = answerCatalogQuestion("ماذا يحدث إذا اخترت 7 أيام في الإعلان الرئيسي؟", INPUT)!;
  assert.equal(duration.kind, "DURATION");
  assert.ok(duration.text.includes("7 يومًا: 15 JOD"));
});

test("ADV-09: a question about Product Boost answers its benefit, not a refusal", () => {
  // 2026-12-15: Product Boost is on sale (its own placement); the answer names what it does.
  const answer = answerCatalogQuestion("ايش فايدة ترويج منتج؟", INPUT)!;
  assert.equal(answer.kind, "BENEFIT");
  assert.ok(!answer.text.includes("غير معروض للبيع"), answer.text);
  assert.ok(answer.text.includes("تعزيز ظهور منتج محدد"), answer.text);
});

test("ADV-10: a campaign sentence is not a catalog question", () => {
  assert.equal(adviceIntent("أريد أن أروّج بضاعتي"), null);
  assert.equal(adviceIntent("أخفِ الإعلان الجانبي"), null);
  assert.equal(adviceIntent("جهّز الإعلان"), null);
  assert.equal(answerCatalogQuestion("أريد أن أروّج بضاعتي", INPUT), null);
});

test("ADV-11: the options and the comparison questions are recognised as advice, not as a campaign", () => {
  assert.equal(adviceIntent("ما خيارات الترويج المتاحة؟"), "OPTIONS");
  assert.equal(adviceIntent("قارن بين الإعلان الرئيسي والجانبي"), "COMPARE");
  assert.equal(adviceIntent("ما فائدة الإعلان الجانبي؟"), "EXPLAIN");
});

test("ADV-12: placement names are read from the seller's own words", () => {
  assert.equal(placementNamed("الإعلان الرئيسي"), "HERO");
  assert.equal(placementNamed("شريط المنتجات المروّجة"), "TOP_BAR");
  assert.equal(placementNamed("إعلان في البحث"), "SPONSORED_SEARCH");
  assert.equal(placementNamed("روح بيع لي"), "DEMAND");
  assert.equal(placementNamed("جهّز الإعلان"), null);
});

test("ADV-13: prices come from the rows, never from the module", () => {
  const expensive = { ...INPUT, rows: ROWS.map((item) => (item.placement === "HERO" ? { ...item, priceMinor: item.priceMinor * 2 } : item)) };
  const hero = placementPrices("HERO", expensive);
  assert.equal(hero[0]!.label, "3 يومًا: 16 JOD");
  assert.ok(comparePlacements("HERO", "SIDEBAR", expensive).includes("16 JOD"));
});
