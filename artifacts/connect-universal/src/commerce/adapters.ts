/**
 * Commerce adapters.
 *
 * An adapter maps one provider's real operations onto canonical capabilities. It declares exactly
 * what it can do; it cannot borrow capability from another protocol. Live network access is
 * intentionally absent here: each adapter receives already-fetched provider payloads, so this
 * module stays deterministic and testable. The fetch/signing layer lives with discovery.
 */
import type { CanonicalCapabilityId, CheckoutLine, MerchantIdentity, ProductSource } from "./types";
import type { RawProductInput } from "./product";

export type { RawProductInput } from "./product";

export interface AdapterCheckoutInput {
  merchantDomain: string;
  lines: readonly CheckoutLine[];
  buyer: { email: string; name: string; address?: string };
  sessionRef: string;
}

export interface AdapterCheckoutResult {
  url: string;
  providerRef?: string;
  outstandingInput?: string[];
}

export interface CommerceAdapter {
  readonly id: string;
  readonly source: ProductSource;
  readonly declaredCapabilities: readonly CanonicalCapabilityId[];
  /** Lists products; the caller owns transport and passes provider payloads in. */
  listProducts(payload: unknown): RawProductInput[];
  readProduct(payload: unknown, productId: string): RawProductInput | null;
  /** Returns the merchant-owned checkout destination, never a payment form of our own. */
  checkout(input: AdapterCheckoutInput): Promise<AdapterCheckoutResult | null>;
  /** Provider-side order truth; `null` means the provider cannot confirm this order. */
  readOrder(payload: unknown, orderId: string): { providerOrderId: string; state: string; total?: { amount: number; currency: string } } | null;
}

const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const minor = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function currencyOf(value: unknown): string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : "SAR";
}

/** Shopify Storefront shapes. Prices arrive as decimal strings; they are converted once, here. */
export function mapShopifyProduct(node: unknown): RawProductInput | null {
  if (!node || typeof node !== "object") return null;
  const product = node as Record<string, unknown>;
  const id = text(product.id) || text(product.handle);
  const title = text(product.title);
  if (!id || !title) return null;
  const edges = (product.variants as { edges?: unknown } | undefined)?.edges;
  const variants = Array.isArray(edges)
    ? edges.map((edge) => {
        const variant = ((edge as { node?: unknown }).node ?? {}) as Record<string, unknown>;
        const price = (variant.price as { amount?: unknown; currencyCode?: unknown } | undefined) ?? {};
        const decimal = Number(text(price.amount));
        return {
          id: text(variant.id) || text(variant.title),
          title: text(variant.title) || title,
          options: Array.isArray(variant.selectedOptions)
            ? Object.fromEntries(
                (variant.selectedOptions as { name?: unknown; value?: unknown }[]).map((option) => [text(option.name), text(option.value)]),
              )
            : {},
          price: { amount: Number.isFinite(decimal) ? Math.round(decimal * 100) : 0, currency: currencyOf(price.currencyCode) },
          availability: variant.availableForSale === true ? "IN_STOCK" : "OUT_OF_STOCK",
          sku: text(variant.sku) || undefined,
        };
      })
    : [];
  const images = Array.isArray((product.images as { edges?: unknown } | undefined)?.edges)
    ? ((product.images as { edges: { node?: { url?: unknown } }[] }).edges.map((edge) => text(edge.node?.url)).filter(Boolean) as string[])
    : [];
  return {
    id,
    title,
    description: text(product.description),
    images,
    brand: text(product.vendor) || undefined,
    category: text(product.productType) || undefined,
    variants,
    url: text(product.onlineStoreUrl) || undefined,
  };
}

export class ShopifyAdapter implements CommerceAdapter {
  readonly id = "shopify";
  readonly source = "SHOPIFY" as const;
  readonly declaredCapabilities = [
    "product.search",
    "product.read",
    "inventory.read",
    "price.read",
    "cart.create",
    "cart.read",
    "cart.update",
    "checkout.prepare",
    "checkout.read",
    "checkout.redirect",
    "order.read",
    "shipment.read",
    "customer.read",
  ] as const;

