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
 * Not used yet: catalog search and cart over UCP MCP/REST (they need a published Jassim agent
 * profile, `meta["ucp-agent"].profile`, on every call), order and payment handlers.
 */
import { ConnectNetwork } from "./network";

export function connectUcpEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_UCP?.trim().toLowerCase() === "true";
}

export type UcpProfile = {
  version: string;
  capabilities: string[];
  transports: string[];
  permalink?: string;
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
  return { version: ucp.version, capabilities, transports, ...(permalink ? { permalink } : {}) };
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
