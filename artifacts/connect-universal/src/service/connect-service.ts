/**
 * The Connect service: the only object the HTTP layer, the consent page and (later) the JassimAI
 * runtime talk to. It wires discovery → connection → grants → credentials → execution, and keeps
 * every step tenant-scoped.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import { createLogger, type Logger } from "../core/logger";
import type { Capability, DiscoveryReport } from "../core/types";
import { discoverSite, type DiscoverOptions } from "../discovery";
import { defaultPolicy, type NetworkPolicy } from "../net/guard";
import { SafeHttpClient } from "../net/client";
import { Store } from "../store/store";
import type { Db } from "../store/db";
import { Vault } from "../vault/vault";
import { CredentialManager } from "../authz/credentials";
import { OAuthManager, type OAuthClientConfig } from "../authz/oauth";
import { AdapterRegistry } from "../adapters";
import { cancelA2aTask } from "../adapters/a2a";
import { ExecutionEngine } from "../exec/engine";
import { requiresUserConsent } from "../authz/policy";
import { ToolRuntime } from "../runtime/tool-runtime";
import { capabilityState } from "../registry/state";
import type { BrowserAutomationBridge, WebMcpBridge } from "../browser/contracts";
import type { OwnerAction } from "../core/types";

export interface ConnectServiceDeps {
  db: Db;
  vault: Vault;
  policy?: NetworkPolicy;
  logger?: Logger;
  /** Test seam: lets the acceptance suite reuse a discovered report. */
  discovery?: (url: string, options: DiscoverOptions) => ReturnType<typeof discoverSite>;
  /** Authorized browser bridges. Without them WebMCP and browser fallback stay off. */
  bridges?: { webmcp?: WebMcpBridge | null; browser?: BrowserAutomationBridge | null };
  features?: { ucp?: boolean; a2a?: boolean; browserFallback?: boolean };
  /** One Jassim application identity per provider, resolved only when the provider allows it. */
  oauthClient?: {
    preRegistered?: { clientId: string; clientSecret?: string };
    /** Public https URL of Jassim's Client ID Metadata Document. */
    metadataDocumentUrl?: string;
    allowDynamicRegistration?: boolean;
  };
}

export interface CreateConnectionInput {
  tenantId: string;
  actorId: string;
  url: string;
  /** Capability keys the owner allows. `"all"` grants everything discovered. */
  grants: string[] | "all" | "none";
  credential?: unknown;
  oauth?: Omit<OAuthClientConfig, "authorizationEndpoint" | "tokenEndpoint">;
  /** Pre-fetched discovery (the HTTP layer offers /discover first). */
  report?: DiscoveryReport;
}

export class ConnectService {
  readonly store: Store;
  readonly vault: Vault;
  readonly policy: NetworkPolicy;
  readonly client: SafeHttpClient;
  readonly credentials: CredentialManager;
  readonly oauth: OAuthManager;
  readonly engine: ExecutionEngine;
  readonly adapters: AdapterRegistry;
  readonly runtime: ToolRuntime;
  readonly bridges: { webmcp: WebMcpBridge | null; browser: BrowserAutomationBridge | null };
  private readonly features: { ucp: boolean; a2a: boolean; browserFallback: boolean };
  private readonly oauthClient: ConnectServiceDeps["oauthClient"];
  private readonly logger: Logger;
  private readonly discovery: (url: string, options: DiscoverOptions) => ReturnType<typeof discoverSite>;

  constructor(deps: ConnectServiceDeps) {
    this.logger = deps.logger ?? createLogger("service");
    this.policy = deps.policy ?? defaultPolicy();
    this.store = new Store(deps.db);
    this.vault = deps.vault;
    this.client = new SafeHttpClient(this.policy, this.logger);
    this.credentials = new CredentialManager(this.store, this.vault);
    this.oauth = new OAuthManager(this.store, this.vault, this.client, this.policy);
    this.bridges = { webmcp: deps.bridges?.webmcp ?? null, browser: deps.bridges?.browser ?? null };
    this.features = {
      ucp: deps.features?.ucp !== false,
      a2a: deps.features?.a2a !== false,
      browserFallback: deps.features?.browserFallback !== false,
    };
    this.oauthClient = deps.oauthClient;
    this.adapters = new AdapterRegistry(this.bridges);
    this.engine = new ExecutionEngine({
      store: this.store,
      credentials: this.credentials,
      oauth: this.oauth,
      client: this.client,
      policy: this.policy,
      logger: this.logger,
      adapters: this.adapters,
    });
    this.runtime = new ToolRuntime({ store: this.store, engine: this.engine });
    this.discovery = deps.discovery ?? ((url, options) => discoverSite(url, options));
  }

