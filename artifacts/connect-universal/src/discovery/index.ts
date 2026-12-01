/**
 * Universal Discovery Engine.
 *
 * Input: one URL. Output: what is *observed* to exist — API descriptions, MCP servers, OAuth
 * metadata, the site's platform — plus the capabilities each of those would allow.
 *
 * Ground rules enforced here:
 *   · every capability names the URL it was read from and when;
 *   · observed and inferred facts are counted separately and never blended;
 *   · if no machine interface exists, we say so instead of inventing one;
 *   · probing is bounded (fixed well-known paths, caps, timeouts) and polite.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import { createLogger, type Logger } from "../core/logger";
import type {
  Capability,
  DiscoveryReport,
  Evidence,
  Protocol,
} from "../core/types";
import { SafeHttpClient } from "../net/client";
import { defaultPolicy, type NetworkPolicy } from "../net/guard";
import { MCP_PROTOCOL_VERSION, probeMcpEndpoint, type McpServerDescription } from "./mcp";
import { parseOpenApiDocument, type ParsedOperation } from "./openapi";
import { discoverOAuthMetadata, type OAuthDiscovery } from "./oauth";
import { probeWebsite } from "./website";

const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i, /^application\/yaml(?:\s*;|$)/i];
const COMMON_SPEC_PATHS = [
  "/openapi.json",
  "/.well-known/openapi.json",
  "/api/openapi.json",
  "/swagger.json",
  "/api-docs",
  "/v1/openapi.json",
];

export interface DiscoverOptions {
  policy?: NetworkPolicy;
  client?: SafeHttpClient;
  logger?: Logger;
}

export interface DiscoveryResult {
  report: DiscoveryReport;
  /** OAuth description is returned alongside so the connection can start an authorization later. */
  oauth: OAuthDiscovery | null;
  /** MCP servers we actually completed a handshake with. */
  mcp: McpServerDescription[];
  client: SafeHttpClient;
}

function normalizeInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ConnectError("INVALID_URL", "أدخل رابط المتجر");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme;
}

