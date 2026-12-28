import { connectVariantsEnabled, productGroupOptions } from "./variants";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createHash, randomUUID } from "node:crypto";
import { currencyScale, decimalToMinor } from "@workspace/global";
import { ConnectNetwork } from "./network";
import { connectError, validateExternalUrl } from "./provider-registry";
import { connectOfferDestination, connectDigest } from "./partners";
import { parseBoundedConnectProviderJson } from "./catalog-document";
import { storePhotoUrl } from "./store-photo";
import { WebsiteCatalogCandidate, WebsiteObservationSchema, type WebsiteObservation } from "./website-observation";
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : null;
const text = (value: unknown, limit: number): string | null => typeof value === "string" && value.trim().length > 0 && value.trim().length <= limit ? value.trim() : null;
const term = (value: unknown, name: string) => value === name || value === `https://schema.org/${name}` || value === `http://schema.org/${name}`;
const context = (value: unknown) => typeof value === "string" && /^https?:\/\/schema\.org\/?$/.test(value);
function exactMoney(price: unknown, currency: unknown) {
  const value = text(price, 100), code = text(currency, 3)?.toUpperCase();
  if (!value || !code || !/^[A-Z]{3}$/.test(code) || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  try {
    const scale = currencyScale(code), [whole, fraction = ""] = value.split(".");
    if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) return null;
    const normalized = whole + (scale ? "." + fraction.slice(0, scale).padEnd(scale, "0") : "");
    return { amountMinor: decimalToMinor(normalized, code), currency: code, minorUnitScale: scale };
  } catch { return null; }
}
function availability(value: unknown): "AVAILABLE" | "UNAVAILABLE" | "UNKNOWN" {
  if (term(value, "InStock")) return "AVAILABLE";
  if (term(value, "OutOfStock") || term(value, "SoldOut")) return "UNAVAILABLE";
  return "UNKNOWN";
}
/** One offer per variant (as Shopify themes print them): one shared price is the product's price, else it stays unknown. */
function sharedOffer(list: unknown[]): Record<string, unknown> | null {
  const offers = list.slice(0, 250).map(object);
  const first = offers[0];
  if (offers.length === 1) return first ?? null;
  if (!first || list.length > 250 || !offers.every((offer) => offer && offer.price !== undefined && String(offer.price) === String(first.price) && offer.priceCurrency === first.priceCurrency && offer["@type"] === first["@type"])) return null;
  return offers.find((offer) => availability(offer!.availability) === "AVAILABLE") ?? first;
}
/** A price range whose two ends are equal is one price. */
function oneOffer(offer: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!offer || !term(offer["@type"], "AggregateOffer") || offer.lowPrice === undefined || String(offer.lowPrice) !== String(offer.highPrice)) return offer;
  return { ...offer, "@type": "Offer", price: offer.lowPrice };
}
/** Pure HTML/JSON-LD inspection: parse5 never fetches resources or executes JS. */
export function inspectWebsiteCatalog(html: string, policy: { hostname: string; allowedPathPrefixes: string[]; categoryId: string }): Pick<WebsiteObservation, "items" | "skipped"> {
  if (Buffer.byteLength(html, "utf8") > 131072) throw connectError(502, "WEBSITE_TOO_LARGE", "صفحة المصدر تتجاوز حد الفحص");
  const document = parse(html), scripts: string[] = [];
  const stack: { node: DefaultTreeAdapterMap["node"]; depth: number }[] = [{ node: document, depth: 0 }];
  let nodes = 0;
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++nodes > 5000 || depth > 48) throw connectError(502, "WEBSITE_TOO_COMPLEX", "بنية صفحة المصدر تتجاوز حد الفحص");
    if ("tagName" in node) {
      if (["template", "noscript"].includes(node.tagName)) continue;
      if (node.tagName === "script") {
        if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
        const type = node.attrs.find(attr => attr.name === "type")?.value.split(";")[0]?.trim().toLowerCase();
        if (type === "application/ld+json" && !node.attrs.some(attr => attr.name === "src")) {
          if (scripts.length >= 16) throw connectError(502, "WEBSITE_TOO_COMPLEX", "عدد كتل بيانات المصدر يتجاوز الحد");
          scripts.push(node.childNodes.filter(child => child.nodeName === "#text").map(child => (child as DefaultTreeAdapterMap["textNode"]).value).join(""));
        }
        continue;
      }
    }
    if ("childNodes" in node) for (const child of node.childNodes) stack.push({ node: child, depth: depth + 1 });
  }
  const byId = new Map<string, WebsiteObservation["items"][number]>(), ambiguous = new Set<string>(), photos = new Map<string, string>(); let skipped = 0;
  const safePath = (raw: unknown): string | null => {
    if (typeof raw !== "string") return null;
    try {
      const url = new URL(validateExternalUrl(raw, [policy.hostname]));
      if (/\/(?:redirect|logout|callback)(?:\/|$)/i.test(url.pathname)) return null;
      connectOfferDestination({ config: { allowedPathPrefixes: policy.allowedPathPrefixes } }, { hostname: policy.hostname }, url.pathname);
      return url.pathname;
    } catch { return null; }
  };
  // A variant's own address is its product's page with the choice in the query («?Size=M»): the price is this product's.
  const variantOf = (raw: unknown, targetPath: string) => typeof raw === "string" && /^[^?#]+\?[^#]*$/u.test(raw) && safePath(raw.split("?")[0]) === targetPath;
  for (const script of scripts) {
    let root: unknown;
    try {
      root = parseBoundedConnectProviderJson(script, (key, value, primitive) =>
        ["price", "lowPrice", "highPrice"].includes(key) && typeof value === "number" ? primitive?.source ?? null : value);
    } catch { skipped++; continue; }
    const pending: { value: unknown; knownContext: boolean }[] = [{ value: root, knownContext: false }];
    while (pending.length) {
      const entry = pending.pop()!;
      if (Array.isArray(entry.value)) { for (const value of entry.value) pending.push({ value, knownContext: entry.knownContext }); continue; }
      const node = object(entry.value); if (!node) continue;
      const knownContext = Object.hasOwn(node, "@context") ? context(node["@context"]) : entry.knownContext;
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      // Connect shopping P2 (DINAR_CONNECT_VARIANTS): a ProductGroup is one item with the store's own
      // choices; its variants are not separate items. One shared price only, else the price is unknown.
      const group = connectVariantsEnabled() && types.some(type => term(type, "ProductGroup")) ? node : null;
      const groupOptions = group ? productGroupOptions(group) : undefined;
      const variants = group && Array.isArray(group.hasVariant) ? group.hasVariant.map(object).filter((item): item is Record<string, unknown> => !!item) : [];
      const variantOffers = variants.map(variant => (Array.isArray(variant.offers) ? (variant.offers.length === 1 ? object(variant.offers[0]) : null) : object(variant.offers)));
      const groupOffer = group && variantOffers.length && variantOffers.every(offer => offer && offer.price !== undefined && String(offer.price) === String(variantOffers[0]!.price) && offer.priceCurrency === variantOffers[0]!.priceCurrency)
        ? ({ ...variantOffers[0]!, availability: variantOffers.some(offer => availability(offer!.availability) === "AVAILABLE") ? "https://schema.org/InStock" : variantOffers[0]!.availability } as NonNullable<(typeof variantOffers)[number]>)
        : null;
      const product = !!group || types.some(type => term(type, "Product")), service = !group && types.some(type => term(type, "Service"));
      if (product || service) {
        const title = text(node.name, 180);
        const rawOffer = group ? groupOffer : Array.isArray(node.offers) ? sharedOffer(node.offers) : oneOffer(object(node.offers));
        const offer = rawOffer && (rawOffer["@type"] === undefined || term(rawOffer["@type"], "Offer")) ? rawOffer : null;
        const targetPath = safePath(node.url) ?? safePath(offer?.url) ?? (group ? safePath(variants[0]?.url)?.split("?")[0] : undefined);
        if (!knownContext || product === service || !title || title.length < 2 || !targetPath) { skipped++; }
        else {
          const externalId = "web." + createHash("sha256").update(`https://${policy.hostname}${targetPath}`).digest("hex");
          if (ambiguous.has(externalId)) { skipped++; continue; }
          const sourceOffer = offer && (!Object.hasOwn(offer, "@context") || context(offer["@context"])) && (!Object.hasOwn(offer, "url") || safePath(offer.url) || variantOf(offer.url, targetPath)) ? offer : null;
          const brandObject = object(node.brand);
          const brand = text(node.brand, 300) ?? (brandObject && (!Object.hasOwn(brandObject, "@context") || context(brandObject["@context"])) ? text(brandObject.name, 300) : null);
          const candidate = WebsiteCatalogCandidate.safeParse({ externalId, kind: product ? "PRODUCT" : "SERVICE", title,
            description: text(node.description, 700) ?? "", categoryId: policy.categoryId, targetPath,
            price: sourceOffer ? exactMoney(sourceOffer.price, sourceOffer.priceCurrency) : null,
            availability: sourceOffer ? availability(sourceOffer.availability) : "UNKNOWN",
            attributes: [{ label: "رمز المزوّد", value: text(node.sku ?? node.productGroupID, 300) }, { label: "العلامة", value: brand }],
            ...(groupOptions ? { options: groupOptions } : {}),
          });
          const photo = storePhotoUrl(node.image ?? variants[0]?.image, policy.hostname);
          if (photo && !photos.has(externalId)) photos.set(externalId, photo);
          if (!candidate.success) skipped++;
          else {
            const prior = byId.get(externalId);
            if (prior && connectDigest(prior) !== connectDigest(candidate.data)) { byId.delete(externalId); ambiguous.add(externalId); skipped += 2; }
            else if (prior) skipped++;
            else byId.set(externalId, candidate.data);
            if (byId.size > 100) throw connectError(502, "WEBSITE_TOO_MANY_ITEMS", "يلزم مصدر دفعات للكتالوج الذي يتجاوز مئة عنصر");
          }
        }
      }
      for (const [key, value] of Object.entries(node)) if (key !== "@context" && !(group && key === "hasVariant")) pending.push({ value, knownContext });
    }
  }
  // Beside the item, never part of telling two items apart.
  return { items: [...byId.values()].map(item => (photos.has(item.externalId) ? { ...item, imageUrl: photos.get(item.externalId)! } : item)), skipped };
}
/**
 * Pure, Connect buy window (DINAR_CONNECT_BUY_WINDOW): on a Shopify page, the variant number of each
 * product path that has exactly one («/products/x?variant=123»), for a cart permalink on the store's
 * own domain. Anything else (another platform, several variants, another host) gives nothing.
 */
