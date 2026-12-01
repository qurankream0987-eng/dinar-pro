/**
 * Dynamic Execution Engine.
 *
 *   1 understand → 2 search the registry → 3 pick the tenant's connection → 4 load only the
 *   capability needed → 5 check grant, credential, cost and freshness → 6 ask the person when the
 *   operation is sensitive → 7 execute → 8 verify against the provider → 9 record → 10 return.
 *
 * "The request was accepted" is never the result: a write is only reported as succeeded once the
 * provider's own read endpoint confirms it, or it is reported honestly as unconfirmed.
 */
import { randomUUID } from "node:crypto";
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import { createLogger, type Logger } from "../core/logger";
import type { Capability } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import type { NetworkPolicy } from "../net/guard";
import type { Store } from "../store/store";
import { CredentialManager } from "../authz/credentials";
import { describeCapabilityForApproval, requiresUserConsent } from "../authz/policy";
import { AdapterRegistry } from "../adapters";
import { conforms, validateArguments } from "../discovery/schema";
import { assertExecutionAllowed, capabilityState, type CapabilityStateResult } from "../registry/state";

export interface ExecutionDeps {
  store: Store;
  credentials: CredentialManager;
  /** Optional OAuth grant provider; its bearer token is merged under any sealed API key. */
  oauth?: {
    authHeaders(tenantId: string, connectionId: string): Promise<Record<string, string>>;
    status?(tenantId: string, connectionId: string): { connected: boolean; expired: boolean };
  };
  client: SafeHttpClient;
  policy: NetworkPolicy;
  logger?: Logger;
  /** Protocol adapters, including the browser bridges for this service instance. */
  adapters?: AdapterRegistry;
}

export interface ExecutionInput {
  tenantId: string;
  /** The signed-in Jassim user the assistant is acting for. */
  actorId: string;
  connectionId: string;
  capabilityKey: string;
  args: Record<string, unknown>;
  /** Required for operations that need the person's explicit approval. */
  approvalId?: string;
  idempotencyKey?: string;
  /** Cancels the provider call; a write cancelled in flight is not reported as success. */
  signal?: AbortSignal;
}

export interface Verification {
  strategy: "RESPONSE_SCHEMA" | "READ_BACK" | "NONE";
  confirmed: boolean;
  detail?: string;
}

export interface ExecutionOutcome {
  executionId: string;
  capabilityKey: string;
  connectionId: string;
  status: "EXECUTED" | "EXECUTED_UNCONFIRMED";
  /** Derived capability state at execution time, for the model and the audit trail. */
  capabilityState?: string;
  providerStatus: number;
  /** Provider data, explicitly marked as untrusted input for the model. */
  result: { source: "PROVIDER"; trusted: false; data: unknown };
  verification: Verification;
  access: Capability["access"];
  replayed: boolean;
  durationMs: number;
}

const RATE_LIMIT_PER_CAPABILITY = 30;
const RATE_LIMIT_PER_TENANT = 300;

export class ExecutionEngine {
  private readonly logger: Logger;

  constructor(private readonly deps: ExecutionDeps) {
    this.logger = deps.logger ?? createLogger("execution");
  }

  /** Step 2–3 of the loop: what can this tenant actually use for a query? */
  search(tenantId: string, query: string, limit = 10) {
    return this.deps.store.searchCapabilities(tenantId, query, limit).map((capability) => {
      const connection = this.deps.store.getConnection(tenantId, capability.connectionId);
      const state = this.stateOf(tenantId, capability, connection?.status ?? "REVOKED");
      return {
        capabilityId: `${capability.connectionId}:${capability.key}`,
        connectionId: capability.connectionId,
        key: capability.key,
        name: capability.name,
        description: capability.description,
        access: capability.access,
        risk: capability.risk,
        owner: capability.owner,
        granted: capability.granted,
        requiresApproval: requiresUserConsent(capability).required,
        fresh: state.state !== "DEGRADED" && state.state !== "EXPIRED",
        state: state.state,
        stateReason: state.reason,
        executionContext: capability.executionContext ?? "SERVER",
        financialImpact: capability.financialImpact ?? "NONE",
        cost: capability.cost,
      };
    });
  }