export async function discoverSite(rawUrl: string, options: DiscoverOptions = {}): Promise<DiscoveryResult> {
  const started = Date.now();
  const logger = options.logger ?? createLogger("discovery");
  const client = options.client ?? new SafeHttpClient(options.policy ?? defaultPolicy(), logger);
  const policy = options.policy ?? defaultPolicy();

  let input: string;
  try {
    input = normalizeInput(rawUrl);
    new URL(input);
  } catch {
    throw new ConnectError("INVALID_URL", "الرابط غير صالح");
  }

  const site = await probeWebsite(client, input);
  const origin = new URL(site.profile.url).origin;
  const refusal: { what: string; reason: string }[] = [];
  const unknown: string[] = [];
  const capabilities: DiscoveryReport["capabilities"] = [];
  const openapiDocuments: DiscoveryReport["protocols"]["openapi"]["documents"] = [];
  const mcpEndpoints: DiscoveryReport["protocols"]["mcp"]["endpoints"] = [];
  const mcpServers: McpServerDescription[] = [];

  // ── OpenAPI ──────────────────────────────────────────────────────────────────────────────────
  const specCandidates = [
    ...site.sameHostDocuments,
    ...COMMON_SPEC_PATHS.map((path) => `${origin}${path}`),
  ].slice(0, 10);
  const triedSpecs = new Set<string>();
  for (const candidate of specCandidates) {
    if (triedSpecs.has(candidate)) continue;
    triedSpecs.add(candidate);
    let document: unknown;
    let fetchedUrl = candidate;
    try {
      const response = await client.request(candidate, { accept: JSON_ACCEPT, maxBytes: 512 * 1024 });
      if (response.status !== 200) continue;
      if (!/json/i.test(response.contentType)) {
        refusal.push({ what: candidate, reason: "وصف الواجهة ليس JSON (YAML غير مدعوم بعد)" });
        continue;
      }
      document = JSON.parse(response.text);
      fetchedUrl = response.finalUrl;
    } catch (error) {
      if (error instanceof ConnectError && /BLOCKED|UNSAFE|INVALID_URL/.test(error.code)) throw error;
      continue;
    }
    let parsed: ReturnType<typeof parseOpenApiDocument>;
    try {
      parsed = parseOpenApiDocument(document);
    } catch (error) {
      refusal.push({
        what: candidate,
        reason: error instanceof ConnectError ? error.message : "تعذّر تحليل وصف الواجهة",
      });
      continue;
    }
    if (!parsed.operations.length) {
      refusal.push({ what: candidate, reason: "وصف واجهة بلا عمليات قابلة للاستدعاء" });
      continue;
    }
    openapiDocuments.push({ url: fetchedUrl, version: parsed.version, operations: parsed.operations.length });
    for (const warning of parsed.warnings) refusal.push({ what: fetchedUrl, reason: warning });
    const evidence: Evidence = {
      kind: "OBSERVED",
      source: fetchedUrl,
      fetchedAt: new Date().toISOString(),
      digest: digestOf(document),
      note: `OpenAPI ${parsed.version} — ${parsed.title}`,
    };
    for (const operation of parsed.operations) {
      capabilities.push(toCapability(origin, operation, evidence));
    }
  }

  // ── MCP ─────────────────────────────────────────────────────────────────────────────────────
  for (const candidate of [`${origin}/.well-known/mcp`, `${origin}/mcp`]) {
    let server: McpServerDescription | null = null;
    try {
      server = await probeMcpEndpoint(client, candidate);
    } catch (error) {
      if (error instanceof ConnectError && /BLOCKED|UNSAFE/.test(error.code)) throw error;
      server = null;
    }
    if (!server) continue;
    mcpServers.push(server);
    mcpEndpoints.push({ url: candidate, protocolVersion: server.protocolVersion || MCP_PROTOCOL_VERSION, tools: server.tools.length });
    const evidence: Evidence = {
      kind: "OBSERVED",
      source: candidate,
      fetchedAt: new Date().toISOString(),
      digest: digestOf({ server: server.serverName, tools: server.tools.map((tool) => tool.digest) }),
      note: `MCP ${server.serverName} ${server.serverVersion}`,
    };
    for (const tool of server.tools) {
      capabilities.push({
        key: `mcp.${tool.name.replace(/[^A-Za-z0-9_.-]+/g, "_").toLowerCase().slice(0, 48)}`,
        name: tool.title,
        description: tool.description,
        descriptionTrusted: false,
        owner: new URL(origin).hostname,
        access: tool.access,
        risk: tool.risk,
        inputSchema: tool.inputSchema,
        scopes: ["mcp.invoke"],
        cost: { kind: "UNKNOWN" },
        version: server.serverVersion,
        digest: tool.digest,
        verification: "DISCOVERED",
        confidence: tool.injectionSuspected ? 0.5 : 0.85,
        evidence: [evidence],
        operation: { protocol: "MCP", key: tool.name, toolName: tool.name, endpoint: candidate },
        reversible: tool.access !== "EXECUTE",
      });
    }
  }

  // ── OAuth ───────────────────────────────────────────────────────────────────────────────────
  let oauth: OAuthDiscovery | null = null;
  try {
    oauth = await discoverOAuthMetadata(client, origin, policy);
  } catch (error) {
    if (error instanceof ConnectError && /BLOCKED|UNSAFE/.test(error.code)) {
      refusal.push({ what: `${origin}/.well-known/oauth-authorization-server`, reason: error.message });
    }
  }
  for (const note of oauth?.notes ?? []) unknown.push(note);

  // ── Deduplicate: same key twice keeps the OpenAPI one (richer, schema-backed) ──────────────
  const byKey = new Map<string, DiscoveryReport["capabilities"][number]>();
  for (const capability of capabilities) {
    const previous = byKey.get(capability.key);
    if (!previous) {
      byKey.set(capability.key, capability);
      continue;
    }
    if (previous.operation.protocol === "MCP" && capability.operation.protocol === "OPENAPI") {
      byKey.set(capability.key, capability);
    }
  }
  const finalCapabilities = [...byKey.values()].slice(0, 200);

  const observed = finalCapabilities.filter((capability) => capability.evidence.every((item) => item.kind === "OBSERVED")).length;
  const inferred = finalCapabilities.length - observed;

  if (!openapiDocuments.length && !mcpEndpoints.length) {
    unknown.push(
      "لم يُعثر على وصف OpenAPI ولا خادم MCP معلن. لا يستطيع Connect تنفيذ عمليات على هذا الموقع، ويمكن فقط قراءة ما تنشره الصفحة العامة.",
    );
    if (site.profile.platform) {
      unknown.push(`المنصة المكتشفة (${site.profile.platform}) قد توفر واجهة، لكن لا شيء معلن على النطاق؛ يلزم رابط وثائق أو نقطة نهاية يقدّمها المالك.`);
    }
    if (site.profile.hasCheckout) {
      unknown.push("توجد مؤشرات دفع/شراء على الصفحة، لكن لا يعني ذلك وجود واجهة قابلة للاستدعاء.");
    }
  }
  if (!oauth?.server && (openapiDocuments.length || mcpEndpoints.length)) {
    unknown.push("لا يوجد خادم تفويض OAuth معلن؛ يلزم مفتاح API يزوّده المالك.");
  }

  const primary: Protocol | null = openapiDocuments.length ? "OPENAPI" : mcpEndpoints.length ? "MCP" : null;

  const report: DiscoveryReport = {
    input: rawUrl,
    site: site.profile,
    protocols: {
      openapi: { documents: openapiDocuments },
      mcp: { endpoints: mcpEndpoints },
      oauth: {
        authorizationServer: oauth?.server?.authorizationEndpoint ?? null,
        resource: oauth?.resource?.resource ?? null,
        scopes: [...new Set([...(oauth?.server?.scopesSupported ?? []), ...(oauth?.resource?.scopesSupported ?? [])])].slice(0, 40),
      },
    },
    capabilities: finalCapabilities,
    limits: { unknown, refused: refusal.slice(0, 20) },
    trust: { observed, inferred },
    durationMs: Date.now() - started,
  };
  logger.debug("discovery complete", {
    host: site.profile.hostname,
    capabilities: finalCapabilities.length,
    protocols: report.protocols.openapi.documents.length + report.protocols.mcp.endpoints.length,
    primary,
  });
  return { report, oauth, mcp: mcpServers, client };
}

