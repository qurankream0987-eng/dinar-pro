/**
 * More ways to read an unverified store's public catalog (DINAR_CONNECT_CATALOG_READERS), and the
 * reason in plain words when none works. Every read is a GET of a public page through the guarded
 * Connect network; nothing is sent to the store, and the owner still reviews before buyers see it.
 *
 *   1. The page itself, up to 1.5 MiB (store pages are often larger than the 128 KiB API limit).
 *   2. Shopify's public /products.json (title, handle, variant ids, prices, availability).
 *   3. /sitemap.xml: up to 5 product pages, each read for its own schema.org Product.
 *   4. A page drawn by JavaScript: the product list inside the page (Next.js and similar), or the public
 *      product address its own script asks for on the same host. No path is guessed and no script is run.
 */
import { currencyScale, decimalToMinor } from "@workspace/global";
import type { PublicCatalogItem } from "@workspace/db";
import { ConnectNetwork } from "./network";
import { storePhotoUrl } from "./store-photo";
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
export function shopifyProductsJsonItems(json: unknown, currency: string | undefined, hostname = "cdn.shopify.com"): PublicCatalogItem[] {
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
    const photo = storePhotoUrl(product.images ?? product.image, hostname);
    items.push({
      title: product.title.trim().slice(0, 200), description, kind: "PRODUCT", targetPath: `/products/${product.handle}`, price,
      availability: typeof variant.available === "boolean" ? (variant.available ? "AVAILABLE" : "UNAVAILABLE") : "UNKNOWN",
      ...(/^\d{1,20}$/u.test(id) ? { cartRef: id } : {}),
      ...(photo ? { imageUrl: photo } : {}),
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
    return shopifyProductsJsonItems(parseBoundedConnectProviderJson(response.text), currency, hostname);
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
export async function readSitemapProducts(network: ConnectNetwork, hostname: string): Promise<{ title: string; description: string; kind: "PRODUCT" | "SERVICE"; targetPath: string; price: PublicCatalogItem["price"]; availability: PublicCatalogItem["availability"]; imageUrl?: string }[]> {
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
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
    }));
  } catch {
    return [];
  }
}

// ─── 4. Pages drawn by JavaScript ─────────────────────────────────────────────────────────────────

const LIST_MAX = 100;
const firstText = (row: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  }
  return undefined;
};

/** A page whose body has no text of its own: what the visitor sees is drawn by its script. */
export function drawnByScript(html: string): boolean {
  if (!/<script\b[^>]*\bsrc\s*=/iu.test(html)) return false;
  const body = /<body\b[^>]*>([\s\S]*)/iu.exec(html)?.[1] ?? "";
  return body.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/giu, " ").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim().length < 200;
}

