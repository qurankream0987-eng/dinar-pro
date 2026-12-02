/**
 * Commerce engine.
 *
 * One entry point for products, carts, checkout and orders across every merchant on this tenant.
 * It does not run a payment, does not own a conversation, and does not decide what the model says:
 * it returns canonical, server-backed objects that the host may render.
 */
import { ConnectError } from "../core/errors";
import type { Db } from "../store/db";
import { CartService } from "./cart";
import { CheckoutService, assertNoPaymentData, type BuyerInfo } from "./checkout";
import { buildProductCard } from "./cards";
import { normalizeDomain, verifyMerchantLogo } from "./merchant";
import { normalizeProduct, searchCatalog, variantById } from "./product";
import { CommerceStore } from "./store";
import { NativeAdapter, ShopifyAdapter, SallaAdapter, UcpAdapter, type CommerceAdapter } from "./adapters";
import type {
  CanonicalCapabilityId,
  CanonicalProduct,
  CheckoutSession,
  MerchantIdentity,
  OrderRecord,
  ProductCard,
  ProductSource,
} from "./types";
import type { RawProductInput } from "./product";
import type { ProviderOrderFact } from "./orders";

export interface CommerceEngineDeps {
  db: Db;
  /** Test seam for revalidation: returns a fresh provider product, never a client value. */
  liveReader?: (tenantId: string, merchantId: string, productId: string) => Promise<CanonicalProduct | null>;
  now?: () => string;
}

export interface RegisterMerchantInput {
  tenantId: string;
  name: string;
  domain: string;
  logoUrl?: string;
  source?: ProductSource;
  checkoutBaseUrl?: string;
  declaredCapabilities?: CanonicalCapabilityId[];
  products?: RawProductInput[];
  /** Injected by the caller so logo checks use the same SSRF-safe client as discovery. */
  fetchLogo?: (url: string) => Promise<{ status: number; contentType: string; bytes: number }>;
  verification?: { method: MerchantIdentity["verificationMethod"]; proof: boolean };
}

function adapterFor(source: ProductSource, checkoutBaseUrl?: string | null): CommerceAdapter {
  if (source === "SHOPIFY") return new ShopifyAdapter();
  if (source === "SALLA") return new SallaAdapter();
  if (source === "UCP") return new UcpAdapter({ capabilities: ["cart", "checkout"] });
  return new NativeAdapter(checkoutBaseUrl ?? null);
}

export class CommerceEngine {
  readonly store: CommerceStore;
  readonly cart: CartService;
  readonly checkout: CheckoutService;
  private readonly adapters = new Map<string, CommerceAdapter>();
  private readonly liveReader: CommerceEngineDeps["liveReader"];

  constructor(deps: CommerceEngineDeps) {
    this.store = new CommerceStore(deps.db);
    this.cart = new CartService(this.store);
    this.checkout = new CheckoutService(this.store);
    this.liveReader = deps.liveReader;
  }

  async registerMerchant(input: RegisterMerchantInput): Promise<{ merchant: MerchantIdentity; products: number }> {
    const domain = normalizeDomain(input.domain);
    if (!domain) throw new ConnectError("INVALID_REQUEST", "نطاق التاجر غير صالح");
    const source = input.source ?? "NATIVE";
    const adapter = adapterFor(source, input.checkoutBaseUrl);
    const declaredInput = input.declaredCapabilities?.length ? input.declaredCapabilities : [...adapter.declaredCapabilities];
    // Without a real checkout destination the checkout capabilities are not executable, so they are
    // not advertised: a card must not offer a button that cannot lead anywhere.
    const declared = input.checkoutBaseUrl ? declaredInput : declaredInput.filter((id) => !id.startsWith("checkout."));
    const logo = await verifyMerchantLogo({
      url: input.logoUrl,
      domain,
      fetchAsset: input.fetchLogo ?? (async () => ({ status: 0, contentType: "", bytes: 0 })),
    });
    const merchant: MerchantIdentity = {
      merchantId: `m_${domain.replace(/[^a-z0-9]+/g, "_").slice(0, 48)}`,
      tenantId: input.tenantId,
      name: input.name.trim().slice(0, 120),
      domain,
      logo: input.fetchLogo ? logo : { ...logo, reason: logo.reason ?? "لم يُتحقق من الشعار في هذا التسجيل" },
      verified: input.verification?.proof === true && (input.verification.method ?? "NONE") !== "NONE",
      verificationMethod: input.verification?.method ?? "NONE",
      source,
      declaredCapabilities: declared,
    };
    this.store.upsertMerchant(merchant);
    this.adapters.set(`${input.tenantId}:${merchant.merchantId}`, adapter);
    let count = 0;
    for (const raw of input.products ?? []) {
      const product = normalizeProduct(raw, merchant, source);
      this.store.upsertProduct(input.tenantId, product);
      count += 1;
    }
    return { merchant, products: count };
  }

