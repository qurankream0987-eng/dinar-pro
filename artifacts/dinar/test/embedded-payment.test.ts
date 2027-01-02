import { test } from "node:test";
import assert from "node:assert/strict";
import { answerPayment, askToPay, isPayYes } from "../src/features/ai/pay-words";
import { embeddedCheckout } from "../src/features/ai/EmbeddedPayment";

test("the in-card form opens only for the provider's own checkout address", () => {
  assert.deepEqual(embeddedCheckout("https://sandbox.whop.com/checkout/ch_Ab1"), { id: "ch_Ab1", environment: "sandbox" });
  assert.deepEqual(embeddedCheckout("https://whop.com/checkout/plan_9?session=ch_Ab1"), { id: "ch_Ab1", environment: "production" });
  assert.deepEqual(embeddedCheckout("https://whop.com/checkout/plan_9#ch_Ab1"), { id: "ch_Ab1", environment: "production" });
  for (const other of ["https://whop.com/checkout/plan_9", "http://whop.com/checkout/ch_Ab1", "https://evilwhop.com/checkout/ch_Ab1", "https://whop.com.evil.example/ch_Ab1", "ch_Ab1"])
    assert.equal(embeddedCheckout(other), undefined, other);
});

test("a written yes pays only the one price on the screen, as a whole message", () => {
  for (const yes of ["نعم", "نعم.", "موافق", "جاسم ادفع", "نعم جاسم ادفع", "ادفع", "ادفعها يا جاسم", "تمام ادفع", "OK"]) assert.ok(isPayYes(yes), yes);
  for (const no of ["لا", "لا تدفع", "نعم لكن غيّر السعر", "كم السعر", "ادفع لاحقًا", "جاسم", "", "نعم أريد هاتفًا"]) assert.ok(!isPayYes(no), no);
  let paid = 0;
  assert.equal(answerPayment("نعم"), false);
  const stop = askToPay(() => { paid++; });
  assert.equal(answerPayment("كم السعر"), false);
  assert.equal(answerPayment("نعم"), true);
  const other = askToPay(() => { paid += 100; });
  assert.equal(answerPayment("نعم"), false, "two prices: the person taps the one they mean");
  other(); stop();
  assert.equal(answerPayment("نعم"), false);
  assert.equal(paid, 1);
});
