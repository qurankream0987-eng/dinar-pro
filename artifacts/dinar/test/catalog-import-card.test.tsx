/**
 * PDF-to-Product-Catalog card in the browser: what can be saved comes from the server's blockers,
 * likely duplicates are not pre-selected, the report says exactly what was saved and skipped, and
 * the conversation keeps the CATALOG_IMPORT block (by id only).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { CatalogImportView } from "@workspace/api-zod/catalog-import";
import { normalizeMessage } from "../src/features/ai/ai-api";
import { CatalogImportCard } from "../src/features/ai/catalog-import/CatalogImportCard";
import { catalogPdfProblem, isCatalogPdf } from "../src/features/ai/catalog-import/upload";
import { NOTE_TEXT, defaultSelection, normalizeAmountInput, priceText, readyItems, reportText, savableSelection } from "../src/features/ai/catalog-import/catalog-import-model";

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

test("PDF-UI-3 the report names every saved and skipped product and why", () => {
  const text = reportText({
    saved: [{ itemId: "a", listingId: "l9", title: "برغر" }],
    skipped: [
      { itemId: "b", name: "برغر نباتي", reasons: ["PRICE_ON_REQUEST"] },
      { itemId: "x", name: "AirPods", reasons: ["CURRENCY_MISMATCH"] },
      { itemId: "a", name: "برغر", reasons: ["IMAGE_NOT_KEPT"] },
    ],
  });
  assert.match(text, /حُفظ 1 منتج كمسودات غير منشورة/);
  assert.match(text, /لم يُحفظ 2/);
  assert.match(text, /«برغر نباتي» \(السعر «عند الطلب»: اكتب السعر\)/);
  assert.match(text, /«AirPods» \(العملة تختلف عن عملة سوقك/);
  assert.match(text, /حُفظ بلا صورة: «برغر»/);
  assert.equal(reportText({ saved: [], skipped: [] }), "لم يُحفظ أي منتج.");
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
  const html = renderToStaticMarkup(<CatalogImportCard importId="imp1" />);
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