  listProducts(payload: unknown): RawProductInput[] {
    const nodes = (payload as { products?: { nodes?: unknown[] } } | undefined)?.products?.nodes;
    if (!Array.isArray(nodes)) return [];
    const out: RawProductInput[] = [];
    for (const node of nodes) {
      const mapped = mapShopifyProduct(node);
      if (mapped) out.push(mapped);
    }
    return out;
  }

  readProduct(payload: unknown, productId: string): RawProductInput | null {
    const node = (payload as { product?: unknown } | undefined)?.product;
    const mapped = mapShopifyProduct(node);
    return mapped && mapped.id === productId ? mapped : null;
  }

  async checkout(input: AdapterCheckoutInput): Promise<AdapterCheckoutResult | null> {
    // The Storefront cart's `checkoutUrl` is created by Shopify, not by us. Without a real cart
    // creation call there is no URL, and inventing one would be a fake checkout.
    void input;
    return null;
  }

  readOrder(payload: unknown, orderId: string) {
    const order = (payload as { order?: Record<string, unknown> } | undefined)?.order;
    if (!order || text(order.id) !== orderId) return null;
    const total = order.totalPrice as { amount?: unknown; currencyCode?: unknown } | undefined;
    const decimal = Number(text(total?.amount));
    return {
      providerOrderId: orderId,
      state: text(order.displayFinancialStatus).toLowerCase() || "submitted",
      ...(Number.isFinite(decimal) ? { total: { amount: Math.round(decimal * 100), currency: currencyOf(total?.currencyCode) } } : {}),
    };
  }
}

/**
 * Salla's documented product/order APIs do not establish a checkout-session API. The adapter
 * therefore declares catalogue and order reads only, and never fabricates a checkout capability.
 */
export class SallaAdapter implements CommerceAdapter {
  readonly id = "salla";
  readonly source = "SALLA" as const;
  readonly declaredCapabilities = [
    "product.search",
    "product.read",
    "inventory.read",
    "price.read",
    "order.read",
    "shipment.read",
    "customer.read",
  ] as const;

  listProducts(payload: unknown): RawProductInput[] {
    const data = (payload as { data?: unknown[] } | undefined)?.data;
    if (!Array.isArray(data)) return [];
    const out: RawProductInput[] = [];
    for (const entry of data) {
      const item = (entry ?? {}) as Record<string, unknown>;
      const id = text(item.id);
      if (!id) continue;
      const price = (item.price as { amount?: unknown; currency?: unknown } | undefined) ?? {};
      out.push({
        id,
        title: text(item.name),
        description: text(item.description),
        images: Array.isArray(item.images) ? (item.images as { url?: unknown }[]).map((image) => text(image.url)).filter(Boolean) : [],
        price: { amount: minor(price.amount) ?? 0, currency: currencyOf(price.currency) },
        availability: item.status === "sale" ? "IN_STOCK" : "OUT_OF_STOCK",
        url: text(item.url) || undefined,
      });
    }
    return out;
  }

  readProduct(payload: unknown, productId: string): RawProductInput | null {
    const item = (payload as { data?: unknown } | undefined)?.data;
    const mapped = this.listProducts({ data: item ? [item] : [] });
    return mapped.find((entry) => entry.id === productId) ?? null;
  }

  async checkout(): Promise<AdapterCheckoutResult | null> {
    return null;
  }

  readOrder(payload: unknown, orderId: string) {
    const order = (payload as { data?: Record<string, unknown> } | undefined)?.data;
    if (!order || text(order.id) !== orderId) return null;
    return { providerOrderId: orderId, state: text(order.status) || "submitted" };
  }
}

/** UCP checkout is supported only when the merchant profile declares a checkout capability. */
export class UcpAdapter implements CommerceAdapter {
  readonly id = "ucp";
  readonly source = "UCP" as const;
  readonly declaredCapabilities: readonly CanonicalCapabilityId[];
  private readonly checkoutEndpoint: string | null;