function toCapability(
  origin: string,
  operation: ParsedOperation,
  evidence: Evidence,
): DiscoveryReport["capabilities"][number] {
  const key = capabilityKey(operation);
  return {
    key,
    name: operation.summary || `${operation.method} ${operation.path}`,
    description: operation.description.slice(0, 500),
    descriptionTrusted: false,
    owner: new URL(origin).hostname,
    access: operation.access,
    risk: operation.risk,
    inputSchema: operation.inputSchema,
    ...(operation.outputSchema ? { outputSchema: operation.outputSchema } : {}),
    scopes: operation.scopes,
    // OpenAPI publishes no price for a call; asserting "free" would be a guess.
    cost: { kind: "UNKNOWN" },
    version: "v1",
    digest: operation.digest,
    verification: "DISCOVERED",
    confidence: 0.95,
    evidence: [evidence],
    operation: {
      protocol: "OPENAPI",
      key: operation.key,
      method: operation.method,
      path: operation.path,
      ...(operation.bodyParams.length ? { bodyParams: operation.bodyParams } : {}),
    },
    reversible: operation.access === "READ",
  };
}

function capabilityKey(operation: ParsedOperation): string {
  const segments = operation.path.split("/").filter(Boolean);
  const statics = segments.filter((segment) => !segment.startsWith("{"));
  const resource = (statics.at(-1) ?? "root").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase().slice(0, 40);
  const last = segments.at(-1) ?? "";
  const hasId = segments.some((segment) => segment.startsWith("{"));
  let verb: string;
  if (!last.startsWith("{") && /^(?:search|query)$/i.test(last)) verb = "search";
  else if (operation.method === "GET") verb = hasId ? "get" : segments.length && !hasId ? "list" : "get";
  else if (operation.method === "POST") verb = "create";
  else if (operation.method === "DELETE") verb = "delete";
  else verb = "update";
  return `${resource || "root"}.${verb}`.slice(0, 64);
}

export type { Capability };
