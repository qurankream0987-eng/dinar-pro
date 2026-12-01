/**
 * Tenant-scoped repository.
 *
 * Every read and write takes `tenantId` and puts it in the WHERE clause. A row that belongs to
 * another tenant is reported as missing, not as forbidden, so the API cannot be used to probe for
 * other merchants' connections.
 */
import { randomUUID } from "node:crypto";
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import type { Capability, Evidence, JsonSchema, OperationRef, RiskLevel, VerificationStatus, AccessClass } from "../core/types";
import type { Db } from "./db";

export interface ConnectionRow {
  id: string;
  tenant_id: string;
  site_url: string;
  hostname: string;
  endpoint: string;
  protocol: string;
  status: "ACTIVE" | "REVOKED";
  platform: string | null;
  discovery_digest: string;
  report_json: string;
  oauth_json: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface CapabilityRow {
  id: string;
  tenant_id: string;
  connection_id: string;
  protocol?: string | null;
  meta_json?: string | null;
  key: string;
  name: string;
  description: string;
  access: string;
  risk: string;
  input_schema: string;
  output_schema: string | null;
  scopes: string;
  cost: string;
  version: string;
  digest: string;
  verification: string;
  confidence: number;
  evidence: string;
  operation: string;
  reversible: number;
  created_at: string;
  updated_at: string;
}

export interface GrantRow {
  id: string;
  tenant_id: string;
  connection_id: string;
  capability_key: string;
  status: "GRANTED" | "DENIED";
  granted_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApprovalRow {
  id: string;
  tenant_id: string;
  connection_id: string;
  capability_key: string;
  user_id: string;
  args_digest: string;
  summary: string;
  status: "PENDING" | "APPROVED" | "DENIED" | "EXPIRED" | "USED";
  created_at: string;
  expires_at: string;
  decided_at: string | null;
}

export interface ExecutionRow {
  id: string;
  tenant_id: string;
  connection_id: string;
  capability_key: string;
  actor_id: string | null;
  status: string;
  provider_status: number | null;
  verification: string | null;
  error_code: string | null;
  args_digest: string | null;
  idempotency_key: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
}

export interface CapabilitySearchOptions {
  query?: string;
  limit?: number;
  offset?: number;
  connectionId?: string;
  access?: AccessClass;
  protocol?: string;
  grantedOnly?: boolean;
}

export type AuditAction =
  | "TENANT_CREATED"
  | "DISCOVERY_RUN"
  | "CONNECTION_CREATED"
  | "CONNECTION_REVOKED"
  | "GRANT_CHANGED"
  | "CREDENTIAL_SEALED"
  | "CREDENTIAL_ROTATED"
  | "CREDENTIAL_REVOKED"
  | "OAUTH_STARTED"
  | "OAUTH_COMPLETED"
  | "OAUTH_FAILED"
  | "CAPABILITY_VERIFIED"
  | "APPROVAL_REQUESTED"
  | "APPROVAL_DECIDED"
  | "EXECUTION_STARTED"
  | "EXECUTION_REFUSED"
  | "EXECUTION_SUCCEEDED"
  | "EXECUTION_FAILED"
  | "EXECUTION_UNCONFIRMED";

export interface AuditEntry {
  tenantId: string;
  actorType: "OWNER" | "END_USER" | "SYSTEM";
  actorId?: string | null;
  action: AuditAction;
  connectionId?: string | null;
  capabilityKey?: string | null;
  detail?: Record<string, unknown>;
  outcome: "OK" | "REFUSED" | "FAILED";
}

type Row = Record<string, unknown>;

interface CapabilityMeta {
  owner?: string;
  providerId?: string;
  sourceEndpointOrTool?: string;
  financialImpact?: Capability["financialImpact"];
  estimatedCost?: Capability["estimatedCost"];
  idempotency?: Capability["idempotency"];
  providerVersion?: string;
  discoveryTimestamp?: string;
  lastSuccessfulTest?: string | null;
  executionContext?: Capability["executionContext"];
  state?: Capability["state"];
  stateReason?: string;
}

function parseMeta(raw: string | null | undefined): CapabilityMeta {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as CapabilityMeta) : {};
  } catch {
    return {};
  }
}