  constructor(profile: { capabilities?: readonly string[]; checkoutEndpoint?: string | null }) {
    const caps = new Set<CanonicalCapabilityId>(["product.search", "product.read", "inventory.read", "price.read", "checkout.read"]);
    if (profile.capabilities?.includes("cart")) caps.add("cart.update").add("cart.read");
    if (profile.capabilities?.includes("checkout")) caps.add("checkout.prepare").add("checkout.redirect");
    this.declaredCapabilities = [...caps];
    this.checkoutEndpoint = profile.checkoutEndpoint ?? null;
  }

  listProducts(payload: unknown): RawProductInput[] {
    const items = (payload as { products?: unknown[] } | undefined)?.products;
    if (!Array.isArray(items)) return [];
    const out: RawProductInput[] = [];
    for (const entry of items) {
      const item = (entry ?? {}) as Record<string, unknown>;
      if (!text(item.id)) continue;
      const price = (item.price as { amount?: unknown; currency?: unknown } | undefined) ?? {};
      out.push({
        id: text(item.id),
        title: text(item.title),
        description: text(item.description),
        images: Array.isArray(item.images) ? (item.images as unknown[]).map((value) => text(value)).filter(Boolean) : [],
        price: { amount: minor(price.amount) ?? 0, currency: currencyOf(price.currency) },
        availability: item.available === false ? "OUT_OF_STOCK" : "IN_STOCK",
      });
    }
    return out;
  }

  readProduct(payload: unknown, productId: string): RawProductInput | null {
    return this.listProducts(payload).find((item) => item.id === productId) ?? null;
  }

  async checkout(input: AdapterCheckoutInput): Promise<AdapterCheckoutResult | null> {
    if (!this.checkoutEndpoint) return null;
    const url = new URL(this.checkoutEndpoint);
    url.searchParams.set("session", input.sessionRef);
    return { url: url.href };
  }

  readOrder(payload: unknown, orderId: string) {
    const order = (payload as { order?: Record<string, unknown> } | undefined)?.order;
    if (!order || text(order.id) !== orderId) return null;
    return { providerOrderId: orderId, state: text(order.status) || "submitted" };
  }
}

/**
 * A native Jassim merchant: the catalogue is our own data, and checkout is whatever page the
 * merchant registered. No store-platform subscription is involved, and no payment is processed.
 */
export class NativeAdapter implements CommerceAdapter {
  readonly id = "native";
  readonly source = "NATIVE" as const;
  readonly declaredCapabilities = [
    "product.search",
    "product.read",
    "product.create",
    "product.update",
    "inventory.read",
    "inventory.update",
    "price.read",
    "price.update",
    "cart.create",
    "cart.read",
    "cart.update",
    "checkout.prepare",
    "checkout.read",
    "checkout.redirect",
    "order.read",
    "shipment.read",
    "shipment.track",
    "customer.read",
  ] as const;

  constructor(private readonly checkoutBaseUrl: string | null = null) {}

  listProducts(payload: unknown): RawProductInput[] {
    return Array.isArray(payload) ? (payload as RawProductInput[]) : [];
  }

  readProduct(payload: unknown, productId: string): RawProductInput | null {
    return this.listProducts(payload).find((item) => item.id === productId) ?? null;
  }

  async checkout(input: AdapterCheckoutInput): Promise<AdapterCheckoutResult | null> {
    if (!this.checkoutBaseUrl) return null;
    const url = new URL(this.checkoutBaseUrl);
    url.searchParams.set("session", input.sessionRef);
    return { url: url.href };
  }

  readOrder(payload: unknown, orderId: string) {
    const order = (payload as { order?: Record<string, unknown> } | undefined)?.order;
    if (!order || text(order.id) !== orderId) return null;
    return { providerOrderId: orderId, state: text(order.status) || "submitted" };
  }
}

export function defaultAdapters(merchant: MerchantIdentity, nativeCheckoutBase?: string | null): CommerceAdapter[] {
  if (merchant.source === "SHOPIFY") return [new ShopifyAdapter()];
  if (merchant.source === "SALLA") return [new SallaAdapter()];
  if (merchant.source === "UCP") return [new UcpAdapter({ capabilities: merchant.declaredCapabilities, checkoutEndpoint: null })];
  return [new NativeAdapter(nativeCheckoutBase ?? null)];
}