/** Pure: what the page's own script says about its products: the list address, and each product's page. */
export function scriptCatalogHints(js: string): { lists: string[]; page?: { prefix: string; field: "handle" | "slug" | "id" }; photos?: { from: string; to: string }[] } {
  const lists = new Set<string>();
  for (const match of js.matchAll(/["'`](\/[A-Za-z0-9_\-/.]{0,120}\/(?:products|items|menu|listings|services))\/?(?=["'`?])/gu)) {
    const path = match[1]!;
    // Only an address that serves data, and never one that belongs to the owner or to one visitor.
    if (!/(?:^|\/)(?:api|graphql|rest|v\d+|storefront)(?:\/|$)/iu.test(path) || /(?:^|\/)(?:admin|manage|manager|dashboard|internal|private|me|my|account|users?|auth|cart|orders?|checkout|seller|vendor|staff)(?:\/|$)/iu.test(path) || path.includes("//") || path.includes("..")) continue;
    lists.add(path);
    if (lists.size >= 3) break;
  }
  const route = /`(\/(?:[a-z]{2}\/)?(?:products?|items?|p|shop|store|listings?|services?)\/)\$\{(?:encodeURIComponent\()?[\w$.]{1,60}\.(handle|slug|id)\)?\}`/u.exec(js);
  // Where the script says a stored photo's path is served («/objects/…» at «/api/storage/objects/…»).
  const photos = [...js.matchAll(/\.startsWith\(["'`](\/[A-Za-z0-9_-]{1,40}\/)["'`]\)\s*\?\s*`(?:\$\{[\w$.]{1,40}\})?(\/[A-Za-z0-9_\-/]{1,80})\$\{[\w$.]{1,40}\}`/gu)].slice(0, 4).map((match) => ({ from: match[1]!, to: match[2]! }));
  return { lists: [...lists], ...(photos.length ? { photos } : {}), ...(route ? { page: { prefix: route[1]!, field: route[2] as "handle" | "slug" | "id" } } : {}) };
}

/** Pure: the first list of products in a JSON answer (at most 4 levels down), as snapshot items. */
export function jsonProductItems(json: unknown, hostname: string, page?: { prefix: string; field: "handle" | "slug" | "id" }, photos?: { from: string; to: string }[]): PublicCatalogItem[] {
  let level: unknown[] = [json];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    for (const value of level) {
      if (!Array.isArray(value)) continue;
      const items = listItems(value.filter(record).slice(0, LIST_MAX), hostname, page, photos);
      if (items.length) return items;
    }
    level = level.flatMap((value) => (Array.isArray(value) ? value.slice(0, 5) : record(value) ? Object.values(value) : [])).filter((value) => typeof value === "object" && value !== null).slice(0, 200);
  }
  return [];
}

function listItems(rows: Record<string, unknown>[], hostname: string, page?: { prefix: string; field: "handle" | "slug" | "id" }, photos: { from: string; to: string }[] = []): PublicCatalogItem[] {
  const priceOf = (row: Record<string, unknown>) => {
    const raw = record(row.price) ? row.price.amount ?? row.price.value : row.price;
    const text = typeof raw === "number" || typeof raw === "string" ? String(raw).trim() : "";
    const currency = firstText(row, ["currencyCode", "currency", "priceCurrency"]) ?? (record(row.price) ? firstText(row.price, ["currencyCode", "currency"]) : undefined);
    return /^\d{1,12}(?:\.\d{1,6})?$/u.test(text) ? { text, currency: currency?.toUpperCase() } : undefined;
  };
  // «2500» alone may mean 2500 or 25.00: whole numbers are a price only where the same list also shows decimals.
  const decimals = rows.some((row) => priceOf(row)?.text.includes("."));
  const items: PublicCatalogItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const title = firstText(row, ["title", "name"]);
    const price = priceOf(row);
    // A product has a name and a price field; a category or a banner does not.
    if (!title || title.length < 2 || !("price" in row)) continue;
    if (typeof row.status === "string" && !/^(?:active|published|available|in_?stock|out_?of_?stock|live)$/iu.test(row.status)) continue;
    if (["active", "published", "isActive", "isPublished", "visible"].some((key) => row[key] === false)) continue;
    const targetPath = pathOf(row, hostname, page);
    if (!targetPath || seen.has(targetPath)) continue;
    seen.add(targetPath);
    const stock = ["availableForSale", "available", "inStock", "in_stock", "isAvailable"].map((key) => row[key]).find((value) => typeof value === "boolean");
    const description = (firstText(row, ["description", "shortDescription", "summary"]) ?? "").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim();
    const picture = ["imageUrl", "image_url", "image", "images", "featuredImage", "mainImage", "thumbnail", "thumbnailUrl", "photo"].map((key) => row[key]).find((value) => (Array.isArray(value) ? value.length : value));
    const served = typeof picture === "string" ? photos.find((rule) => picture.startsWith(rule.from)) : undefined;
    const photo = storePhotoUrl(served ? `${served.to}${picture as string}` : picture, hostname);
    items.push({
      title: title.slice(0, 200), description: description.slice(0, 300), kind: "PRODUCT", targetPath,
      price: price?.currency && decimals ? exactPrice(price.text, price.currency) : null,
      availability: stock === undefined ? "UNKNOWN" : stock ? "AVAILABLE" : "UNAVAILABLE",
      ...(photo ? { imageUrl: photo } : {}),
    });
  }
  return items;
}

function exactPrice(text: string, currency: string): PublicCatalogItem["price"] {
  try {
    const scale = currencyScale(currency);
    const [whole, fraction = ""] = text.split(".");
    if (/[1-9]/u.test(fraction.slice(scale))) return null;
    const amountMinor = decimalToMinor(whole + (scale ? "." + fraction.slice(0, scale).padEnd(scale, "0") : ""), currency);
    return amountMinor > 0 ? { amountMinor, currency, minorUnitScale: scale } : null;
  } catch { return null; }
}

/** The product's own page: the address the store gives, else the one its script builds. Never a guess. */
function pathOf(row: Record<string, unknown>, hostname: string, page?: { prefix: string; field: "handle" | "slug" | "id" }): string | undefined {
  const given = firstText(row, ["url", "permalink", "link", "href"]);
  const key = page && firstText(row, [page.field]);
  const raw = given && /^(?:https:\/\/|\/(?!\/))/u.test(given) ? given : page && key && key.length <= 300 && !/[/\\?#]/u.test(key) && !/^\.+$/u.test(key) ? `${page.prefix}${encodeURIComponent(key)}` : undefined;
  if (!raw) return undefined;
  try {
    const url = new URL(raw, `https://${hostname}`);
    return url.protocol === "https:" && url.hostname === hostname && !url.username && !url.password && url.pathname !== "/" ? url.pathname : undefined;
  } catch { return undefined; }
}

/** The products of a page drawn by JavaScript: at most 3 scripts and 3 public lists, all on the store's own host. */
export async function readScriptDrawnStore(network: ConnectNetwork, hostname: string, html: string): Promise<PublicCatalogItem[]> {
  const scripts: string[] = [];
  const embedded: unknown[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)) {
    const src = /\bsrc\s*=\s*["']([^"']{1,500})["']/iu.exec(match[1]!)?.[1];
    if (src) {
      try {
        const url = new URL(src.replace(/&amp;/gu, "&"), `https://${hostname}/`);
        if (url.protocol === "https:" && url.hostname === hostname && !url.search && /\.m?js$/iu.test(url.pathname) && scripts.length < 3) scripts.push(url.toString());
      } catch { /* not an address */ }
    } else if (/\btype\s*=\s*["']?application\/json/iu.test(match[1]!) && match[2]!.length < 400_000 && embedded.length < 5) {
      try { embedded.push(JSON.parse(match[2]!)); } catch { /* not JSON */ }
    }
  }
  for (const json of embedded) {
    const items = jsonProductItems(json, hostname);
    if (items.length) return items;
  }
  const hints = { lists: [] as string[], page: undefined as ReturnType<typeof scriptCatalogHints>["page"], photos: [] as { from: string; to: string }[] };
  for (const script of scripts) {
    try {
      const found = scriptCatalogHints((await getText(network, script, hostname, "text/javascript")).text);
      hints.lists.push(...found.lists);
      hints.page ??= found.page;
      hints.photos.push(...(found.photos ?? []));
    } catch { /* the next script may still say */ }
  }
  if (hints.page) for (const json of embedded) {
    const items = jsonProductItems(json, hostname, hints.page, hints.photos);
    if (items.length) return items;
  }
  for (const list of [...new Set(hints.lists)].slice(0, 3)) {
    try {
      const response = await getText(network, `https://${hostname}${list}`, hostname, "application/json");
      if (!/json/i.test(response.contentType)) continue;
      const items = jsonProductItems(JSON.parse(response.text), hostname, hints.page, hints.photos);
      if (items.length) return items;
    } catch { /* the next list */ }
  }
  return [];
}
