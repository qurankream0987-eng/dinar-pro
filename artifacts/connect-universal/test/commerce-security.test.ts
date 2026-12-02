import { describe, expect, test } from "bun:test";
import { ConnectError } from "../src/core/errors";
import { verifyMerchantLogo } from "../src/commerce/merchant";
import { createHandler } from "../src/server/app";
import type { ConnectService } from "../src/service/connect-service";
import { makeEngine, laptop, OTHER_TENANT, USER } from "./fixtures/commerce";

const BUYER = { email: "buyer@example.com", name: "مشتري" };

async function shop() {
  const { engine, tenant } = makeEngine();
  const { merchant } = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر أ",
    domain: "shop-a.example",
    checkoutBaseUrl: "https://shop-a.example/checkout",
    products: [laptop()],
  });
  return { engine, tenant, merchant };
}

describe("commerce security", () => {
  test("products and carts never cross tenants", async () => {
    const { engine, tenant, merchant } = await shop();
    expect(engine.store.getProduct(OTHER_TENANT, merchant.merchantId, "sku-laptop-1")).toBeNull();
    expect(engine.search(OTHER_TENANT, "حاسوب").products).toHaveLength(0);
    const added = engine.addToCart({ tenantId: tenant, userId: USER, merchantId: merchant.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    expect(engine.cart.getCart(OTHER_TENANT, USER).itemCount).toBe(0);
    expect(() => engine.cart.setQuantity(OTHER_TENANT, USER, added.item.id, 3)).toThrow(ConnectError);
  });

  test("quantity changes never alter the server price", async () => {
    const { engine, tenant, merchant } = await shop();
    const added = engine.addToCart({ tenantId: tenant, userId: USER, merchantId: merchant.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    const cart = engine.cart.setQuantity(tenant, USER, added.item.id, 4);
    const item = cart.subCarts[0]!.items[0]!;
    expect(item.quantity).toBe(4);
    expect(item.unitPrice).toEqual({ amount: 299900, currency: "SAR" });
  });

  test("provider markup stays inert text and never reaches a card as markup", async () => {
    const { engine, tenant, merchant } = await shop();
    const card = engine.cardFor(tenant, merchant.merchantId, "sku-laptop-1");
    expect(JSON.stringify(card)).not.toContain("<script>");
    expect(card.product.title).not.toContain("<");
  });

  test("a logo on a loopback host is never fetched", async () => {
    let called = false;
    const logo = await verifyMerchantLogo({
      url: "https://127.0.0.1/logo.png",
      domain: "shop-a.example",
      fetchAsset: async () => {
        called = true;
        return { status: 200, contentType: "image/png", bytes: 100 };
      },
    });
    expect(called).toBe(false);
    expect(logo.verified).toBe(false);
  });

  test("a checkout session cannot skip states or be completed while unconfirmed", async () => {
    const { engine, tenant } = await shop();
    engine.addToCart({ tenantId: tenant, userId: USER, merchantId: (await engine.listMerchants(tenant))[0]!.merchantId, productId: "sku-laptop-1", variantId: "v-8-256" });
    const session = engine.createCheckout(tenant, USER, BUYER).sessions[0]!;
    expect(() => engine.complete(tenant, session.id, { providerOrderId: "x" }, false)).toThrow(ConnectError);
    expect(() => engine.checkout.cancel(tenant, session.id, "test")).not.toThrow();
    expect(engine.checkout.get(tenant, session.id).state).toBe("CANCELLED");
  });

  test("HTTP commerce routes require the host token and a tenant", async () => {
    const { engine } = await shop();
    const handler = createHandler({
      service: {} as unknown as ConnectService,
      commerce: engine,
      adminToken: "host-token",
    });
    const anonymous = await handler(new Request("http://local/api/v1/commerce/products"));
    expect(anonymous.status).toBe(401);

    const authed = await handler(
      new Request("http://local/api/v1/commerce/products", {
        headers: { "x-connect-token": "host-token", "x-tenant-id": "tenant-commerce-a", "x-actor-id": USER },
      }),
    );
    expect(authed.status).toBe(200);
    const body = (await authed.json()) as { products: unknown[] };
    expect(body.products.length).toBe(1);
  });
});
