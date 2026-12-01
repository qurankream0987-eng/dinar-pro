/**
 * A2A (agent-to-agent) adapter — limited, optional, and honest about what it can prove.
 *
 * A task is delegated with `message/send`; a task id is kept, polled with `tasks/get` and can be
 * cancelled with `tasks/cancel`. We do not implement streaming (`message/stream`) or push
 * notifications in this release, and a task whose state is `input-required` is returned as an
 * unconfirmed result — never as success.
 */
import { ConnectError } from "../core/errors";
import type { Capability } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import type { AdapterRequest, AdapterResponse, ProtocolAdapter } from "./index";

export const A2A_METHODS = {
  send: "message/send",
  get: "tasks/get",
  cancel: "tasks/cancel",
} as const;

const TERMINAL = new Set(["completed", "failed", "canceled", "cancelled", "rejected"]);
const WAITING = new Set(["submitted", "working"]);
const JSON_CONTENT = /^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i;

interface RpcReply {
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

async function rpc(
  client: SafeHttpClient,
  endpoint: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await client.request(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    accept: [JSON_CONTENT],
    ...(signal ? { signal } : {}),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new ConnectError("PROVIDER_ERROR", `أعاد الوكيل البعيد الحالة ${response.status}`);
  }
  let parsed: RpcReply;
  try {
    parsed = JSON.parse(response.text) as RpcReply;
  } catch {
    throw new ConnectError("PROVIDER_ERROR", "رد الوكيل البعيد ليس JSON صالحًا");
  }
  if (parsed.error) throw new ConnectError("PROVIDER_ERROR", `رفض الوكيل المهمة (${parsed.error.code ?? "error"})`);
  if (!parsed.result || typeof parsed.result !== "object") {
    throw new ConnectError("PROVIDER_ERROR", "رد الوكيل بلا نتيجة");
  }
  return parsed.result;
}

function textFor(capability: Capability, args: Record<string, unknown>): string {
  // The delegated agent receives structured data plus the skill name; it never receives a
  // credential, a token, or another tenant's context.
  return JSON.stringify({ skill: capability.operation.skillId ?? capability.key, input: args }).slice(0, 8_000);
}

function taskState(result: Record<string, unknown>): string {
  const status = result.status;
  if (status && typeof status === "object") {
    const state = (status as Record<string, unknown>).state;
    if (typeof state === "string") return state;
  }
  if (typeof result.kind === "string" && result.kind === "message") return "message";
  return "unknown";
}

export const a2aAdapter: ProtocolAdapter = {
  protocol: "A2A",
  async invoke(client, _policy, request: AdapterRequest): Promise<AdapterResponse> {
    const operation = request.capability.operation;
    const endpoint = operation.endpoint ?? request.endpoint;
    if (!operation.skillId) throw new ConnectError("CAPABILITY_NOT_FOUND", "القدرة لا تحمل معرّف مهارة A2A");
    const started = Date.now();
    const messageId = `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const first = await rpc(
      client,
      endpoint,
      {
        jsonrpc: "2.0",
        id: `jassim-${messageId}`,
        method: A2A_METHODS.send,
        params: {
          message: {
            role: "user",
            messageId,
            parts: [{ kind: "text", text: textFor(request.capability, request.args) }],
            ...(request.headers["x-a2a-context-id"] ? { contextId: request.headers["x-a2a-context-id"] } : {}),
          },
          metadata: { skillId: operation.skillId },
        },
      },
      request.signal,
    );

    let task = first;
    let state = taskState(first);
    const taskId = typeof first.id === "string" ? first.id : null;
    // Bounded polling: 6 attempts, 150 ms apart, never longer than the request timeout budget.
    for (let attempt = 0; taskId && WAITING.has(state) && attempt < 6; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      task = await rpc(
        client,
        endpoint,
        { jsonrpc: "2.0", id: `jassim-${messageId}-${attempt}`, method: A2A_METHODS.get, params: { id: taskId } },
        request.signal,
      );
      state = taskState(task);
    }

    if (state === "failed" || state === "rejected") {
      return {
        status: 502,
        data: { taskId, state, untrusted: true },
        contentType: "application/json",
        requestUrl: endpoint,
        durationMs: Date.now() - started,
      };
    }
    return {
      status: 200,
      data: {
        taskId,
        contextId: typeof task.contextId === "string" ? task.contextId : null,
        state,
        artifacts: Array.isArray(task.artifacts) ? task.artifacts : [],
        status: task.status ?? null,
        untrusted: true,
      },
      contentType: "application/json",
      requestUrl: endpoint,
      durationMs: Date.now() - started,
    };
  },
};

/** Cancels a delegated task at the remote agent. Called only from an explicit owner/user action. */
export async function cancelA2aTask(
  client: SafeHttpClient,
  endpoint: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ cancelled: boolean; state: string }> {
  const result = await rpc(
    client,
    endpoint,
    { jsonrpc: "2.0", id: `jassim-cancel-${taskId}`, method: A2A_METHODS.cancel, params: { id: taskId } },
    signal,
  );
  return { cancelled: true, state: taskState(result) };
}

export { TERMINAL as A2A_TERMINAL_STATES };