  listMerchants(tenantId: string) {
    return this.store.listMerchants(tenantId);
  }

  private executable(merchant: MerchantIdentity): Set<string> {
    return new Set<string>(merchant.declaredCapabilities);
  }

  search(tenantId: string, query: string, limit = 20): { products: CanonicalProduct[]; cards: ProductCard[] } {
    const products = this.store
      .listProducts(tenantId)
      .filter((product) => {
        const merchant = this.store.getMerchant(tenantId, product.merchantId);
        return Boolean(merchant?.declaredCapabilities.includes("product.search"));
      });
    const matches = searchCatalog(products, query, limit);
    const cards = matches.map((product) => {
      const merchant = this.store.getMerchant(tenantId, product.merchantId);
      return buildProductCard({
        kind: "DISCOVERY",
        product,
        executable: merchant ? this.executable(merchant) : new Set<string>(),
      });
    });
    return { products: matches, cards };
  }

  cardFor(tenantId: string, merchantId: string, productId: string, kind: ProductCard["kind"] = "PRODUCT"): ProductCard {
    const product = this.store.getProduct(tenantId, merchantId, productId);
    if (!product) throw new ConnectError("NOT_FOUND", "المنتج غير موجود");
    const merchant = this.store.getMerchant(tenantId, merchantId);
    return buildProductCard({ kind, product, executable: merchant ? this.executable(merchant) : new Set<string>() });
  }

  addToCart(input: {
    tenantId: string;
    userId: string;
    merchantId: string;
    productId: string;
    variantId: string;
    quantity?: number;
    idempotencyKey?: string;
  }) {
    assertNoPaymentData(input);
    return this.cart.addItem(input);
  }

  async revalidate(tenantId: string, userId: string) {
    return this.cart.revalidate(tenantId, userId, async (merchantId, productId) => {
      if (this.liveReader) return this.liveReader(tenantId, merchantId, productId);
      const stored = this.store.getProduct(tenantId, merchantId, productId);
      return stored ? { ...stored, freshness: "LIVE" as const, lastVerifiedAt: new Date().toISOString() } : null;
    });
  }

  createCheckout(tenantId: string, userId: string, buyer?: BuyerInfo) {
    assertNoPaymentData(buyer);
    const cart = this.cart.getCart(tenantId, userId);
    if (!cart.subCarts.length) throw new ConnectError("INVALID_REQUEST", "السلة فارغة");
    return this.checkout.createForCart({ tenantId, userId, cart, ...(buyer ? { buyer } : {}) });
  }

  async authorize(
    tenantId: string,
    userId: string,
    sessionId: string,
    input: { confirm: boolean; handoffUrl?: string; buyer?: BuyerInfo },
  ): Promise<CheckoutSession> {
    assertNoPaymentData(input.buyer);
    const session = this.checkout.get(tenantId, sessionId);
    const merchant = this.store.getMerchant(tenantId, session.merchantId);
    if (!merchant) throw new ConnectError("NOT_FOUND", "التاجر غير موجود");
    let handoff = input.handoffUrl;
    if (!handoff) {
      const adapter = this.adapters.get(`${tenantId}:${merchant.merchantId}`) ?? adapterFor(merchant.source);
      const result = await adapter.checkout({
        merchantDomain: merchant.domain,
        lines: session.lines,
        buyer: input.buyer ?? { email: "buyer@example.invalid", name: "Buyer" },
        sessionRef: session.id,
      });
      handoff = result?.url;
    }
    return this.checkout.authorize(tenantId, sessionId, userId, {
      confirm: input.confirm,
      ...(handoff ? { handoffUrl: handoff } : {}),
    });
  }

  complete(tenantId: string, sessionId: string, fact: ProviderOrderFact, verified: boolean) {
    return this.checkout.complete(tenantId, sessionId, fact, verified);
  }

  order(tenantId: string, id: string): OrderRecord {
    const order = this.store.getOrder(tenantId, id);
    if (!order) throw new ConnectError("NOT_FOUND", "الطلب غير موجود");
    return order;
  }

  orders(tenantId: string, userId?: string) {
    return this.store.listOrders(tenantId, userId);
  }

  variant(tenantId: string, merchantId: string, productId: string, variantId: string) {
    const product = this.store.getProduct(tenantId, merchantId, productId);
    if (!product) throw new ConnectError("NOT_FOUND", "المنتج غير موجود");
    const variant = variantById(product, variantId);
    if (!variant) throw new ConnectError("NOT_FOUND", "الخيار غير موجود");
    return variant;
  }
}