  async discover(url: string): Promise<DiscoveryReport> {
    const result = await this.discovery(url, this.discoveryOptions());
    return result.report;
  }

  private discoveryOptions(): DiscoverOptions {
    return {
      policy: this.policy,
      enableUcp: this.features.ucp,
      enableA2a: this.features.a2a,
      browserFallback: this.features.browserFallback,
      ...(this.bridges.webmcp ? { webmcp: this.bridges.webmcp } : {}),
      ...(this.bridges.browser ? { browser: this.bridges.browser } : {}),
    };
  }

  async createConnection(input: CreateConnectionInput) {
    const report = input.report ?? (await this.discover(input.url));
    if (!report.capabilities.length) {
      throw new ConnectError(
        "NO_TECHNICAL_INTERFACE",
        "لم نجد واجهة تقنية معلنة على هذا الموقع؛ لا يمكن إنشاء اتصال قابل للتنفيذ",
        { unknown: report.limits.unknown.slice(0, 5), refused: report.limits.refused.slice(0, 5) },
      );
    }
    const first = report.capabilities[0];
    const endpoint =
      first?.operation.protocol === "A2A" && first.operation.endpoint
        ? first.operation.endpoint
        : first?.operation.protocol === "WEBMCP" || first?.operation.protocol === "BROWSER"
          ? (first.operation.pageUrl ?? new URL(report.site.url).origin)
          : new URL(report.site.url).origin;
    const protocol = first?.operation.protocol ?? "OPENAPI";
    const connection = this.store.insertConnection({
      tenantId: input.tenantId,
      siteUrl: report.site.url,
      hostname: report.site.hostname,
      endpoint,
      protocol,
      platform: report.site.platform,
      discoveryDigest: digestOf({
        openapi: report.protocols.openapi.documents,
        mcp: report.protocols.mcp.endpoints,
        oauth: report.protocols.oauth,
      }),
      report,
      oauth: report.protocols.oauth,
    });

    const capabilities = this.store.replaceCapabilities(input.tenantId, connection.id, report.site.hostname, report.capabilities);
    this.runtime.invalidate(input.tenantId);

    // Default is DENY: only what the owner selected becomes usable.
    const allowAll = input.grants === "all";
    const selected = new Set(allowAll ? capabilities.map((capability) => capability.key) : (input.grants as string[]));
    for (const capability of capabilities) {
      this.store.setGrant(
        input.tenantId,
        connection.id,
        capability.key,
        selected.has(capability.key) ? "GRANTED" : "DENIED",
        input.actorId,
      );
    }

    if (input.credential) this.credentials.seal(input.tenantId, connection.id, input.credential);

    let authorizationUrl: string | null = null;
    if (input.oauth) {
      const authorizationEndpoint = report.protocols.oauth.authorizationServer;
      const tokenEndpoint = await this.discoveredTokenEndpoint(report);
      if (!authorizationEndpoint || !tokenEndpoint) {
        throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا يعلن هذا النظام خادم تفويض OAuth كاملًا");
      }
      const started = await this.oauth.start(input.tenantId, connection.id, input.actorId, {
        ...input.oauth,
        authorizationEndpoint,
        tokenEndpoint,
      });
      authorizationUrl = started.authorizationUrl;
    }

    const probes = await this.probeReads(input.tenantId, connection.id, capabilities);
    this.store.audit({
      tenantId: input.tenantId,
      actorType: "OWNER",
      actorId: input.actorId,
      action: "CONNECTION_CREATED",
      connectionId: connection.id,
      detail: {
        host: connection.hostname,
        protocol,
        capabilities: capabilities.length,
        granted: selected.size,
        probes,
      },
      outcome: "OK",
    });
    return {
      connection: this.publicConnection(connection),
      capabilities: this.listCapabilities(input.tenantId, connection.id),
      verification: probes,
      ...(authorizationUrl ? { authorizationUrl } : {}),
    };
  }

