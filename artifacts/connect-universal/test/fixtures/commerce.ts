import { CommerceEngine } from "../../src/commerce/engine";
import { openTestDatabase } from "../../src/store/db";
import type { RawProductInput } from "../../src/commerce/product";

export const TENANT = "tenant-commerce-a";
export const OTHER_TENANT = "tenant-commerce-b";
export const USER = "shopper-1";

const png = { status: 200, contentType: "image/png", bytes: 4096 };

export function laptop(): RawProductInput {
  return {
    id: "sku-laptop-1",
    title: "حاسوب محمول 14 بوصة",
    description: "ذاكرة 16GB وقرص 512GB. <script>alert(1)</script>",
    images: ["https://shop-a.example/images/laptop.png"],
    brand: "Nova",
    category: "إلكترونيات",
    price: { amount: 349900, currency: "SAR" },
    availability: "IN_STOCK",
    inventory: "TRACKED",
    url: "https://shop-a.example/p/laptop",
    variants: [
      { id: "v-8-256", title: "8GB / 256GB", options: { ram: "8GB", storage: "256GB" }, price: { amount: 299900, currency: "SAR" }, availability: "IN_STOCK" },
      { id: "v-16-512", title: "16GB / 512GB", options: { ram: "16GB", storage: "512GB" }, price: { amount: 349900, currency: "SAR" }, availability: "IN_STOCK" },
    ],
  };
}

export function backpack(): RawProductInput {
  return {
    id: "sku-bag-1",
    title: "حقيبة ظهر سفر",
    description: "مقاومة للماء",
    images: ["https://shop-b.example/img/bag.webp"],
    price: { amount: 8900, currency: "USD" },
    availability: "IN_STOCK",
    url: "https://shop-b.example/p/bag",
  };
}

export function makeEngine(options: { tenant?: string } = {}) {
  const db = openTestDatabase();
  let readCount = 0;
  const engine = new CommerceEngine({
    db,
    liveReader: async (tenantId, merchantId, productId) => {
      readCount += 1;
      const stored = engine.store.getProduct(tenantId, merchantId, productId);
      if (!stored) return null;
      return { ...stored, lastVerifiedAt: new Date().toISOString(), freshness: "LIVE" as const };
    },
  });
  return {
    engine,
    db,
    tenant: options.tenant ?? TENANT,
    reads: () => readCount,
  };
}

export async function shopA(options: { tenant?: string } = {}) {
  const { engine, db, tenant, reads } = makeEngine(options);
  const registered = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر أ",
    domain: "shop-a.example",
    logoUrl: "https://shop-a.example/logo.png",
    fetchLogo: async () => png,
    verification: { method: "WELL_KNOWN", proof: true },
    checkoutBaseUrl: "https://shop-a.example/checkout",
    products: [laptop()],
  });
  return { engine, db, tenant, merchant: registered.merchant, reads };
}

export async function shopB(options: { tenant?: string } = {}) {
  const { engine, db, tenant, reads } = makeEngine(options);
  const registered = await engine.registerMerchant({
    tenantId: tenant,
    name: "متجر ب",
    domain: "shop-b.example",
    logoUrl: "https://cdn.other.example/logo.png",
    fetchLogo: async () => png,
    products: [backpack()],
  });
  return { engine, db, tenant, merchant: registered.merchant, reads };
}

export function shopifyPayload() {
  return {
    products: {
      nodes: [
        {
          id: "gid://shopify/Product/1",
          title: "قميص قطني",
          description: "قميص",
          vendor: "Acme",
          productType: "ملابس",
          onlineStoreUrl: "https://acme.example/products/shirt",
          images: { edges: [{ node: { url: "https://acme.example/shirt.jpg" } }] },
          variants: {
            edges: [
              { node: { id: "gid://shopify/ProductVariant/11", title: "M", price: { amount: "129.50", currencyCode: "SAR" }, availableForSale: true, selectedOptions: [{ name: "size", value: "M" }] } },
              { node: { id: "gid://shopify/ProductVariant/12", title: "L", price: { amount: "129.50", currencyCode: "SAR" }, availableForSale: false } },
            ],
          },
        },
      ],
    },
  };
}

export function sallaPayload() {
  return {
    data: [
      { id: 55, name: "سماعة", description: "سماعة لاسلكية", price: { amount: 24900, currency: "SAR" }, status: "sale", url: "https://salla.example/p/55", images: [] },
    ],
  };
}
