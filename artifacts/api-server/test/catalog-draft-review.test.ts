/**
 * The merchant review: a draft is never approved by accident, an approval cannot cover values that
 * were not reviewed, and only approved items reach the Smart Catalog Contract.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCatalogDraft, draftSummary, reviewCatalogDraft, type CatalogDraft } from "../src/catalog/catalog-draft";
import type { ExtractedCatalog, ExtractedProduct } from "../src/catalog/catalog-parse";
import { toListingOptions, toSmartCatalogContract } from "../src/catalog/smart-catalog-contract";

const provenance = {
  source: "PDF_TEXT" as const,
  page: 1,
  lineIndex: 3,
  text: "برغر كلاسيك",
  charStart: 0,
  charEnd: 11,
  confidence: 1,
  engine: "pdfjs/text-layer",
};

const product = (overrides: Partial<ExtractedProduct> = {}): ExtractedProduct => ({
  key: "1:برغر كلاسيك",
  name: "برغر كلاسيك",
  priceMinor: 2500,
  currency: "JOD",
  sku: null,
  page: 1,
  lineIndex: 3,
  options: [],
  confidence: 1,
  issues: [],
  provenance: { name: provenance, price: { ...provenance, text: "2.500" } },
  ...overrides,
});

const draftOf = (products: ExtractedProduct[]): CatalogDraft => {
  const extraction: ExtractedCatalog = {
    currency: "JOD",
    products,
    tables: [],
    warnings: [],
    stats: { lines: 10, pages: 1, pagesWithoutText: 0, optionLinesMatched: 0, optionLinesUnmatched: 0 },
  };
  return createCatalogDraft({ id: "draft-1", documentId: "doc-1", extraction, source: { kind: "PDF_TEXT", pages: 1, engine: "pdfjs/text-layer" } });
};

test("a new draft is in review and nothing is approved", () => {
  const draft = draftOf([product()]);
  assert.equal(draft.status, "IN_REVIEW");
  assert.equal(draft.revision, 1);
  assert.deepEqual(draft.items.map((item) => item.status), ["PENDING"]);
  assert.equal(draftSummary(draft).approved, 0);
});

test("a decision at an old revision is refused, so two tabs cannot overwrite each other", () => {
  const draft = draftOf([product()]);
  const first = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ITEM", itemId: draft.items[0]!.id });
  assert.equal(first.ok, true);
  assert.ok(first.ok);
  const second = reviewCatalogDraft(first.draft, { revision: 1, action: "REJECT_ITEM", itemId: first.draft.items[0]!.id });
  assert.equal(second.ok, false);
  assert.ok(!second.ok && second.code === "STALE_REVISION");
});

test("an item without a price cannot be approved — the seller must supply it", () => {
  const draft = draftOf([product({ priceMinor: null, issues: ["NO_PRICE_FOUND"] })]);
  const refused = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ITEM", itemId: draft.items[0]!.id });
  assert.ok(!refused.ok && refused.code === "PRICE_REQUIRED");
  const edited = reviewCatalogDraft(draft, { revision: 1, action: "EDIT_ITEM", itemId: draft.items[0]!.id, patch: { priceMinor: 2500 } });
  assert.ok(edited.ok);
  assert.deepEqual(edited.draft.items[0]?.edited, ["priceMinor"]);
  const approved = reviewCatalogDraft(edited.draft, { revision: edited.draft.revision, action: "APPROVE_ITEM", itemId: draft.items[0]!.id });
  assert.ok(approved.ok);
  assert.equal(approved.draft.status, "APPROVED");
});

test("editing an approved item returns it to review", () => {
  const draft = draftOf([product()]);
  const approved = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ITEM", itemId: draft.items[0]!.id });
  assert.ok(approved.ok);
  const edited = reviewCatalogDraft(approved.draft, { revision: approved.draft.revision, action: "EDIT_ITEM", itemId: draft.items[0]!.id, patch: { title: "برغر كلاسيك كبير" } });
  assert.ok(edited.ok);
  assert.equal(edited.draft.items[0]?.status, "PENDING");
  assert.equal(edited.draft.status, "IN_REVIEW");
});

test("a refused value must be removed before the item can be approved", () => {
  const withDiscount = product({
    options: [{
      label: "خصم",
      provenance,
      values: [{ label: "عرض", deltaMinor: null, provenance, issues: ["NEGATIVE_DELTA_REJECTED"] }],
    }],
  });
  const draft = draftOf([withDiscount]);
  const item = draft.items[0]!;
  const blocked = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ITEM", itemId: item.id });
  assert.ok(!blocked.ok && blocked.code === "VALUE_DELTA_REQUIRED");
  const removed = reviewCatalogDraft(draft, { revision: 1, action: "DROP_VALUE", itemId: item.id, groupId: item.groups[0]!.id, valueId: item.groups[0]!.values[0]!.id });
  assert.ok(removed.ok);
  assert.equal(removed.draft.items[0]?.groups.length, 0, "an empty group disappears with its last value");
  const approved = reviewCatalogDraft(removed.draft, { revision: removed.draft.revision, action: "APPROVE_ITEM", itemId: item.id });
  assert.ok(approved.ok);
});

test("the contract carries only approved items, their options and their provenance", () => {
  const draft = draftOf([
    product({
      options: [{
        label: "الحجم",
        provenance,
        values: [
          { label: "صغير", deltaMinor: 0, provenance, issues: [] },
          { label: "كبير", deltaMinor: 1250, provenance, issues: [] },
        ],
      }],
    }),
    product({ key: "1:بيتزا", name: "بيتزا مشكل", priceMinor: 3750 }),
  ]);
  const refused = toSmartCatalogContract(draft);
  assert.ok(!refused.ok && refused.code === "NOTHING_APPROVED");
  const approved = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ITEM", itemId: draft.items[0]!.id });
  assert.ok(approved.ok);
  const result = toSmartCatalogContract(approved.draft, new Date("2026-12-06T00:00:00Z"));
  assert.ok(result.ok);
  assert.equal(result.contract.contract, "dinar.smart-catalog");
  assert.equal(result.contract.version, 1);
  assert.equal(result.contract.items.length, 1, "the unapproved pizza is not published");
  const item = result.contract.items[0]!;
  assert.equal(item.priceMinor, 2500);
  assert.equal(item.options[0]?.kind, "SIZE");
  assert.equal(item.options[0]?.selection, "SINGLE");
  assert.deepEqual(item.options[0]?.values.map((value) => [value.label, value.deltaMinor]), [["صغير", 0], ["كبير", 1250]]);
  assert.equal(item.source.documentId, "doc-1");
  assert.equal(item.source.page, 1);
  assert.equal(item.source.edited, false);
});

test("the contract's options are the options engine's own shape, so the card engine prices them", () => {
  const draft = draftOf([product({
    options: [{
      label: "إضافات",
      provenance,
      values: [
        { label: "جبنة شيدر", deltaMinor: 350, provenance, issues: [] },
        { label: "صوص خاص", deltaMinor: 150, provenance, issues: [] },
      ],
    }],
  })]);
  const options = toListingOptions({ ...draft.items[0]!, status: "APPROVED" });
  assert.ok(options);
  assert.equal(options.version, 1);
  assert.equal(options.groups[0]?.kind, "ADDON");
  assert.equal(options.groups[0]?.selection, "MULTI");
  assert.equal(options.groups[0]?.required, false);
  assert.equal(options.groups[0]?.min, 0);
  assert.ok(options.groups[0]!.max >= 1);
  for (const group of options.groups) {
    assert.match(group.id, /^[A-Za-z0-9_-]{1,40}$/);
    for (const value of group.values) {
      assert.match(value.id, /^[A-Za-z0-9_-]{1,40}$/);
      assert.ok(value.deltaMinor >= 0, "the options engine rejects negative differences; the contract never emits one");
    }
  }
});

test("approve-all skips items that are not ready and says so instead of silently approving", () => {
  const draft = draftOf([product(), product({ key: "1:سلطة", name: "سلطة سيزر", priceMinor: null })]);
  const result = reviewCatalogDraft(draft, { revision: 1, action: "APPROVE_ALL" });
  assert.ok(result.ok);
  assert.deepEqual(result.draft.items.map((item) => item.status), ["APPROVED", "PENDING"]);
  assert.equal(result.draft.status, "IN_REVIEW");
});
