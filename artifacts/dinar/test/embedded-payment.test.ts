import { test } from "node:test";
import assert from "node:assert/strict";
import { embeddedCheckout } from "../src/features/ai/EmbeddedPayment";

test("the in-card form opens only for the provider's own checkout address", () => {
  assert.deepEqual(embeddedCheckout("https://sandbox.whop.com/checkout/ch_Ab1"), { id: "ch_Ab1", environment: "sandbox" });
  assert.deepEqual(embeddedCheckout("https://whop.com/checkout/plan_9?session=ch_Ab1"), { id: "ch_Ab1", environment: "production" });
  assert.deepEqual(embeddedCheckout("https://whop.com/checkout/plan_9#ch_Ab1"), { id: "ch_Ab1", environment: "production" });
  for (const other of ["https://whop.com/checkout/plan_9", "http://whop.com/checkout/ch_Ab1", "https://evilwhop.com/checkout/ch_Ab1", "https://whop.com.evil.example/ch_Ab1", "ch_Ab1"])
    assert.equal(embeddedCheckout(other), undefined, other);
});
