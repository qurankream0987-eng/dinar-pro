/**
 * Checkout orchestration.
 *
 * This is a state machine over verified cart snapshots, not a payment processor. A redirect is not
 * proof of payment, a checkout URL is not an order, and `confirmed` is set only from a verified
 * provider fact. Card data is rejected before it can be stored anywhere.
 */
import { randomUUID } from "node:crypto";
import { ConnectError } from "../core/errors";
import { recordFromCheckout, type ProviderOrderFact } from "./orders";
import type { CommerceStore } from "./store";
import { isMerchantAssetHost } from "./merchant";
import {
  type Cart,
  type CheckoutLine,
  type CheckoutReview,
  type CheckoutSession,
  type CheckoutState,
  type MerchantLogo,
  type Money,
  type OrderRecord,
} from "./types";

const TRANSITIONS: Record<CheckoutState, CheckoutState[]> = {
  DRAFT: ["VALIDATING", "CANCELLED", "EXPIRED"],
  VALIDATING: ["READY_FOR_REVIEW", "REQUIRES_BUYER_INPUT", "FAILED", "EXPIRED"],
  READY_FOR_REVIEW: ["PENDING_CONFIRMATION", "REQUIRES_MERCHANT_HANDOFF", "REQUIRES_BUYER_INPUT", "CANCELLED", "EXPIRED"],
  REQUIRES_BUYER_INPUT: ["READY_FOR_REVIEW", "VALIDATING", "CANCELLED", "EXPIRED"],
  PENDING_CONFIRMATION: ["REQUIRES_MERCHANT_HANDOFF", "COMPLETED", "FAILED", "CANCELLED", "EXPIRED"],
  REQUIRES_MERCHANT_HANDOFF: ["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
  EXPIRED: [],
};

const PAYMENT_FIELDS = /^(pan|card_?number|cardnumber|cvv|cvc|expiry|exp_?date|security_?code|iban)$/i;

/** Payment execution is deferred by owner decision. Any card-shaped field is refused, not ignored. */
export function assertNoPaymentData(input: unknown, path = ""): void {
  if (!input || typeof input !== "object") return;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (PAYMENT_FIELDS.test(key)) {
      throw new ConnectError("PAYMENT_DISABLED", `لا تُقبل بيانات دفع (${path}${key}); تنفيذ الدفع معطّل بقرار المالك`);
    }
    assertNoPaymentData(value, `${path}${key}.`);
  }
}

/** A handoff URL must be the merchant's own https page, with no embedded credentials. */
export function validateHandoffUrl(raw: string, merchantDomain: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectError("INVALID_REQUEST", "رابط دفع غير صالح");
  }
  if (url.protocol !== "https:") throw new ConnectError("POLICY_BLOCKED", "رابط الدفع يجب أن يكون HTTPS");
  if (url.username || url.password) throw new ConnectError("POLICY_BLOCKED", "رابط الدفع يحتوي بيانات دخول");
  if (!isMerchantAssetHost(url.hostname, merchantDomain)) {
    throw new ConnectError("POLICY_BLOCKED", "رابط الدفع ليس على نطاق التاجر");
  }
  return url.href;
}

export interface BuyerInfo {
  email: string;
  name: string;
  address?: string;
}

export interface CreateCheckoutInput {
  tenantId: string;
  userId: string;
  cart: Cart;
  buyer?: BuyerInfo;
  /** Adapter-provided checkout destination; validated against the merchant domain. */
  handoffUrl?: string;
  now?: string;
}

function lineTotal(amount: number, quantity: number, currency: string): Money {
  return { amount: amount * quantity, currency };
}

export class CheckoutService {
  constructor(private readonly store: CommerceStore) {}

