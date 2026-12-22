/**
 * Jassim Ads — the in-conversation payment seam, without money.
 *
 * Owner decision: real charging, collection, holding and settlement belong to the deferred Claude
 * stage. This module therefore declares the typed contracts and the states, and nothing else:
 *
 *  - `WalletPort` reads a balance. It has no method that changes a balance.
 *  - `PaymentProviderPort` starts a provider checkout and reads the provider's own return. Both are
 *    the provider's records, never a client's claim.
 *  - `verifyProviderReturn` accepts money only from an event whose amount, currency and campaign
 *    match exactly, and it is idempotent per provider event id.
 *  - `createMockPaymentAdapter` is a TEST adapter. It opens a local URL and returns a fixed event.
 *    A green mock test is not evidence that a real payment works, and the adapter says so in its
 *    own `mode` field.
 *
 * No card data, no secret and no amount ever passes through a conversation message here.
 */

export const PAYMENT_CONTRACT_VERSION = 1 as const;

export type WalletReadResult =
  | { status: "AVAILABLE"; availableMinor: number; heldMinor: number; currencyCode: string }
  | { status: "UNAVAILABLE"; reason: string };

export type WalletPort = {
  /** Reads the seller's Jassim Ads wallet. Read-only by contract: there is no write method. */
  readWallet(input: { actorId: string; marketId: string }): Promise<WalletReadResult>;
};

export type PaymentIntent = {
  intentId: string;
  actorId: string;
  marketId: string;
  campaignId: string;
  amountMinor: number;
  currencyCode: string;
  /** The choices the amount was computed for; a changed campaign needs a new intent. */
  fingerprint: string;
};

export type ProviderCheckout = { checkoutId: string; checkoutUrl: string };

export type ProviderReturnEvent =
  | { status: "PAID"; eventId: string; amountMinor: number; currencyCode: string; intentId: string }
  | { status: "FAILED"; eventId: string; intentId: string; code: string }
  | { status: "PENDING"; eventId: string; intentId: string };

export type PaymentProviderPort = {
  key: string;
  displayName: string;
  /** `LIVE` only for a configured, owner-approved provider. The mock adapter is `TEST_ONLY`. */
  mode: "LIVE" | "TEST_ONLY";
  supportedCurrencies: readonly string[];
  createCheckout(intent: PaymentIntent): Promise<ProviderCheckout>;
  readReturn(input: { checkoutId: string; intent: PaymentIntent }): Promise<ProviderReturnEvent>;
};

export type PaymentVerification =
  | { status: "VERIFIED"; intentId: string; campaignId: string; amountMinor: number }
  | { status: "REJECTED"; code: PaymentRejectionCode; message: string }
  | { status: "PENDING"; message: string }
  | { status: "DUPLICATE"; intentId: string };

export type PaymentRejectionCode =
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "INTENT_MISMATCH"
  | "PROVIDER_FAILED"
  | "PROVIDER_NOT_LIVE"
  | "CURRENCY_UNSUPPORTED";

const rejected = (code: PaymentRejectionCode, message: string): PaymentVerification => ({
  status: "REJECTED",
  code,
  message,
});

/**
 * Reads a provider return and decides what may be recorded. The seller's word, the card data and
 * the client amount are not inputs. A repeat of a verified event returns `DUPLICATE` so no second
 * charge or second activation can happen.
 */
export function verifyProviderReturn(input: {
  provider: Pick<PaymentProviderPort, "mode" | "supportedCurrencies" | "key">;
  intent: PaymentIntent;
  event: ProviderReturnEvent;
  alreadyVerifiedEventIds?: readonly string[];
}): PaymentVerification {
  const { provider, intent, event } = input;
  if (provider.mode !== "LIVE") return rejected("PROVIDER_NOT_LIVE", "مزود الدفع غير مهيأ للإنتاج؛ لم يُسجّل أي دفع.");
  if (event.intentId !== intent.intentId) return rejected("INTENT_MISMATCH", "الحدث لا يخص هذه الحملة.");
  if (event.status === "FAILED") return rejected("PROVIDER_FAILED", `لم ينجح الدفع عند المزود (${event.code}).`);
  if (event.status === "PENDING") return { status: "PENDING", message: "بانتظار تأكيد مزود الدفع؛ لم يُفعّل شيء." };
  if (event.amountMinor !== intent.amountMinor) return rejected("AMOUNT_MISMATCH", "المبلغ العائد لا يطابق تكلفة الحملة.");
  if (event.currencyCode !== intent.currencyCode) return rejected("CURRENCY_MISMATCH", "عملة الدفع لا تطابق عملة الحملة.");
  if (!provider.supportedCurrencies.includes(intent.currencyCode))
    return rejected("CURRENCY_UNSUPPORTED", "المزود لا يدعم عملة هذه الحملة.");
  if ((input.alreadyVerifiedEventIds ?? []).includes(event.eventId)) return { status: "DUPLICATE", intentId: intent.intentId };
  return { status: "VERIFIED", intentId: intent.intentId, campaignId: intent.campaignId, amountMinor: intent.amountMinor };
}

