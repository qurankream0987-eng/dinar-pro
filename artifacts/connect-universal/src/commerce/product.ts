/**
 * Product normalization.
 *
 * Provider payloads are untrusted data. Prices are integers in minor units, availability is an
 * enum, images are https URLs, and text is cleaned before it can reach a card or a model.
 */
import { createHash } from "node:crypto";
import { ConnectError } from "../core/errors";
import { normalizeDomain } from "./merchant";
import {
  type Availability,
  type CanonicalProduct,
  type Freshness,
  type MerchantIdentity,
  type Money,
  type ProductSource,
  type ProductVariant,
} from "./types";

const CONTROL = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g;
/** Markup never travels as text into a card or a model: it is stripped, not escaped-and-kept. */
const MARKUP = /<[^>]{0,500}>/g;

export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  return String(raw).replace(MARKUP, " ").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function assertMoney(value: unknown, field = "price"): Money {
  if (!value || typeof value !== "object") throw new ConnectError("INVALID_REQUEST", `${field} مطلوب`);
  const amount = (value as { amount?: unknown }).amount;
  const currency = (value as { currency?: unknown }).currency;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) {
    throw new ConnectError("INVALID_REQUEST", `${field} يجب أن يكون عددًا صحيحًا بالوحدات الصغرى`);
  }
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
    throw new ConnectError("INVALID_REQUEST", `${field} يحتاج عملة ISO ثلاثية`);
  }
  return { amount, currency };
}

function availabilityOf(value: unknown): Availability {
  return value === "IN_STOCK" || value === "OUT_OF_STOCK" || value === "BACKORDER" || value === "UNKNOWN" ? value : "UNKNOWN";
}

function safeImage(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export interface RawVariantInput {
  id?: unknown;
  title?: unknown;
  options?: unknown;
  price?: unknown;
  availability?: unknown;
  sku?: unknown;
}

export interface RawProductInput {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  images?: unknown;
  brand?: unknown;
  category?: unknown;
  variants?: unknown;
  price?: unknown;
  currency?: unknown;
  availability?: unknown;
  inventory?: unknown;
  url?: unknown;
  storeId?: unknown;
}

export interface NormalizeOptions {
  freshness?: Freshness;
  now?: string;
}

function optionsOf(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 12)) {
    if (typeof key !== "string" || key.length > 40) continue;
    const clean = cleanText(value, 60);
    if (clean) out[key] = clean;
  }
  return out;
}

/**
 * Normalizes one provider product into the canonical shape.
 *
 * The price is taken from the provider payload only. Callers cannot pass a price from model output:
 * the function signature accepts the provider's raw object and derives everything itself.
 */