export function shopifyCartRefs(html: string, hostname: string): Record<string, string> {
  if (!/cdn\.shopify\.com|Shopify\.shop\s*=/u.test(html)) return {};
  const host = hostname.replace(/[.]/g, "\\.");
  const pattern = new RegExp(`(?:https://${host}|(?<![\\w.:/%-]))(/products/[A-Za-z0-9%_-]{1,200})\\?variant=(\\d{1,20})`, "g");
  const seen = new Map<string, Set<string>>();
  for (const match of html.slice(0, 131072).matchAll(pattern)) {
    const set = seen.get(match[1]!) ?? new Set<string>();
    set.add(match[2]!);
    seen.set(match[1]!, set);
    if (seen.size > 200) break;
  }
  return Object.fromEntries([...seen].filter(([, ids]) => ids.size === 1).map(([path, ids]) => [path, [...ids][0]!]));
}
/**
 * WooCommerce simple products on a public page: product path → product id, for the store's own
 * «?add-to-cart=<id>&quantity=<n>» link (DINAR_CONNECT_WOO_CART). Only a simple product is taken
 * (a variable one needs its options chosen on the store), only a link on the same host, and only a
 * path with exactly one id. Read-only: nothing is sent to the store.
 */
export function wooCartRefs(html: string, hostname: string): Record<string, string> {
  const page = html.slice(0, 131072);
  if (!/woocommerce/i.test(page)) return {};
  const host = hostname.replace(/[.]/g, "\\.");
  const productHref = new RegExp(`href=["'](?:https://${host})?(/[^"'?#\\s]{1,200})["']`, "gi");
  const seen = new Map<string, Set<string>>();
  const add = (path: string, id: string) => {
    if (/add-to-cart|\/cart\/?$|\/checkout\/?$/i.test(path) || !path.startsWith("/") || path.startsWith("//")) return;
    const set = seen.get(path) ?? new Set<string>();
    set.add(id);
    seen.set(path, set);
  };
  // Shop and category loops: the add-to-cart button of a simple product, after its product link.
  for (const button of page.matchAll(/<a\b[^>]*>/gi)) {
    const tag = button[0];
    if (!/product_type_simple/.test(tag) || !/add_to_cart_button/.test(tag)) continue;
    const id = /data-product_id=["'](\d{1,20})["']/.exec(tag)?.[1];
    if (!id) continue;
    const before = page.slice(Math.max(0, button.index! - 2500), button.index!);
    // The nearest link before the button is its product; one on another host is never taken.
    const nearest = [...before.matchAll(/href=["']([^"']{1,300})["']/gi)].map((m) => m[1]!).filter((href) => !/add-to-cart/i.test(href)).pop();
    const own = nearest ? new RegExp(productHref.source, "i").exec(`href="${nearest}"`)?.[1] : undefined;
    if (own) add(own, id);
    if (seen.size > 200) break;
  }
  // A single simple product page: its own form, keyed by its canonical address.
  const single = /<button\b[^>]*name=["']add-to-cart["'][^>]*value=["'](\d{1,20})["'][^>]*>/i.exec(page) ?? /<button\b[^>]*value=["'](\d{1,20})["'][^>]*name=["']add-to-cart["'][^>]*>/i.exec(page);
  const canonical = new RegExp(`<link[^>]+rel=["']canonical["'][^>]+href=["'](?:https://${host})(/[^"'?#\\s]{1,200})["']`, "i").exec(page)?.[1];
  if (single && canonical && !/variations_form/.test(page)) add(canonical, single[1]!);
  return Object.fromEntries([...seen].filter(([, ids]) => ids.size === 1).map(([path, ids]) => [path, [...ids][0]!]));
}

export function connectWooCartEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_WOO_CART?.trim().toLowerCase() === "true";
}
export async function readWebsiteCatalog(network: ConnectNetwork, endpoint: string, policy: { hostname: string; allowedPathPrefixes: string[]; categoryId: string }, onHtml?: (html: string) => void, maxBytes?: number): Promise<WebsiteObservation> {
  const response = await network.request(endpoint, [policy.hostname], { headers: { accept: "text/html" }, ...(maxBytes ? { maxBytes } : {}) });
  const observedAt = new Date().toISOString();
  if (!/^text\/html(?:\s*;|\s*$)/i.test(response.contentType)) throw connectError(502, "WEBSITE_INVALID_CONTENT_TYPE", "يلزم رد HTML من صفحة المصدر المعتمدة");
  onHtml?.(response.text);
  // A large public page (maxBytes, DINAR_CONNECT_CATALOG_READERS): only its schema.org JSON-LD blocks are
  // inspected, within the same 128 KiB and node limits as a small page.
  const inspected = maxBytes && Buffer.byteLength(response.text, "utf8") > 131072 ? jsonLdOnly(response.text) : response.text;
  return WebsiteObservationSchema.parse({ id: randomUUID(), observedAt, pageDigest: createHash("sha256").update(response.text).digest("hex"), categoryId: policy.categoryId, ...inspectWebsiteCatalog(inspected, policy) });
}

/** The page's JSON-LD script blocks alone, cut to whole blocks within 128 KiB. */
export function jsonLdOnly(html: string): string {
  let out = "<!doctype html>";
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script\s*>/giu)) {
    if (Buffer.byteLength(out + match[0], "utf8") > 131072) break;
    out += match[0];
  }
  return out;
}
