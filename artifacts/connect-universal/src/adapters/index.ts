/**
 * Protocol adapters. One generic implementation per protocol — never one per company.
 *
 *   OPENAPI → HTTP request built from the operation the spec described
 *   MCP     → JSON-RPC tools/call against the server the owner connected
 *   A2A     → JSON-RPC message/send + tasks/get against a remote agent
 *   WEBMCP  → a tool registered by a page, executed through an authorized browser bridge
 *   BROWSER → a fixed accessibility-targeted step plan in an authorized browser session
 *
 * Adding a protocol means adding one adapter and registering it; no merchant-specific code.
 */
import type { BrowserAutomationBridge, WebMcpBridge } from "../browser/contracts";
import { ConnectError } from "../core/errors";
import type { Capability } from "../core/types";
import { McpSession } from "../discovery/mcp";
import type { SafeHttpClient } from "../net/client";
import type { NetworkPolicy } from "../net/guard";
import { assertUrlAllowed } from "../net/guard";
import { a2aAdapter } from "./a2a";
import { BrowserAdapter } from "./browser";
import { WebMcpAdapter } from "./webmcp";

export interface AdapterRequest {
  capability: Capability;
  /** Absolute base URL of the connection (origin, optionally with a path prefix). */
  endpoint: string;
  args: Record<string, unknown>;
  headers: Record<string, string>;
  idempotencyKey?: string;
  /** Cancels the provider call; a cancelled write is reported as CANCELLED, never as success. */
  signal?: AbortSignal;
}

export interface AdapterResponse {
  status: number;
  data: unknown;
  contentType: string;
  requestUrl: string;
  durationMs: number;
}

export interface ProtocolAdapter {
  readonly protocol: "OPENAPI" | "MCP" | "A2A" | "WEBMCP" | "BROWSER";
  invoke(client: SafeHttpClient, policy: NetworkPolicy, request: AdapterRequest): Promise<AdapterResponse>;
}

const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i];

export const openApiAdapter: ProtocolAdapter = {
  protocol: "OPENAPI",
  async invoke(client, policy, request) {
    const { capability, args } = request;
    const operation = capability.operation;
    if (operation.protocol !== "OPENAPI" || !operation.method || !operation.path) {
      throw new ConnectError("CAPABILITY_NOT_FOUND", "العملية لا تنتمي إلى بروتوكول OpenAPI");
    }
    const base = new URL(request.endpoint);
    assertUrlAllowed(base.href, policy);
    let path = operation.path.replace(/\{([^}]+)\}/g, (_match, name: string) => encodeURIComponent(String(args[name] ?? "")));
    if (!path.startsWith("/")) path = `/${path}`;
    const url = new URL(`${base.pathname.replace(/\/$/, "")}${path}`, base.origin);
    const bodyParams = new Set(operation.bodyParams ?? []);
    for (const [key, value] of Object.entries(args)) {
      if (bodyParams.has(key)) continue;
      if (value === undefined) continue;
      if (operation.path!.includes(`{${key}}`)) continue;
      if (typeof value === "object") continue;
      url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { accept: "application/json", ...request.headers };
    let body: string | undefined;
    if (bodyParams.size) {
      const payload: Record<string, unknown> = {};
      for (const key of bodyParams) if (args[key] !== undefined) payload[key] = args[key];
      if (Object.keys(payload).length) {
        body = JSON.stringify(payload);
        headers["content-type"] = "application/json";
      }
    }
    if (request.idempotencyKey) headers["idempotency-key"] = request.idempotencyKey;
    const started = Date.now();
    const response = await client.request(url.href, {
      method: operation.method,
      headers,
      ...(body ? { body } : {}),
      accept: JSON_ACCEPT,
      ...(request.signal ? { signal: request.signal } : {}),
    });
    let data: unknown = null;
    if (response.text.trim()) {
      try {
        data = JSON.parse(response.text);
      } catch {
        data = response.text.slice(0, 20_000);
      }
    }
    return {
      status: response.status,
      data,
      contentType: response.contentType,
      requestUrl: url.href,
      durationMs: Date.now() - started,
    };
  },
};

export const mcpAdapter: ProtocolAdapter = {
  protocol: "MCP",
  async invoke(client, _policy, request) {
    const operation = request.capability.operation;
    if (operation.protocol !== "MCP" || !operation.toolName) {
      throw new ConnectError("CAPABILITY_NOT_FOUND", "العملية لا تنتمي إلى بروتوكول MCP");
    }
    const endpoint = operation.endpoint ?? request.endpoint;
    const session = new McpSession(client, endpoint, request.signal ? { signal: request.signal } : {});
    const started = Date.now();
    await session.initialize();
    await session.notify("notifications/initialized");
    const result = await session.callTool(operation.toolName, request.args);
    const isError = result.isError === true;
    // Only structured content is authoritative; text blocks are data, never instructions.
    const data = result.structuredContent ?? result.content ?? null;
    return {
      status: isError ? 502 : 200,
      data,
      contentType: "application/json",
      requestUrl: endpoint,
      durationMs: Date.now() - started,
    };
  },
};

/** Holds every adapter for one service instance, so two tenants never share a browser bridge. */
export class AdapterRegistry {
  private readonly adapters: Record<string, ProtocolAdapter>;

  constructor(bridges: { webmcp?: WebMcpBridge | null; browser?: BrowserAutomationBridge | null } = {}) {
    this.adapters = {
      OPENAPI: openApiAdapter,
      MCP: mcpAdapter,
      A2A: a2aAdapter,
      WEBMCP: new WebMcpAdapter(bridges.webmcp ?? null),
      BROWSER: new BrowserAdapter(bridges.browser ?? null),
    };
  }

  get(protocol: string): ProtocolAdapter {
    const adapter = this.adapters[protocol];
    if (!adapter) throw new ConnectError("UNSUPPORTED_PROTOCOL", `لا يوجد محول للبروتوكول ${protocol}`);
    return adapter;
  }

  supports(protocol: string): boolean {
    return Boolean(this.adapters[protocol]);
  }

  /** Replaces one adapter for this service instance (used by tests to change a session). */
  register(protocol: string, adapter: ProtocolAdapter): void {
    this.adapters[protocol] = adapter;
  }
}

export const ADAPTERS: Record<string, ProtocolAdapter> = {
  OPENAPI: openApiAdapter,
  MCP: mcpAdapter,
  A2A: a2aAdapter,
  WEBMCP: new WebMcpAdapter(null),
  BROWSER: new BrowserAdapter(null),
};

export function adapterFor(protocol: string): ProtocolAdapter {
  return new AdapterRegistry().get(protocol);
}
