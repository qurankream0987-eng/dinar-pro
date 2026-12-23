/**
 * More ways to read an unverified store's public catalog (DINAR_CONNECT_CATALOG_READERS), and the
 * reason in plain words when none works. Every read is a GET of a public page through the guarded
 * Connect network; nothing is sent to the store, and the owner still reviews before buyers see it.
 *
 *   1. The page itself, up to 1.5 MiB (store pages are often larger than the 128 KiB API limit).
 *   2. Shopify's public /products.json (title, handle, variant ids, prices, availability).
 *   3. /sitemap.xml: up to 5 product pages, each read for its own schema.org Product.
 */
import { currencyScale, decimalToMinor } from "@workspace/global";
import type { PublicCatalogItem } from "@workspace/db";
import { ConnectNetwork } from "./network";
import { parseBoundedConnectProviderJson } from "./catalog-document";
import { readWebsiteCatalog } from "./website-catalog";

export function connectCatalogReadersEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_CATALOG_READERS?.trim().toLowerCase() === "true";
}

export const PAGE_MAX_BYTES = 1_572_864;

/** Why a read failed, for the owner (never the store's own text). */
export function readFailureReason(error: unknown): string {
  const e = error as { code?: string; upstreamStatus?: number; location?: string } | undefined;
  switch (e?.code) {
    case "REDIRECT_REFUSED":
      return e.location ? `الصفحة تحوّل إلى ${e.location}؛ أرسل هذا العنوان نفسه.` : "الصفحة تحوّل إلى عنوان آخر؛ افتحها في المتصفح وأرسل العنوان النهائي.";
    case "PROVIDER_UNAVAILABLE":
      return e.upstreamStatus === 403 || e.upstreamStatus === 401
        ? `رفض الموقع القراءة الآلية (HTTP ${e.upstreamStatus})؛ غالبًا حماية من البوتات. اسمح بقراءة الصفحة العامة أو استخدم التوثيق والربط بالمنصة.`
        : e.upstreamStatus === 404 ? "الصفحة غير موجودة (HTTP 404)؛ تأكد من الرابط." : `ردّ الموقع بخطأ${e.upstreamStatus ? ` (HTTP ${e.upstreamStatus})` : ""}؛ حاول لاحقًا.`;
    case "PROVIDER_RESPONSE_TOO_LARGE":
      return "الصفحة أكبر من الحد المقروء؛ أرسل رابط صفحة منتجات أو تصنيف أصغر.";
    case "PROVIDER_TIMEOUT":
    case "TIMEOUT":
      return "تأخر الموقع في الرد؛ حاول لاحقًا.";
    case "SITE_NOT_RESOLVED":
      return "لم أجد هذا النطاق في DNS؛ تحقق من اسم الموقع.";
    case "WEBSITE_INVALID_CONTENT_TYPE":
      return "الرابط لا يفتح صفحة ويب (HTML)؛ أرسل رابط صفحة المنتجات.";
    case "PROVIDER_RATE_LIMITED":
      return "الموقع يحدّ عدد الطلبات الآن؛ حاول لاحقًا.";
    default:
      return "تعذرت قراءة صفحة المتجر العامة الآن؛ تأكد أن الرابط يفتح صفحة منتجات عامة.";
  }
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The store's currency as its Shopify page declares it, if it does. */
export function shopifyCurrency(html: string): string | undefined {
  return /Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/u.exec(html)?.[1] ?? /"currency(?:Code)?"\s*:\s*"([A-Z]{3})"/u.exec(html.slice(0, 200_000))?.[1];
}

/** Pure: Shopify /products.json as snapshot items (one per product: its first available variant). */
export function shopifyProductsJsonItems(json: unknown, currency: string | undefined): PublicCatalogItem[] {
  if (!record(json) || !Array.isArray(json.products)) return [];
  let scale: number | undefined;
  try { scale = currency ? currencyScale(currency) : undefined; } catch { scale = undefined; }
  const items: PublicCatalogItem[] = [];
  for (const product of json.products.slice(0, 100)) {
    if (!record(product) || typeof product.title !== "string" || !product.title.trim() || typeof product.handle !== "string" || !/^[A-Za-z0-9%_-]{1,200}$/u.test(product.handle)) continue;
    const variants = Array.isArray(product.variants) ? product.variants.filter(record).slice(0, 100) : [];
    const variant = variants.find((v) => v.available === true) ?? variants[0];
    if (!variant) continue;
    const id = typeof variant.id === "number" || typeof variant.id === "string" ? String(variant.id) : "";
    let price: PublicCatalogItem["price"] = null;
    if (currency && scale !== undefined && typeof variant.price === "string" && /^\d{1,12}(?:\.\d{1,6})?$/u.test(variant.price)) {
      const [whole, fraction = ""] = variant.price.split(".");
      if (!/[1-9]/u.test(fraction.slice(scale))) {
        try { price = { amountMinor: decimalToMinor(whole + (scale ? "." + fraction.slice(0, scale).padEnd(scale, "0") : ""), currency), currency, minorUnitScale: scale }; } catch { price = null; }
      }
    }
    const description = typeof product.body_html === "string" ? product.body_html.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 300) : "";
    items.push({
      title: product.title.trim().slice(0, 200), description, kind: "PRODUCT", targetPath: `/products/${product.handle}`, price,
      availability: typeof variant.available === "boolean" ? (variant.available ? "AVAILABLE" : "UNAVAILABLE") : "UNKNOWN",
      ...(/^\d{1,20}$/u.test(id) ? { cartRef: id } : {}),
    });
  }
  return items;
}

