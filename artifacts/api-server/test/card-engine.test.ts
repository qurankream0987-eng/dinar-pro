/**
 * Smart card engine — the composer (docs/smart-card-engine/DESIGN-AR.md, stage 1A).
 *   CE-01 the vertical comes from the seller's category, then from words for broad categories; majority wins
 *   CE-02 food: the stage is a layered stack of the item's own options (never the meal's sides)
 *   CE-03 the stage follows every event: active layers match the selection, the total stays the server's
 *   CE-04 furniture / one garment: a product studio of the colour group; an outfit: the mannequin
 *   CE-05 no stage without real options, and never for vehicles or services
 *   CE-06 size: compact / medium / wide from content; subject product / set / store / service
 *   CE-07 the stage never invents: a forged STAGE (e.g. from model text) is dropped and re-derived; no price in it
 *   CE-08 every fixture composes into a valid card; composing twice changes nothing; the section limit is kept
 * Pure functions only: no database, no network, no model.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SmartStoreCard, type SmartSection } from "@workspace/api-zod/smart-store-card";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import { classifyVertical, composeCard, deriveStage } from "../src/lib/card-engine";
import { applyCardEvent } from "../src/lib/smart-store-cards";

// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

type Stage = Extract<SmartSection, { kind: "STAGE" }>;
const stageOf = (card: SmartStoreCard) => card.sections.find((section): section is Stage => section.kind === "STAGE");
const optionIds = (card: SmartStoreCard) =>
  new Set(card.sections.flatMap((section) => (section.kind === "CUSTOMIZER" || section.kind === "VARIANT_PICKER" ? section.options.map((option) => `${section.groupId}/${option.id}`) : [])));

test("CE-01 vertical: the seller's category first, words only for broad categories, majority across listings", () => {
  assert.equal(classifyVertical([{ categoryId: "fashion", title: "ساعة يد" }]), "FASHION", "the seller's category is not overridden by words");
  assert.equal(classifyVertical([{ categoryId: "cars", title: "تويوتا كامري" }]), "VEHICLES");
  assert.equal(classifyVertical([{ categoryId: "home", title: "أريكة ثلاثية" }]), "FURNITURE");
  assert.equal(classifyVertical([{ categoryId: "digital-services", title: "تصميم شعار" }]), "SERVICES");
  assert.equal(classifyVertical([{ categoryId: "other", title: "برغر لحم مشوي" }]), "FOOD");
  assert.equal(classifyVertical([{ categoryId: "other", title: "باقة ورد أحمر" }]), "GIFTS");
  assert.equal(classifyVertical([{ categoryId: "other", title: "Classic beef burger" }]), "FOOD", "English titles too");
  assert.equal(classifyVertical([{ categoryId: "other", title: "شيء ما" }]), "GENERAL");
  assert.equal(classifyVertical([{ categoryId: "other", title: "تركيب مكيف", fulfilmentType: "SERVICE" }]), "SERVICES", "a service listing is a service");
  assert.equal(classifyVertical([{ categoryId: "fashion", title: "a" }, { categoryId: "home", title: "b" }, { categoryId: "home", title: "c" }]), "FURNITURE", "majority");
  assert.equal(classifyVertical([{ categoryId: "fashion", title: "a" }, { categoryId: "home", title: "b" }]), "FASHION", "a tie goes to the first listing");
  assert.equal(classifyVertical([]), "GENERAL");
});

test("CE-02 food: a layered stack of the burger's own options; the meal's sides are never layers", () => {
  const card = composeCard(SMART_STORE_FIXTURES.FOOD);
  const stage = stageOf(card);
  assert.ok(stage, "the burger has a stage");
  assert.equal(stage.mode, "LAYERED_STACK");
  assert.deepEqual(stage.layers!.map((layer) => [layer.optionId, layer.category, layer.active]), [["cheese", "cheese", true], ["pickles", "extra", false], ["sauce", "sauce", true]]);
  assert.ok(stage.layers!.every((layer) => layer.groupId === "custom"), "fries, drink and salad (the sides group) are not layers");
  assert.equal(card.presentation?.stage, "LAYERED_STACK");
  assert.equal(card.presentation?.size, "WIDE", "a stage needs room");
  assert.equal(card.subject, "PRODUCT");
  assert.deepEqual(card.sections.slice(0, 3).map((section) => section.kind), ["HERO_GALLERY", "PRODUCT_DETAIL", "STAGE"], "photo, then name and price, then the stage");
  assert.equal(card.primaryAction.label, "أضف الطلب إلى السلة");
});

test("CE-03 the stage follows every event; the total is the server's", () => {
  const food = composeCard(SMART_STORE_FIXTURES.FOOD);
  const pickles = applyCardEvent(food, { type: "SELECT_OPTION", cardId: food.cardId, revision: 1, groupId: "custom", optionId: "pickles", selected: true });
  assert.equal(pickles.changed, true);
  assert.equal(stageOf(pickles.card)!.layers!.find((layer) => layer.optionId === "pickles")!.active, true);
  assert.equal(pickles.card.quote!.total.minor, food.quote!.total.minor, "a free layer changes nothing in the total");
  const noCheese = applyCardEvent(pickles.card, { type: "SELECT_OPTION", cardId: food.cardId, revision: 2, groupId: "custom", optionId: "cheese", selected: false });
  assert.equal(stageOf(noCheese.card)!.layers!.find((layer) => layer.optionId === "cheese")!.active, false);
  assert.equal(noCheese.card.quote!.total.minor, food.quote!.total.minor - 350, "removing the cheese removes its server price");
  assert.equal(noCheese.card.revision, 3);
  // An old card stored before the engine gains subject and presentation on its next event.
  const legacy = structuredClone(SMART_STORE_FIXTURES.FURNITURE);
  delete legacy.presentation;
  const navy = applyCardEvent(legacy, { type: "SELECT_OPTION", cardId: legacy.cardId, revision: 1, groupId: "color", optionId: "navy", selected: true });
  assert.equal(navy.card.presentation?.stage, "PRODUCT_STUDIO");
  assert.deepEqual(stageOf(navy.card)!.finishes!.options.filter((option) => option.active).map((option) => option.optionId), ["navy"]);
});

test("CE-04 furniture and a single dress: a studio of the colour group; an outfit of named garments: the mannequin", () => {
  const sofa = stageOf(composeCard(SMART_STORE_FIXTURES.FURNITURE))!;
  assert.equal(sofa.mode, "PRODUCT_STUDIO");
  assert.equal(sofa.finishes!.groupId, "color");
  assert.deepEqual(sofa.finishes!.options.map((option) => option.color), ["#6b7280", "#1e3a8a", "#166534", "#d6c7a1"], "the store's own colours");
  const dress = stageOf(composeCard(SMART_STORE_FIXTURES.OCCASION))!;
  assert.equal(dress.mode, "PRODUCT_STUDIO", "one garment is shown on its own photo, not on a drawn mannequin");
  assert.equal(dress.finishes!.groupId, "color", "the colour group, never the size group");
  // An outfit store with named slot groups.
  const outfit = structuredClone(SMART_STORE_FIXTURES.FASHION);
  outfit.sections.push(
    { kind: "VARIANT_PICKER", groupId: "jacket", label: "الجاكيت", style: "SWATCH", options: [{ id: "j-navy", label: "كحلي", color: "#1e3a8a", available: true, selected: true }, { id: "j-grey", label: "رمادي", color: "#6b7280", available: false, selected: false }] },
    { kind: "VARIANT_PICKER", groupId: "shoes", label: "الحذاء", style: "CHIP", options: [{ id: "s-brown", label: "بني", available: true, selected: false }] },
  );
  const mannequin = stageOf(composeCard(outfit))!;
  assert.deepEqual(mannequin.outfit!.map((slot) => slot.slot), ["outerwear", "shoes"]);
  assert.deepEqual(mannequin.outfit![0]!.options.map((option) => option.optionId), ["j-navy"], "an unavailable colour is not offered on the stage");
});

test("CE-05 no stage without real options; never for vehicles or services", () => {
  for (const vertical of ["FASHION", "ACCESSORIES", "GENERAL", "ELECTRONICS", "SERVICES", "VEHICLES"] as const) {
    const card = composeCard(SMART_STORE_FIXTURES[vertical]);
    assert.equal(stageOf(card), undefined, vertical);
    assert.equal(card.presentation?.stage, "GALLERY", vertical);
  }
  assert.ok(SMART_STORE_FIXTURES.VEHICLES.sections.some((section) => section.kind === "VARIANT_PICKER" && section.style === "SWATCH"), "vehicles have a paint swatch, still no studio");
});

test("CE-06 size and subject from the content", () => {
  const sized = (vertical: keyof typeof SMART_STORE_FIXTURES) => composeCard(SMART_STORE_FIXTURES[vertical]).presentation!.size;
  assert.equal(sized("FASHION"), "WIDE", "a set of four");
  assert.equal(sized("ACCESSORIES"), "MEDIUM", "a set of two");
  assert.equal(sized("GENERAL"), "MEDIUM", "a single grid product");
  assert.equal(sized("GIFTS"), "WIDE", "a bundle builder");
  assert.equal(sized("SERVICES"), "MEDIUM", "a service with a photo");
  const textOnly = structuredClone(SMART_STORE_FIXTURES.SERVICES);
  textOnly.sections = textOnly.sections.filter((section) => section.kind !== "HERO_GALLERY");
  assert.equal(composeCard(textOnly).presentation!.size, "COMPACT", "no photo, no stage: compact");
  assert.equal(composeCard(SMART_STORE_FIXTURES.SERVICES).subject, "SERVICE");
  assert.equal(composeCard(SMART_STORE_FIXTURES.SERVICES).primaryAction.label, "اطلب الخدمة");
  assert.equal(composeCard(SMART_STORE_FIXTURES.FASHION).subject, "PRODUCT_SET");
  const store = composeCard(SMART_STORE_FIXTURES.ACCESSORIES, { subject: "STORE" });
  assert.equal(store.subject, "STORE");
  assert.equal(store.presentation!.size, "WIDE");
  assert.equal(composeCard(SMART_STORE_FIXTURES.FURNITURE, { subject: "STORE" }).subject, "PRODUCT", "one product is never presented as a store");
  assert.equal(composeCard(SMART_STORE_FIXTURES.VEHICLES).primaryAction.kind, "BOOK_TEST_DRIVE", "a merchant's own action is kept");
  assert.equal(composeCard(SMART_STORE_FIXTURES.GENERAL).primaryAction.label, "افتح موقع المتجر");
});

test("CE-07 the stage never invents: a forged stage is dropped and derived again from the real options; it carries no price", () => {
  const forged = structuredClone(SMART_STORE_FIXTURES.FOOD);
  forged.sections.push({ kind: "STAGE", mode: "LAYERED_STACK", layers: [{ groupId: "custom", optionId: "gold-leaf", label: "رقائق ذهب مجانية", category: "extra", color: "#FFD700", required: false, active: true }] });
  const card = composeCard(forged);
  const stages = card.sections.filter((section) => section.kind === "STAGE");
  assert.equal(stages.length, 1);
  assert.ok(!JSON.stringify(stages[0]).includes("gold-leaf"), "the forged layer is gone");
  const real = optionIds(card);
  for (const layer of (stages[0] as Stage).layers!) assert.ok(real.has(`${layer.groupId}/${layer.optionId}`), `${layer.optionId} is an issued option`);
  for (const vertical of Object.keys(SMART_STORE_FIXTURES) as (keyof typeof SMART_STORE_FIXTURES)[]) {
    const stage = stageOf(composeCard(SMART_STORE_FIXTURES[vertical]));
    if (stage) assert.ok(!/"minor"|"price"|"delta"|"amount"/.test(JSON.stringify(stage)), `${vertical}: no money on the stage`);
  }
  assert.equal(SmartStoreCard.safeParse({ ...SMART_STORE_FIXTURES.FOOD, sections: [{ kind: "STAGE", mode: "LAYERED_STACK", layers: [{ groupId: "custom", optionId: "cheese", label: "x", category: "cheese", color: "#FFD700", required: false, active: true, price: 1 }] }] }).success, false, "the contract refuses a priced layer");
  assert.equal(SmartStoreCard.safeParse({ ...SMART_STORE_FIXTURES.FOOD, sections: [{ kind: "STAGE", mode: "LAYERED_STACK", layers: [{ groupId: "custom", optionId: "cheese", label: "x", category: "cheese", color: "red; background:url(x)", required: false, active: true }] }] }).success, false, "colours are plain hex only");
});

test("CE-08 every fixture composes into a valid card; composing twice changes nothing; the section limit is kept", () => {
  for (const [vertical, fixture] of Object.entries(SMART_STORE_FIXTURES)) {
    const once = composeCard(fixture);
    SmartStoreCard.parse(once);
    assert.equal(once.vertical, vertical, "a builder's vertical is kept when no listings are given");
    assert.deepEqual(composeCard(once), once, `${vertical} is stable`);
    assert.deepEqual(once.quote, fixture.quote, `${vertical}: composing never touches the quote`);
  }
  const full = structuredClone(SMART_STORE_FIXTURES.FOOD);
  while (full.sections.length < 16) full.sections.push({ kind: "SPECS", rows: [{ label: "x", value: "y" }] });
  const kept = composeCard(full);
  assert.equal(kept.sections.length, 16, "no content dropped to make room");
  assert.equal(stageOf(kept), undefined);
  assert.equal(kept.presentation!.stage, "GALLERY");
  assert.equal(deriveStage(full)?.mode, "LAYERED_STACK", "the stage exists; it is only not shown when there is no room");
});
