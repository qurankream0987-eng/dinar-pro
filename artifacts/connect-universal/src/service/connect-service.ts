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
import { adapterFor } from "../adapters";
import { ExecutionEngine } from "../exec/engine";
import { requiresUserConsent } from "../authz/policy";

export interface ConnectServiceDeps {
  db: Db;
  vault: Vault;
  policy?: NetworkPolicy;
  logger?: Logger;
  /** Test seam: lets the acceptance suite reuse a discovered report. */
  discovery?: (url: string, options: DiscoverOptions) => ReturnType<typeof discoverSite>;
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
    this.engine = new ExecutionEngine({
      store: this.store,
      credentials: this.credentials,
      oauth: this.oauth,
      client: this.client,
      policy: this.policy,
      logger: this.logger,
    });
    this.discovery = deps.discovery ?? ((url, options) => discoverSite(url, options));
  }

  async discover(url: string): Promise<DiscoveryReport> {
    const result = await this.discovery(url, { policy: this.policy });
    return result.report;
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
    const endpoint = new URL(report.site.url).origin;
    const protocol = report.protocols.openapi.documents.length ? "OPENAPI" : "MCP";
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

  listConnections(tenantId: string) {
    return this.store.listConnections(tenantId).map((row) => this.publicConnection(row));
  }

  getConnection(tenantId: string, connectionId: string) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    return {
      connection: this.publicConnection(connection),
      capabilities: this.listCapabilities(tenantId, connectionId),
      grants: this.store.listGrants(tenantId, connectionId).map((grant) => ({ key: grant.capability_key, status: grant.status })),
      credentials: this.credentials.status(tenantId, connectionId),
      oauth: this.oauth.status(tenantId, connectionId),
      secrets: this.store.listSecrets(tenantId, connectionId).map((secret) => ({ kind: secret.kind, fingerprint: secret.fingerprint })),
    };
  }

  setGrant(tenantId: string, connectionId: string, capabilityKey: string, granted: boolean, actorId: string) {
    this.store.requireConnection(tenantId, connectionId);
    const capability = this.store.getCapability(tenantId, connectionId, capabilityKey);
    if (!capability) throw new ConnectError("CAPABILITY_NOT_FOUND", "القدرة غير موجودة");
    const grant = this.store.setGrant(tenantId, connectionId, capabilityKey, granted ? "GRANTED" : "DENIED", actorId);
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
    return this.store.listCapabilities(tenantId, connectionId).map((capability) => {
      const grant = this.store.getGrant(tenantId, connectionId, capability.key);
      return {
        id: capability.id,
        key: capability.key,
        name: capability.name,
        description: capability.description,
        access: capability.access,
        risk: capability.risk,
        scopes: capability.scopes,
        cost: capability.cost,
        verification: capability.verification,
        confidence: capability.confidence,
        reversible: capability.reversible,
        inputSchema: capability.inputSchema,
        requiresApproval: requiresUserConsent(capability).required,
        granted: grant?.status === "GRANTED",
        evidence: capability.evidence,
      };
    });
  }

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

  async startOAuth(tenantId: string, connectionId: string, actorId: string, input: Omit<OAuthClientConfig, "authorizationEndpoint" | "tokenEndpoint">) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    const oauth = connection.oauth_json ? (JSON.parse(connection.oauth_json) as DiscoveryReport["protocols"]["oauth"]) : null;
    if (!oauth?.authorizationServer) throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا يعلن هذا النظام خادم تفويض OAuth");
    const tokenEndpoint = await this.discoveredTokenEndpointFromConnection(connectionHostname(connection), oauth);
    if (!tokenEndpoint) throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا نقطة تبادل رموز معلنة");
    return this.oauth.start(tenantId, connectionId, actorId, {
      ...input,
      authorizationEndpoint: oauth.authorizationServer,
      tokenEndpoint,
    });
  }

  completeOAuth(tenantId: string, connectionId: string, actorId: string, input: { code: string; state: string }) {
    return this.oauth.complete(tenantId, connectionId, actorId, input);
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

  private async discoveredTokenEndpointFromConnection(hostname: string, oauth: DiscoveryReport["protocols"]["oauth"]) {
    if (!oauth.authorizationServer) return null;
    const metadata = await this.discoveryMetadata(`https://${hostname}/`);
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
    const readable = capabilities.filter(
      (capability) => capability.access === "READ" && !(capability.inputSchema.required ?? []).length && capability.operation.protocol === "OPENAPI",
    ).slice(0, 2);
    const results: { key: string; status: number | string; verified: boolean }[] = [];
    for (const capability of readable) {
      const grant = this.store.getGrant(tenantId, connectionId, capability.key);
      if (grant?.status !== "GRANTED") {
        results.push({ key: capability.key, status: "NOT_GRANTED", verified: false });
        continue;
      }
      try {
        const adapter = adapterFor(capability.operation.protocol);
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
        if (verified) this.store.setVerification(tenantId, connectionId, capability.key, "VERIFIED");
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

function connectionHostname(connection: { hostname: string }) {
  return connection.hostname;
}