export function toCapability(row: CapabilityRow): Capability {
  const meta = parseMeta(row.meta_json);
  return {
    id: row.id,
    connectionId: row.connection_id,
    siteId: row.connection_id,
    key: row.key,
    name: row.name,
    description: row.description,
    descriptionTrusted: false,
    owner: meta.owner ?? "",
    access: row.access as AccessClass,
    risk: row.risk as RiskLevel,
    inputSchema: JSON.parse(row.input_schema) as JsonSchema,
    ...(row.output_schema ? { outputSchema: JSON.parse(row.output_schema) as JsonSchema } : {}),
    scopes: JSON.parse(row.scopes) as string[],
    cost: JSON.parse(row.cost) as Capability["cost"],
    version: row.version,
    digest: row.digest,
    verification: row.verification as VerificationStatus,
    confidence: row.confidence,
    evidence: JSON.parse(row.evidence) as Evidence[],
    operation: JSON.parse(row.operation) as OperationRef,
    reversible: row.reversible === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(meta.providerId ? { providerId: meta.providerId } : {}),
    ...(meta.sourceEndpointOrTool ? { sourceEndpointOrTool: meta.sourceEndpointOrTool } : {}),
    ...(meta.financialImpact ? { financialImpact: meta.financialImpact } : {}),
    ...(meta.estimatedCost ? { estimatedCost: meta.estimatedCost } : {}),
    ...(meta.idempotency ? { idempotency: meta.idempotency } : {}),
    ...(meta.providerVersion ? { providerVersion: meta.providerVersion } : {}),
    ...(meta.discoveryTimestamp ? { discoveryTimestamp: meta.discoveryTimestamp } : {}),
    ...(meta.lastSuccessfulTest !== undefined ? { lastSuccessfulTest: meta.lastSuccessfulTest } : {}),
    ...(meta.executionContext ? { executionContext: meta.executionContext } : {}),
    ...(meta.state ? { state: meta.state } : {}),
    ...(meta.stateReason ? { stateReason: meta.stateReason } : {}),
  };
}

function metaFor(
  capability: Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">,
  owner: string,
  now: string,
  priorLastTest: string | null,
): string {
  const meta: CapabilityMeta = {
    owner,
    providerId: capability.providerId ?? `web:${owner}`,
    sourceEndpointOrTool: capability.sourceEndpointOrTool ?? capability.operation.key,
    financialImpact: capability.financialImpact ?? "NONE",
    estimatedCost: capability.estimatedCost ?? null,
    idempotency: capability.idempotency ?? (capability.access === "READ" ? "NONE" : "UNKNOWN"),
    providerVersion: capability.providerVersion ?? capability.version,
    discoveryTimestamp: capability.discoveryTimestamp ?? now,
    lastSuccessfulTest: capability.lastSuccessfulTest ?? priorLastTest,
    executionContext: capability.executionContext ?? "SERVER",
    ...(capability.state ? { state: capability.state } : {}),
    ...(capability.stateReason ? { stateReason: capability.stateReason } : {}),
  };
  return JSON.stringify(meta);
}

export class Store {
  constructor(readonly db: Db) {}

