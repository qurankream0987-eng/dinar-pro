/**
 * Jassim Ads — payment contracts. No money moves: the mock adapter is TEST_ONLY and the verifier
 * refuses everything a live provider has to confirm.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createMockPaymentAdapter,
  paymentCardFor,
  verifyProviderReturn,
  type PaymentIntent,
  type PaymentProviderPort,
} from "../src/lib/ads/payment-contract.ts";

const intent: PaymentIntent = {
  intentId: "intent-1",
  actorId: "seller-1",
  marketId: "jo",
  campaignId: "campaign-1",
  amountMinor: 1500,
  currencyCode: "JOD",
  fingerprint: "draft-1:STORE:store-1:SIDEBAR:7:-",
};

const LIVE: Pick<PaymentProviderPort, "mode" | "supportedCurrencies" | "key"> = {
  key: "provider-a",
  mode: "LIVE",
  supportedCurrencies: ["JOD"],
};

test("ADS-PAY-01: a live provider return with the exact amount verifies", () => {
  const result = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PAID", eventId: "evt-1", intentId: intent.intentId, amountMinor: 1500, currencyCode: "JOD" },
  });
  assert.deepEqual(result, { status: "VERIFIED", intentId: "intent-1", campaignId: "campaign-1", amountMinor: 1500 });
});

test("ADS-PAY-02: a paid event for another amount is refused", () => {
  const result = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PAID", eventId: "evt-2", intentId: intent.intentId, amountMinor: 1499, currencyCode: "JOD" },
  });
  assert.equal(result.status, "REJECTED");
  if (result.status === "REJECTED") assert.equal(result.code, "AMOUNT_MISMATCH");
});

test("ADS-PAY-03: a different currency or intent is refused", () => {
  const wrongCurrency = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PAID", eventId: "evt-3", intentId: intent.intentId, amountMinor: 1500, currencyCode: "USD" },
  });
  assert.equal(wrongCurrency.status === "REJECTED" && wrongCurrency.code, "CURRENCY_MISMATCH");
  const wrongIntent = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PAID", eventId: "evt-4", intentId: "intent-other", amountMinor: 1500, currencyCode: "JOD" },
  });
  assert.equal(wrongIntent.status === "REJECTED" && wrongIntent.code, "INTENT_MISMATCH");
});

test("ADS-PAY-04: a provider failure and a pending return never activate anything", () => {
  const failed = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "FAILED", eventId: "evt-5", intentId: intent.intentId, code: "DECLINED" },
  });
  assert.equal(failed.status === "REJECTED" && failed.code, "PROVIDER_FAILED");
  const pending = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PENDING", eventId: "evt-6", intentId: intent.intentId },
  });
  assert.equal(pending.status, "PENDING");
});

test("ADS-PAY-05: a test adapter can never verify a payment", () => {
  const mock = createMockPaymentAdapter({ amountMinor: 1500, currencyCode: "JOD" });
  const result = verifyProviderReturn({
    provider: mock,
    intent,
    event: { status: "PAID", eventId: "evt-7", intentId: intent.intentId, amountMinor: 1500, currencyCode: "JOD" },
  });
  assert.equal(result.status === "REJECTED" && result.code, "PROVIDER_NOT_LIVE");
  assert.equal(mock.mode, "TEST_ONLY");
});

test("ADS-PAY-06: a repeated provider event is a duplicate, not a second charge", () => {
  const result = verifyProviderReturn({
    provider: LIVE,
    intent,
    event: { status: "PAID", eventId: "evt-1", intentId: intent.intentId, amountMinor: 1500, currencyCode: "JOD" },
    alreadyVerifiedEventIds: ["evt-1"],
  });
  assert.deepEqual(result, { status: "DUPLICATE", intentId: "intent-1" });
});

test("ADS-PAY-07: the card shows the shortfall and never claims a charge happened", () => {
  const card = paymentCardFor({
    campaignId: "campaign-1",
    totalMinor: 1500,
    currencyCode: "JOD",
    availableMinor: 900,
  });
  assert.equal(card.state, "AWAITING_PAYMENT_INTEGRATION");
  assert.equal(card.shortfallMinor, 600);
  assert.match(card.message, /لم يُخصم/);
  const verified = paymentCardFor({
    campaignId: "campaign-1",
    totalMinor: 1500,
    currencyCode: "JOD",
    availableMinor: 900,
    provider: { key: "provider-a", displayName: "مزود", mode: "LIVE" },
    verification: { status: "VERIFIED", intentId: "intent-1", campaignId: "campaign-1", amountMinor: 1500 },
  });
  assert.equal(verified.state, "VERIFIED");
  assert.match(verified.message, /تُفعّل الحملة من نظام الحملات/);
});

test("ADS-PAY-08: the mock adapter opens one checkout per intent and moves no money", async () => {
  const mock = createMockPaymentAdapter({ amountMinor: 1500, currencyCode: "JOD", outcome: "PENDING" });
  const checkout = await mock.createCheckout(intent);
  assert.equal(checkout.checkoutId, "mock_intent-1");
  assert.deepEqual(mock.openedCheckouts, ["intent-1"]);
  const event = await mock.readReturn({ checkoutId: checkout.checkoutId, intent });
  assert.equal(event.status, "PENDING");
});
