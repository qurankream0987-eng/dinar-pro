/**
 * Universal Commerce Protocol (UCP) profile discovery — optional commerce layer.
 *
 * UCP is a *profile* at `/.well-known/ucp`: it declares services, transport bindings and commerce
 * capabilities (cart, checkout, order, fulfillment…). It is not an execution protocol by itself;
 * execution happens over the declared transport (REST/OpenAPI, MCP or A2A).
 *
 * Therefore this adapter:
 *   · records every declared capability and its transports (as evidence);
 *   · only produces runnable capabilities when a transport is actually reachable and parseable;
 *   · marks a declared capability `runnable: false` otherwise, instead of inventing an endpoint;
 *   · never executes payment handlers. Money movement stays inside JassimAI's approved payment flow.
 *
 * Both profile shapes seen in the wild are accepted: `services[name] = {rest:{…}}` and
 * `services[name] = [{version, transport, endpoint, schema}]`; capabilities may be an array or a
 * map of name → array.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import type { Evidence } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import { assertUrlAllowed, type NetworkPolicy } from "../net/guard";

const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i];
const TRANSPORTS = new Set(["rest", "mcp", "a2a", "embedded"]);

export interface UcpBinding {
  transport: string;
  endpoint: string | null;
  schema: string | null;
}

export interface UcpDeclaredCapability {
  name: string;
  version: string;
  transports: string[];
  runnable: boolean;
  reason?: string;
}

export interface UcpProfile {
  profileUrl: string;
  version: string;
  bindings: UcpBinding[];
  declared: UcpDeclaredCapability[];
  paymentHandlers: string[];
  evidence: Evidence;
  notes: string[];
  /** Same-origin OpenAPI documents declared by the REST binding, already fetched and bounded. */
  documents: { url: string; document: unknown; capability: string }[];
}

function normalizeEndpoint(raw: unknown, base: URL): string | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  try {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
    const url = new URL(withScheme, base.origin);
    return url.href;
  } catch {
    return null;
  }
}

function bindingFrom(value: Record<string, unknown>, base: URL, fallbackTransport?: string): UcpBinding | null {
  const transport = typeof value.transport === "string" ? value.transport : fallbackTransport;
  if (!transport || !TRANSPORTS.has(transport)) return null;
  return {
    transport,
    endpoint: normalizeEndpoint(value.endpoint, base),
    schema: normalizeEndpoint(value.schema, base),
  };
}

function bindingsOf(raw: unknown, base: URL): UcpBinding[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .map((item) => bindingFrom(item, base))
      .filter((item): item is UcpBinding => item !== null);
  }
  if (!raw || typeof raw !== "object") return [];
  const output: UcpBinding[] = [];
  for (const [transport, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!TRANSPORTS.has(transport)) continue;
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const binding = bindingFrom(item as Record<string, unknown>, base, transport);
      if (binding) output.push(binding);
    }
  }
  return output;
}

function declaredOf(raw: unknown): { name: string; version: string; transports: string[] }[] {
  const items: Record<string, unknown>[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) if (item && typeof item === "object" && !Array.isArray(item)) items.push(item as Record<string, unknown>);
  } else if (raw && typeof raw === "object") {
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        items.push({ name, ...(item as Record<string, unknown>) });
      }
    }
  }
  return items
    .filter((item) => typeof item.name === "string" && (item.name as string).length <= 120)
    .map((item) => ({
      name: item.name as string,
      version: typeof item.version === "string" ? item.version.slice(0, 20) : "unknown",
      transports: Array.isArray(item.transports)
        ? (item.transports as unknown[]).filter((t): t is string => typeof t === "string" && TRANSPORTS.has(t))
        : [],
    }));
}

export async function discoverUcpProfile(
  client: SafeHttpClient,
  origin: string,
  policy: NetworkPolicy,
): Promise<UcpProfile | null> {
  const profileUrl = `${origin.replace(/\/$/, "")}/.well-known/ucp`;
  let document: Record<string, unknown>;
  let finalUrl = profileUrl;
  try {
    const response = await client.request(profileUrl, { accept: JSON_ACCEPT, maxBytes: 256 * 1024 });
    if (response.status !== 200) return null;
    const parsed: unknown = JSON.parse(response.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    document = parsed as Record<string, unknown>;
    finalUrl = response.finalUrl;
  } catch (error) {
    if (error instanceof ConnectError && /BLOCKED|UNSAFE|INVALID_URL/.test(error.code)) throw error;
    return null;
  }

  const ucp = document.ucp;
  if (!ucp || typeof ucp !== "object" || Array.isArray(ucp)) return null;
  const root = ucp as Record<string, unknown>;
  const base = new URL(finalUrl);
  const notes: string[] = [];

  const services = root.services && typeof root.services === "object" ? (root.services as Record<string, unknown>) : {};
  const bindings: UcpBinding[] = [];
  for (const value of Object.values(services)) bindings.push(...bindingsOf(value, base));

  const declared: UcpDeclaredCapability[] = declaredOf(root.capabilities).map((capability) => ({
    ...capability,
    runnable: false,
  }));
  const documents: UcpProfile["documents"] = [];

  for (const capability of declared) {
    const rest = bindings.find((binding) => binding.transport === "rest" && binding.schema);
    if (!rest || !rest.schema) {
      capability.runnable = bindings.some((binding) => binding.transport === "mcp" || binding.transport === "a2a");
      if (!capability.runnable) capability.reason = "لا يوجد نقل قابل للتنفيذ معلن لهذه القدرة";
      continue;
    }
    try {
      // Only same-origin schema documents are fetched: a profile must not turn discovery into a
      // fan-out against third-party hosts.
      if (new URL(rest.schema).origin !== base.origin) {
        capability.runnable = false;
        capability.reason = "مخطط الواجهة على نطاق آخر؛ لم يُقرأ";
        notes.push(`مخطط UCP على نطاق آخر لم يُقرأ: ${new URL(rest.schema).hostname}`);
        continue;
      }
      assertUrlAllowed(rest.schema, policy);
      const response = await client.request(rest.schema, { accept: JSON_ACCEPT, maxBytes: 512 * 1024 });
      if (response.status !== 200) {
        capability.runnable = false;
        capability.reason = `تعذّر قراءة مخطط UCP (${response.status})`;
        continue;
      }
      documents.push({ url: response.finalUrl, document: JSON.parse(response.text), capability: capability.name });
      capability.runnable = true;
    } catch {
      capability.runnable = false;
      capability.reason = "مخطط UCP غير صالح أو غير مقبول";
    }
  }

  const paymentsRaw = root.payment_handlers ?? document.payment_handlers;
  const paymentHandlers =
    paymentsRaw && typeof paymentsRaw === "object" && !Array.isArray(paymentsRaw)
      ? Object.keys(paymentsRaw as Record<string, unknown>).slice(0, 10)
      : [];

  return {
    profileUrl: finalUrl,
    version: typeof root.version === "string" ? root.version.slice(0, 20) : "unknown",
    bindings,
    declared,
    paymentHandlers,
    evidence: {
      kind: "OBSERVED",
      source: finalUrl,
      fetchedAt: new Date().toISOString(),
      digest: digestOf(document),
      note: `UCP profile ${typeof root.version === "string" ? root.version : "unknown"}`,
    },
    notes,
    documents,
  };
}
