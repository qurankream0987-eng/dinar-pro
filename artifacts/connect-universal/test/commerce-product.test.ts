import { describe, expect, test } from "bun:test";
import { ConnectError } from "../src/core/errors";
import { normalizeProduct, searchCatalog } from "../src/commerce/product";
import { verifyMerchantLogo, normalizeDomain, isMerchantAssetHost } from "../src/commerce/merchant";
import type { MerchantIdentity } from "../src/commerce/types";
import { backpack, laptop } from "./fixtures/commerce";

const merchant: MerchantIdentity = {
  merchantId: "m_shop_a",
  tenantId: "t",
  name: "متجر أ",
  domain: "shop-a.example",
  logo: { url: null, verified: false, kind: "FALLBACK" },
  verified: true,
  verificationMethod: "WELL_KNOWN",
  source: "NATIVE",
  declaredCapabilities: ["product.read", "product.search", "cart.update", "checkout.prepare"],
};

describe("product normalization", () => {
  test("keeps integer minor units exactly as the provider sent them", () => {
    const product = normalizeProduct(laptop(), merchant, "NATIVE");
    // The first variant is the default selection; its own price is authoritative.
    expect(product.verifiedPrice).toEqual({ amount: 299900, currency: "SAR" });
    expect(product.currency).toBe("SAR");
    expect(product.variants).toHaveLength(2);
  });

  test("rejects float, negative and malformed money", () => {
    expect(() => normalizeProduct({ id: "x", title: "x", price: { amount: 10.5, currency: "SAR" } }, merchant, "NATIVE")).toThrow(ConnectError);
    expect(() => normalizeProduct({ id: "x", title: "x", price: { amount: -1, currency: "SAR" } }, merchant, "NATIVE")).toThrow(ConnectError);
    expect(() => normalizeProduct({ id: "x", title: "x", price: { amount: 100, currency: "sar" } }, merchant, "NATIVE")).toThrow(ConnectError);
  });

  test("strips control characters and script markup from provider text", () => {
    const product = normalizeProduct(laptop(), merchant, "NATIVE");
    expect(product.description).not.toContain("<script>");
    expect(product.description).not.toContain("\u0000");
    expect(product.title.length).toBeLessThanOrEqual(200);
  });

  test("accepts only https images and never invents one", () => {
    const product = normalizeProduct(
      { id: "p", title: "p", price: { amount: 100, currency: "SAR" }, images: ["http://x/y.png", "javascript:alert(1)", "https://shop-a.example/ok.png"] },
      merchant,
      "NATIVE",
    );
    expect(product.images).toEqual(["https://shop-a.example/ok.png"]);
    const empty = normalizeProduct({ id: "q", title: "q", price: { amount: 100, currency: "SAR" } }, merchant, "NATIVE");
    expect(empty.images).toEqual([]);
  });

  test("selected options come from the chosen variant, and freshness is explicit", () => {
    const product = normalizeProduct(laptop(), merchant, "NATIVE", { freshness: "STALE" });
    expect(product.selectedOptions).toEqual({ ram: "8GB", storage: "256GB" });
    expect(product.freshness).toBe("STALE");
    expect(product.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  test("search is deterministic and matches Arabic and English tokens", () => {
    const products = [normalizeProduct(laptop(), merchant, "NATIVE"), normalizeProduct(backpack(), { ...merchant, merchantId: "m_b", domain: "shop-b.example" }, "NATIVE")];
    expect(searchCatalog(products, "حاسوب")[0]!.productId).toBe("sku-laptop-1");
    expect(searchCatalog(products, "حقيبة")[0]!.productId).toBe("sku-bag-1");
    expect(searchCatalog(products, "zzz")).toEqual([]);
  });
});

describe("merchant branding", () => {
  test("normalizes domains and rejects credentials or unsafe hosts", () => {
    expect(normalizeDomain("https://Shop-A.example/path")).toBe("shop-a.example");
    expect(normalizeDomain("https://user:pass@shop-a.example")).toBeNull();
    expect(normalizeDomain("javascript:alert(1)")).toBeNull();
    expect(isMerchantAssetHost("cdn.shop-a.example", "shop-a.example")).toBe(true);
    expect(isMerchantAssetHost("evilshop-a.example", "shop-a.example")).toBe(false);
  });

  test("verifies a same-domain png and falls back otherwise", async () => {
    const ok = await verifyMerchantLogo({
      url: "https://shop-a.example/logo.png",
      domain: "shop-a.example",
      fetchAsset: async () => ({ status: 200, contentType: "image/png", bytes: 2048 }),
    });
    expect(ok).toMatchObject({ verified: true, kind: "VERIFIED_ASSET" });

    const foreign = await verifyMerchantLogo({
      url: "https://other.example/logo.png",
      domain: "shop-a.example",
      fetchAsset: async () => ({ status: 200, contentType: "image/png", bytes: 2048 }),
    });
    expect(foreign.verified).toBe(false);
    expect(foreign.kind).toBe("FALLBACK");

    const svg = await verifyMerchantLogo({
      url: "https://shop-a.example/logo.svg",
      domain: "shop-a.example",
      fetchAsset: async () => ({ status: 200, contentType: "image/svg+xml", bytes: 512 }),
    });
    expect(svg.verified).toBe(false);
  });

  test("does not fetch an http or oversized logo", async () => {
    let called = false;
    const http = await verifyMerchantLogo({
      url: "http://shop-a.example/logo.png",
      domain: "shop-a.example",
      fetchAsset: async () => {
        called = true;
        return { status: 200, contentType: "image/png", bytes: 10 };
      },
    });
    expect(http.verified).toBe(false);
    expect(called).toBe(false);
    const huge = await verifyMerchantLogo({
      url: "https://shop-a.example/logo.png",
      domain: "shop-a.example",
      fetchAsset: async () => ({ status: 200, contentType: "image/png", bytes: 2_000_000 }),
    });
    expect(huge.verified).toBe(false);
  });
});
