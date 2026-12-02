import { describe, expect, test } from "bun:test";
import { buildProductCard } from "../src/commerce/cards";
import { normalizeProduct } from "../src/commerce/product";
import type { CanonicalProduct, MerchantIdentity } from "../src/commerce/types";
import { laptop } from "./fixtures/commerce";

const base: MerchantIdentity = {
  merchantId: "m_a",
  tenantId: "t",
  name: "متجر أ",
  domain: "shop-a.example",
  logo: { url: "https://shop-a.example/logo.png", verified: true, kind: "VERIFIED_ASSET" },
  verified: true,
  verificationMethod: "WELL_KNOWN",
  source: "NATIVE",
  declaredCapabilities: ["product.read", "product.search", "cart.update", "checkout.prepare", "checkout.read", "order.read"],
};

function product(overrides: Partial<CanonicalProduct> = {}): CanonicalProduct {
  return { ...normalizeProduct(laptop(), base, "NATIVE"), ...overrides };
}

function executable(...ids: string[]) {
  return new Set(ids);
}

describe("product cards", () => {
  test("discovery card exposes only capabilities the merchant declared", () => {
    const card = buildProductCard({ kind: "DISCOVERY", product: product(), executable: executable("product.read", "product.search") });
    expect(card.kind).toBe("DISCOVERY");
    expect(card.actions.find((action) => action.id === "ADD_TO_CART")!.enabled).toBe(false);
    expect(card.actions.find((action) => action.id === "ADD_TO_CART")!.reason).toContain("السلة");
    expect(card.actions.find((action) => action.id === "BUY_NOW")!.enabled).toBe(false);
  });

  test("a merchant with cart and checkout gets working actions", () => {
    const card = buildProductCard({
      kind: "PRODUCT",
      product: product(),
      executable: executable("product.read", "cart.update", "checkout.prepare"),
    });
    expect(card.actions.find((action) => action.id === "ADD_TO_CART")!.enabled).toBe(true);
    expect(card.actions.find((action) => action.id === "BUY_NOW")!.enabled).toBe(true);
    expect(card.actions.find((action) => action.id === "BUY_NOW")!.requiresConfirmation).toBe(true);
  });

  test("out-of-stock and stale products disable buying even when the merchant supports it", () => {
    const out = buildProductCard({
      kind: "PRODUCT",
      product: product({ availability: "OUT_OF_STOCK" }),
      executable: executable("product.read", "cart.update", "checkout.prepare"),
    });
    expect(out.actions.find((action) => action.id === "ADD_TO_CART")!.enabled).toBe(false);
    expect(out.actions.find((action) => action.id === "BUY_NOW")!.enabled).toBe(false);

    const stale = buildProductCard({
      kind: "PRODUCT",
      product: product({ freshness: "STALE" }),
      executable: executable("product.read", "cart.update", "checkout.prepare"),
    });
    expect(stale.actions.find((action) => action.id === "BUY_NOW")!.enabled).toBe(false);
  });

  test("each business state is a distinct card, not one generic shape", () => {
    const ids = new Set<string>();
    for (const kind of ["DISCOVERY", "PRODUCT", "CART_ITEM", "CHECKOUT", "ORDER"] as const) {
      const card = buildProductCard({ kind, product: product(), executable: executable("product.read") });
      ids.add(card.cardId);
      expect(card.displayState.length).toBeGreaterThan(0);
      expect(card.kind).toBe(kind);
    }
    expect(ids.size).toBe(5);
  });

  test("the same object yields a stable card id, and rebuilding never mutates state", () => {
    const first = buildProductCard({ kind: "CART_ITEM", product: product(), executable: executable("cart.update"), refs: { cartItemId: "i1" } });
    const second = buildProductCard({ kind: "CART_ITEM", product: product(), executable: executable("cart.update"), refs: { cartItemId: "i1" } });
    expect(first.cardId).toBe(second.cardId);
    expect(first.refs).toEqual({ cartItemId: "i1" });
    expect(second.refs).toEqual({ cartItemId: "i1" });
  });

  test("branding comes from the verified logo, with a neutral fallback otherwise", () => {
    const verified = buildProductCard({ kind: "PRODUCT", product: product(), executable: executable("product.read") });
    expect(verified.merchant.logo.verified).toBe(true);
    expect(verified.merchant.domain).toBe("shop-a.example");

    const unverified = buildProductCard({
      kind: "PRODUCT",
      product: product({ merchantLogo: { url: null, verified: false, kind: "FALLBACK", reason: "غير موثّق" } }),
      executable: executable("product.read"),
    });
    expect(unverified.merchant.logo.url).toBeNull();
    expect(unverified.merchant.verified).toBe(false);
  });

  test("a product without a URL does not offer a store link", () => {
    const card = buildProductCard({ kind: "PRODUCT", product: product({ productUrl: null }), executable: executable("product.read") });
    expect(card.actions.find((action) => action.id === "VIEW_STORE")!.enabled).toBe(false);
    expect(card.product.productUrl).toBeNull();
  });
});