  async requestApproval(input: {
    tenantId: string;
    actorId: string;
    connectionId: string;
    capabilityKey: string;
    args: Record<string, unknown>;
  }) {
    const { capability, connection } = this.load(input.tenantId, input.connectionId, input.capabilityKey);
    validateArguments(capability.inputSchema, input.args);
    this.assertGranted(input.tenantId, connection.id, capability);
    if (capability.verification === "STALE") {
      throw new ConnectError("CAPABILITY_STALE", "تغيّر وصف هذه العملية لدى المزوّد؛ يلزم إعادة الفحص");
    }
    const state = this.stateOf(input.tenantId, capability, connection.status);
    if (state.state === "UNSUPPORTED" || state.state === "REVOKED" || state.state === "EXPIRED") {
      throw this.stateError(state);
    }
    const argsDigest = digestOf(input.args);
    const approval = this.deps.store.createApproval({
      tenantId: input.tenantId,
      connectionId: connection.id,
      capabilityKey: capability.key,
      userId: input.actorId,
      argsDigest,
      summary: describeCapabilityForApproval(capability, connection.hostname),
    });
    this.deps.store.audit({
      tenantId: input.tenantId,
      actorType: "END_USER",
      actorId: input.actorId,
      action: "APPROVAL_REQUESTED",
      connectionId: connection.id,
      capabilityKey: capability.key,
      detail: { approvalId: approval.id, access: capability.access, risk: capability.risk },
      outcome: "OK",
    });
    return {
      approvalId: approval.id,
      summary: approval.summary,
      argumentsDigest: argsDigest,
      expiresAt: approval.expires_at,
      capability: {
        key: capability.key,
        name: capability.name,
        access: capability.access,
        risk: capability.risk,
        cost: capability.cost,
      },
    };
  }

  decideApproval(tenantId: string, approvalId: string, userId: string, decision: "APPROVED" | "DENIED") {
    const approval = this.deps.store.decideApproval(tenantId, approvalId, userId, decision);
    this.deps.store.audit({
      tenantId,
      actorType: "END_USER",
      actorId: userId,
      action: "APPROVAL_DECIDED",
      connectionId: approval.connection_id,
      capabilityKey: approval.capability_key,
      detail: { approvalId, decision },
      outcome: decision === "APPROVED" ? "OK" : "REFUSED",
    });
    return { approvalId, status: approval.status };
  }