  /**
   * Re-runs discovery for an existing connection. Grants survive; a changed operation digest makes
   * the capability DEGRADED and blocks writes until the owner re-verifies it.
   */
  async refreshConnection(tenantId: string, connectionId: string, actorId: string) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    if (connection.status !== "ACTIVE") throw new ConnectError("CONNECTION_REVOKED", "هذا الاتصال ملغى");
    const report = await this.discover(connection.site_url);
    this.store.replaceCapabilities(tenantId, connectionId, report.site.hostname, report.capabilities);
    const capabilities = this.store.listCapabilities(tenantId, connectionId);
    const probes = await this.probeReads(tenantId, connectionId, capabilities);
    this.runtime.invalidate(tenantId);
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "DISCOVERY_RUN",
      connectionId,
      detail: { host: report.site.hostname, capabilities: report.capabilities.length, refresh: true, probes },
      outcome: "OK",
    });
    return {
      connection: this.publicConnection(this.store.requireConnection(tenantId, connectionId)),
      capabilities: this.listCapabilities(tenantId, connectionId),
      verification: probes,
      discovery: report,
    };
  }

  listConnections(tenantId: string) {
    return this.store.listConnections(tenantId).map((row) => this.publicConnection(row));
  }

  getConnection(tenantId: string, connectionId: string) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    const report = safeReport(connection.report_json);
    return {
      connection: this.publicConnection(connection),
      capabilities: this.listCapabilities(tenantId, connectionId),
      grants: this.store.listGrants(tenantId, connectionId).map((grant) => ({ key: grant.capability_key, status: grant.status })),
      credentials: this.credentials.status(tenantId, connectionId),
      oauth: this.oauth.status(tenantId, connectionId),
      secrets: this.store.listSecrets(tenantId, connectionId).map((secret) => ({ kind: secret.kind, fingerprint: secret.fingerprint })),
      ownerActions: (report?.limits?.ownerActions ?? []) as OwnerAction[],
      protocols: report?.protocols ?? null,
    };
  }

  setGrant(tenantId: string, connectionId: string, capabilityKey: string, granted: boolean, actorId: string) {
    this.store.requireConnection(tenantId, connectionId);
    const capability = this.store.getCapability(tenantId, connectionId, capabilityKey);
    if (!capability) throw new ConnectError("CAPABILITY_NOT_FOUND", "القدرة غير موجودة");
    const grant = this.store.setGrant(tenantId, connectionId, capabilityKey, granted ? "GRANTED" : "DENIED", actorId);
    this.runtime.invalidate(tenantId);
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "GRANT_CHANGED",
      connectionId,
      capabilityKey,
      detail: { status: grant.status },
      outcome: "OK",
    });
    return { capabilityKey, status: grant.status };
  }

  revoke(tenantId: string, connectionId: string, actorId: string) {
    this.store.requireConnection(tenantId, connectionId);
    this.store.revokeConnection(tenantId, connectionId);
    this.runtime.invalidate(tenantId);
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "CONNECTION_REVOKED",
      connectionId,
      outcome: "OK",
    });
    return { connectionId, status: "REVOKED" as const };
  }

  listCapabilities(tenantId: string, connectionId: string) {
    const connection = this.store.getConnection(tenantId, connectionId);
    const oauth = this.oauth.status(tenantId, connectionId);
    return this.store.listCapabilities(tenantId, connectionId).map((capability) => {
      const grant = this.store.getGrant(tenantId, connectionId, capability.key);
      const state = capabilityState({
        capability,
        grant: grant?.status ?? null,
        connectionStatus: connection?.status ?? "REVOKED",
        credentialExpired: oauth.expired && !oauth.connected,
      });
      return {
        id: capability.id,
        capabilityId: `${connectionId}:${capability.key}`,
        key: capability.key,
        name: capability.name,
        description: capability.description,
        access: capability.access,
        risk: capability.risk,
        protocol: capability.operation.protocol,
        scopes: capability.scopes,
        cost: capability.cost,
        verification: capability.verification,
        state: state.state,
        stateReason: state.reason,
        confidence: capability.confidence,
        reversible: capability.reversible,
        inputSchema: capability.inputSchema,
        requiresApproval: requiresUserConsent(capability).required,
        granted: grant?.status === "GRANTED",
        executionContext: capability.executionContext ?? "SERVER",
        financialImpact: capability.financialImpact ?? "NONE",
        providerId: capability.providerId ?? null,
        sourceEndpointOrTool: capability.sourceEndpointOrTool ?? capability.operation.key,
        lastSuccessfulTest: capability.lastSuccessfulTest ?? null,
        discoveryTimestamp: capability.discoveryTimestamp ?? null,
        evidence: capability.evidence,
      };
    });
  }

  /** Legacy search shape; prefer `runtime.search` for pagination and token budgeting. */
  search(tenantId: string, query: string, limit = 10) {
    return this.engine.search(tenantId, query, limit);
  }

  execute(input: Parameters<ExecutionEngine["execute"]>[0]) {
    return this.engine.execute(input);
  }

  requestApproval(input: Parameters<ExecutionEngine["requestApproval"]>[0]) {
    return this.engine.requestApproval(input);
  }

  decideApproval(...args: Parameters<ExecutionEngine["decideApproval"]>) {
    return this.engine.decideApproval(...args);
  }

  sealCredential(tenantId: string, connectionId: string, credential: unknown) {
    this.store.requireConnection(tenantId, connectionId);
    return this.credentials.seal(tenantId, connectionId, credential);
  }

  async startOAuth(
    tenantId: string,
    connectionId: string,
    actorId: string,
    input: Partial<Omit<OAuthClientConfig, "authorizationEndpoint" | "tokenEndpoint">> & { redirectUri: string },
  ) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    const oauth = connection.oauth_json ? (JSON.parse(connection.oauth_json) as DiscoveryReport["protocols"]["oauth"]) : null;
    if (!oauth?.authorizationServer) throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا يعلن هذا النظام خادم تفويض OAuth");
    const tokenEndpoint = await this.discoveredTokenEndpointFromConnection(connection.endpoint, oauth);
    if (!tokenEndpoint) throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا نقطة تبادل رموز معلنة");

    const scopes = input.scopes ?? oauth.scopes ?? [];
    let clientId = input.clientId ?? "";
    let clientSecret = input.clientSecret;
    if (!clientId) {
      if (this.oauthClient?.preRegistered) {
        clientId = this.oauthClient.preRegistered.clientId;
        clientSecret = this.oauthClient.preRegistered.clientSecret;
      } else if (this.oauthClient?.metadataDocumentUrl && oauth.clientRegistration === "CLIENT_ID_METADATA_DOCUMENT") {
        clientId = (await this.oauth.clientIdMetadataDocument(this.oauthClient.metadataDocumentUrl, input.redirectUri)).clientId;
      } else if (oauth.registrationEndpoint && this.oauthClient?.allowDynamicRegistration !== false) {
        const registered = await this.oauth.dynamicRegister(oauth.registrationEndpoint, {
          redirectUri: input.redirectUri,
          scopes,
        });
        clientId = registered.clientId;
        if (registered.clientSecret) clientSecret = registered.clientSecret;
      } else {
        throw new ConnectError(
          "OAUTH_NOT_SUPPORTED",
          "هذا المزوّد يتطلب تطبيق Jassim مسجّلًا مسبقًا (مرة واحدة للمنصة) قبل تفويض التاجر",
          { registrationRequired: true },
        );
      }
    }
    return this.oauth.start(tenantId, connectionId, actorId, {
      authorizationEndpoint: oauth.authorizationServer,
      tokenEndpoint,
      scopes,
      redirectUri: input.redirectUri,
      clientId,
      ...(clientSecret ? { clientSecret } : {}),
      ...(input.revocationEndpoint ?? oauth.revocationEndpoint
        ? { revocationEndpoint: input.revocationEndpoint ?? oauth.revocationEndpoint ?? undefined }
        : {}),
    });
  }

  /** Cancels a delegated A2A task at the remote agent, keeping the task id in the audit trail. */
  async cancelRemoteTask(tenantId: string, connectionId: string, actorId: string, taskId: string) {
    this.store.requireConnection(tenantId, connectionId);
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(taskId)) throw new ConnectError("INVALID_REQUEST", "معرّف مهمة غير صالح");
    // The A2A endpoint is the one the card declared, not the site origin.
    const agentCapability = this.store
      .listCapabilities(tenantId, connectionId)
      .find((capability) => capability.operation.protocol === "A2A" && capability.operation.endpoint);
    if (!agentCapability?.operation.endpoint) throw new ConnectError("INVALID_REQUEST", "هذا الاتصال لا يحتوي وكيل A2A");
    const result = await cancelA2aTask(this.client, agentCapability.operation.endpoint, taskId);
    this.store.audit({
      tenantId,
      actorType: "END_USER",
      actorId,
      action: "EXECUTION_FAILED",
      connectionId,
      detail: { a2aTaskId: taskId, cancelled: result.cancelled, state: result.state },
      outcome: "OK",
    });
    return result;
  }

  async disconnectOAuth(tenantId: string, connectionId: string, actorId: string) {
    this.store.requireConnection(tenantId, connectionId);
    const result = await this.oauth.disconnect(tenantId, connectionId, actorId);
    this.runtime.invalidate(tenantId);
    return result;
  }

  completeOAuth(tenantId: string, connectionId: string, actorId: string, input: { code: string; state: string }) {
    const result = this.oauth.complete(tenantId, connectionId, actorId, input);
    this.runtime.invalidate(tenantId);
    return result;
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────────
  private publicConnection(row: ReturnType<Store["requireConnection"]>) {
    return {
      id: row.id,
      siteUrl: row.site_url,
      hostname: row.hostname,
      endpoint: row.endpoint,
      protocol: row.protocol,
      status: row.status,
      platform: row.platform,
      createdAt: row.created_at,
    };
  }

  /** Reads the token endpoint that discovery observed, from the stored report. */
  private async discoveredTokenEndpoint(report: DiscoveryReport): Promise<string | null> {
    if (!report.protocols.oauth.authorizationServer) return null;
    const metadata = await this.discoveryMetadata(report.site.url);
    return metadata.tokenEndpoint;
  }

  private async discoveredTokenEndpointFromConnection(endpoint: string, oauth: DiscoveryReport["protocols"]["oauth"]) {
    if (!oauth.authorizationServer) return null;
    const metadata = await this.discoveryMetadata(endpoint);
    return metadata.tokenEndpoint;
  }

  /**
   * RFC 8414 metadata is re-read at the moment a grant is needed; the token endpoint is never
   * guessed from the site URL.
   */
  private async discoveryMetadata(baseUrl: string): Promise<{ tokenEndpoint: string | null }> {
    const origin = new URL(baseUrl).origin;
    const candidates = [
      `${origin}/.well-known/oauth-authorization-server`,
      `${origin}/.well-known/openid-configuration`,
    ];
    for (const candidate of candidates) {
      try {
        const response = await this.client.request(candidate, { accept: [/json/i], maxBytes: 256 * 1024 });
        if (response.status !== 200) continue;
        const parsed = JSON.parse(response.text) as Record<string, unknown>;
        if (typeof parsed.token_endpoint === "string") return { tokenEndpoint: parsed.token_endpoint };
      } catch {
        continue;
      }
    }
    return { tokenEndpoint: null };
  }

  /**
   * Proves credentials with at most two harmless reads: the capability is only marked VERIFIED
   * when the provider actually answered a read with 2xx.
   */
  private async probeReads(tenantId: string, connectionId: string, capabilities: Capability[]) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    const probesAllowed = new Set(["OPENAPI", "MCP", "A2A"]);
    const readable = capabilities
      .filter(
        (capability) =>
          capability.access === "READ" &&
          !(capability.inputSchema.required ?? []).length &&
          probesAllowed.has(capability.operation.protocol) &&
          capability.executionContext !== "BROWSER_SESSION" &&
          capability.state !== "UNSUPPORTED",
      )
      .slice(0, 2);
    const results: { key: string; status: number | string; verified: boolean }[] = [];
    for (const capability of readable) {
      const grant = this.store.getGrant(tenantId, connectionId, capability.key);
      if (grant?.status !== "GRANTED") {
        results.push({ key: capability.key, status: "NOT_GRANTED", verified: false });
        continue;
      }
      try {
        const adapter = this.adapters.get(capability.operation.protocol);
        const response = await adapter.invoke(this.client, this.policy, {
          capability,
          endpoint: connection.endpoint,
          args: {},
          headers: {
            ...(await this.oauth.authHeaders(tenantId, connectionId)),
            ...this.credentials.headers(tenantId, connectionId),
          },
        });
        const verified = response.status >= 200 && response.status < 300;
        if (verified) this.store.recordSuccessfulTest(tenantId, connectionId, capability.key);
        results.push({ key: capability.key, status: response.status, verified });
      } catch (error) {
        results.push({ key: capability.key, status: error instanceof ConnectError ? error.code : "ERROR", verified: false });
      }
    }
    const verifiedKeys = results.filter((result) => result.verified).map((result) => result.key);
    for (const key of verifiedKeys) {
      this.store.audit({
        tenantId,
        actorType: "SYSTEM",
        action: "CAPABILITY_VERIFIED",
        connectionId,
        capabilityKey: key,
        outcome: "OK",
      });
    }
    return { probes: results, credentialsProven: verifiedKeys.length > 0 };
  }
}

function safeReport(raw: string): DiscoveryReport | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as DiscoveryReport) : null;
  } catch {
    return null;
  }
}
