/**
 * Merchant identity and branding provenance.
 *
 * A logo is shown only when it is an asset on the merchant's own verified domain (or a declared,
 * separately verified asset host). A guessed favicon, a random image or a model-supplied URL is
 * never treated as branding.
 */
import type { MerchantLogo } from "./types";

const LOGO_TYPES = /^image\/(png|jpeg|webp|avif)$/i;
/** SVG is deliberately excluded: an SVG is executable content, not a picture. */
const MAX_LOGO_BYTES = 256 * 1024;

export interface LogoFetchResult {
  status: number;
  contentType: string;
  bytes: number;
}

export interface LogoVerificationInput {
  url: string | null | undefined;
  /** Merchant registrable domain, lowercased, no scheme. */
  domain: string;
  fetchAsset: (url: string) => Promise<LogoFetchResult>;
  /** Optional, explicitly verified asset host (e.g. a CDN the merchant proved ownership of). */
  assetHosts?: readonly string[];
}

export function normalizeDomain(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 253) return null;
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.port && url.port !== "443" && url.port !== "80") return null;
  const host = url.hostname.replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..") || host.startsWith(".")) return null;
  return host;
}

/** Same host or a subdomain of it; `evilshop.com` is not a subdomain of `shop.com`. */
export function isMerchantAssetHost(urlOrHost: string, domain: string, assetHosts: readonly string[] = []): boolean {
  const host = normalizeDomain(urlOrHost);
  if (!host) return false;
  if (host === domain || host.endsWith(`.${domain}`)) return true;
  return assetHosts.some((allowed) => host === normalizeDomain(allowed));
}

export function fallbackLogo(reason: string): MerchantLogo {
  return { url: null, verified: false, kind: "FALLBACK", reason };
}

export function merchantInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return words.map((word) => word[0]?.toUpperCase() ?? "").join("") || "؟";
}

/**
 * Verifies a merchant logo. Any doubt yields the neutral fallback; the caller never has to decide
 * whether an unverified image is "probably fine".
 */
export async function verifyMerchantLogo(input: LogoVerificationInput): Promise<MerchantLogo> {
  if (!input.url) return fallbackLogo("لم يزوّد التاجر شعارًا");
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return fallbackLogo("رابط الشعار غير صالح");
  }
  if (parsed.protocol !== "https:") return fallbackLogo("الشعار يجب أن يكون عبر HTTPS");
  if (parsed.username || parsed.password) return fallbackLogo("رابط الشعار يحتوي بيانات دخول");
  if (!isMerchantAssetHost(parsed.hostname, input.domain, input.assetHosts)) {
    return fallbackLogo("الشعار ليس على نطاق التاجر الموثّق");
  }
  let result: LogoFetchResult;
  try {
    result = await input.fetchAsset(parsed.href);
  } catch {
    return fallbackLogo("تعذّر جلب الشعار");
  }
  if (result.status < 200 || result.status >= 300) return fallbackLogo(`الشعار أعاد ${result.status}`);
  if (!LOGO_TYPES.test(result.contentType)) return fallbackLogo("نوع ملف الشعار غير مسموح");
  if (result.bytes <= 0 || result.bytes > MAX_LOGO_BYTES) return fallbackLogo("حجم الشعار غير مقبول");
  return { url: parsed.href, verified: true, kind: "VERIFIED_ASSET" };
}

/**
 * A merchant is `verified` only through a mechanism we can name. A reachable storefront alone is
 * not ownership proof, so it reports `NONE` and the UI must not claim verification.
 */
export type VerificationMethod = "DNS_TXT" | "WELL_KNOWN" | "SIGNED_CATALOG" | "NONE";

export function merchantVerification(method: VerificationMethod, proof: boolean): { verified: boolean; verificationMethod: VerificationMethod } {
  return { verified: proof && method !== "NONE", verificationMethod: method };
}
