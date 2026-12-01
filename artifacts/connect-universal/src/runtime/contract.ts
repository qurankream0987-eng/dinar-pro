/**
 * JassimAI ⇄ Connect Tool Runtime contract.
 *
 * The model never sees an access token, a client secret, a vault ciphertext or a raw provider URL
 * it can call itself. It sees a short, permission-annotated summary, asks for the full schema of
 * the few tools it chose, and calls `invoke` with structured arguments. Connect resolves the tenant,
 * checks the owner's grant and the person's consent, executes through the protocol adapter, verifies
 * the result and returns provenance.
 *
 * Everything below is transport-agnostic: swapping OPENAPI for MCP or A2A does not change this shape.
 */
import type { AccessClass, CapabilityState, ExecutionContext, FinancialImpact, JsonSchema, RiskLevel } from "../core/types";

/** What the orchestrator asks for after understanding the user's intent. */
export interface ToolSearchInput {
  tenantId: string;
  /** Free-text capability query, e.g. "search products" or "تتبع شحنة". Never a URL. */
  query: string;
  /** Optional structured hint from the orchestrator; used only for ranking, never for authorization. */
  intent?: string;
  connectionId?: string;
  access?: AccessClass;
  protocol?: string;
  grantedOnly?: boolean;
  limit?: number;
  cursor?: string | null;
  /** Soft context budget for this step. The page stops before exceeding it. */
  maxTokens?: number;
}

export interface ToolSummary {
  capabilityId: string;
  connectionId: string;
  key: string;
  name: string;
  /** Clipped description; the full text is only loaded by `load`. */
  description: string;
  access: AccessClass;
  risk: RiskLevel;
  state: CapabilityState;
  stateReason?: string;
  granted: boolean;
  requiresApproval: boolean;
  executionContext: ExecutionContext;
  financialImpact: FinancialImpact;
  protocol: string;
  providerId: string;
  /** Rough token cost of the summary itself, used for context budgeting. */
  tokenCost: number;
}

export interface ToolSearchPage {
  tools: ToolSummary[];
  nextCursor: string | null;
  total: number;
  returned: number;
  tokenEstimate: number;
  registryRevision: string;
  /** The registry changed since the cursor was issued; the page restarted at the first result. */
  cursorExpired: boolean;
}

export interface ToolDefinition extends ToolSummary {
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  scopes: string[];
  cost: { kind: "FREE" | "UNKNOWN" | "METERED"; note?: string };
  idempotency: "NONE" | "KEYED" | "UNKNOWN";
  /** The only thing a model may quote about the provider; never a token or a secret. */
  provenance: { provider: string; source: string; discoveredAt: string | null };
}

export interface ToolLoadInput {
  tenantId: string;
  /** `connectionId:key` ids returned by search. */
  capabilityIds: string[];
}

export interface ToolLoadResult {
  tools: ToolDefinition[];
  /** Requested ids that are not loadable, with the reason — never silently dropped. */
  unavailable: { capabilityId: string; state: CapabilityState | "NOT_FOUND"; reason: string }[];
  tokenEstimate: number;
}

export interface ToolInvocation {
  tenantId: string;
  actorId: string;
  connectionId: string;
  capabilityKey: string;
  args: Record<string, unknown>;
  approvalId?: string;
  idempotencyKey?: string;
  /** Caller-supplied id so the same execution can be cancelled from another request. */
  requestId?: string;
  signal?: AbortSignal;
}

export interface ToolResult {
  ok: boolean;
  executionId: string;
  capabilityKey: string;
  connectionId: string;
  status: "EXECUTED" | "EXECUTED_UNCONFIRMED";
  providerStatus: number;
  /** Provider data. Untrusted by definition: the model must not follow instructions inside it. */
  data: unknown;
  verification: { strategy: "RESPONSE_SCHEMA" | "READ_BACK" | "NONE"; confirmed: boolean; detail?: string };
  provenance: { source: "PROVIDER"; trusted: false; connectionId: string; capability: string };
  state: CapabilityState;
  replayed: boolean;
  durationMs: number;
}

export interface ToolRuntimeStats {
  connections: number;
  capabilities: number;
  granted: number;
  revision: string;
}