  async execute(input: ExecutionInput): Promise<ExecutionOutcome> {
    const started = Date.now();
    const { store, credentials, client, policy } = this.deps;

    const tenantLimit = store.consumeRateLimit(`tenant:${input.tenantId}`, RATE_LIMIT_PER_TENANT, 60);
    if (!tenantLimit.allowed) throw new ConnectError("RATE_LIMITED", "طلبات كثيرة على مستوى الحساب؛ حاول لاحقًا");
    const capabilityLimit = store.consumeRateLimit(`cap:${input.tenantId}:${input.connectionId}:${input.capabilityKey}`, RATE_LIMIT_PER_CAPABILITY, 60);
    if (!capabilityLimit.allowed) throw new ConnectError("RATE_LIMITED", "طلبات كثيرة على هذه القدرة؛ حاول لاحقًا");

    let connection;
    let capability: Capability;
    try {
      const loaded = this.load(input.tenantId, input.connectionId, input.capabilityKey);
      connection = loaded.connection;
      capability = loaded.capability;
      validateArguments(capability.inputSchema, input.args);
      this.assertGranted(input.tenantId, connection.id, capability);
    } catch (error) {
      this.refuse(input, error);
      throw error;
    }

    // A changed provider contract makes the grant untrustworthy for *every* access class, reads
    // included: the operation may now mean something else. Re-discovery is required.
    if (capability.verification === "STALE") {
      const error = new ConnectError("CAPABILITY_STALE", "تغيّر وصف هذه العملية لدى المزوّد؛ يلزم إعادة الفحص والموافقة");
      this.refuse(input, error);
      throw error;
    }
    const state = this.stateOf(input.tenantId, capability, connection.status);
    const stateBlock = assertExecutionAllowed(state.state, capability.access);
    if (stateBlock) {
      const error = this.stateError(state);
      this.refuse(input, error, { state: state.state, reason: state.reason });
      throw error;
    }

    const argsDigest = digestOf(input.args);

    // A retry of an operation that already ran returns the recorded answer: no second side effect
    // and no second approval. Checked before consent, because the approval was consumed once.
    if (input.idempotencyKey) {
      const prior = store.getIdempotent(input.tenantId, input.idempotencyKey);
      if (prior) {
        if (prior.capability_key !== capability.key || prior.args_digest !== argsDigest) {
          throw new ConnectError("IDEMPOTENCY_CONFLICT", "مفتاح التكرار مستخدم لعملية مختلفة");
        }
        return { ...(JSON.parse(prior.response) as ExecutionOutcome), replayed: true };
      }
    }

    const consent = requiresUserConsent(capability);
    if (consent.required) {
      if (!input.approvalId) {
        const error = new ConnectError("CONSENT_REQUIRED", "تحتاج هذه العملية موافقة صريحة من المستخدم");
        this.refuse(input, error, { reasons: consent.reasons });
        throw error;
      }
      try {
        store.consumeApproval(input.tenantId, input.approvalId, capability.key, argsDigest);
      } catch (error) {
        this.refuse(input, error);
        throw error;
      }
    }

    const executionId = store.startExecution({
      tenantId: input.tenantId,
      connectionId: connection.id,
      capabilityKey: capability.key,
      actorId: input.actorId,
      argsDigest,
      idempotencyKey: input.idempotencyKey ?? null,
    });
    store.audit({
      tenantId: input.tenantId,
      actorType: "END_USER",
      actorId: input.actorId,
      action: "EXECUTION_STARTED",
      connectionId: connection.id,
      capabilityKey: capability.key,
      detail: { executionId, access: capability.access, argsDigest },
      outcome: "OK",
    });

    let providerStatus = 0;
    let data: unknown = null;
    try {
      const adapters = this.deps.adapters ?? new AdapterRegistry();
      const adapter = adapters.get(capability.operation.protocol);
      const headers = {
        ...((await this.deps.oauth?.authHeaders(input.tenantId, connection.id)) ?? {}),
        ...credentials.headers(input.tenantId, connection.id),
      };
      const response = await adapter.invoke(client, policy, {
        capability,
        endpoint: connection.endpoint,
        args: input.args,
        headers,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
      providerStatus = response.status;
      data = response.data;
      if (response.status === 401 || response.status === 403) {
        const expired = this.deps.oauth?.status?.(input.tenantId, connection.id).expired ?? false;
        throw expired
          ? new ConnectError("AUTH_EXPIRED", "انتهت صلاحية تفويض المزوّد؛ يلزم إعادة الربط")
          : new ConnectError("PROVIDER_REFUSED", "رفض المزوّد بيانات الاعتماد أو الصلاحية");
      }
      if (response.status >= 400) {
        throw new ConnectError("PROVIDER_ERROR", `أعاد المزوّد الحالة ${response.status}`);
      }
    } catch (error) {
      const code = error instanceof ConnectError ? error.code : "PROVIDER_ERROR";
      store.finishExecution({
        id: executionId,
        status: code === "CANCELLED" ? "CANCELLED" : "FAILED",
        providerStatus: providerStatus || null,
        errorCode: code,
        durationMs: Date.now() - started,
      });
      store.audit({
        tenantId: input.tenantId,
        actorType: "END_USER",
        actorId: input.actorId,
        action: "EXECUTION_FAILED",
        connectionId: connection.id,
        capabilityKey: capability.key,
        detail: { executionId, code },
        outcome: "FAILED",
      });
      throw error instanceof ConnectError ? error : new ConnectError("PROVIDER_ERROR", "فشل تنفيذ العملية لدى المزوّد");
    }

    const verification = await this.verify({ tenantId: input.tenantId, connection, capability, args: input.args, data });
    const status = verification.confirmed ? "EXECUTED" : "EXECUTED_UNCONFIRMED";
    store.finishExecution({
      id: executionId,
      status,
      providerStatus,
      verification: `${verification.strategy}:${verification.confirmed ? "confirmed" : "unconfirmed"}`,
      durationMs: Date.now() - started,
    });
    if (verification.confirmed) {
      // A real, provider-confirmed result is the only thing that marks a capability verified.
      store.recordSuccessfulTest(input.tenantId, connection.id, capability.key);
    }
    store.audit({
      tenantId: input.tenantId,
      actorType: "END_USER",
      actorId: input.actorId,
      action: verification.confirmed ? "EXECUTION_SUCCEEDED" : "EXECUTION_UNCONFIRMED",
      connectionId: connection.id,
      capabilityKey: capability.key,
      detail: { executionId, providerStatus, strategy: verification.strategy },
      outcome: verification.confirmed ? "OK" : "FAILED",
    });

    const outcome: ExecutionOutcome = {
      executionId,
      capabilityKey: capability.key,
      connectionId: connection.id,
      status,
      providerStatus,
      result: { source: "PROVIDER", trusted: false, data },
      verification,
      access: capability.access,
      replayed: false,
      durationMs: Date.now() - started,
      capabilityState: this.stateOf(input.tenantId, capability, connection.status).state,
    };
    if (input.idempotencyKey) {
      store.putIdempotent(input.tenantId, input.idempotencyKey, capability.key, argsDigest, executionId, outcome);
    }
    this.logger.debug("execution", { executionId, access: capability.access, providerStatus, confirmed: verification.confirmed });
    return outcome;
  }

  // ── internals ───────────────────────────────────────────────────────────────────────────────
  private load(tenantId: string, connectionId: string, capabilityKey: string) {
    const connection = this.deps.store.getConnection(tenantId, connectionId);
    if (!connection) throw new ConnectError("CONNECTION_NOT_FOUND", "الاتصال غير موجود");
    if (connection.status !== "ACTIVE") throw new ConnectError("CONNECTION_REVOKED", "هذا الاتصال ملغى");
    const capability = this.deps.store.getCapability(tenantId, connectionId, capabilityKey);
    if (!capability) throw new ConnectError("CAPABILITY_NOT_FOUND", "القدرة غير موجودة ضمن هذا الاتصال");
    capability.owner = connection.hostname;
    return { connection, capability };
  }

  private assertGranted(tenantId: string, connectionId: string, capability: Capability): void {
    const grant = this.deps.store.getGrant(tenantId, connectionId, capability.key);
    if (!grant || grant.status !== "GRANTED") {
      throw new ConnectError("CAPABILITY_NOT_GRANTED", "لم يمنح مالك الموقع هذه الصلاحية لجاسم", {
        capabilityKey: capability.key,
        access: capability.access,
        hint: "اطلب من مالك الموقع منح الصلاحية من لوحة Connect",
      });
    }
  }

  /** Derives the lifecycle state from persisted facts — never from a caller's claim. */
  private stateOf(
    tenantId: string,
    capability: Capability,
    connectionStatus: "ACTIVE" | "REVOKED",
  ): CapabilityStateResult {
    const grant = this.deps.store.getGrant(tenantId, capability.connectionId, capability.key);
    const oauthStatus = this.deps.oauth?.status?.(tenantId, capability.connectionId);
    return capabilityState({
      capability,
      grant: grant?.status ?? null,
      connectionStatus,
      credentialExpired: Boolean(oauthStatus?.expired && !oauthStatus.connected),
      ...(capability.state === "UNSUPPORTED" ? { unsupportedReason: capability.stateReason ?? "نقل غير مدعوم" } : {}),
    });
  }

  private stateError(state: CapabilityStateResult): ConnectError {
    switch (state.state) {
      case "BLOCKED":
        return new ConnectError("CAPABILITY_NOT_GRANTED", state.reason);
      case "REVOKED":
        return new ConnectError("CONNECTION_REVOKED", state.reason);
      case "EXPIRED":
        return new ConnectError("AUTH_EXPIRED", state.reason);
      case "UNSUPPORTED":
        return new ConnectError("UNSUPPORTED_PROTOCOL", state.reason);
      case "DEGRADED":
        return new ConnectError("CAPABILITY_STALE", state.reason);
      default:
        return new ConnectError("CAPABILITY_UNVERIFIED", state.reason);
    }
  }

  private refuse(input: ExecutionInput, error: unknown, extra?: Record<string, unknown>): void {
    const code = error instanceof ConnectError ? error.code : "INTERNAL";
    this.deps.store.audit({
      tenantId: input.tenantId,
      actorType: "END_USER",
      actorId: input.actorId,
      action: "EXECUTION_REFUSED",
      connectionId: input.connectionId,
      capabilityKey: input.capabilityKey,
      detail: { code, ...(extra ?? {}) },
      outcome: "REFUSED",
    });
  }

  /**
   * Verification from the provider's own source.
   * READ: the answer must match the recorded response schema.
   * WRITE/EXECUTE: re-read the resource the provider named; no read path → unconfirmed, stated.
   */
  private async verify(input: {
    tenantId: string;
    connection: { id: string; endpoint: string };
    capability: Capability;
    args: Record<string, unknown>;
    data: unknown;
  }): Promise<Verification> {
    const { capability } = input;
    if (capability.access === "READ") {
      if (capability.outputSchema && !conforms(capability.outputSchema, input.data)) {
        return { strategy: "RESPONSE_SCHEMA", confirmed: false, detail: "الرد لا يطابق مخطط المخرجات المتحقق منه" };
      }
      return { strategy: "RESPONSE_SCHEMA", confirmed: true };
    }

    const id = extractId(input.data);
    if (!id) return { strategy: "NONE", confirmed: false, detail: "لم يعد المزوّد بمعرّف يمكن التحقق منه" };
    const resource = capability.key.split(".")[0] ?? capability.key;
    const readers = this.deps.store
      .listCapabilities(input.tenantId, input.connection.id)
      .filter((candidate) => candidate.access === "READ" && candidate.key.startsWith(`${resource}.`));
    const reader =
      readers.find((candidate) => Object.keys(candidate.inputSchema.properties ?? {}).some((name) => /^(id|order_?id|reference|uuid)$/i.test(name))) ??
      readers.find((candidate) => candidate.key.endsWith(".get")) ??
      null;
    if (!reader) {
      return { strategy: "NONE", confirmed: false, detail: "لا توجد عملية قراءة للتحقق من الأثر" };
    }
    const idField = Object.keys(reader.inputSchema.properties ?? {}).find((name) => /^(id|order_?id|reference|uuid)$/i.test(name));
    if (!idField) return { strategy: "NONE", confirmed: false, detail: "عملية القراءة لا تقبل معرّفًا" };
    try {
      const adapter = (this.deps.adapters ?? new AdapterRegistry()).get(reader.operation.protocol);
      const response = await adapter.invoke(this.deps.client, this.deps.policy, {
        capability: reader,
        endpoint: input.connection.endpoint,
        args: { [idField]: id },
        headers: {
          ...((await this.deps.oauth?.authHeaders(input.tenantId, input.connection.id)) ?? {}),
          ...this.deps.credentials.headers(input.tenantId, input.connection.id),
        },
      });
      if (response.status >= 400) {
        return { strategy: "READ_BACK", confirmed: false, detail: `أعاد المزوّد ${response.status} عند التحقق` };
      }
      const verified = response.data !== null && response.data !== undefined;
      return {
        strategy: "READ_BACK",
        confirmed: verified,
        ...(verified ? {} : { detail: "لم يُعد المزوّد المورد المذكور" }),
      };
    } catch (error) {
      return {
        strategy: "READ_BACK",
        confirmed: false,
        detail: error instanceof ConnectError ? error.code : "تعذّر التحقق من المزوّد",
      };
    }
  }
}

function extractId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const candidates = [record.id, record.order_id, record.orderId, record.reference, record.uuid];
  const nested = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : null;
  if (nested) candidates.push(nested.id, nested.order_id, nested.reference);
  for (const value of candidates) {
    if (typeof value === "string" && /^[\w.:-]{1,120}$/.test(value)) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

export function newExecutionId(): string {
  return randomUUID();
}
