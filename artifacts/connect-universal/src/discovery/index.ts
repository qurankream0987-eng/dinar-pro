/**
 * Universal Discovery Engine.
 *
 * Input: one URL. Output: what is *observed* to exist — API descriptions, MCP servers, an A2A agent
 * card, a UCP commerce profile, OAuth metadata, WebMCP tools in an authorized browser, or a plain
 * page — plus the capabilities each of those would allow.
 *
 * Ground rules enforced here:
 *   · every capability names the URL it was read from and when;
 *   · observed and inferred facts are counted separately and never blended;
 *   · if no machine interface exists, we say so instead of inventing one (a browser fallback is
 *     offered only when the host supplies an authorized browser bridge);
 *   · probing is bounded (fixed well-known paths, caps, timeouts) and polite.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import { createLogger, type Logger } from "../core/logger";
import type {
  Capability,
  CapabilityState,
  DiscoveryReport,
  Evidence,
  ExecutionContext,
  FinancialImpact,
  OwnerAction,
  Protocol,
} from "../core/types";
import { SafeHttpClient } from "../net/client";
import { defaultPolicy, type NetworkPolicy } from "../net/guard";
import type { BrowserAutomationBridge, WebMcpBridge } from "../browser/contracts";
import { A2A_CARD_PATHS, discoverA2aAgent, type A2aAgentDescription } from "./a2a";
import { discoverBrowserFallback, type BrowserDiscovery } from "./browser";
import { MCP_PROTOCOL_VERSION, probeMcpEndpoint, type McpServerDescription } from "./mcp";
import { parseOpenApiDocument, type ParsedOperation } from "./openapi";
import { discoverOAuthMetadata, type OAuthDiscovery } from "./oauth";
import { probeWebsite } from "./website";
import { discoverUcpProfile, type UcpProfile } from "./ucp";
import { discoverWebMcp, type WebMcpDiscovery } from "./webmcp";

const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i, /^application\/yaml(?:\s*;|$)/i];
const COMMON_SPEC_PATHS = [
  "/openapi.json",
  "/.well-known/openapi.json",
  "/api/openapi.json",
  "/swagger.json",
  "/api-docs",
  "/v1/openapi.json",
];

/** Money-shaped paths force a higher financial classification even when the method looks harmless. */
const MONEY = /(amount|price|total|charge|payment|refund|payout|wallet|balance|currency|checkout)/i;

export interface DiscoverOptions {
  policy?: NetworkPolicy;
  client?: SafeHttpClient;
  logger?: Logger;
  /** UCP profile probing (metadata only). Defaults to true. */
  enableUcp?: boolean;
  /** A2A agent card probing (metadata only). Defaults to true. */
  enableA2a?: boolean;
  /** Authorized browser bridge. Without it WebMCP is not probed at all. */
  webmcp?: WebMcpBridge | null;
  /** Controlled browser fallback bridge. Without it the fallback is not attempted. */
  browser?: BrowserAutomationBridge | null;
  /** Disable the browser fallback even when a bridge is present. Defaults to true (allowed). */
  browserFallback?: boolean;
}

export interface DiscoveryResult {
  report: DiscoveryReport;
  /** OAuth description is returned alongside so the connection can start an authorization later. */
  oauth: OAuthDiscovery | null;
  /** MCP servers we actually completed a handshake with. */
  mcp: McpServerDescription[];
  /** A2A agent we read a card from, when present. */
  a2a: A2aAgentDescription | null;
  /** UCP profile we read, when present. */
  ucp: UcpProfile | null;
  client: SafeHttpClient;
}

type Draft = DiscoveryReport["capabilities"][number];

interface CapabilityMeta {
  providerId: string;
  sourceEndpointOrTool: string;
  executionContext?: ExecutionContext;
  financialImpact?: FinancialImpact;
  state?: CapabilityState;
  stateReason?: string;
}

function normalizeInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ConnectError("INVALID_URL", "أدخل رابط المتجر");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme;
}