  // ── tenants ─────────────────────────────────────────────────────────────────────────────────
  createTenant(name: string): { id: string; name: string } {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)")
      .run(id, name.slice(0, 120), new Date().toISOString());
    return { id, name };
  }

  getTenant(id: string): { id: string; name: string } | null {
    const row = this.db.prepare("SELECT id, name FROM tenants WHERE id = ?").get(id) as { id: string; name: string } | null;
    return row ?? null;
  }

  // ── connections ────────────────────────────────────────────────────────────────────────────
  insertConnection(input: {
    tenantId: string;
    siteUrl: string;
    hostname: string;
    endpoint: string;
    protocol: string;
    platform: string | null;
    discoveryDigest: string;
    report: unknown;
    oauth?: unknown;
  }): ConnectionRow {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO connections (id, tenant_id, site_url, hostname, endpoint, protocol, status, platform,
          discovery_digest, report_json, oauth_json, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.tenantId,
        input.siteUrl,
        input.hostname,
        input.endpoint,
        input.protocol,
        input.platform,
        input.discoveryDigest,
        JSON.stringify(input.report),
        input.oauth ? JSON.stringify(input.oauth) : null,
        now,
      );
    return this.getConnection(input.tenantId, id)!;
  }

  getConnection(tenantId: string, id: string): ConnectionRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM connections WHERE id = ? AND tenant_id = ?")
        .get(id, tenantId) as ConnectionRow | null) ?? null
    );
  }

  requireConnection(tenantId: string, id: string): ConnectionRow {
    const row = this.getConnection(tenantId, id);
    if (!row) throw new ConnectError("CONNECTION_NOT_FOUND", "الاتصال غير موجود");
    return row;
  }

  listConnections(tenantId: string): ConnectionRow[] {
    return this.db
      .prepare("SELECT * FROM connections WHERE tenant_id = ? ORDER BY created_at DESC")
      .all(tenantId) as ConnectionRow[];
  }

  findConnectionByHost(tenantId: string, hostname: string): ConnectionRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM connections WHERE tenant_id = ? AND hostname = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1")
        .get(tenantId, hostname) as ConnectionRow | null) ?? null
    );
  }

  revokeConnection(tenantId: string, id: string): void {
    const now = new Date().toISOString();
    const result = this.db
      .prepare("UPDATE connections SET status = 'REVOKED', revoked_at = ? WHERE id = ? AND tenant_id = ?")
      .run(now, id, tenantId);
    if (result.changes === 0) throw new ConnectError("CONNECTION_NOT_FOUND", "الاتصال غير موجود");
    this.db.prepare("UPDATE secrets SET revoked_at = ? WHERE connection_id = ? AND tenant_id = ? AND revoked_at IS NULL").run(now, id, tenantId);
    this.db
      .prepare("UPDATE grants SET status = 'DENIED', updated_at = ? WHERE connection_id = ? AND tenant_id = ?")
      .run(now, id, tenantId);
  }

  // ── capabilities ───────────────────────────────────────────────────────────────────────────
  replaceCapabilities(
    tenantId: string,
    connectionId: string,
    owner: string,
    capabilities: Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">[],
  ): Capability[] {
    const now = new Date().toISOString();
    const keep = new Set(capabilities.map((capability) => capability.key));
    const existing = this.db
      .prepare("SELECT key FROM capabilities WHERE connection_id = ? AND tenant_id = ?")
      .all(connectionId, tenantId) as { key: string }[];
    for (const row of existing) {
      if (!keep.has(row.key)) {
        this.db.prepare("DELETE FROM capabilities WHERE connection_id = ? AND tenant_id = ? AND key = ?").run(connectionId, tenantId, row.key);
        this.db.prepare("DELETE FROM grants WHERE connection_id = ? AND tenant_id = ? AND capability_key = ?").run(connectionId, tenantId, row.key);
      }
    }
    for (const capability of capabilities) {
      const prior = this.db
        .prepare("SELECT * FROM capabilities WHERE connection_id = ? AND tenant_id = ? AND key = ?")
        .get(connectionId, tenantId, capability.key) as CapabilityRow | null;
      if (prior) {
        // A changed operation digest means the provider's description moved under us.
        const verification = prior.digest === capability.digest ? prior.verification : "STALE";
        const priorMeta = parseMeta(prior.meta_json);
        const priorTest = prior.digest === capability.digest ? (priorMeta.lastSuccessfulTest ?? null) : null;
        this.db
          .prepare(
            `UPDATE capabilities SET name = ?, description = ?, access = ?, risk = ?, input_schema = ?, output_schema = ?,
               scopes = ?, cost = ?, version = ?, digest = ?, verification = ?, confidence = ?, evidence = ?,
               operation = ?, reversible = ?, protocol = ?, meta_json = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`,
          )
          .run(
            capability.name,
            capability.description,
            capability.access,
            capability.risk,
            JSON.stringify(capability.inputSchema),
            capability.outputSchema ? JSON.stringify(capability.outputSchema) : null,
            JSON.stringify(capability.scopes),
            JSON.stringify(capability.cost),
            capability.version,
            capability.digest,
            verification,
            capability.confidence,
            JSON.stringify(capability.evidence),
            JSON.stringify(capability.operation),
            capability.reversible ? 1 : 0,
            capability.operation.protocol,
            metaFor(capability, owner, now, verification === "STALE" ? null : priorTest),
            now,
            prior.id,
            tenantId,
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO capabilities (id, tenant_id, connection_id, key, name, description, access, risk,
               input_schema, output_schema, scopes, cost, version, digest, verification, confidence,
               evidence, operation, reversible, protocol, meta_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            tenantId,
            connectionId,
            capability.key,
            capability.name,
            capability.description,
            capability.access,
            capability.risk,
            JSON.stringify(capability.inputSchema),
            capability.outputSchema ? JSON.stringify(capability.outputSchema) : null,
            JSON.stringify(capability.scopes),
            JSON.stringify(capability.cost),
            capability.version,
            capability.digest,
            capability.verification,
            capability.confidence,
            JSON.stringify(capability.evidence),
            JSON.stringify(capability.operation),
            capability.reversible ? 1 : 0,
            capability.operation.protocol,
            metaFor(capability, owner, now, capability.lastSuccessfulTest ?? null),
            now,
            now,
          );
      }
    }
    return this.listCapabilities(tenantId, connectionId);
  }

  listCapabilities(tenantId: string, connectionId?: string): Capability[] {
    const rows = connectionId
      ? (this.db
          .prepare("SELECT * FROM capabilities WHERE tenant_id = ? AND connection_id = ? ORDER BY key")
          .all(tenantId, connectionId) as CapabilityRow[])
      : (this.db
          .prepare("SELECT * FROM capabilities WHERE tenant_id = ? ORDER BY connection_id, key")
          .all(tenantId) as CapabilityRow[]);
    return rows.map(toCapability);
  }

  getCapability(tenantId: string, connectionId: string, key: string): Capability | null {
    const row = this.db
      .prepare("SELECT * FROM capabilities WHERE tenant_id = ? AND connection_id = ? AND key = ?")
      .get(tenantId, connectionId, key) as CapabilityRow | null;
    return row ? toCapability(row) : null;
  }

  setVerification(tenantId: string, connectionId: string, key: string, status: VerificationStatus): void {
    this.db
      .prepare("UPDATE capabilities SET verification = ?, updated_at = ? WHERE tenant_id = ? AND connection_id = ? AND key = ?")
      .run(status, new Date().toISOString(), tenantId, connectionId, key);
  }

  /**
   * Registry search: tenant-scoped, filtered, permission-annotated and paginated.
   *
   * Ordering is deterministic (granted first, then exact key, key prefix, name, description, then
   * key) so an offset cursor is stable while the registry does not change. Relevance is a plain
   * ranking, not a vector search: a claim of semantic matching would need an embedding model this
   * package deliberately does not embed.
   */
  searchCapabilitiesPage(tenantId: string, options: CapabilitySearchOptions = {}): {
    items: (Capability & { granted: boolean })[];
    total: number;
  } {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const offset = Math.max(options.offset ?? 0, 0);
    const query = (options.query ?? "").trim().toLowerCase().slice(0, 120);
    const term = `%${query.replace(/[%_]/g, "")}%`;
    const exact = query;
    const prefix = `${query.replace(/[%_]/g, "")}%`;
    const filters: string[] = ["c.tenant_id = ?"];
    const params: (string | number)[] = [tenantId];
    if (query) {
      filters.push("lower(c.key || ' ' || c.name || ' ' || c.description) LIKE ?");
      params.push(term);
    }
    if (options.connectionId) {
      filters.push("c.connection_id = ?");
      params.push(options.connectionId);
    }
    if (options.access) {
      filters.push("c.access = ?");
      params.push(options.access);
    }
    if (options.protocol) {
      filters.push("c.protocol = ?");
      params.push(options.protocol);
    }
    if (options.grantedOnly) filters.push("g.status = 'GRANTED'");
    const where = filters.join(" AND ");
    const totalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM capabilities c
         LEFT JOIN grants g ON g.connection_id = c.connection_id AND g.capability_key = c.key AND g.tenant_id = c.tenant_id
         WHERE ${where}`,
      )
      .get(...params) as { n: number };
    const rows = this.db
      .prepare(
        `SELECT c.*, CASE WHEN g.status = 'GRANTED' THEN 1 ELSE 0 END AS granted
         FROM capabilities c
         LEFT JOIN grants g ON g.connection_id = c.connection_id AND g.capability_key = c.key AND g.tenant_id = c.tenant_id
         WHERE ${where}
         ORDER BY granted DESC,
           CASE WHEN lower(c.key) = ? THEN 0 WHEN lower(c.key) LIKE ? THEN 1 WHEN lower(c.name) LIKE ? THEN 2 ELSE 3 END,
           c.key
         LIMIT ? OFFSET ?`,
      )
      .all(...params, exact, prefix, term, limit, offset) as (CapabilityRow & { granted: number })[];
    return { items: rows.map((row) => ({ ...toCapability(row), granted: row.granted === 1 })), total: totalRow?.n ?? 0 };
  }

  /** Backwards-compatible wrapper used by the execution engine and older routes. */
  searchCapabilities(tenantId: string, query: string, limitOrOptions: number | CapabilitySearchOptions = 20): (Capability & { granted: boolean })[] {
    const options: CapabilitySearchOptions =
      typeof limitOrOptions === "number" ? { query, limit: limitOrOptions } : { query, ...limitOrOptions };
    return this.searchCapabilitiesPage(tenantId, options).items;
  }

  /** A digest of the tenant's registry as the model currently sees it. */
  registryRevision(tenantId: string): string {
    const caps = this.db
      .prepare("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM capabilities WHERE tenant_id = ?")
      .get(tenantId) as { n: number; u: string };
    const grants = this.db
      .prepare("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM grants WHERE tenant_id = ?")
      .get(tenantId) as { n: number; u: string };
    return digestOf([caps?.n ?? 0, caps?.u ?? "", grants?.n ?? 0, grants?.u ?? ""]);
  }

  /** Records a real, provider-confirmed test. Never called on a mere 2xx write. */
  recordSuccessfulTest(tenantId: string, connectionId: string, key: string, at = new Date().toISOString()): void {
    const row = this.db
      .prepare("SELECT * FROM capabilities WHERE tenant_id = ? AND connection_id = ? AND key = ?")
      .get(tenantId, connectionId, key) as CapabilityRow | null;
    if (!row) return;
    const meta = { ...parseMeta(row.meta_json), lastSuccessfulTest: at };
    this.db
      .prepare("UPDATE capabilities SET verification = 'VERIFIED', meta_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
      .run(JSON.stringify(meta), new Date().toISOString(), row.id, tenantId);
  }

  // ── grants ─────────────────────────────────────────────────────────────────────────────────
  setGrant(tenantId: string, connectionId: string, capabilityKey: string, status: "GRANTED" | "DENIED", grantedBy: string): GrantRow {
    const existing = this.db
      .prepare("SELECT * FROM grants WHERE connection_id = ? AND capability_key = ? AND tenant_id = ?")
      .get(connectionId, capabilityKey, tenantId) as GrantRow | null;
    const now = new Date().toISOString();
    if (existing) {
      this.db
        .prepare("UPDATE grants SET status = ?, granted_by = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
        .run(status, grantedBy, now, existing.id, tenantId);
      return this.db.prepare("SELECT * FROM grants WHERE id = ?").get(existing.id) as GrantRow;
    }
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO grants (id, tenant_id, connection_id, capability_key, status, granted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, tenantId, connectionId, capabilityKey, status, grantedBy, now, now);
    return this.db.prepare("SELECT * FROM grants WHERE id = ?").get(id) as GrantRow;
  }

  getGrant(tenantId: string, connectionId: string, capabilityKey: string): GrantRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM grants WHERE tenant_id = ? AND connection_id = ? AND capability_key = ?")
        .get(tenantId, connectionId, capabilityKey) as GrantRow | null) ?? null
    );
  }

  listGrants(tenantId: string, connectionId: string): GrantRow[] {
    return this.db
      .prepare("SELECT * FROM grants WHERE tenant_id = ? AND connection_id = ? ORDER BY capability_key")
      .all(tenantId, connectionId) as GrantRow[];
  }

  // ── secrets ────────────────────────────────────────────────────────────────────────────────
  saveSecret(tenantId: string, connectionId: string, kind: string, ciphertext: string, fingerprintValue: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE secrets SET revoked_at = ? WHERE connection_id = ? AND tenant_id = ? AND kind = ? AND revoked_at IS NULL")
      .run(now, connectionId, tenantId, kind);
    this.db
      .prepare("INSERT INTO secrets (id, tenant_id, connection_id, kind, ciphertext, fingerprint, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")
      .run(randomUUID(), tenantId, connectionId, kind, ciphertext, fingerprintValue, now);
  }

  getSecretRow(tenantId: string, connectionId: string, kind: string): { ciphertext: string; fingerprint: string } | null {
    const row = this.db
      .prepare(
        "SELECT ciphertext, fingerprint FROM secrets WHERE tenant_id = ? AND connection_id = ? AND kind = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
      )
      .get(tenantId, connectionId, kind) as { ciphertext: string; fingerprint: string } | null;
    return row ?? null;
  }

  listSecrets(tenantId: string, connectionId: string): { kind: string; fingerprint: string; created_at: string }[] {
    return this.db
      .prepare("SELECT kind, fingerprint, created_at FROM secrets WHERE tenant_id = ? AND connection_id = ? AND revoked_at IS NULL")
      .all(tenantId, connectionId) as { kind: string; fingerprint: string; created_at: string }[];
  }

  // ── approvals (end-user consent for sensitive operations) ──────────────────────────────────
  createApproval(input: {
    tenantId: string;
    connectionId: string;
    capabilityKey: string;
    userId: string;
    argsDigest: string;
    summary: string;
    ttlSeconds?: number;
  }): ApprovalRow {
    const id = randomUUID();
    const now = new Date();
    const expires = new Date(now.getTime() + (input.ttlSeconds ?? 300) * 1000);
    this.db
      .prepare(
        `INSERT INTO approvals (id, tenant_id, connection_id, capability_key, user_id, args_digest, summary, status, created_at, expires_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, NULL)`,
      )
      .run(
        id,
        input.tenantId,
        input.connectionId,
        input.capabilityKey,
        input.userId,
        input.argsDigest,
        input.summary.slice(0, 500),
        now.toISOString(),
        expires.toISOString(),
      );
    return this.getApproval(input.tenantId, id)!;
  }

  getApproval(tenantId: string, id: string): ApprovalRow | null {
    return (this.db.prepare("SELECT * FROM approvals WHERE id = ? AND tenant_id = ?").get(id, tenantId) as ApprovalRow | null) ?? null;
  }

  decideApproval(tenantId: string, id: string, userId: string, decision: "APPROVED" | "DENIED"): ApprovalRow {
    const row = this.getApproval(tenantId, id);
    if (!row) throw new ConnectError("CONSENT_INVALID", "الموافقة غير موجودة");
    if (row.user_id !== userId) throw new ConnectError("CONSENT_INVALID", "الموافقة تخص مستخدمًا آخر");
    if (row.status !== "PENDING") throw new ConnectError("CONSENT_INVALID", "الموافقة لم تعد معلّقة");
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare("UPDATE approvals SET status = 'EXPIRED' WHERE id = ?").run(id);
      throw new ConnectError("CONSENT_INVALID", "انتهت صلاحية طلب الموافقة");
    }
    this.db
      .prepare("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND tenant_id = ?")
      .run(decision, new Date().toISOString(), id, tenantId);
    return this.getApproval(tenantId, id)!;
  }

  /** Consumes an approved request exactly once. */
  consumeApproval(tenantId: string, id: string, capabilityKey: string, argsDigest: string): void {
    const row = this.getApproval(tenantId, id);
    if (!row || row.status !== "APPROVED") throw new ConnectError("CONSENT_REQUIRED", "يلزم تأكيد المستخدم لهذه العملية");
    if (row.capability_key !== capabilityKey || row.args_digest !== argsDigest) {
      throw new ConnectError("CONSENT_INVALID", "تغيّرت العملية بعد الموافقة؛ أعد الطلب");
    }
    if (Date.parse(row.expires_at) <= Date.now()) throw new ConnectError("CONSENT_INVALID", "انتهت صلاحية الموافقة");
    const result = this.db
      .prepare("UPDATE approvals SET status = 'USED' WHERE id = ? AND tenant_id = ? AND status = 'APPROVED'")
      .run(id, tenantId);
    if (result.changes !== 1) throw new ConnectError("CONSENT_INVALID", "الموافقة مستخدمة من قبل");
  }

  // ── executions & idempotency ───────────────────────────────────────────────────────────────
  startExecution(input: {
    tenantId: string;
    connectionId: string;
    capabilityKey: string;
    actorId: string | null;
    argsDigest: string;
    idempotencyKey: string | null;
  }): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO executions (id, tenant_id, connection_id, capability_key, actor_id, status, provider_status, verification,
           error_code, args_digest, idempotency_key, started_at, finished_at, duration_ms)
         VALUES (?, ?, ?, ?, ?, 'RUNNING', NULL, NULL, NULL, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        id,
        input.tenantId,
        input.connectionId,
        input.capabilityKey,
        input.actorId,
        input.argsDigest,
        input.idempotencyKey,
        new Date().toISOString(),
      );
    return id;
  }

  finishExecution(input: {
    id: string;
    status: string;
    providerStatus?: number | null;
    verification?: string | null;
    errorCode?: string | null;
    durationMs: number;
  }): void {
    this.db
      .prepare(
        "UPDATE executions SET status = ?, provider_status = ?, verification = ?, error_code = ?, finished_at = ?, duration_ms = ? WHERE id = ?",
      )
      .run(
        input.status,
        input.providerStatus ?? null,
        input.verification ?? null,
        input.errorCode ?? null,
        new Date().toISOString(),
        Math.max(0, Math.round(input.durationMs)),
        input.id,
      );
  }

  getIdempotent(tenantId: string, key: string): { capability_key: string; args_digest: string; execution_id: string; response: string } | null {
    return (
      (this.db
        .prepare("SELECT capability_key, args_digest, execution_id, response FROM idempotency WHERE tenant_id = ? AND key = ?")
        .get(tenantId, key) as { capability_key: string; args_digest: string; execution_id: string; response: string } | null) ?? null
    );
  }

  putIdempotent(tenantId: string, key: string, capabilityKey: string, argsDigest: string, executionId: string, response: unknown): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO idempotency (tenant_id, key, capability_key, args_digest, execution_id, response, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(tenantId, key, capabilityKey, argsDigest, executionId, JSON.stringify(response), new Date().toISOString());
  }

  listExecutions(tenantId: string, limit = 50): ExecutionRow[] {
    return this.db
      .prepare("SELECT * FROM executions WHERE tenant_id = ? ORDER BY started_at DESC LIMIT ?")
      .all(tenantId, Math.min(limit, 200)) as ExecutionRow[];
  }

  // ── audit ──────────────────────────────────────────────────────────────────────────────────
  audit(entry: AuditEntry): void {
    this.db
      .prepare(
        "INSERT INTO audit (id, at, tenant_id, actor_type, actor_id, action, connection_id, capability_key, detail, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        randomUUID(),
        new Date().toISOString(),
        entry.tenantId,
        entry.actorType,
        entry.actorId ?? null,
        entry.action,
        entry.connectionId ?? null,
        entry.capabilityKey ?? null,
        JSON.stringify(entry.detail ?? {}),
        entry.outcome,
      );
  }

  listAudit(tenantId: string, limit = 100): Row[] {
    return this.db
      .prepare("SELECT * FROM audit WHERE tenant_id = ? ORDER BY at DESC LIMIT ?")
      .all(tenantId, Math.min(limit, 300)) as Row[];
  }

  // ── rate limiting (fixed window, tenant scoped) ───────────────────────────────────────────
  consumeRateLimit(key: string, limit: number, windowSeconds: number): { allowed: boolean; retryAfter: number } {
    const windowStart = Math.floor(Date.now() / (windowSeconds * 1000)) * windowSeconds;
    this.db
      .prepare("DELETE FROM rate_limits WHERE window_start < ?")
      .run(windowStart - windowSeconds * 3);
    const row = this.db
      .prepare("INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1 RETURNING count")
      .get(key, windowStart) as { count: number } | null;
    const count = row?.count ?? 1;
    return {
      allowed: count <= limit,
      retryAfter: (windowStart + windowSeconds) * 1000 - Date.now(),
    };
  }
}
