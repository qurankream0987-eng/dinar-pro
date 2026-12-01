/**
 * Progressive tool discovery.
 *
 *   intent → search (summaries, budgeted, paginated) → load (full schema for the chosen few)
 *          → invoke (authorization + consent + execution + verification)
 *
 * The model never receives the whole registry. `search` returns short summaries that stop at the
 * token budget; `load` is the only way to get an input schema, and it refuses anything the owner
 * has not granted. Caching is per tenant and invalidated by a revision bump on every mutation.
 */
import { ConnectError } from "../core/errors";
import type { Capability, CapabilityState } from "../core/types";
import type { ExecutionEngine } from "../exec/engine";
import type { Store } from "../store/store";
import { requiresUserConsent } from "../authz/policy";
import { RegistryCache } from "../registry/cache";
import { capabilityState, isExecutableState } from "../registry/state";
import type {
  ToolDefinition,
  ToolInvocation,
  ToolLoadInput,
  ToolLoadResult,
  ToolResult,
  ToolRuntimeStats,
  ToolSearchInput,
  ToolSearchPage,
  ToolSummary,
} from "./contract";

const SUMMARY_OVERHEAD_TOKENS = 26;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const DEFAULT_BUDGET = 1_200;

/** Cheap, deterministic token estimate: ~4 characters per token plus fixed per-tool overhead. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function summaryCost(summary: Omit<ToolSummary, "tokenCost">): number {
  return (
    SUMMARY_OVERHEAD_TOKENS +
    estimateTokens(`${summary.key}${summary.name}${summary.description}`) +
    estimateTokens(summary.stateReason ?? "")
  );
}

function encodeCursor(offset: number, revision: string): string {
  return Buffer.from(JSON.stringify({ o: offset, r: revision }), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | null | undefined): { offset: number; revision: string | null } {
  if (!cursor) return { offset: 0, revision: null };
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: number; r?: string };
    return { offset: typeof parsed.o === "number" && parsed.o >= 0 ? Math.floor(parsed.o) : 0, revision: parsed.r ?? null };
  } catch {
    return { offset: 0, revision: null };
  }
}

export interface ToolRuntimeDeps {
  store: Store;
  engine: ExecutionEngine;
  cache?: RegistryCache;
}

export class ToolRuntime {
  readonly cache: RegistryCache;
  private readonly inFlight = new Map<string, AbortController>();

  constructor(private readonly deps: ToolRuntimeDeps) {
    this.cache = deps.cache ?? new RegistryCache();
  }

  /** Step 1: search. Tenant-scoped, authorization-annotated, paginated, budget-bounded. */
  search(input: ToolSearchInput): ToolSearchPage {
    const revision = this.deps.store.registryRevision(input.tenantId);
    const cacheKey = JSON.stringify([
      input.query.trim().toLowerCase(),
      input.intent ?? "",
      input.connectionId ?? "",
      input.access ?? "",
      input.protocol ?? "",
      Boolean(input.grantedOnly),
      input.limit ?? DEFAULT_LIMIT,
      input.cursor ?? "",
      input.maxTokens ?? DEFAULT_BUDGET,
      revision,
    ]);
    const cached = this.cache.get<ToolSearchPage>(input.tenantId, cacheKey);
    if (cached) return cached;

    const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const budget = Math.max(120, input.maxTokens ?? DEFAULT_BUDGET);
    const cursor = decodeCursor(input.cursor);
    const cursorExpired = cursor.revision !== null && cursor.revision !== revision;
    const offset = cursorExpired ? 0 : cursor.offset;
    const page = this.deps.store.searchCapabilitiesPage(input.tenantId, {
      query: input.query,
      limit,
      offset,
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      ...(input.access ? { access: input.access } : {}),
      ...(input.protocol ? { protocol: input.protocol } : {}),
      grantedOnly: input.grantedOnly,
    });

    const tools: ToolSummary[] = [];
    let tokens = 0;
    for (const capability of page.items) {
      const summary = this.summarize(input.tenantId, capability);
      if (tools.length > 0 && tokens + summary.tokenCost > budget) break;
      tools.push(summary);
      tokens += summary.tokenCost;
    }
    const consumed = offset + tools.length;
    const more = consumed < page.total;
    const result: ToolSearchPage = {
      tools,
      nextCursor: more ? encodeCursor(consumed, revision) : null,
      total: page.total,
      returned: tools.length,
      tokenEstimate: tokens,
      registryRevision: revision,
      cursorExpired,
    };
    this.cache.set(input.tenantId, cacheKey, result);
    return result;
  }

  /** Step 2: load the full definition for the tools the model actually chose. */
  load(input: ToolLoadInput): ToolLoadResult {
    const tools: ToolDefinition[] = [];
    const unavailable: ToolLoadResult["unavailable"] = [];
    let tokens = 0;
    for (const capabilityId of [...new Set(input.capabilityIds)].slice(0, MAX_LIMIT)) {
      const parsed = this.parseId(capabilityId);
      if (!parsed) {
        unavailable.push({ capabilityId, state: "NOT_FOUND", reason: "معرّف قدرة غير صالح" });
        continue;
      }
      const connection = this.deps.store.getConnection(input.tenantId, parsed.connectionId);
      if (!connection) {
        unavailable.push({ capabilityId, state: "NOT_FOUND", reason: "الاتصال غير موجود لهذا المستأجر" });
        continue;
      }
      const capability = this.deps.store.getCapability(input.tenantId, parsed.connectionId, parsed.key);
      if (!capability) {
        unavailable.push({ capabilityId, state: "NOT_FOUND", reason: "القدرة لم تعد موجودة" });
        continue;
      }
      const summary = this.summarize(input.tenantId, { ...capability, granted: true });
      // A changed provider contract must not be loaded into the model at all.
      if (capability.verification === "STALE") {
        unavailable.push({ capabilityId, state: summary.state, reason: summary.stateReason ?? "تغيّر وصف العملية" });
        continue;
      }
      if (!summary.granted) {
        unavailable.push({ capabilityId, state: summary.state, reason: summary.stateReason ?? "غير ممنوحة" });
        continue;
      }
      if (summary.state === "UNSUPPORTED" || summary.state === "REVOKED" || summary.state === "BLOCKED") {
        unavailable.push({ capabilityId, state: summary.state, reason: summary.stateReason ?? summary.state });
        continue;
      }
      const definition: ToolDefinition = {
        ...summary,
        inputSchema: capability.inputSchema,
        ...(capability.outputSchema ? { outputSchema: capability.outputSchema } : {}),
        scopes: capability.scopes,
        cost: capability.cost,
        idempotency: capability.idempotency ?? (capability.access === "READ" ? "NONE" : "UNKNOWN"),
        provenance: {
          provider: connection.hostname,
          source: capability.sourceEndpointOrTool ?? capability.operation.key,
          discoveredAt: capability.discoveryTimestamp ?? null,
        },
      };
      tokens += summary.tokenCost + estimateTokens(JSON.stringify(capability.inputSchema));
      tools.push(definition);
    }
    return { tools, unavailable, tokenEstimate: tokens };
  }

  /** Step 3: invoke. Authorization, consent, execution and verification all happen on the server. */
  async invoke(input: ToolInvocation): Promise<ToolResult> {
    const controller = new AbortController();
    const requestId = input.requestId ?? `${input.connectionId}:${input.capabilityKey}:${Date.now()}`;
    this.inFlight.set(requestId, controller);
    const external = input.signal;
    const link = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", link, { once: true });
    }
    try {
      const outcome = await this.deps.engine.execute({
        tenantId: input.tenantId,
        actorId: input.actorId,
        connectionId: input.connectionId,
        capabilityKey: input.capabilityKey,
        args: input.args,
        ...(input.approvalId ? { approvalId: input.approvalId } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        signal: controller.signal,
      });
      return {
        ok: outcome.status === "EXECUTED",
        executionId: outcome.executionId,
        capabilityKey: outcome.capabilityKey,
        connectionId: outcome.connectionId,
        status: outcome.status,
        providerStatus: outcome.providerStatus,
        data: outcome.result.data,
        verification: outcome.verification,
        provenance: {
          source: "PROVIDER",
          trusted: false,
          connectionId: outcome.connectionId,
          capability: outcome.capabilityKey,
        },
        state: (outcome.capabilityState as CapabilityState | undefined) ?? "AVAILABLE",
        replayed: outcome.replayed,
        durationMs: outcome.durationMs,
      };
    } finally {
      if (external) external.removeEventListener("abort", link);
      this.inFlight.delete(requestId);
    }
  }

  /** Cancels an invocation by request id. Returns false when it already finished. */
  cancel(requestId: string): boolean {
    const controller = this.inFlight.get(requestId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  stats(tenantId: string): ToolRuntimeStats {
    const capabilities = this.deps.store.searchCapabilitiesPage(tenantId, { limit: 1 }).total;
    const granted = this.deps.store.searchCapabilitiesPage(tenantId, { limit: 1, grantedOnly: true }).total;
    return {
      connections: this.deps.store.listConnections(tenantId).filter((connection) => connection.status === "ACTIVE").length,
      capabilities,
      granted,
      revision: this.deps.store.registryRevision(tenantId),
    };
  }

  /** Called by the service after any mutation that can change search output. */
  invalidate(tenantId: string): void {
    this.cache.bump(tenantId);
  }

  private summarize(
    tenantId: string,
    capability: Capability & { granted?: boolean },
  ): ToolSummary {
    const connection = this.deps.store.getConnection(tenantId, capability.connectionId);
    const grant = this.deps.store.getGrant(tenantId, capability.connectionId, capability.key);
    const state = capabilityState({
      capability,
      grant: grant?.status ?? null,
      connectionStatus: connection?.status ?? "REVOKED",
    });
    const base: Omit<ToolSummary, "tokenCost"> = {
      capabilityId: `${capability.connectionId}:${capability.key}`,
      connectionId: capability.connectionId,
      key: capability.key,
      name: capability.name.slice(0, 120),
      description: capability.description.slice(0, 240),
      access: capability.access,
      risk: capability.risk,
      state: state.state,
      ...(state.state === "AVAILABLE" ? {} : { stateReason: state.reason }),
      granted: grant?.status === "GRANTED",
      requiresApproval: requiresUserConsent(capability).required,
      executionContext: capability.executionContext ?? "SERVER",
      financialImpact: capability.financialImpact ?? "NONE",
      protocol: capability.operation.protocol,
      providerId: capability.providerId ?? `web:${connection?.hostname ?? "unknown"}`,
    };
    return { ...base, tokenCost: summaryCost(base) };
  }

  private parseId(capabilityId: string): { connectionId: string; key: string } | null {
    const index = capabilityId.indexOf(":");
    if (index <= 0 || index === capabilityId.length - 1) return null;
    const connectionId = capabilityId.slice(0, index);
    const key = capabilityId.slice(index + 1);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(connectionId) || key.length > 80) return null;
    return { connectionId, key };
  }
}

export { isExecutableState };
export type { ToolDefinition, ToolInvocation, ToolLoadResult, ToolResult, ToolSearchPage };
export { ConnectError };