async function getText(network: ConnectNetwork, url: string, hostname: string, accept: string) {
  return network.request(url, [hostname], { headers: { accept }, maxBytes: PAGE_MAX_BYTES });
}

/** Shopify's public catalog JSON; nothing when the store is not Shopify or hides it. */
export async function readShopifyProductsJson(network: ConnectNetwork, hostname: string, currency: string | undefined): Promise<PublicCatalogItem[]> {
  try {
    const response = await getText(network, `https://${hostname}/products.json?limit=20`, hostname, "application/json");
    if (!/json/i.test(response.contentType)) return [];
    return shopifyProductsJsonItems(parseBoundedConnectProviderJson(response.text), currency);
  } catch {
    return [];
  }
}

/** Pure: product page paths on the store's own host from a sitemap (or the product sitemap it points to). */
export function sitemapLocations(xml: string, hostname: string): { products: string[]; sitemaps: string[] } {
  const products: string[] = [];
  const sitemaps: string[] = [];
  for (const match of xml.slice(0, 1_000_000).matchAll(/<loc>\s*([^<\s]{1,500})\s*<\/loc>/gu)) {
    let url: URL;
    try { url = new URL(match[1]!.replace(/&amp;/gu, "&")); } catch { continue; }
    if (url.protocol !== "https:" || url.hostname !== hostname || url.username || url.password) continue;
    if (/\.xml$/iu.test(url.pathname)) { if (/product/iu.test(url.pathname)) sitemaps.push(url.toString()); continue; }
    if (/\/(?:products?|p|item|shop)\/[^/]+\/?$/iu.test(url.pathname)) products.push(`${url.pathname}`);
    if (products.length >= 50) break;
  }
  return { products, sitemaps: sitemaps.slice(0, 2) };
}

/** Up to 5 product pages found through /sitemap.xml, each read for its own schema.org Product. */
export async function readSitemapProducts(network: ConnectNetwork, hostname: string): Promise<{ title: string; description: string; kind: "PRODUCT" | "SERVICE"; targetPath: string; price: PublicCatalogItem["price"]; availability: PublicCatalogItem["availability"] }[]> {
  try {
    const root = await getText(network, `https://${hostname}/sitemap.xml`, hostname, "application/xml");
    let found = sitemapLocations(root.text, hostname);
    if (!found.products.length && found.sitemaps[0]) {
      const nested = await getText(network, found.sitemaps[0], hostname, "application/xml");
      found = sitemapLocations(nested.text, hostname);
    }
    const pages = await Promise.allSettled(found.products.slice(0, 5).map((path) =>
      readWebsiteCatalog(network, `https://${hostname}${path}`, { hostname, allowedPathPrefixes: ["/"], categoryId: "other" }, undefined, PAGE_MAX_BYTES)));
    return pages.flatMap((page) => (page.status === "fulfilled" ? page.value.items : [])).map((item) => ({
      title: item.title, description: item.description.slice(0, 300), kind: item.kind, targetPath: item.targetPath,
      price: item.price ? { amountMinor: item.price.amountMinor, currency: item.price.currency, minorUnitScale: item.price.minorUnitScale } : null,
      availability: item.availability,
    }));
  } catch {
    return [];
  }
}