  createForCart(input: CreateCheckoutInput): { sessions: CheckoutSession[]; skipped: { merchantId: string; reason: string }[] } {
    const sessions: CheckoutSession[] = [];
    const skipped: { merchantId: string; reason: string }[] = [];
    for (const sub of input.cart.subCarts) {
      if (!sub.checkoutCapability) {
        skipped.push({ merchantId: sub.merchantId, reason: "التاجر لا يعلن قدرة دفع" });
        continue;
      }
      if (!sub.currency) {
        skipped.push({ merchantId: sub.merchantId, reason: "عملة غير محددة" });
        continue;
      }
      if (sub.items.some((item) => item.availability === "OUT_OF_STOCK")) {
        skipped.push({ merchantId: sub.merchantId, reason: "منتج غير متوفر" });
        continue;
      }
      const now = input.now ?? new Date().toISOString();
      const lines: CheckoutLine[] = sub.items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        title: item.title,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: lineTotal(item.unitPrice.amount, item.quantity, item.unitPrice.currency),
        selectedOptions: item.selectedOptions,
        availability: item.availability,
      }));
      const subtotal: Money = { amount: lines.reduce((total, line) => total + line.lineTotal.amount, 0), currency: sub.currency };
      const outstanding = input.buyer ? [] : ["email", "name"];
      const state: CheckoutState = outstanding.length ? "REQUIRES_BUYER_INPUT" : "READY_FOR_REVIEW";
      const session: CheckoutSession = {
        id: randomUUID(),
        tenantId: input.tenantId,
        userId: input.userId,
        cartId: input.cart.cartId,
        merchantId: sub.merchantId,
        state,
        currency: sub.currency,
        lines,
        totals: { subtotal, shipping: null, tax: null, discount: null, total: subtotal },
        fulfillment: null,
        outstandingInput: outstanding,
        handoffUrl: null,
        providerRef: null,
        orderId: null,
        failureCode: null,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      };
      this.store.insertCheckout(session);
      sessions.push(session);
    }
    return { sessions, skipped };
  }

  get(tenantId: string, sessionId: string): CheckoutSession {
    const session = this.store.getCheckout(tenantId, sessionId);
    if (!session) throw new ConnectError("NOT_FOUND", "جلسة الدفع غير موجودة");
    if (session.state !== "COMPLETED" && session.state !== "CANCELLED" && new Date(session.expiresAt) < new Date()) {
      return this.transition(session, "EXPIRED", { failureCode: "EXPIRED" });
    }
    return session;
  }

  review(tenantId: string, sessionId: string): CheckoutReview {
    const session = this.get(tenantId, sessionId);
    const merchant = this.store.getMerchant(tenantId, session.merchantId);
    const logo: MerchantLogo = merchant?.logo ?? { url: null, verified: false, kind: "FALLBACK" };
    const totals = session.totals;
    return {
      sessionId: session.id,
      merchant: {
        merchantId: session.merchantId,
        name: merchant?.name ?? "تاجر",
        domain: merchant?.domain ?? "",
        logo,
      },
      lines: session.lines,
      subtotal: totals.subtotal,
      shipping: totals.shipping,
      tax: totals.tax,
      discount: totals.discount,
      total: totals.total,
      currency: session.currency,
      fulfillment: session.fulfillment,
      outstandingInput: session.outstandingInput,
      orderCreated: false,
      paymentExecution: "DISABLED",
    };
  }

  provideBuyer(tenantId: string, sessionId: string, buyer: BuyerInfo): CheckoutSession {
    assertNoPaymentData(buyer);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyer.email) || !buyer.name.trim()) {
      throw new ConnectError("INVALID_REQUEST", "بيانات المشتري غير مكتملة");
    }
    const session = this.get(tenantId, sessionId);
    if (session.state !== "REQUIRES_BUYER_INPUT" && session.state !== "READY_FOR_REVIEW") {
      throw new ConnectError("INVALID_REQUEST", `لا يمكن إدخال بيانات مشترٍ في حالة ${session.state}`);
    }
    return this.transition({ ...session, outstandingInput: [] }, "READY_FOR_REVIEW", {});
  }

  /**
   * The user explicitly authorizes the purchase. The engine only hands off to the merchant; it does
   * not charge anything and does not mark the order confirmed.
   */
  authorize(
    tenantId: string,
    sessionId: string,
    actorId: string,
    input: { confirm: boolean; handoffUrl?: string },
  ): CheckoutSession {
    const session = this.get(tenantId, sessionId);
    if (!input.confirm) throw new ConnectError("APPROVAL_REQUIRED", "يلزم تأكيد صريح قبل المتابعة إلى الدفع");
    if (session.state !== "READY_FOR_REVIEW" && session.state !== "PENDING_CONFIRMATION") {
      throw new ConnectError("INVALID_REQUEST", `لا يمكن تأكيد جلسة في حالة ${session.state}`);
    }
    if (session.outstandingInput.length) throw new ConnectError("INVALID_REQUEST", "هناك حقول مطلوبة ناقصة");
    const merchant = this.store.getMerchant(tenantId, session.merchantId);
    if (!merchant) throw new ConnectError("NOT_FOUND", "التاجر غير موجود");
    if (!input.handoffUrl) {
      throw new ConnectError("NOT_IMPLEMENTED", "التاجر لم يزوّد صفحة دفع؛ لا يمكن اختلاق رابط");
    }
    const handoffUrl = validateHandoffUrl(input.handoffUrl, merchant.domain);
    return this.transition({ ...session, handoffUrl, providerRef: `actor:${actorId}` }, "REQUIRES_MERCHANT_HANDOFF", {});
  }

  /** Confirmation requires a verified provider fact. Unverified input never completes the session. */
  complete(tenantId: string, sessionId: string, fact: ProviderOrderFact, verified: boolean): { session: CheckoutSession; order: OrderRecord } {
    const session = this.get(tenantId, sessionId);
    // A repeated submission returns the order that already exists; it never creates a second one.
    const existing = this.store.getOrderByCheckout(tenantId, sessionId);
    if (existing) return { session, order: existing };
    if (!verified) throw new ConnectError("UNVERIFIED_RESULT", "لا يُغلق الدفع بلا تأكيد موثّق من التاجر");
    if (session.state !== "REQUIRES_MERCHANT_HANDOFF" && session.state !== "PENDING_CONFIRMATION") {
      throw new ConnectError("INVALID_REQUEST", `لا يمكن إكمال جلسة في حالة ${session.state}`);
    }
    const order = recordFromCheckout(session, fact, { verified: true });
    this.store.insertOrder(order);
    return { session: this.transition({ ...session, orderId: order.id }, "COMPLETED", {}), order };
  }

  cancel(tenantId: string, sessionId: string, reason: string): CheckoutSession {
    return this.transition(this.get(tenantId, sessionId), "CANCELLED", { failureCode: reason.slice(0, 80) });
  }

  fail(tenantId: string, sessionId: string, code: string): CheckoutSession {
    return this.transition(this.get(tenantId, sessionId), "FAILED", { failureCode: code.slice(0, 80) });
  }

  private transition(session: CheckoutSession, to: CheckoutState, patch: Partial<CheckoutSession>): CheckoutSession {
    if (!TRANSITIONS[session.state].includes(to)) {
      throw new ConnectError("INVALID_REQUEST", `انتقال دفع غير مسموح: ${session.state} → ${to}`);
    }
    const next: CheckoutSession = { ...session, ...patch, state: to, updatedAt: new Date().toISOString() };
    this.store.updateCheckout(next);
    return next;
  }
}