export function normalizeProduct(
  raw: RawProductInput,
  merchant: MerchantIdentity,
  source: ProductSource,
  options: NormalizeOptions = {},
): CanonicalProduct {
  const productId = cleanText(raw.id, 120);
  if (!productId) throw new ConnectError("INVALID_REQUEST", "المنتج بلا معرّف");
  const title = cleanText(raw.title, 200);
  if (!title) throw new ConnectError("INVALID_REQUEST", `المنتج ${productId} بلا عنوان`);

  const variantsInput = Array.isArray(raw.variants) ? raw.variants.slice(0, 100) : [];
  const variants: ProductVariant[] = [];
  for (const [index, entry] of variantsInput.entries()) {
    const item = (entry ?? {}) as RawVariantInput;
    const price = assertMoney(item.price ?? raw.price, `سعر المنتج ${productId}`);
    variants.push({
      id: cleanText(item.id, 120) || `v${index + 1}`,
      title: cleanText(item.title, 120) || title,
      options: optionsOf(item.options),
      price,
      availability: availabilityOf(item.availability ?? raw.availability),
      ...(cleanText(item.sku, 64) ? { sku: cleanText(item.sku, 64) } : {}),
    });
  }
  if (!variants.length) {
    const currency = raw.currency;
    const fallbackPrice = raw.price && typeof raw.price === "object" ? raw.price : { amount: raw.price, currency };
    variants.push({
      id: "default",
      title,
      options: {},
      price: assertMoney(fallbackPrice, `سعر المنتج ${productId}`),
      availability: availabilityOf(raw.availability),
    });
  }

  const first = variants[0]!;
  const images = (Array.isArray(raw.images) ? raw.images : []).map(safeImage).filter((url): url is string => Boolean(url)).slice(0, 8);
  const productUrl = safeImage(raw.url);
  const domain = normalizeDomain(merchant.domain) ?? merchant.domain;
  const inventoryStatus = raw.inventory === "TRACKED" || raw.inventory === "UNTRACKED" ? raw.inventory : "UNKNOWN";

  const base: CanonicalProduct = {
    productId,
    merchantId: merchant.merchantId,
    storeId: cleanText(raw.storeId, 120) || merchant.merchantId,
    title,
    description: cleanText(raw.description, 4000),
    images,
    brand: cleanText(raw.brand, 120) || null,
    category: cleanText(raw.category, 120) || null,
    variants,
    selectedOptions: { ...first.options },
    verifiedPrice: first.price,
    currency: first.price.currency,
    availability: first.availability,
    inventoryStatus,
    merchantName: merchant.name,
    merchantLogo: merchant.logo,
    merchantDomain: domain,
    productSource: source,
    productUrl,
    checkoutCapability: merchant.declaredCapabilities.includes("checkout.prepare")
      ? "checkout.prepare"
      : merchant.declaredCapabilities.includes("checkout.redirect")
        ? "checkout.redirect"
        : null,
    fulfillmentCapabilities: merchant.declaredCapabilities.filter((id) => id.startsWith("shipment.")),
    lastVerifiedAt: options.now ?? new Date().toISOString(),
    freshness: options.freshness ?? "LIVE",
    providerRefs: {
      productId,
      variantIds: variants.map((variant) => variant.id),
      ...(productUrl ? { url: productUrl } : {}),
    },
    digest: "",
  };
  base.digest = digestOfProduct(base);
  return base;
}

export function digestOfProduct(product: Pick<CanonicalProduct, "merchantId" | "productId" | "variants" | "verifiedPrice" | "availability" | "images">): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        merchantId: product.merchantId,
        productId: product.productId,
        variants: product.variants.map((variant) => [variant.id, variant.price, variant.availability, variant.options]),
        price: product.verifiedPrice,
        availability: product.availability,
        images: product.images,
      }),
    )
    .digest("hex");
}

export function variantById(product: CanonicalProduct, variantId: string): ProductVariant | null {
  return product.variants.find((variant) => variant.id === variantId) ?? null;
}

/** Recomputes price/availability from a fresh provider read; never from a client-supplied value. */
export function withFreshVariant(product: CanonicalProduct, variant: ProductVariant, now = new Date().toISOString()): CanonicalProduct {
  const variants = product.variants.map((entry) => (entry.id === variant.id ? variant : entry));
  const next: CanonicalProduct = {
    ...product,
    variants,
    selectedOptions: { ...variant.options },
    verifiedPrice: variant.price,
    currency: variant.price.currency,
    availability: variant.availability,
    lastVerifiedAt: now,
    freshness: "LIVE",
  };
  next.digest = digestOfProduct(next);
  return next;
}

/** Deterministic search over verified rows; no embeddings, no guessed relevance. */
export function searchCatalog(products: readonly CanonicalProduct[], query: string, limit = 20): CanonicalProduct[] {
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 0).slice(0, 8);
  const scored = products
    .map((product) => {
      const haystack = `${product.title} ${product.description} ${product.brand ?? ""} ${product.category ?? ""}`.toLowerCase();
      const score = terms.reduce((total, term) => total + (haystack.includes(term) ? (product.title.toLowerCase().includes(term) ? 2 : 1) : 0), 0);
      return { product, score };
    })
    .filter((entry) => entry.score > 0 || terms.length === 0)
    .sort((a, b) => b.score - a.score || a.product.title.localeCompare(b.product.title) || a.product.productId.localeCompare(b.product.productId));
  return scored.slice(0, Math.max(1, Math.min(limit, 50))).map((entry) => entry.product);
}
