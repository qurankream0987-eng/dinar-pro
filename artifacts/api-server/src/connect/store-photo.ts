/**
 * Photos of connected stores' products (the store's own published photo, beside its own title and price).
 *
 * - Only the address is kept with the item: https, a name (never an IP), no credentials or port.
 * - The page never loads it from the store: Jassim's server reads it through the guarded network (public
 *   addresses only, no redirects, 5 MiB) when a card shows it, so the store learns nothing about the visitor
 *   and the site's image policy stays «self».
 * - Served only when the bytes are a raster image, and only for an item that is still published. A photo
 *   that cannot be read is simply not shown; it is never replaced by another picture.
 */
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { ConnectNetwork } from "./network";

export const STORE_PHOTO_PATH = "/api/connect/store-photo/";
const MAX_BYTES = 5_242_880;

/** The photo's address as the store wrote it (absolute, or a path on its own host); undefined when unusable. */
export function storePhotoUrl(raw: unknown, hostname: string): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const text = typeof value === "object" && value !== null
    ? (value as Record<string, unknown>).url ?? (value as Record<string, unknown>).src ?? (value as Record<string, unknown>).contentUrl
    : value;
  if (typeof text !== "string" || !text.trim() || text.length > 900 || /[\s\\<>"'\u0000-\u001f]/u.test(text.trim())) return undefined;
  try {
    const url = new URL(text.trim(), `https://${hostname}/`);
    if (url.protocol === "http:" && url.hostname === hostname) url.protocol = "https:";
    if (url.protocol !== "https:" || url.username || url.password || url.port || isIP(url.hostname) || url.hostname.startsWith("[") || !url.hostname.includes(".") || url.pathname === "/" || /\.svg$/iu.test(url.pathname)) return undefined;
    url.hash = "";
    // Shopify makes a smaller copy on request: a card never needs the full photo.
    if (url.hostname === "cdn.shopify.com" || url.pathname.startsWith("/cdn/shop/")) url.searchParams.set("width", "800");
    return url.href.length <= 1000 ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const photoKey = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 24);
/** The card's address for it: names the item's record and the photo, never the store's address. */
export const storePhotoPath = (source: "public" | "offer", id: string, url: string) => `${STORE_PHOTO_PATH}${source}/${id}/${photoKey(url)}`;
export const isStorePhoto = (url: string | null | undefined, key: string): url is string => typeof url === "string" && photoKey(url) === key;

/** What the bytes are, by their first bytes; the store's own content type is not trusted. */
export function rasterType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 16));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  const text = head.toString("latin1");
  if (/^GIF8[79]a/u.test(text)) return "image/gif";
  if (/^RIFF.{4}WEBP/su.test(text)) return "image/webp";
  if (/^.{4}ftypavi[fs]/su.test(text)) return "image/avif";
  return undefined;
}

type Photo = { bytes: Buffer; type: string };
// A few recent photos, so a card opened by many people reads the store once.
const CACHE_BYTES = 32 * 1_048_576;
const cache = new Map<string, Photo>();
let cached = 0;

export const cachedStorePhoto = (url: string) => cache.get(url);

export async function readStorePhoto(url: string, network: ConnectNetwork = new ConnectNetwork({ timeoutMs: 9000 })): Promise<Photo | undefined> {
  const known = cache.get(url);
  if (known) return known;
  const target = new URL(url);
  const response = await network.request(url, [target.hostname], {
    headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif" },
    maxBytes: MAX_BYTES,
    binary: true,
    allowedQueryKeys: [...target.searchParams.keys()],
  });
  const type = rasterType(response.bytes);
  if (!type) return undefined;
  const photo = { bytes: response.bytes, type };
  if (!cache.has(url)) { cache.set(url, photo); cached += photo.bytes.length; }
  for (const [key, old] of cache) {
    if (cached <= CACHE_BYTES) break;
    cache.delete(key);
    cached -= old.bytes.length;
  }
  return photo;
}
