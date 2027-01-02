/**
 * PDF-to-Product-Catalog card in the browser: what can be published comes from the server's
 * blockers, likely duplicates are not pre-selected, products are previewed in the marketplace
 * product card and shown live only when the server published them, the report says exactly what
 * was published and skipped, and the conversation keeps the CATALOG_IMPORT block (by id only).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CatalogImportView } from "@workspace/api-zod/catalog-import";
import { normalizeMessage } from "../src/features/ai/ai-api";
import { CatalogImportCard } from "../src/features/ai/catalog-import/CatalogImportCard";
import { catalogPdfProblem, isCatalogPdf, isPriceSheet } from "../src/features/ai/catalog-import/upload";
import { BLOCKER_TEXT, NOTE_TEXT, baseAmount, defaultSelection, normalizeAmountInput, previewOffer, priceText, publishConfirmText, readyItems, reportText, safeUpdate, savableSelection, tradeText, updateItems, updateText } from "../src/features/ai/catalog-import/catalog-import-model";

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  state: "PENDING",
  name: `منتج ${id}`,
  price: { raw: "2.500 د.أ", amount: "2.500", currency: "JOD" },
  options: [],
  hasImage: false,
  source: { page: 1, lines: [`منتج ${id} ..... 2.500 د.أ`] },
  edited: false,
  blockers: [],
  ...extra,
});
const view = CatalogImportView.parse({
  id: "imp1",
  status: "REVIEW",
  revision: 4,
  fileName: "menu.pdf",
  pageCount: 2,
  marketCurrency: "JOD",
  notes: [],
  items: [
    item("a"),
    item("b", { blockers: ["PRICE_ON_REQUEST"] }),
    item("c", { duplicate: { kind: "EXISTING", listingId: "l1", title: "منتج c" } }),
    item("d", { state: "REMOVED" }),
    item("e", { state: "SAVED", listingId: "l2" }),
  ],
});

test("PDF-UI-1 ready items come from server blockers; duplicates and blocked items are not pre-selected", () => {
  assert.deepEqual(readyItems(view).map((i) => i.id), ["a", "c"]);
  assert.deepEqual([...defaultSelection(view)], ["a"], "a likely duplicate waits for the merchant");
  assert.deepEqual(savableSelection(view, new Set(["a", "b", "c", "d", "e", "zz"])), ["a", "c"], "blocked, removed, saved and unknown ids are never sent");
});

test("PDF-UI-2 prices are shown as printed; unreadable numbers are not guessed", () => {
  assert.equal(priceText(view.items[0]!), "2.500 JOD");
  assert.equal(priceText({ price: { raw: "1,250", amount: "" } }), "«1,250» (غير واضح)");
  assert.equal(priceText({}), "بلا سعر");
  assert.equal(normalizeAmountInput("٢٫٥٠٠"), "2.500");
  assert.equal(normalizeAmountInput("12"), "12");
  assert.equal(normalizeAmountInput("-3"), undefined);
  assert.equal(normalizeAmountInput("abc"), undefined);
});

test("PDF-UI-3 the report names every published and skipped product and why", () => {
  const text = reportText({
    published: [{ itemId: "a", listingId: "l9", title: "برغر" }],
    saved: [],
    skipped: [
      { itemId: "b", name: "برغر نباتي", reasons: ["PRICE_ON_REQUEST"] },
      { itemId: "x", name: "AirPods", reasons: ["CURRENCY_MISMATCH"] },
      { itemId: "a", name: "برغر", reasons: ["IMAGE_NOT_KEPT"] },
    ],
  });
  assert.match(text, /نُشر 1 منتج في متجرك ويظهر للمشترين الآن/);
  assert.match(text, /لم يُنشر 2/);
  assert.match(text, /«برغر نباتي» \(السعر «عند الطلب»: اكتب السعر\)/);
  assert.match(text, /«AirPods» \(العملة تختلف عن عملة سوقك/);
  assert.match(text, /نُشر بلا صورة: «برغر»/);
  assert.equal(reportText({ published: [], saved: [], skipped: [] }), "لم يُنشر أي منتج.");
  // A report stored by the earlier draft-only version still reads honestly.
  assert.match(reportText({ saved: [{ itemId: "a", listingId: "l1", title: "x" }], skipped: [] }), /حُفظ 1 منتج مسودةً غير منشورة لأنها بلا صورة؛ أضف صورة/);
  // The confirmation says what becomes public now and what is kept as a draft (no photo).
  assert.equal(publishConfirmText(3, 0), "سيُنشر 3 منتجات في متجرك ويظهر للمشترين فورًا. توافق؟");
  assert.equal(publishConfirmText(3, 1), "سيُنشر 2 منتجات في متجرك ويظهر للمشترين فورًا. منتج بلا صورة يُحفظ مسودةً حتى تضيف صورة. توافق؟");
  assert.doesNotMatch(publishConfirmText(2, 2), /يظهر للمشترين/, "nothing photo-less is announced as public");
});

test("PDF-UI-4 the conversation keeps the CATALOG_IMPORT block; the card starts by loading the server's import", () => {
  const message = normalizeMessage({
    id: "m1",
    conversationId: "c1",
    actor: "ASSISTANT",
    body: "قرأتُ الملف",
    createdAt: new Date().toISOString(),
    blocks: [{ id: "b1", type: "SURFACE", version: 1, ordinal: 0, payload: { surface: "CATALOG_IMPORT", importId: "imp1", resultSetId: "imp1", listings: [] } }],
  });
  assert.equal(message.blocks.length, 1);
  assert.equal(message.blocks[0]!.payload.surface, "CATALOG_IMPORT");
  assert.equal(message.blocks[0]!.payload.importId, "imp1");
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <CatalogImportCard importId="imp1" />
    </QueryClientProvider>,
  );
  assert.match(html, /data-testid="catalog-import-card"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /أجهّز المنتجات من الملف/);
});

test("PDF-UI-5 composer accepts one PDF within the server's limit", () => {
  const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "menu.pdf", { type: "application/pdf" });
  assert.equal(isCatalogPdf(pdf), true);
  assert.equal(isCatalogPdf(new File(["x"], "MENU.PDF", { type: "" })), true);
  assert.equal(isCatalogPdf(new File(["x"], "photo.png", { type: "image/png" })), false);
  assert.equal(catalogPdfProblem(pdf), "");
  assert.match(catalogPdfProblem(new File([], "empty.pdf", { type: "application/pdf" })), /فارغ/);
  const big = { name: "big.pdf", type: "application/pdf", size: 10 * 1024 * 1024 + 1 } as File;
  assert.match(catalogPdfProblem(big), /10 ميغابايت/);
});

test("PDF-UI-6 review fixes: every new blocker and skip reason has merchant text (no raw codes)", () => {
  const text = reportText({
    published: [],
    saved: [],
    skipped: [
      { itemId: "a", name: "ساعة", reasons: ["PRICE_TOO_HIGH"] },
      { itemId: "b", name: "برغر", reasons: ["OPTION_PRICE_TOO_HIGH"] },
      { itemId: "c", name: "عصير", reasons: ["POSSIBLE_DUPLICATE"] },
      { itemId: "d", name: "كنافة", reasons: ["SAVE_FAILED"] },
    ],
  });
  assert.match(text, /«ساعة» \(السعر أكبر مما يقبله/);
  assert.match(text, /«برغر» \(سعر أحد الخيارات أكبر/);
  assert.match(text, /«عصير» \(قد يكون مكررًا/);
  assert.match(text, /«كنافة» \(تعذر حفظه/);
  assert.doesNotMatch(text, /PRICE_TOO_HIGH|POSSIBLE_DUPLICATE|SAVE_FAILED/);
});

test("PDF-UI-7 lifecycle notes: an expired review and photos left out are told to the merchant", () => {
  assert.match(NOTE_TEXT.EXPIRED!({}), /مرّت 7 أيام دون مراجعة/);
  assert.match(NOTE_TEXT.EXPIRED!({}), /لم يُحفظ شيء لم توافق عليه/);
  assert.match(NOTE_TEXT.IMAGES_SKIPPED!({ count: 12 }), /لم أحتفظ بـ 12 صورة/);
});

test("PDF-UI-8 product-card first: a preview is never shown as published; a published item is the real listing", () => {
  const pending = view.items[0]!;
  const preview = previewOffer(pending, "imp1", "JOD");
  assert.equal(preview.id, "catalog-preview-a", "an unpublished product has no listing id");
  assert.equal((preview as unknown as { status: string }).status, "DRAFT");
  assert.equal(preview.unitPrice, "2.500");
  assert.equal(preview.currency, "JOD");
  const live = previewOffer({ ...pending, state: "PUBLISHED", listingId: "l77" }, "imp1", "JOD");
  assert.equal(live.id, "l77");
  // Saved-as-draft (earlier version) is not live either.
  assert.equal(previewOffer({ ...pending, state: "SAVED", listingId: "l2" }, "imp1", "JOD").id, "catalog-preview-a");
  // The card price is the item price, or the cheapest priced variant; never a guess.
  const sized = { price: undefined, options: [{ kind: "SIZE" as const, label: "الحجم", selection: "SINGLE" as const, required: true, pricedVariants: true, values: [{ label: "كبير", price: { raw: "3", amount: "3.000", currency: "JOD" } }, { label: "صغير", price: { raw: "2", amount: "2.000", currency: "JOD" } }] }] };
  assert.equal(baseAmount(sized), "2.000");
  assert.equal(baseAmount({ price: undefined, options: [] }), null);
});

test("PDF-UI-9 publication needs what a listing needs; refusals carry the listing authority's message", () => {
  for (const code of ["CATEGORY_MISSING", "AREA_MISSING", "FULFILMENT_MISSING", "DESCRIPTION_TOO_SHORT"] as const) assert.ok(BLOCKER_TEXT[code]);
  const text = reportText({ published: [], saved: [], skipped: [{ itemId: "a", name: "برغر", reasons: ["PUBLISH_REFUSED"], message: "أكمل خصائص العرض المطلوبة: الحالة" }] });
  assert.match(text, /«برغر» \(رُفض النشر، أكمل خصائص العرض المطلوبة: الحالة\)/);
  assert.doesNotMatch(text, /PUBLISH_REFUSED/);
});

test("a price-list file: recognised by name, and the supplier's terms are written out", () => {
  assert.ok(isPriceSheet(new File(["x"], "أسعار.XLSX")));
  assert.ok(isPriceSheet(new File(["x"], "list.csv", { type: "application/vnd.ms-excel" })));
  assert.ok(!isPriceSheet(new File(["x"], "menu.pdf")));
  assert.equal(tradeText({ tiers: [{ minQuantity: 10, unitPrice: "2.9" }], minOrder: 5, stock: 200 }), "10+ بسعر 2.9 · أقل طلب 5 · المتوفر 200");
  assert.equal(tradeText(undefined), "");
});

test("a price-update file: before and after in words; a large jump or a problem is not in «update all»", () => {
  const updates = CatalogImportView.parse({
    ...view,
    items: [
      item("a", { update: { title: "مياه", price: { from: "3.100", to: "3.300" }, stock: { from: null, to: 150 } } }),
      item("b", { update: { title: "شاي", price: { from: "3.100", to: "33.000" }, large: true } }),
      item("c", { update: { title: "قهوة", problem: "CURRENCY_UNCLEAR", price: { from: "1.000", to: "1.100" } } }),
      item("d", { state: "UPDATED", update: { title: "عصير", stock: { from: 4, to: 0 } } }),
      item("new"),
    ],
  });
  assert.deepEqual(updateItems(updates).filter(safeUpdate).map((one) => one.id), ["a"]);
  assert.deepEqual(readyItems(updates).map((one) => one.id), ["new"], "an update is never offered as a new product");
  assert.equal(updateText(updates.items[0]!.update!, "JOD"), "السعر من 3.100 إلى 3.300 JOD · المخزون من غير محدد إلى 150");
  assert.equal(updateText(updates.items[3]!.update!, "JOD"), "نفد: سيتوقف عرضه");
  const text = reportText({ updated: [{ itemId: "a", listingId: "l", title: "مياه" }], skipped: [{ itemId: "b", name: "شاي", reasons: ["LARGE_CHANGE"] }] });
  assert.match(text, /^حُدّث 1 منتج/);
  assert.match(text, /بقي دون تحديث 1: «شاي»/);
});
