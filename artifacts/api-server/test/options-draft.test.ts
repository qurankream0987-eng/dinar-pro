/**
 * Conversational product options — the seller's Arabic becomes a draft, every category through the
 * same rules. Pure: no database, no model, no HTTP (artifacts/api-server/src/ai/options-draft.ts).
 *
 * The board's five categories are here (burger, clothing, phone, furniture, a custom product), plus
 * the safety rules: no assumed price, unchanged ids on edit, removal, availability and re-pricing.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  applyOptionsEdits,
  foldArabic,
  formatMinorAmount,
  namedKindsWithoutValues,
  parseOptionsMessage,
  previewIsStale,
  suggestGroupLabels,
  summarizeDraft,
  toListingOptionsInput,
  validateDraft,
  type StoredOptionGroup,
} from "../src/ai/options-draft";

const scale = 3;
const parse = (message: string) => parseOptionsMessage(message, { scale });
const merge = (current: StoredOptionGroup[], message: string, baseMinor = 2000) =>
  applyOptionsEdits(current, parse(message).edits, { baseMinor, scale });
const labels = (group: { values: { label: string; deltaMinor: number | null }[] }) =>
  group.values.map((value) => [value.label, value.deltaMinor]);

describe("what the seller asked for", () => {
  it("reads a request to view the product's options", () => {
    const parsed = parse("اعرض لي خيارات هذا المنتج الحالية");
    assert.equal(parsed.read, true);
    assert.equal(parsed.edits.length, 0);
  });

  it("reads a request to manage all products, not one", () => {
    assert.equal(parse("أريد أن أضيف خيارات لمنتجاتي").listProducts, true);
  });

  it("names the product the seller mentioned", () => {
    const parsed = parse("أريد إضافة خيارات لبرغر اللحم");
    assert.equal(parsed.productTitle?.includes("برغر"), true);
    assert.deepEqual(parsed.edits, [], "a request for options names no value");
  });

  it("invents nothing when the seller only says «خيارات»", () => {
    const parsed = parse("أريد إضافة خيارات لهذا المنتج");
    assert.deepEqual(parsed.edits, []);
    assert.equal(parsed.read, false);
  });
});

describe("a burger: sizes and add-ons, with the seller's own prices", () => {
  const message =
    "أريد إضافة خيارات لبرغر اللحم. الأحجام: صغير بدينارين، وسط بثلاثة، كبير بأربعة. الإضافات: جبنة بنصف دينار ولحم إضافي بدينار";

  it("reads every size with the price the seller said", () => {
    const sizes = parse(message).edits.filter((edit) => edit.op === "ADD_VALUE" && edit.kind === "SIZE");
    assert.deepEqual(
      sizes.map((edit) => (edit.op === "ADD_VALUE" ? [edit.label, edit.mode, edit.amountMinor] : null)),
      [
        ["صغير", "ABSOLUTE", 2000],
        ["وسط", "ABSOLUTE", 3000],
        ["كبير", "ABSOLUTE", 4000],
      ],
    );
  });

  it("reads the add-ons as differences", () => {
    const addons = parse(message).edits.filter((edit) => edit.op === "ADD_VALUE" && edit.kind === "ADDON");
    assert.deepEqual(
      addons.map((edit) => (edit.op === "ADD_VALUE" ? [edit.label, edit.mode, edit.amountMinor] : null)),
      [
        ["جبنة", "DELTA", 500],
        ["لحم إضافي", "DELTA", 1000],
      ],
    );
  });

  it("builds one draft: a required single choice for sizes, optional multi for add-ons", () => {
    const { draft, asks } = merge([], message);
    assert.deepEqual(asks, []);
    const [sizes, addons] = draft.groups;
    assert.equal(sizes.kind, "SIZE");
    assert.equal(sizes.label, "الحجم");
    assert.equal(sizes.selection, "SINGLE");
    assert.equal(sizes.required, true);
    assert.equal(sizes.max, 1);
    assert.deepEqual(labels(sizes), [["صغير", 0], ["وسط", 1000], ["كبير", 2000]]);
    assert.equal(addons.kind, "ADDON");
    assert.equal(addons.selection, "MULTI");
    assert.equal(addons.required, false);
    assert.deepEqual(labels(addons), [["جبنة", 500], ["لحم إضافي", 1000]]);
    assert.deepEqual(validateDraft(draft), []);
  });

  it("refuses a size cheaper than the listing price instead of inventing a negative difference", () => {
    const { draft, asks } = merge([], message, 2500);
    assert.ok(asks.some((question) => question.includes("أقل من سعر الإعلان")), asks.join(" | "));
    assert.equal(draft.groups[0].values[0].deltaMinor, null);
  });
});

describe("clothing: colours and sizes", () => {
  it("adds a colour group with its hex, and a size group", () => {
    const { draft, asks } = merge([], "أضف خيارات المقاسات: S، M، L والألوان: كحلي، رمادي — بلا فرق سعر");
    assert.deepEqual(asks, []);
    const colors = draft.groups.find((group) => group.kind === "COLOR")!;
    const sizes = draft.groups.find((group) => group.kind === "SIZE")!;
    assert.deepEqual(labels(colors), [["كحلي", 0], ["رمادي", 0]]);
    assert.equal(colors.values[0].colorHex, "#1E293B");
    assert.deepEqual(labels(sizes), [["S", 0], ["M", 0], ["L", 0]]);
  });

  it("does not invent a price: a colour with no price is asked about", () => {
    const parsed = parse("أضف لون جديد: كحلي");
    assert.equal(parsed.asks.length, 1);
    assert.match(parsed.asks[0], /كم سعر/);
    const { draft, asks } = merge([], "أضف لون جديد: كحلي");
    assert.equal(draft.groups[0].values[0].deltaMinor, null);
    assert.match(asks[0], /كم سعر/);
    assert.ok(validateDraft(draft).some((problem) => problem.includes("غير محدد")));
  });
});

describe("a phone: capacity and colour", () => {
  it("reads capacities as a single choice with the seller's prices", () => {
    const { draft, asks } = merge([], "خيارات الهاتف: السعة: 128 بسعر 3، 256 بلا فرق سعر", 3000);
    assert.deepEqual(asks, []);
    const capacity = draft.groups.find((group) => group.kind === "CAPACITY")!;
    assert.deepEqual(labels(capacity), [["128", 0], ["256", 0]]);
  });
});

describe("furniture: dimensions and material", () => {
  it("keeps dimensions and material as their own groups", () => {
    const { draft } = merge([], "الأبعاد: 180 سم بلا فرق سعر، الخامة: خشب بدينار");
    assert.deepEqual(draft.groups.map((group) => group.kind).sort(), ["DIMENSION", "MATERIAL"]);
    assert.deepEqual(labels(draft.groups.find((group) => group.kind === "MATERIAL")!), [["خشب", 1000]]);
  });
});

describe("a product whose options are not in any category list", () => {
  it("accepts a group the seller named in their own words", () => {
    const { draft } = merge([], "أضف مجموعة خيارات: النوع: مطبوع بلا فرق سعر، سادة بنصف دينار");
    assert.equal(draft.groups.length, 1);
    assert.equal(draft.groups[0].kind, "VARIANT");
    assert.deepEqual(labels(draft.groups[0]), [["مطبوع", 0], ["سادة", 500]]);
  });
});

describe("editing what is already saved", () => {
  const stored: StoredOptionGroup[] = [
    {
      id: "g_size",
      kind: "SIZE",
      label: "الحجم",
      selection: "SINGLE",
      required: true,
      min: 1,
      max: 1,
      values: [
        { id: "v_small", label: "صغير", deltaMinor: 0, available: true },
        { id: "v_large", label: "كبير", deltaMinor: 1250, available: true },
      ],
    },
    {
      id: "g_addon",
      kind: "ADDON",
      label: "إضافات",
      selection: "MULTI",
      required: false,
      min: 0,
      max: 2,
      values: [{ id: "v_cheese", label: "جبنة", deltaMinor: 350, available: true }],
    },
  ];

  it("keeps every existing id when a price changes", () => {
    const { draft } = merge(stored, "غير سعر الحجم الكبير إلى 5");
    const sizes = draft.groups.find((group) => group.label === "الحجم")!;
    assert.equal(sizes.id, "g_size");
    assert.deepEqual(sizes.values.map((value) => [value.id, value.deltaMinor]), [["v_small", 0], ["v_large", 5000]]);
  });

  it("adds a value without touching the ids of the others", () => {
    const { draft } = merge(stored, "أضف حجما جديدا: وسط بثلاثة", 2000);
    const sizes = draft.groups.find((group) => group.label === "الحجم")!;
    assert.deepEqual(sizes.values.map((value) => value.id), ["v_small", "v_large", undefined]);
    assert.deepEqual(labels(sizes).at(-1), ["وسط", 1000]);
  });

  it("turns a value off without deleting it", () => {
    const { draft } = merge(stored, "اجعل الجبنة غير متاحة");
    const cheese = draft.groups.find((group) => group.label === "إضافات")!.values[0];
    assert.equal(cheese.id, "v_cheese");
    assert.equal(cheese.available, false);
  });

  it("turns it back on", () => {
    const off: StoredOptionGroup[] = JSON.parse(JSON.stringify(stored));
    off[1].values[0].available = false;
    const { draft } = merge(off, "رجّع الجبنة متاحة");
    assert.equal(draft.groups.find((group) => group.label === "إضافات")!.values[0].available, true);
  });

  it("removes a value, and drops a group that has nothing left", () => {
    const { draft } = merge(stored, "احذف مقاس صغير");
    assert.deepEqual(draft.groups.find((group) => group.label === "الحجم")!.values.map((value) => value.label), ["كبير"]);
    const emptied = applyOptionsEdits(
      stored,
      [
        { op: "REMOVE_VALUE", valueLabel: "صغير" },
        { op: "REMOVE_VALUE", valueLabel: "كبير" },
        { op: "REMOVE_VALUE", valueLabel: "جبنة" },
      ],
      { baseMinor: 2000, scale },
    ).draft;
    assert.equal(emptied.groups.length, 0);
  });

  it("shows the product's own options as they are (read)", () => {
    const { draft } = applyOptionsEdits(stored, [], { baseMinor: 2000, scale });
    assert.deepEqual(draft.groups.map((group) => group.label), ["الحجم", "إضافات"]);
    assert.deepEqual(draft.groups[1].values.map((value) => value.id), ["v_cheese"]);
  });
});

describe("what the engine receives", () => {
  it("never carries an id for a new value, and keeps stored ids", () => {
    const stored: StoredOptionGroup[] = [
      { id: "g1", kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, min: 1, max: 1, values: [{ id: "v1", label: "صغير", deltaMinor: 0, available: true }] },
    ];
    const draft = {
      groups: [{ ...stored[0], values: [...stored[0].values, { label: "كبير", deltaMinor: 1250, available: true }] }],
    };
    const input = toListingOptionsInput(draft);
    assert.deepEqual(input.groups[0].values.map((value) => value.id), ["v1", undefined]);
    assert.equal(input.groups[0].min, 1);
    assert.equal(input.groups[0].max, 1);
  });

  it("displays minor units at the market's scale", () => {
    assert.equal(formatMinorAmount(1250, 3), "1.25");
    assert.equal(formatMinorAmount(500, 3), "0.5");
    assert.equal(formatMinorAmount(0, 3), "0");
  });

  it("summarises the draft the seller is about to save", () => {
    const { draft } = merge([], "الأحجام: صغير بلا فرق سعر، كبير بأربعة", 2000);
    const text = summarizeDraft(draft, { scale, currency: "د.أ" });
    assert.match(text, /الحجم/);
    assert.match(text, /صغير \(بلا فرق\)/);
    assert.match(text, /كبير \(\+2 د\.أ\)/);
    assert.match(text, /إلزامي/);
  });

  it("folds Arabic letters so «أحجام» and «احجام» are the same word", () => {
    assert.equal(foldArabic("أحجام"), foldArabic("احجام"));
  });

  it("lists the groups a seller named without values, to ask about them", () => {
    assert.deepEqual(namedKindsWithoutValues(parse("أريد خيارات بالأحجام والألوان"), "أريد خيارات بالأحجام والألوان"), ["SIZE", "COLOR"]);
  });
});

describe("English, and groups the engine never heard of", () => {
  it("reads an English size list with absolute prices", () => {
    const { draft, asks } = merge([], "Add sizes to Burger Classic: small 2, medium 3, large 4", 2000);
    assert.deepEqual(asks, []);
    const sizes = draft.groups.find((group) => group.kind === "SIZE")!;
    assert.deepEqual(labels(sizes), [["Small", 0], ["Medium", 1000], ["Large", 2000]]);
    assert.equal(sizes.required, true);
  });

  it("reads an English colour list and keeps the swatches", () => {
    const { draft } = merge([], "Add colors: black, white and blue", 2000);
    const colors = draft.groups.find((group) => group.kind === "COLOR")!;
    assert.deepEqual(colors.values.map((value) => [value.label, value.colorHex]), [["Black", "#111827"], ["White", "#FFFFFF"], ["Blue", "#2563EB"]]);
  });

  it("uses the seller's own group name in English, not our Arabic default", () => {
    const { draft } = merge([], "Add options: Weight: 1kg 0, 2kg 0", 2000);
    const weight = draft.groups.find((group) => group.kind === "DIMENSION")!;
    assert.equal(weight.label, "Weight");
  });

  it("accepts a group the seller invents, in Arabic, with no kind of its own", () => {
    const { draft, asks } = merge([], "أضف خيارات، النكهة: فراولة بلا فرق سعر، شوكولاتة بنصف دينار", 2000);
    assert.deepEqual(asks, []);
    assert.equal(draft.groups.length, 1);
    assert.equal(draft.groups[0].kind, "CUSTOM");
    assert.equal(draft.groups[0].label, "النكهة");
    assert.deepEqual(labels(draft.groups[0]), [["فراولة", 0], ["شوكولاتة", 500]]);
  });

  it("asks for the price of an invented value it was not given", () => {
    const { draft, asks } = merge([], "أضف خيارات، النكهة: فراولة، شوكولاتة بنصف دينار", 2000);
    assert.deepEqual(labels(draft.groups[0]!), [["فراولة", null], ["شوكولاتة", 500]]);
    assert.ok(asks.some((ask) => ask.includes("فراولة")), "the missing price is asked, not invented");
  });

  it("accepts a group the seller invents, in English", () => {
    const { draft } = merge([], "Add options for my product: Flavour: vanilla 0, chocolate 0.5", 2000);
    const flavour = draft.groups.find((group) => group.kind === "CUSTOM")!;
    assert.equal(flavour.label, "Flavour");
    assert.deepEqual(labels(flavour), [["Vanilla", 0], ["Chocolate", 500]]);
  });

  it("never invents a price in English either", () => {
    const { draft, asks } = merge([], "Add options: Flavour: vanilla, chocolate", 2000);
    const flavour = draft.groups.find((group) => group.kind === "CUSTOM")!;
    assert.deepEqual(labels(flavour), [["Vanilla", null], ["Chocolate", null]]);
    assert.ok(asks.length >= 2);
  });

  it("removes and disables values in English", () => {
    const stored: StoredOptionGroup[] = [
      { id: "g", kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, min: 1, max: 1, values: [
        { id: "v1", label: "Small", deltaMinor: 0, available: true },
        { id: "v2", label: "Large", deltaMinor: 1000, available: true },
      ] },
    ];
    const off = merge(stored, "make Large unavailable");
    assert.equal(off.draft.groups[0]!.values[1]!.available, false);
    assert.equal(off.draft.groups[0]!.values.length, 2, "a disabled value is kept, not deleted");
    const removed = merge(stored, "remove Large");
    assert.equal(removed.draft.groups[0]!.values.length, 1);
    assert.equal(removed.draft.groups[0]!.values[0]!.label, "Small");
  });
});

describe("suggestions and stale reviews", () => {
  it("suggests groups by category without restricting them", () => {
    assert.deepEqual(suggestGroupLabels({ category: "ملابس", title: "قميص كتان" }), ["المقاس", "اللون", "الخامة"]);
    assert.deepEqual(suggestGroupLabels({ category: "إلكترونيات", title: "هاتف" }), ["السعة", "اللون", "الموديل"]);
    assert.deepEqual(suggestGroupLabels({ category: "furniture", title: "Chair" }), ["الأبعاد", "الخامة", "اللون"]);
    assert.deepEqual(suggestGroupLabels({ category: "طعام", title: "برغر" }), ["الحجم", "الإضافات"]);
    assert.deepEqual(suggestGroupLabels({ category: "هدايا", title: "صندوق" }), ["الحجم", "اللون", "الإضافات"]);
  });

  it("treats a review as stale only when the product actually changed", () => {
    const moment = "2026-12-05T10:00:00.000Z";
    assert.equal(previewIsStale(moment, new Date(moment)), false);
    assert.equal(previewIsStale(moment, new Date("2026-12-05T10:00:01.000Z")), true);
    assert.equal(previewIsStale(undefined, new Date(moment)), false, "an old review without a stamp is not refused");
    assert.equal(previewIsStale(moment, undefined), false);
  });
});