/** The states the conversation may show for a payment. Nothing here is a financial record. */
export const PAYMENT_CARD_STATES = [
  "AWAITING_PAYMENT_INTEGRATION",
  /** Paid from the seller's sandbox wallet after their authorisation (test credit, no money moved). */
  "WALLET_CHARGED",
  "AWAITING_PROVIDER",
  "PROVIDER_FAILED",
  "VERIFIED",
] as const;
export type PaymentCardState = (typeof PAYMENT_CARD_STATES)[number];

export type PaymentCard = {
  campaignId: string;
  totalMinor: number;
  currencyCode: string;
  availableMinor: number | null;
  shortfallMinor: number | null;
  provider: { key: string; displayName: string; mode: PaymentProviderPort["mode"] } | null;
  state: PaymentCardState;
  /** One sentence the person can act on; it never claims a charge happened. */
  message: string;
  /** PR-A3: the provider's own payment page, set only while a provider checkout is open. */
  checkoutUrl?: string;
};

/** Builds the payment card from a quote and a verification. A test adapter is named as such. */
export function paymentCardFor(input: {
  campaignId: string;
  totalMinor: number;
  currencyCode: string;
  availableMinor: number | null;
  provider?: Pick<PaymentProviderPort, "key" | "displayName" | "mode"> | null;
  verification?: PaymentVerification;
}): PaymentCard {
  const provider = input.provider
    ? { key: input.provider.key, displayName: input.provider.displayName, mode: input.provider.mode }
    : null;
  const shortfallMinor =
    input.availableMinor === null ? null : Math.max(0, input.totalMinor - input.availableMinor);
  const base = {
    campaignId: input.campaignId,
    totalMinor: input.totalMinor,
    currencyCode: input.currencyCode,
    availableMinor: input.availableMinor,
    shortfallMinor,
    provider,
  };
  const verification = input.verification;
  if (!verification) {
    return {
      ...base,
      state: "AWAITING_PAYMENT_INTEGRATION",
      message: "الحملة جاهزة للمراجعة، والدفع غير مفعّل في هذه النسخة. لم يُخصم أو يُشحن أي مبلغ.",
    };
  }
  switch (verification.status) {
    case "VERIFIED":
      return { ...base, state: "VERIFIED", message: "أكد مزود الدفع المبلغ. تُفعّل الحملة من نظام الحملات بعد هذا التأكيد." };
    case "PENDING":
      return { ...base, state: "AWAITING_PROVIDER", message: "بانتظار تأكيد مزود الدفع. لم تُفعّل الحملة بعد." };
    case "DUPLICATE":
      return { ...base, state: "VERIFIED", message: "هذا التأكيد مسجّل من قبل؛ لا خصم ثانٍ." };
    default:
      return { ...base, state: "PROVIDER_FAILED", message: verification.message };
  }
}

/**
 * A test adapter. It opens a localhost URL and reports a paid event immediately. It exists so the
 * conversation states can be tested without money; it must never be registered for a real market.
 */
export function createMockPaymentAdapter(options: {
  amountMinor: number;
  currencyCode: string;
  outcome?: "PAID" | "FAILED" | "PENDING";
  eventId?: string;
}): PaymentProviderPort & { openedCheckouts: string[] } {
  const openedCheckouts: string[] = [];
  const eventId = options.eventId ?? "mock-event-1";
  return {
    key: "mock-test-only",
    displayName: "محول اختبار (لا يحرّك أموالًا)",
    mode: "TEST_ONLY",
    supportedCurrencies: [options.currencyCode],
    openedCheckouts,
    async createCheckout(intent) {
      openedCheckouts.push(intent.intentId);
      return { checkoutId: `mock_${intent.intentId}`, checkoutUrl: `http://127.0.0.1/mock-pay/${intent.intentId}` };
    },
    async readReturn({ intent }) {
      if (options.outcome === "FAILED")
        return { status: "FAILED", eventId, intentId: intent.intentId, code: "MOCK_DECLINED" };
      if (options.outcome === "PENDING") return { status: "PENDING", eventId, intentId: intent.intentId };
      return {
        status: "PAID",
        eventId,
        intentId: intent.intentId,
        amountMinor: options.amountMinor,
        currencyCode: options.currencyCode,
      };
    },
  };
}
