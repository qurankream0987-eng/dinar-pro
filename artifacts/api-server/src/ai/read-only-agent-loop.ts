/**
 * AI-04 — Bounded Read-Only Autonomous Tool Loop (ReAct / Parallel Read-Only Tool Execution).
 * Feature-flagged (DINAR_AI_AGENT_LOOP=true, OFF by default and never in production). Chains up to
 * MAX_HOPS read-only tools in one turn (e.g., search + compare + detail) while HARD-BLOCKING any
 * write/money tool.
 *
 * G-08: this module is the policy (flag, allowlist, hop/call limits) applied by the existing tool
 * loop in smart-turn.ts, which already owns execution, spend metering and continuations.
 */

export const MAX_AGENT_HOPS = 4;
export const MAX_AGENT_TOOL_CALLS = 8;
export const DEFAULT_AGENT_TIMEOUT_MS = 6000;

/**
 * The real model tool names (tool-registry.ts MODEL_LOOP_TOOL_ALLOWLIST) that only read. Excluded on
 * purpose: useConnectTool and proposeConnectWorkflow (they can lead to partner writes), every F02
 * capability tool (they prepare actions or drafts) and web search (a separate provider decision).
 */
export const READ_ONLY_TOOL_ALLOWLIST = new Set([
  "searchListings",
  "getResource",
  "compareListings",
  "searchDomains",
  "searchPartnerOffers",
  "searchBusinesses",
  "describeDinarCapabilities",
  "readBusinessOverview",
  "readInventoryAnalysis",
  "readProactiveBusinessInsights",
  "readOrderIssues",
  "readSellerDues",
  "readAiUsage",
  "readMyAccountStatus",
  "readConnectPartnerStatus",
  "findConnectTools",
  "readPolicy",
]);

const WRITE_OR_MONEY_PATTERN = /(?:create|update|delete|publish|confirm|pay|checkout|charge|refund|cancel|accept|reject|send_message|place_order|transfer|withdraw)/i;

/**
 * OFF unless DINAR_AI_AGENT_LOOP=true, and always OFF in a production deployment
 * (owner decision D4 keeps the production hard-off until the real-model acceptance passes).
 * Development and isolated staging/acceptance enable it explicitly through the flag.
 */
export function isReadOnlyAgentLoopEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.DINAR_AI_AGENT_LOOP?.trim().toLowerCase();
  if (raw !== "1" && raw !== "true") return false;
  const label = env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase();
  if (label === "production") return false;
  if (env.NODE_ENV === "production" && !label) return false;
  return true;
}

export function isConfirmationProposalTool(toolName: string): boolean {
  return /^prepare[A-Z]/.test(toolName) && !WRITE_OR_MONEY_PATTERN.test(toolName);
}

export function isSafeReadOnlyTool(toolName: string): boolean {
  if (WRITE_OR_MONEY_PATTERN.test(toolName)) return false;
  return READ_ONLY_TOOL_ALLOWLIST.has(toolName);
}

export interface AgentToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface AgentToolResult {
  id: string;
  name: string;
  status: "OK" | "BLOCKED_REQUIRES_CONFIRMATION" | "ERROR";
  data?: unknown;
  error?: string;
}

export type AgentPlannerStep =
  | { kind: "FINAL"; reply: string }
  | { kind: "TOOLS"; calls: AgentToolCall[] };

export interface ReadOnlyLoopOutcome {
  status: "COMPLETED" | "BLOCKED_WRITE_ATTEMPT" | "HOP_LIMIT_REACHED" | "TIMEOUT";
  reply?: string;
  hops: number;
  blockedTools: string[];
  trace: AgentToolResult[];
}

export async function runBoundedReadOnlyLoop(input: {
  planNext: (hop: number, trace: AgentToolResult[]) => Promise<AgentPlannerStep>;
  executeReadOnlyTool: (call: AgentToolCall) => Promise<unknown>;
  maxHops?: number;
  maxToolCalls?: number;
  timeoutMs?: number;
}): Promise<ReadOnlyLoopOutcome> {
  const maxHops = Math.max(1, Math.min(MAX_AGENT_HOPS, input.maxHops ?? MAX_AGENT_HOPS));
  const maxCalls = Math.max(1, Math.min(MAX_AGENT_TOOL_CALLS, input.maxToolCalls ?? MAX_AGENT_TOOL_CALLS));
  const deadline = Date.now() + Math.max(500, input.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS);

  const trace: AgentToolResult[] = [];
  const blockedTools: string[] = [];
  let totalCalls = 0;

  for (let hop = 1; hop <= maxHops; hop++) {
    if (Date.now() > deadline) {
      return { status: "TIMEOUT", hops: hop - 1, blockedTools, trace };
    }
    const step = await input.planNext(hop, trace);
    if (step.kind === "FINAL") {
      return { status: "COMPLETED", reply: step.reply, hops: hop, blockedTools, trace };
    }

    const unsafe = step.calls.filter((c) => !isSafeReadOnlyTool(c.name));
    if (unsafe.length > 0) {
      for (const u of unsafe) {
        blockedTools.push(u.name);
        trace.push({ id: u.id, name: u.name, status: "BLOCKED_REQUIRES_CONFIRMATION", error: "Write or financial actions require explicit user confirmation." });
      }
      return { status: "BLOCKED_WRITE_ATTEMPT", hops: hop, blockedTools, trace };
    }

    const remaining = maxCalls - totalCalls;
    const batch = step.calls.slice(0, Math.max(0, remaining));
    if (batch.length === 0) {
      return { status: "HOP_LIMIT_REACHED", hops: hop, blockedTools, trace };
    }
    totalCalls += batch.length;

    const results = await Promise.all(
      batch.map(async (call): Promise<AgentToolResult> => {
        try {
          const data = await input.executeReadOnlyTool(call);
          return { id: call.id, name: call.name, status: "OK", data };
        } catch (err) {
          return { id: call.id, name: call.name, status: "ERROR", error: err instanceof Error ? err.message : "Tool failed" };
        }
      }),
    );
    trace.push(...results);
  }

  return { status: "HOP_LIMIT_REACHED", hops: maxHops, blockedTools, trace };
}
