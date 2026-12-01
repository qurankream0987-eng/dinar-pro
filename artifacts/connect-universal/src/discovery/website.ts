/**
 * Website probe: what the public page and the response headers actually show.
 *
 * No JavaScript is executed and no resource is loaded for its own sake: we read the HTML we were
 * served and nothing else. Everything here is EVIDENCE for discovery, never a capability on its
 * own — a page that mentions "checkout" cannot be called.
 */
import { digestOf } from "../core/digest";
import type { Evidence, SiteProfile } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import { sanitizeProviderText } from "./sanitize";

const HTML_ACCEPT = [/^text\/html(?:\s*;|$)/i, /^application\/xhtml\+xml(?:\s*;|$)/i];
const MAX_HTML = 512 * 1024;

const PLATFORMS: { id: string; label: string; patterns: RegExp[] }[] = [
  { id: "shopify", label: "Shopify", patterns: [/cdn\.shopify\.com/i, /myshopify\.com/i, /x-shopify/i, /Shopify\.theme/i] },
  { id: "woocommerce", label: "WooCommerce", patterns: [/woocommerce/i, /wp-content\/plugins\/woo/i, /wc-block/i] },
  { id: "magento", label: "Magento / Adobe Commerce", patterns: [/Magento/i, /\/static\/version\d+\//i, /mage\/cookies/i] },
  { id: "bigcommerce", label: "BigCommerce", patterns: [/bigcommerce/i, /stencil-utils/i] },
  { id: "salla", label: "Salla", patterns: [/salla\.sa/i, /salla-?cdn/i] },
  { id: "zid", label: "Zid", patterns: [/zid\.sa/i, /zid\.store/i] },
  { id: "prestashop", label: "PrestaShop", patterns: [/prestashop/i] },
  { id: "opencart", label: "OpenCart", patterns: [/opencart/i, /catalog\/view\/theme/i] },
  { id: "wix", label: "Wix", patterns: [/wix\.com/i, /wixstatic\.com/i, /parastorage\.com/i] },
  { id: "squarespace", label: "Squarespace", patterns: [/squarespace/i, /static1\.squarespace\.com/i] },
];

const DOC_HINT = /(openapi|swagger|api-?docs?|redoc|scalar|graphql|\.well-known\/(?:openapi|api|mcp)|openapi\.(?:json|ya?ml)|swagger\.(?:json|ya?ml))/i;

export interface WebsiteProbe {
  profile: SiteProfile;
  evidence: Evidence[];
  /** Absolute URLs that look like machine-readable API descriptions. */
  documentCandidates: string[];
  /** Origins of any API/docs links found (used only to widen probing on the same host). */
  sameHostDocuments: string[];
}

function absolute(base: URL, href: string): string | null {
  try {
    const url = new URL(href, base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function probeWebsite(client: SafeHttpClient, pageUrl: string): Promise<WebsiteProbe> {
  const response = await client.request(pageUrl, { accept: HTML_ACCEPT, maxBytes: MAX_HTML });
  const html = response.text;
  const base = new URL(response.finalUrl);
  const now = new Date().toISOString();
  const titleMatch = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  const title = titleMatch ? sanitizeProviderText(titleMatch[1]!.replace(/\s+/g, " ").trim(), 160).text : null;
  const generator = /<meta[^>]+name=["']generator["'][^>]*content=["']([^"']{1,100})/i.exec(html)?.[1] ?? null;
  const server = response.headers.server ?? null;

  const platformEvidence: Evidence[] = [];
  let platform: string | null = null;
  const haystack = `${html.slice(0, 200_000)}\n${generator ?? ""}\n${server ?? ""}`;
  for (const candidate of PLATFORMS) {
    if (candidate.patterns.some((pattern) => pattern.test(haystack))) {
      platform = candidate.label;
      platformEvidence.push({
        kind: "OBSERVED",
        source: response.finalUrl,
        fetchedAt: now,
        digest: digestOf(candidate.id),
        note: `بصمة منصة: ${candidate.label}`,
      });
      break;
    }
  }
  if (!platform && generator) {
    platform = sanitizeProviderText(generator, 60).text;
    platformEvidence.push({
      kind: "INFERRED",
      source: response.finalUrl,
      fetchedAt: now,
      digest: digestOf(generator),
      note: "اسم المنصة من وسم generator فقط",
    });
  }

  const links = new Set<string>();
  for (const match of html.matchAll(/<link\b[^>]*href=["']([^"']{1,300})["'][^>]*>/gi)) {
    const rel = /rel=["']([^"']*)["']/i.exec(match[0])?.[1] ?? "";
    const url = absolute(base, match[1]!);
    if (!url) continue;
    if (/openapi|swagger|service-desc|api/i.test(rel) || DOC_HINT.test(url)) links.add(url);
  }
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']{1,300})["']/gi)) {
    const url = absolute(base, match[1]!);
    if (url && DOC_HINT.test(url)) links.add(url);
  }

  const profile: SiteProfile = {
    url: base.href,
    hostname: base.hostname,
    platform,
    platformEvidence,
    server: server ? sanitizeProviderText(server, 80).text : null,
    hasApiDocs: links.size > 0,
    hasJsonLd: /<script[^>]+type=["']application\/ld\+json["']/i.test(html),
    hasCheckout: /checkout|الدفع|إتمام الطلب/i.test(html),
    title,
  };

  const evidence: Evidence[] = [
    {
      kind: "OBSERVED",
      source: response.finalUrl,
      fetchedAt: now,
      digest: digestOf({ bytes: html.length, status: response.status }),
      note: "صفحة الموقع العامة",
    },
  ];

  return {
    profile,
    evidence,
    documentCandidates: [...links].slice(0, 8),
    sameHostDocuments: [...links].filter((url) => new URL(url).hostname === base.hostname).slice(0, 8),
  };
}
