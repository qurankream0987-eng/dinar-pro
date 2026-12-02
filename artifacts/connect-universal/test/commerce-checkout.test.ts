import { describe, expect, test } from "bun:test";
import { ConnectError } from "../src/core/errors";
import { makeEngine, laptop, USER } from "./fixtures/commerce";

const BUYER = { email: "buyer@example.com", name: "مشتري" };

async function shopA() {
  const { engine, tenant } = makeEngine();
  const { merchant } = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر أ",
    domain: "shop-a.example",
    logoUrl: "https://shop-a.example/logo.png",
    fetchLogo: async () => ({ status: 200, contentType: "image/png", bytes: 1000 }),
    checkoutBaseUrl: "https://shop-a.example/checkout",
    products: [laptop()],
  });
  const added = engine.addToCart({
    tenantId: tenant,
    userId: USER,
    merchantId: merchant.merchantId,
    productId: "sku-laptop-1",
    variantId: "v-16-512",
  });
  return { engine, tenant, merchant, item: added.item };
}

describe("checkout orchestration", () => {
  test("a session without buyer data asks for it, then becomes reviewable", async () => {
    const { engine, tenant, merchant } = await shopA();
    const created = engine.createCheckout(tenant, USER);
    expect(created.sessions).toHaveLength(1);
    const session = created.sessions[0]!;
    expect(session.state).toBe("REQUIRES_BUYER_INPUT");
    expect(session.outstandingInput).toEqual(["email", "name"]);
    const reviewable = engine.checkout.provideBuyer(tenant, session.id, BUYER);
    expect(reviewable.state).toBe("READY_FOR_REVIEW");
    expect(merchant.declaredCapabilities).toContain("checkout.prepare");
  });

  test("the review is deterministic and never claims an order or a payment", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    const review = engine.checkout.review(tenant, session.id);
    expect(review.orderCreated).toBe(false);
    expect(review.paymentExecution).toBe("DISABLED");
    expect(review.total).toEqual({ amount: 349900, currency: "SAR" });
    expect(review.lines[0]!.lineTotal).toEqual({ amount: 349900, currency: "SAR" });
    expect(review.merchant.logo.verified).toBe(true);
  });

  test("authorization needs explicit confirmation", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    await expect(engine.authorize(tenant, USER, session.id, { confirm: false })).rejects.toThrow(ConnectError);
  });

  test("handoff must be the merchant's own https page", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    await expect(
      engine.authorize(tenant, USER, session.id, { confirm: true, handoffUrl: "https://evil.example/pay" }),
    ).rejects.toThrow(ConnectError);
    await expect(
      engine.authorize(tenant, USER, session.id, { confirm: true, handoffUrl: "javascript:alert(1)" }),
    ).rejects.toThrow(ConnectError);
    const ok = await engine.authorize(tenant, USER, session.id, { confirm: true, handoffUrl: "https://shop-a.example/pay/session-1" });
    expect(ok.state).toBe("REQUIRES_MERCHANT_HANDOFF");
    expect(ok.handoffUrl).toBe("https://shop-a.example/pay/session-1");
  });

  test("an unverified provider response cannot complete a checkout", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    await engine.authorize(tenant, USER, session.id, { confirm: true });
    expect(() => engine.complete(tenant, session.id, { providerOrderId: "ord_1", state: "confirmed" }, false)).toThrow(ConnectError);
    expect(engine.orders(tenant, USER)).toHaveLength(0);
  });

  test("a verified confirmation creates one order, and a repeated submission returns the same one", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    await engine.authorize(tenant, USER, session.id, { confirm: true });
    const first = engine.complete(tenant, session.id, { providerOrderId: "ord_42", state: "confirmed" }, true);
    expect(first.session.state).toBe("COMPLETED");
    expect(first.order.confirmed).toBe(true);
    expect(first.order.providerOrderId).toBe("ord_42");
    const second = engine.complete(tenant, session.id, { providerOrderId: "ord_42", state: "confirmed" }, true);
    expect(second.order.id).toBe(first.order.id);
    expect(engine.orders(tenant, USER)).toHaveLength(1);
  });

  test("a draft session cannot be completed directly", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    expect(() => engine.complete(tenant, session.id, { providerOrderId: "ord_1" }, true)).toThrow(ConnectError);
  });

  test("an expired session is reported as expired, not silently reusable", async () => {
    const { engine, tenant } = await shopA();
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    engine.store.updateCheckout({ ...session, expiresAt: new Date(Date.now() - 60_000).toISOString() });
    expect(engine.checkout.get(tenant, session.id).state).toBe("EXPIRED");
  });

  test("each merchant gets its own checkout session", async () => {
    const { engine, tenant } = await shopA();
    const b = await engine.registerMerchant({
      tenantId: tenant,
      name: "متجر ب",
      domain: "shop-b.example",
      products: [{ id: "bag", title: "حقيبة", price: { amount: 5000, currency: "SAR" }, availability: "IN_STOCK" }],
    });
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: b.merchant.merchantId, productId: "bag", variantId: "default" });
    const created = engine.createCheckout(tenant, USER, BUYER);
    expect(created.sessions).toHaveLength(1);
    expect(created.skipped[0]!.merchantId).toBe(b.merchant.merchantId);
    expect(created.skipped[0]!.reason).toContain("دفع");
  });

  test("payment data is refused rather than stored", async () => {
    const { engine, tenant } = await shopA();
    expect(() => engine.createCheckout(tenant, USER, { ...BUYER, cvv: "123" } as never)).toThrow(ConnectError);
  });
});