function financialImpactOf(access: "READ" | "WRITE" | "EXECUTE", haystack: string): FinancialImpact {
  if (access === "READ") return "NONE";
  const money = MONEY.test(haystack);
  if (access === "EXECUTE") return money ? "DIRECT" : "POSSIBLE";
  return money ? "POSSIBLE" : "NONE";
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
  const hostname = new URL(origin).hostname;
  const now = new Date().toISOString();
  const refusal: { what: string; reason: string }[] = [];
  const unknown: string[] = [];
  const capabilities: Draft[] = [];
  const openapiDocuments: DiscoveryReport["protocols"]["openapi"]["documents"] = [];
  const openapiRejected: DiscoveryReport["protocols"]["openapi"]["rejected"] = [];
  const mcpEndpoints: DiscoveryReport["protocols"]["mcp"]["endpoints"] = [];
  const mcpServers: McpServerDescription[] = [];

  // ── OpenAPI ──────────────────────────────────────────────────────────────────────────────────
  const specCandidates = [...site.sameHostDocuments, ...COMMON_SPEC_PATHS.map((path) => `${origin}${path}`)].slice(0, 10);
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
        openapiRejected.push({ url: candidate, reason: "YAML غير مدعوم" });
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
      const reason = error instanceof ConnectError ? error.message : "تعذّر تحليل وصف الواجهة";
      refusal.push({ what: candidate, reason });
      openapiRejected.push({ url: candidate, reason });
      continue;
    }
    if (!parsed.operations.length) {
      refusal.push({ what: candidate, reason: "وصف واجهة بلا عمليات قابلة للاستدعاء" });
      openapiRejected.push({ url: candidate, reason: "بلا عمليات قابلة للاستدعاء" });
      continue;
    }
    openapiDocuments.push({ url: fetchedUrl, version: parsed.version, operations: parsed.operations.length });
    for (const warning of parsed.warnings) refusal.push({ what: fetchedUrl, reason: warning });
    const evidence: Evidence = {
      kind: "OBSERVED",
      source: fetchedUrl,
      fetchedAt: now,
      digest: digestOf(document),
      note: `OpenAPI ${parsed.version} — ${parsed.title}`,
    };
    for (const operation of parsed.operations) {
      capabilities.push(
        toOpenApiCapability(origin, operation, evidence, {
          providerId: `openapi:${hostname}`,
          sourceEndpointOrTool: `${operation.method} ${operation.path}`,
        }),
      );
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
    mcpEndpoints.push({
      url: candidate,
      protocolVersion: server.protocolVersion || MCP_PROTOCOL_VERSION,
      tools: server.tools.length,
      listChanged: server.listChanged,
    });
    const evidence: Evidence = {
      kind: "OBSERVED",
      source: candidate,
      fetchedAt: now,
      digest: digestOf({ server: server.serverName, tools: server.tools.map((tool) => tool.digest) }),
      note: `MCP ${server.serverName} ${server.serverVersion}`,
    };
    for (const tool of server.tools) {
      capabilities.push({
        key: `mcp.${tool.name.replace(/[^A-Za-z0-9_.-]+/g, "_").toLowerCase().slice(0, 48)}`,
        name: tool.title,
        description: tool.description,
        descriptionTrusted: false,
        owner: hostname,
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
        providerId: `mcp:${hostname}`,
        sourceEndpointOrTool: `tools/call ${tool.name}`,
        executionContext: "SERVER",
        financialImpact: financialImpactOf(tool.access, `${tool.name} ${tool.title} ${tool.description}`),
        idempotency: tool.access === "READ" ? "NONE" : "KEYED",
        providerVersion: server.serverVersion,
        discoveryTimestamp: now,
        authorizationStatus: "PENDING",
        lastSuccessfulTest: null,
        state: "DISCOVERED",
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

  // ── UCP (optional commerce profile) ─────────────────────────────────────────────────────────
  let ucp: UcpProfile | null = null;
  if (options.enableUcp !== false) {
    try {
      ucp = await discoverUcpProfile(client, origin, policy);
    } catch (error) {
      if (error instanceof ConnectError && /BLOCKED|UNSAFE/.test(error.code)) throw error;
      ucp = null;
    }
    if (ucp) {
      for (const note of ucp.notes) refusal.push({ what: ucp.profileUrl, reason: note });
      for (const document of ucp.documents) {
        let parsed: ReturnType<typeof parseOpenApiDocument>;
        try {
          parsed = parseOpenApiDocument(document.document);
        } catch (error) {
          refusal.push({
            what: document.url,
            reason: error instanceof ConnectError ? error.message : "مخطط UCP ليس OpenAPI صالحًا",
          });
          continue;
        }
        openapiDocuments.push({ url: document.url, version: parsed.version, operations: parsed.operations.length });
        const evidence: Evidence = {
          kind: "OBSERVED",
          source: document.url,
          fetchedAt: now,
          digest: digestOf(document.document),
          note: `UCP ${ucp.version} — ${document.capability}`,
        };
        for (const operation of parsed.operations) {
          capabilities.push(
            toOpenApiCapability(origin, operation, evidence, {
              providerId: `ucp:${hostname}`,
              sourceEndpointOrTool: `ucp:${document.capability}#${operation.method} ${operation.path}`,
            }),
          );
        }
      }
      if (ucp.paymentHandlers.length) {
        unknown.push(
          "يعلن الموقع معالجات دفع عبر UCP؛ Connect لا ينفّذ الدفع ولا يخزّن أدواته — الدفع يبقى في مسار JassimAI المعتمد.",
        );
      }
    }
  }

  // ── A2A (optional remote agent) ─────────────────────────────────────────────────────────────
  let a2a: A2aAgentDescription | null = null;
  if (options.enableA2a !== false) {
    try {
      a2a = await discoverA2aAgent(client, origin, policy);
    } catch (error) {
      if (error instanceof ConnectError && /BLOCKED|UNSAFE/.test(error.code)) throw error;
      a2a = null;
    }
    if (a2a) {
      for (const note of a2a.notes) unknown.push(note);
      for (const skill of a2a.skills) {
        capabilities.push({
          key: `a2a.${skill.id}`.slice(0, 64),
          name: skill.name,
          description: skill.description,
          descriptionTrusted: false,
          owner: hostname,
          // Delegation can act. We never label a delegated task READ.
          access: "EXECUTE",
          risk: "MEDIUM",
          inputSchema: {
            type: "object",
            properties: {
              message: { type: "string", maxLength: 4_000, description: "وصف المهمة المسلّمة للوكيل" },
            },
            required: ["message"],
          },
          scopes: ["a2a.delegate"],
          cost: { kind: "UNKNOWN" },
          version: a2a.version,
          digest: digestOf({ card: a2a.cardUrl, skill: skill.id, description: skill.description }),
          verification: "DISCOVERED",
          confidence: skill.injectionSuspected ? 0.45 : 0.8,
          evidence: [a2a.evidence],
          operation: { protocol: "A2A", key: skill.id, skillId: skill.id, endpoint: a2a.url },
          reversible: false,
          providerId: `a2a:${hostname}`,
          sourceEndpointOrTool: `message/send skill=${skill.id}`,
          executionContext: "REMOTE_AGENT",
          financialImpact: financialImpactOf("EXECUTE", `${skill.name} ${skill.description}`),
          idempotency: "KEYED",
          providerVersion: a2a.version,
          discoveryTimestamp: now,
          authorizationStatus: "PENDING",
          lastSuccessfulTest: null,
          state: "DISCOVERED",
        });
      }
    }
  }

  // ── WebMCP (feature-gated, browser bridge only) ─────────────────────────────────────────────
  let webmcp: WebMcpDiscovery | null = null;
  if (options.webmcp) {
    webmcp = await discoverWebMcp(options.webmcp, site.profile.url);
    if (webmcp?.available) {
      for (const tool of webmcp.tools) {
        capabilities.push({
          key: `webmcp.${tool.name.replace(/[^A-Za-z0-9_.-]+/g, "_").toLowerCase()}`.slice(0, 64),
          name: tool.title,
          description: tool.description,
          descriptionTrusted: false,
          owner: hostname,
          access: tool.access,
          risk: tool.risk,
          inputSchema: tool.inputSchema,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          scopes: ["webmcp.execute"],
          cost: { kind: "UNKNOWN" },
          version: "browser",
          digest: tool.digest,
          verification: "DISCOVERED",
          confidence: tool.injectionSuspected ? 0.45 : 0.7,
          evidence: [
            {
              kind: "OBSERVED",
              source: webmcp.pageUrl,
              fetchedAt: now,
              digest: tool.digest,
              note: "أداة مسجّلة عبر WebMCP في جلسة متصفح",
            },
          ],
          operation: { protocol: "WEBMCP", key: tool.name, toolName: tool.name, pageUrl: webmcp.pageUrl },
          reversible: tool.access === "READ",
          providerId: `webmcp:${hostname}`,
          sourceEndpointOrTool: `modelContext.executeTool ${tool.name}`,
          executionContext: "BROWSER_SESSION",
          financialImpact: financialImpactOf(tool.access, `${tool.title} ${tool.description}`),
          idempotency: tool.access === "READ" ? "NONE" : "KEYED",
          providerVersion: "webmcp-preview",
          discoveryTimestamp: now,
          authorizationStatus: "PENDING",
          lastSuccessfulTest: null,
          state: "DISCOVERED",
        });
      }
    }
  } else {
    unknown.push("لم يُفحص WebMCP: لا توجد جلسة متصفح مصرّح بها (الميزة معطّلة بلا جسر متصفح).");
  }

  // ── Controlled browser fallback: only when nothing machine-readable exists ──────────────────
  let browser: BrowserDiscovery | null = null;
  if (!capabilities.length && options.browser && options.browserFallback !== false) {
    browser = await discoverBrowserFallback(options.browser, site.profile.url);
    if (browser?.capabilities.length) {
      for (const draft of browser.capabilities) {
        capabilities.push({
          key: draft.key,
          name: draft.name,
          description: draft.description,
          descriptionTrusted: false,
          owner: hostname,
          access: "READ",
          risk: "LOW",
          inputSchema: draft.inputSchema,
          outputSchema: draft.outputSchema,
          scopes: ["browser.read"],
          cost: { kind: "FREE", note: "قراءة صفحة عامة" },
          version: "browser-fallback",
          digest: draft.digest,
          verification: "DISCOVERED",
          confidence: 0.6,
          evidence: browser.evidence,
          operation: { protocol: "BROWSER", key: draft.key, pageUrl: browser.pageUrl, steps: [] },
          reversible: true,
          providerId: `browser:${hostname}`,
          sourceEndpointOrTool: `page ${browser.pageUrl}`,
          executionContext: "BROWSER_SESSION",
          financialImpact: "NONE",
          idempotency: "NONE",
          providerVersion: "browser-fallback",
          discoveryTimestamp: now,
          authorizationStatus: "PENDING",
          lastSuccessfulTest: null,
          state: "DISCOVERED",
        });
      }
    }
  }

  // ── Deduplicate: same key twice keeps the OpenAPI one (richer, schema-backed) ──────────────
  const byKey = new Map<string, Draft>();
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
  const finalCapabilities = [...byKey.values()].slice(0, 240);

  const observed = finalCapabilities.filter((capability) => capability.evidence.every((item) => item.kind === "OBSERVED")).length;
  const inferred = finalCapabilities.length - observed;

  if (!openapiDocuments.length && !mcpEndpoints.length && !a2a) {
    unknown.push(
      "لم يُعثر على وصف OpenAPI ولا خادم MCP ولا وكيل A2A معلن. لا يستطيع Connect تنفيذ عمليات على هذا الموقع، ويمكن فقط قراءة ما تنشره الصفحة العامة.",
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
  if (ucp) {
    const notRunnable = ucp.declared.filter((capability) => !capability.runnable);
    if (notRunnable.length) {
      unknown.push(`${notRunnable.length} قدرة UCP معلنة بلا نقل قابل للتنفيذ؛ لم تُحوَّل إلى أدوات.`);
    }
  }
  if (browser?.obstacle) unknown.push(browser.note);

  const ownerActions = buildOwnerActions({
    hostname,
    hasMachineInterface: openapiDocuments.length > 0 || mcpEndpoints.length > 0 || Boolean(a2a),
    oauth,
    webmcp,
    browser,
  });

  const primary: Protocol | null = openapiDocuments.length
    ? "OPENAPI"
    : mcpEndpoints.length
      ? "MCP"
      : a2a
        ? "A2A"
        : webmcp?.tools.length
          ? "WEBMCP"
          : browser?.capabilities.length
            ? "BROWSER"
            : null;

  const report: DiscoveryReport = {
    input: rawUrl,
    site: site.profile,
    protocols: {
      openapi: { documents: openapiDocuments, rejected: openapiRejected.slice(0, 10) },
      mcp: { endpoints: mcpEndpoints },
      oauth: {
        authorizationServer: oauth?.server?.authorizationEndpoint ?? null,
        resource: oauth?.resource?.resource ?? null,
        scopes: [...new Set([...(oauth?.server?.scopesSupported ?? []), ...(oauth?.resource?.scopesSupported ?? [])])].slice(0, 40),
        clientRegistration: oauth?.server?.clientIdMetadataDocument
          ? "CLIENT_ID_METADATA_DOCUMENT"
          : oauth?.server?.registrationEndpoint
            ? "DYNAMIC"
            : "PRE_REGISTERED_ONLY",
        registrationEndpoint: oauth?.server?.registrationEndpoint ?? null,
        revocationEndpoint: oauth?.server?.revocationEndpoint ?? null,
      },
      ucp: ucp
        ? {
            profileUrl: ucp.profileUrl,
            version: ucp.version,
            declared: ucp.declared.map((capability) => ({
              name: capability.name,
              version: capability.version,
              transports: [...new Set(ucp!.bindings.map((binding) => binding.transport))],
              runnable: capability.runnable,
            })),
          }
        : null,
      a2a: a2a
        ? {
            agentCardUrl: a2a.cardUrl,
            name: a2a.name,
            version: a2a.version,
            protocolVersion: a2a.protocolVersion,
            skills: a2a.skills.length,
            streaming: a2a.streaming,
          }
        : null,
      webmcp: webmcp ? { pageUrl: webmcp.pageUrl, tools: webmcp.tools.length, available: webmcp.available, note: webmcp.note } : null,
      browser: browser
        ? { pageUrl: browser.pageUrl, available: browser.available, obstacle: browser.obstacle, note: browser.note }
        : null,
    },
    capabilities: finalCapabilities,
    limits: { unknown: [...new Set(unknown)].slice(0, 30), refused: refusal.slice(0, 20), ownerActions },
    trust: { observed, inferred },
    durationMs: Date.now() - started,
  };
  logger.debug("discovery complete", {
    host: hostname,
    capabilities: finalCapabilities.length,
    protocols:
      openapiDocuments.length + mcpEndpoints.length + (a2a ? 1 : 0) + (ucp ? 1 : 0) + (webmcp?.tools.length ?? 0),
    primary,
  });
  return { report, oauth, mcp: mcpServers, a2a, ucp, client };
}

function buildOwnerActions(input: {
  hostname: string;
  hasMachineInterface: boolean;
  oauth: OAuthDiscovery | null;
  webmcp: WebMcpDiscovery | null;
  browser: BrowserDiscovery | null;
}): OwnerAction[] {
  const actions: OwnerAction[] = [];
  if (!input.hasMachineInterface) {
    actions.push({
      provider: input.hostname,
      kind: "NONE",
      detail: "لا واجهة تقنية معلنة؛ لا يوجد ما يُصرّح به. يمكن ربط الموقع لاحقًا إذا نشر واجهة.",
      oneTime: true,
    });
  }
  if (input.hasMachineInterface && !input.oauth?.server) {
    actions.push({
      provider: input.hostname,
      kind: "MERCHANT_AUTHORIZATION",
      detail: "يلزم مفتاح API من لوحة المزوّد (لا يوجد OAuth معلن).",
      oneTime: false,
    });
  }
  if (input.oauth?.server) {
    if (input.oauth.server.clientIdMetadataDocument || input.oauth.server.registrationEndpoint) {
      actions.push({
        provider: input.oauth.server.issuer ?? input.hostname,
        kind: "NONE",
        detail: input.oauth.server.clientIdMetadataDocument
          ? "التسجيل يتم بمستند تعريف عميل يستضيفه Jassim؛ لا يحتاج المالك خطوة."
          : "تسجيل العميل ديناميكي (RFC 7591)؛ لا يحتاج المالك خطوة.",
        oneTime: true,
        ...(input.oauth.server.registrationEndpoint ? { url: input.oauth.server.registrationEndpoint } : {}),
      });
    } else {
      actions.push({
        provider: input.oauth.server.issuer ?? input.hostname,
        kind: "JASSIM_APP_REGISTRATION",
        detail: "يلزم تطبيق Jassim مسجّل مرة واحدة لدى المزوّد (client_id/secret) قبل تفويض التجار.",
        oneTime: true,
      });
    }
  }
  if (input.webmcp?.available && input.webmcp.tools.length) {
    actions.push({
      provider: input.hostname,
      kind: "USER_INTERACTION",
      detail: "أدوات WebMCP تعمل فقط داخل جلسة متصفح يفتحها المالك؛ يلزم إبقاء الصفحة مفتوحة أثناء الاستدعاء.",
      oneTime: false,
    });
  }
  if (input.browser?.obstacle) {
    actions.push({
      provider: input.hostname,
      kind: "USER_INTERACTION",
      detail: input.browser.note,
      oneTime: false,
    });
  }
  return actions.slice(0, 8);
}

function toOpenApiCapability(
  origin: string,
  operation: ParsedOperation,
  evidence: Evidence,
  meta: CapabilityMeta,
): Draft {
  const now = new Date().toISOString();
  const haystack = `${operation.path} ${operation.summary} ${operation.description}`;
  return {
    key: capabilityKey(operation),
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
    providerId: meta.providerId,
    sourceEndpointOrTool: meta.sourceEndpointOrTool,
    executionContext: "SERVER",
    financialImpact: financialImpactOf(operation.access, haystack),
    idempotency: operation.access === "READ" ? "NONE" : "KEYED",
    providerVersion: "v1",
    discoveryTimestamp: now,
    authorizationStatus: "PENDING",
    lastSuccessfulTest: null,
    state: "DISCOVERED",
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

export type { Capability, A2A_CARD_PATHS };
