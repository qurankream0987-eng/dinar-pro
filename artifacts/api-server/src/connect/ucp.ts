/**
 * UCP (Universal Commerce Protocol) for Connect stores (DINAR_CONNECT_UCP): discovery and the
 * checkout permalink, as the spec defines them (ucp.dev; github.com/universal-commerce-protocol/ucp,
 * docs/specification/overview/index.md and docs/specification/permalink.md).
 *
 *   - Discovery: the business profile at https://<host>/.well-known/ucp ({ ucp: { version, services,
 *     capabilities } }). Jassim keeps the capability names, the transports of the dev.ucp.shopping
 *     service, and the dev.ucp.shopping.permalink endpoint. Endpoints on another host are ignored.
 *   - Permalink: a browser GET to <endpoint>/<item>:<qty>,… that the business resolves to its own
 *     cart or checkout. The spec forbids treating it as an order or a payment, so building it creates
 *     nothing; the buyer's own tap opens it, and the store's page takes the payment.
 *
 * With DINAR_CONNECT_UCP_AGENT (below): Jassim's platform profile, catalog search and create_cart over
 * the store's UCP MCP endpoint. Not used: checkout, order and payment handlers.
 */
import { storePhotoUrl } from "./store-photo";
import { currencyScale } from "@workspace/global";
import type { PublicCatalogItem } from "@workspace/db";
import { ConnectNetwork } from "./network";
import { callUcpMcpTool } from "./mcp-catalog";

export function connectUcpEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_UCP?.trim().toLowerCase() === "true";
}

export type UcpProfile = {
  version: string;
  capabilities: string[];
  transports: string[];
  permalink?: string;
  /** The dev.ucp.shopping MCP endpoint, on the store's own host only. */
  mcpEndpoint?: string;
  /** The preview read the catalog over UCP (DINAR_CONNECT_UCP_AGENT). */
  catalogRead?: boolean;
};

const CAPABILITY = /^[a-z0-9]+(?:\.[a-z0-9_]+){2,6}$/;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A same-host https endpoint without userinfo, query, fragment or trailing slash (spec rule for permalink). */
function ownEndpoint(raw: unknown, hostname: string): string | undefined {
  if (typeof raw !== "string" || raw.length > 300 || /[\s\\]/.test(raw)) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== hostname || url.username || url.password || url.search || url.hash || url.port) return undefined;
    if (raw.endsWith("/")) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

/** Pure: the parts of a business profile Jassim uses; anything else is ignored. */
export function parseUcpProfile(json: unknown, hostname: string): UcpProfile | undefined {
  if (!record(json) || !record(json.ucp)) return undefined;
  const ucp = json.ucp;
  if (typeof ucp.version !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ucp.version)) return undefined;
  const capabilities = record(ucp.capabilities) ? Object.keys(ucp.capabilities).filter((name) => CAPABILITY.test(name)).slice(0, 24) : [];
  const shopping = record(ucp.services) && Array.isArray(ucp.services["dev.ucp.shopping"]) ? ucp.services["dev.ucp.shopping"].slice(0, 8) : [];
  const transports = [...new Set(shopping.filter(record).map((service) => service.transport).filter((t): t is string => typeof t === "string" && /^(?:rest|mcp|a2a|embedded)$/.test(t)))];
  const declared = record(ucp.capabilities) ? ucp.capabilities["dev.ucp.shopping.permalink"] : undefined;
  const permalink = Array.isArray(declared)
    ? declared.filter(record).map((entry) => (record(entry.config) ? ownEndpoint(entry.config.endpoint, hostname) : undefined)).find(Boolean)
    : undefined;
  const mcpEndpoint = shopping.filter(record).filter((service) => service.transport === "mcp").map((service) => ownEndpoint(service.endpoint, hostname)).find(Boolean);
  return { version: ucp.version, capabilities, transports, ...(permalink ? { permalink } : {}), ...(mcpEndpoint ? { mcpEndpoint } : {}) };
}

const cache = new Map<string, { at: number; profile: UcpProfile | null }>();

