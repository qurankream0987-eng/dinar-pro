/**
 * Several products in one message (owner decision 2026-12-19) — pure and offline.
 *
 * A message is a batch only when it names two or more products, each with its own name and price;
 * photos pair with products in order only when the counts match (never guessed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isNextBatchProduct, splitMultiProductSale } from "../src/ai/listing-draft.ts";

test("a list of priced products is a batch, in order", () => {
  const batch = splitMultiProductSale("أبي أبيع ساعة يد ب20، حقيبة جلد ب15، حذاء رياضي ب30");
  assert.ok(batch);
  assert.deepEqual(batch.items.map((item) => item.text), ["أبي أبيع ساعة يد ب20", "أبي أبيع حقيبة جلد ب15", "أبي أبيع حذاء رياضي ب30"]);
  const lines = splitMultiProductSale("عندي للبيع:\n1- آيفون 13 بسعر 400 دينار\n2- سماعة ايربودز 60 دينار");
  assert.equal(lines?.items.length, 2);
});

test("photos pair by order only when counts match", () => {
  const paired = splitMultiProductSale("ابي ابيع ساعة ب20، حقيبة ب15", ["/p/a", "/p/b"]);
  assert.deepEqual(paired?.items.map((item) => item.images), [["/p/a"], ["/p/b"]]);
  assert.equal(paired?.photosPaired, true);
  const unpaired = splitMultiProductSale("ابي ابيع ساعة ب20، حقيبة ب15", ["/p/a", "/p/b", "/p/c"]);
  assert.deepEqual(unpaired?.items.map((item) => item.images), [[], []]);
  assert.equal(unpaired?.unpairedPhotos, 3);
});

test("one product described in several clauses is not a batch", () => {
  assert.equal(splitMultiProductSale("أبي أبيع ساعة يد، لونها أسود، ب20 دينار"), undefined);
  assert.equal(splitMultiProductSale("أبي أبيع آيفون 13 ب400"), undefined);
  assert.equal(splitMultiProductSale("ساعة ب20، حقيبة ب15"), undefined, "needs a sale request");
  assert.equal(splitMultiProductSale("أبي أبيع ساعة ب20، حقيبة"), undefined, "every part needs a price");
});

test("the next-product command", () => {
  for (const said of ["المنتج التالي", "التالي", "كمل التالي", "جاسم كمل المنتج التالي؟"]) assert.equal(isNextBatchProduct(said), true, said);
  for (const said of ["التالي من الإعلانات", "اعرض التالي"]) assert.equal(isNextBatchProduct(said), false, said);
});
