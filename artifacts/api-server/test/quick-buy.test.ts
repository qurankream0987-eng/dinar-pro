/** Quick buy (DINAR_QUICK_BUY): what a short answer to the order card means. The card itself: direct-orders.test.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardAnswer, quantitySaid, withoutQuantity } from "../src/ai/quick-buy";

test("QB-01 pieces are read only with their unit, and apart from which offer is meant", () => {
  assert.equal(quantitySaid("اشتري حبتين من الأول"), 2);
  assert.equal(quantitySaid("اطلب ٣ قطع من هذا"), 3);
  assert.equal(quantitySaid("اشتري العرض 2"), undefined);
  assert.equal(withoutQuantity("اشتري حبتين من الأول"), "اشتري الاول");
  assert.equal(withoutQuantity("اطلب 3 قطع من هذا"), "اطلب هذا");
});

test("QB-02 yes, no and a number answer the card; anything else is an ordinary message", () => {
  for (const words of ["نعم", "تمام", "أكد الطلب", "أرسل الطلب"]) assert.deepEqual(cardAnswer(words), { kind: "YES" }, words);
  for (const words of ["لا", "ألغِ", "إلغاء الطلب"]) assert.deepEqual(cardAnswer(words), { kind: "NO" }, words);
  assert.deepEqual(cardAnswer("خليهم 3"), { kind: "QUANTITY", quantity: 3 });
  assert.deepEqual(cardAnswer("بدي حبتين"), { kind: "QUANTITY", quantity: 2 });
  for (const words of ["كم السعر؟", "أرخص من 20", "بدي كرسي", "0", "5000"]) assert.equal(cardAnswer(words), undefined, words);
});
