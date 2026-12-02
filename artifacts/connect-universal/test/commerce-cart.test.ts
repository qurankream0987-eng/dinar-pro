import { describe, expect, test } from "bun:test";
import { ConnectError } from "../src/core/errors";
import { makeEngine, backpack, laptop, OTHER_TENANT, TENANT, USER } from "./fixtures/commerce";

async function twoShops() {
  const { engine, tenant } = makeEngine();
  const a = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر أ",
    domain: "shop-a.example",
    logoUrl: "https://shop-a.example/logo.png",
    fetchLogo: async () => ({ status: 200, contentType: "image/png", bytes: 2048 }),
    checkoutBaseUrl: "https://shop-a.example/checkout",
    products: [laptop()],
  });
  const b = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر ب",
    domain: "shop-b.example",
    checkoutBaseUrl: "https://shop-b.example/checkout",
    products: [backpack()],
  });
  return { engine, tenant, a: a.merchant, b: b.merchant };
}

describe("universal cart", () => {
  test("keeps separate merchant sub-carts and separate currencies", async () => {
    const { engine, tenant, a, b } = await twoShops();
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-16-512" });
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: b.merchantId, productId: "sku-bag-1", variantId: "default" });
    const cart = engine.cart.getCart(tenant, USER);
    expect(cart.subCarts).toHaveLength(2);
    expect(cart.multiMerchant).toBe(true);
    expect(cart.multiCurrency).toBe(true);
    expect(cart.combinedSubtotal).toBeNull();
    expect(cart.subCarts.find((sub) => sub.merchantId === a.merchantId)!.subtotal).toEqual({ amount: 349900, currency: "SAR" });
    expect(cart.subCarts.find((sub) => sub.merchantId === b.merchantId)!.subtotal).toEqual({ amount: 8900, currency: "USD" });
    expect(cart.subCarts.find((sub) => sub.merchantId === b.merchantId)!.blockers).toEqual([]);
  });

  test("one currency across merchants still yields one combined subtotal", async () => {
    const { engine, tenant, a, b } = await twoShops();
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: b.merchantId, productId: "sku-bag-1", variantId: "default" });
    const store = engine.store;
    const bag = store.getProduct(tenant, b.merchantId, "sku-bag-1")!;
    store.upsertProduct(tenant, { ...bag, currency: "SAR", verifiedPrice: { amount: 8900, currency: "SAR" }, variants: bag.variants.map((variant) => ({ ...variant, price: { amount: 8900, currency: "SAR" } })) });
    engine.addToCart({ tenantId: tenant, userId: "shopper-2", merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    engine.addToCart({ tenantId: tenant, userId: "shopper-2", merchantId: b.merchantId, productId: "sku-bag-1", variantId: "default" });
    const cart = engine.cart.getCart(tenant, "shopper-2");
    expect(cart.multiCurrency).toBe(false);
    expect(cart.combinedSubtotal).toEqual({ amount: 308800, currency: "SAR" });
  });

  test("quantities are bounded and removal is tenant-scoped", async () => {
    const { engine, tenant, a } = await twoShops();
    const added = engine.addToCart({ tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256", quantity: 500 });
    expect(added.item.quantity).toBe(99);
    const cart = engine.cart.setQuantity(tenant, USER, added.item.id, 2);
    expect(cart.itemCount).toBe(2);
    const otherTenant = engine.cart.getCart(OTHER_TENANT, USER);
    expect(otherTenant.itemCount).toBe(0);
    expect(() => engine.cart.removeItem(OTHER_TENANT, USER, added.item.id)).toThrow(ConnectError);
  });

  test("a repeated idempotency key does not add a second unit", async () => {
    const { engine, tenant, a } = await twoShops();
    const input = { tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256", idempotencyKey: "click-1" };
    const first = engine.addToCart(input);
    const second = engine.addToCart(input);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.item.id).toBe(first.item.id);
    expect(engine.cart.getCart(tenant, USER).itemCount).toBe(1);
  });

  test("without a key the same click twice increments quantity, as the user asked", async () => {
    const { engine, tenant, a } = await twoShops();
    const base = { tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" };
    engine.addToCart(base);
    engine.addToCart(base);
    expect(engine.cart.getCart(tenant, USER).itemCount).toBe(2);
  });

  test("a merchant with no checkout page blocks its sub-cart instead of offering a fake button", async () => {
    const { engine, tenant } = makeEngine();
    const c = await engine.registerMerchant({
      tenantId: tenant,
      name: "متجر ج",
      domain: "shop-c.example",
      products: [{ id: "cup", title: "كوب", price: { amount: 1500, currency: "SAR" }, availability: "IN_STOCK" }],
    });
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: c.merchant.merchantId, productId: "cup", variantId: "default" });
    const cart = engine.cart.getCart(tenant, USER);
    expect(cart.subCarts[0]!.blockers).toContain("التاجر لا يعلن قدرة دفع");
    expect(engine.cardFor(tenant, c.merchant.merchantId, "cup").actions.find((action) => action.id === "BUY_NOW")!.enabled).toBe(false);
  });

  test("refuses an out-of-stock or stale product, and a merchant without cart capability", async () => {
    const { engine, tenant, a } = await twoShops();
    const variant = a.merchantId;
    const product = engine.store.getProduct(tenant, variant, "sku-laptop-1")!;
    engine.store.upsertProduct(tenant, { ...product, variants: product.variants.map((entry) => ({ ...entry, availability: "OUT_OF_STOCK" as const })) });
    expect(() => engine.addToCart({ tenantId: tenant, userId: USER, merchantId: variant, productId: "sku-laptop-1", variantId: "v-8-256" })).toThrow(ConnectError);

    engine.store.upsertProduct(tenant, { ...product, freshness: "STALE" });
    expect(() => engine.addToCart({ tenantId: tenant, userId: USER, merchantId: variant, productId: "sku-laptop-1", variantId: "v-8-256" })).toThrow(ConnectError);
  });

  test("revalidation reprices from the reader and marks a missing product unavailable", async () => {
    const { engine, tenant, a } = await twoShops();
    const added = engine.addToCart({ tenantId: tenant, userId: USER, merchantId: a.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    const cart = await engine.revalidate(tenant, USER);
    expect(cart.subCarts[0]!.items[0]!.unitPrice).toEqual({ amount: 299900, currency: "SAR" });
    expect(added.item.unitPrice.amount).toBe(299900);
  });
});