/** GET /.well-known/ucp through the guarded Connect network; absent, invalid or slow means «no UCP». */
export async function discoverUcp(network: ConnectNetwork, hostname: string): Promise<UcpProfile | undefined> {
  const hit = cache.get(hostname);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.profile ?? undefined;
  let profile: UcpProfile | null = null;
  try {
    const response = await network.request(`https://${hostname}/.well-known/ucp`, [hostname], { headers: { accept: "application/json" } });
    if (/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|\s*$)/i.test(response.contentType)) profile = parseUcpProfile(JSON.parse(response.text), hostname) ?? null;
  } catch {
    profile = null;
  }
  if (cache.size > 500) cache.clear();
  cache.set(hostname, { at: Date.now(), profile });
  return profile ?? undefined;
}

/** Tests only. */
export function clearUcpCache() {
  cache.clear();
}

/** The spec's item token: a raw [A-Za-z0-9._-] id as is, anything else "~" + base64url (no padding). */
export function ucpItemToken(id: string): string {
  return /^[A-Za-z0-9._-]+$/.test(id) ? id : `~${Buffer.from(id, "utf8").toString("base64url")}`;
}

/** <endpoint>/<token>:<qty>,… — a browser navigation only; it places no order. */
export function ucpPermalink(endpoint: string, lines: { id: string; quantity: number }[]): string {
  return `${endpoint}/${lines.map((line) => `${ucpItemToken(line.id)}:${line.quantity}`).join(",")}`;
}

// ─── Jassim as a UCP platform (DINAR_CONNECT_UCP_AGENT) ───────────────────────────────────────────
// Every UCP MCP call carries meta["ucp-agent"].profile: the URL of Jassim's platform profile, which
// the store fetches to compute the capabilities both sides support. Jassim declares only catalog
// search/lookup and cart: no checkout, order, identity linking or payment handler, and no signing
// keys (it signs nothing). Released UCP versions with these capabilities: 2026-04-08 and 2026-08-25
// (github.com/universal-commerce-protocol/ucp, tags v2026-04-08 and v2026-08-25).

export function connectUcpAgentEnabled(env: NodeJS.ProcessEnv = process.env) {
  return connectUcpEnabled(env) && env.DINAR_CONNECT_UCP_AGENT?.trim().toLowerCase() === "true";
}

export const UCP_AGENT_PROFILE_PATH = "/api/connect/ucp/agent.json";
const UCP_VERSIONS = ["2026-08-25", "2026-04-08"] as const;

/** Where the profile is served: the deployment's own https APP_ORIGIN, never a request's Host. */
export function ucpAgentProfileUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const origin = new URL(env.APP_ORIGIN?.trim() ?? "");
    return origin.protocol === "https:" && !origin.username && !origin.password ? `${origin.origin}${UCP_AGENT_PROFILE_PATH}` : undefined;
  } catch {
    return undefined;
  }
}

/** The platform profile document (profile.json#/$defs/platform_schema). */
export function ucpAgentProfile() {
  const entries = (name: string, path: Record<(typeof UCP_VERSIONS)[number], string>, schema: string) =>
    UCP_VERSIONS.map((version) => ({ version, spec: `https://ucp.dev/${version}/specification/${path[version]}`, schema: `https://ucp.dev/${version}/schemas/shopping/${schema}.json` }));
  return {
    ucp: {
      version: UCP_VERSIONS[0],
      services: {},
      capabilities: {
        "dev.ucp.shopping.catalog.search": entries("search", { "2026-08-25": "shopping/catalog/search", "2026-04-08": "catalog/search" }, "catalog_search"),
        "dev.ucp.shopping.catalog.lookup": entries("lookup", { "2026-08-25": "shopping/catalog/lookup", "2026-04-08": "catalog/lookup" }, "catalog_lookup"),
        "dev.ucp.shopping.cart": entries("cart", { "2026-08-25": "shopping/cart", "2026-04-08": "cart" }, "cart"),
      },
      payment_handlers: {},
    },
  };
}

const meta = (profile: string) => ({ "ucp-agent": { profile } });
const has = (profile: UcpProfile, capability: string) => profile.capabilities.includes(capability);
const ITEM_ID = /^[\x21-\x7e]{1,200}$/;

