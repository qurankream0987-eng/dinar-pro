import { describe, expect, test } from "bun:test";
import {
  CAPABILITY_CATALOG,
  allCapabilityIds,
  capabilityDefinition,
  capabilitiesByFamily,
  scopeEscalation,
  validateDeclaredCapabilities,
} from "../src/commerce/catalog";
import { ConnectError } from "../src/core/errors";
import { ShopifyAdapter, SallaAdapter, UcpAdapter } from "../src/commerce/adapters";
import { shopifyPayload, sallaPayload } from "./fixtures/commerce";

describe("canonical catalogue", () => {
  test("every declared identifier has exactly one definition", () => {
    expect(CAPABILITY_CATALOG.length).toBe(allCapabilityIds().length);
    expect(new Set(CAPABILITY_CATALOG.map((entry) => entry.id)).size).toBe(CAPABILITY_CATALOG.length);
    expect(capabilitiesByFamily("COMMERCE").length).toBeGreaterThanOrEqual(23);
    expect(capabilitiesByFamily("GENERAL").length).toBeGreaterThanOrEqual(10);
  });

  test("writes require confirmation and idempotency; reads do not", () => {
    for (const entry of CAPABILITY_CATALOG) {
      if (entry.kind === "READ") {
        expect(entry.requiresConfirmation).toBe(false);
        expect(entry.idempotency).toBe("NONE");
      } else {
        expect(entry.requiresConfirmation).toBe(true);
        expect(entry.idempotency).not.toBe("NONE");
      }
    }
  });

  test("a provider cannot declare an unknown capability", () => {
    expect(() => validateDeclaredCapabilities(["product.search", "product.sell_everything"])).toThrow(ConnectError);
    expect(validateDeclaredCapabilities(["product.search", "product.search"])).toEqual(["product.search"]);
  });

  test("a read scope never escalates to a write scope", () => {
    expect(capabilityDefinition("product.read").scopes).toEqual(["products:read"]);
    const escalated = scopeEscalation(["product.read"], ["products:read", "products:write", "orders:write"]);
    expect(escalated).toEqual(["products:write", "orders:write"]);
  });

  test("checkout.complete does not imply checkout.prepare", () => {
    const declared = validateDeclaredCapabilities(["checkout.complete"]);
    expect(declared).not.toContain("checkout.prepare");
  });
});

describe("provider adapter manifests", () => {
  test("Shopify maps decimal prices to integer minor units and keeps unavailable variants", () => {
    const adapter = new ShopifyAdapter();
    const products = adapter.listProducts(shopifyPayload());
    expect(products).toHaveLength(1);
    const variants = products[0]!.variants as { price: { amount: number }; availability: string }[];
    expect(variants[0]!.price.amount).toBe(12950);
    expect(variants[1]!.availability).toBe("OUT_OF_STOCK");
  });

  test("Salla declares catalogue and order reads but never a checkout capability", () => {
    const adapter = new SallaAdapter();
    expect(adapter.declaredCapabilities).toContain("product.read");
    expect(adapter.declaredCapabilities).not.toContain("checkout.prepare");
    expect(adapter.declaredCapabilities).not.toContain("cart.update");
    const products = adapter.listProducts(sallaPayload());
    expect(products[0]!.price).toEqual({ amount: 24900, currency: "SAR" });
  });

  test("UCP enables cart/checkout only when the profile declares them", () => {
    const bare = new UcpAdapter({ capabilities: [] });
    expect(bare.declaredCapabilities).not.toContain("checkout.prepare");
    const full = new UcpAdapter({ capabilities: ["cart", "checkout"], checkoutEndpoint: "https://merchant.example/checkout" });
    expect(full.declaredCapabilities).toContain("checkout.prepare");
    expect(full.declaredCapabilities).toContain("cart.update");
  });
});