/** A same-host https link from a store's UCP answer (product page or continue_url), or nothing. */
function ownLink(raw: unknown, hostname: string): URL | undefined {
  if (typeof raw !== "string" || raw.length > 2000 || /[\s\\]/.test(raw)) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname.toLowerCase() === hostname && !url.username && !url.password && !url.port ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Pure: a search_catalog answer as snapshot items (one per product: its first available variant). */
export function ucpCatalogItems(structured: unknown, hostname: string): PublicCatalogItem[] {
  if (!record(structured) || !Array.isArray(structured.products)) return [];
  const items: PublicCatalogItem[] = [];
  for (const product of structured.products.slice(0, 100)) {
    if (!record(product) || typeof product.title !== "string" || !product.title.trim() || product.title.length > 200) continue;
    const page = ownLink(product.url, hostname);
    if (!page) continue;
    const variants = Array.isArray(product.variants) ? product.variants.filter(record).slice(0, 50) : [];
    const variant = variants.find((v) => record(v.availability) && v.availability.available === true) ?? variants[0];
    if (!variant || typeof variant.id !== "string" || !ITEM_ID.test(variant.id)) continue;
    const money = record(variant.price) ? variant.price : undefined;
    let price: PublicCatalogItem["price"] = null;
    if (money && Number.isSafeInteger(money.amount) && (money.amount as number) >= 0 && typeof money.currency === "string" && /^[A-Z]{3}$/.test(money.currency)) {
      try { price = { amountMinor: money.amount as number, currency: money.currency, minorUnitScale: currencyScale(money.currency) }; } catch { price = null; }
    }
    const available = record(variant.availability) && typeof variant.availability.available === "boolean" ? variant.availability.available : undefined;
    const description = record(product.description) && typeof product.description.plain === "string" ? product.description.plain.slice(0, 300) : "";
    const photo = storePhotoUrl(product.media ?? variant.media, hostname);
    items.push({
      title: product.title.trim().slice(0, 200), description, kind: "PRODUCT", targetPath: `${page.pathname}${page.search}`.slice(0, 500), price,
      availability: available === undefined ? "UNKNOWN" : available ? "AVAILABLE" : "UNAVAILABLE", cartRef: variant.id, cartKind: "UCP",
      ...(photo ? { imageUrl: photo } : {}),
    });
  }
  return items;
}

/** The store's own catalog over UCP MCP (browse: no query), when it declares catalog search. */
export async function readUcpCatalog(network: ConnectNetwork, hostname: string, profile: UcpProfile): Promise<PublicCatalogItem[]> {
  const agent = ucpAgentProfileUrl();
  if (!connectUcpAgentEnabled() || !agent || !profile.mcpEndpoint || !has(profile, "dev.ucp.shopping.catalog.search")) return [];
  try {
    return ucpCatalogItems(await callUcpMcpTool(network, profile.mcpEndpoint, hostname, "search_catalog", { meta: meta(agent), catalog: { pagination: { limit: 50 } } }), hostname);
  } catch {
    return [];
  }
}

/**
 * create_cart on the buyer's tap: a cart session at the store (not an order, not a payment) whose
 * continue_url, on the store's own host only, is where the buyer finishes on the store's page.
 */
export async function createUcpCart(network: ConnectNetwork, hostname: string, profile: UcpProfile, lines: { id: string; quantity: number }[]): Promise<string | undefined> {
  const agent = ucpAgentProfileUrl();
  if (!connectUcpAgentEnabled() || !agent || !profile.mcpEndpoint || !has(profile, "dev.ucp.shopping.cart") || !lines.every((line) => ITEM_ID.test(line.id))) return undefined;
  try {
    const cart = await callUcpMcpTool(network, profile.mcpEndpoint, hostname, "create_cart", { meta: meta(agent), cart: { line_items: lines.map((line) => ({ item: { id: line.id }, quantity: line.quantity })) } });
    if (record(cart.ucp) && cart.ucp.status === "error") return undefined;
    return ownLink(cart.continue_url, hostname)?.toString();
  } catch {
    return undefined;
  }
}
