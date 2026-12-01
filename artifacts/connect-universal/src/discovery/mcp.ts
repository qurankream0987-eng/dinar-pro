/**
 * MCP discovery (JSON-RPC 2.0 over Streamable HTTP).
 *
 * We speak the protocol, list tools, and turn each tool into a *proposed* capability. Nothing is
 * executed here. Annotations may only lower trust: a tool is READ only when the server explicitly
 * marks it readOnlyHint and not destructive. No text content from the server is ever interpreted.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import type { AccessClass, JsonSchema, RiskLevel } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import { sanitizeIdentifier, sanitizeProviderText } from "./sanitize";
import { simplifySchema } from "./schema";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** Versions this client can speak. A server answering with one of these is accepted as-is. */
export const SUPPORTED_MCP_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface McpToolDescription {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  access: AccessClass;
  risk: RiskLevel;
  injectionSuspected: boolean;
  digest: string;
}

export interface McpServerDescription {
  endpoint: string;
  protocolVersion: string;
  serverName: string;
  serverVersion: string;
  tools: McpToolDescription[];
  /** The server advertised `notifications/tools/list_changed`: a cached tool list may go stale. */
  listChanged: boolean;
}

const JSON_CONTENT = /^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i;
const SSE_CONTENT = /^text\/event-stream(?:\s*;|$)/i;
const MAX_TOOLS = 120;

/** Extracts the single JSON-RPC response with `expectedId`; SSE frames are transport, not content. */
export function readRpcPayload(text: string, contentType: string, expectedId: number): Record<string, unknown> {
  const parse = (raw: string): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      throw new ConnectError("MCP_HANDSHAKE_FAILED", "رد MCP ليس JSON صالحًا");
    }
  };
  let message: unknown;
  if (JSON_CONTENT.test(contentType)) {
    message = parse(text);
  } else if (SSE_CONTENT.test(contentType)) {
    const frames = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n\n").slice(0, 40);
    const payloads: string[] = [];
    for (const frame of frames) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) payloads.push(data);
    }
    const match = payloads
      .map((payload) => parse(payload) as Record<string, unknown>)
      .find((candidate) => candidate && typeof candidate === "object" && candidate.id === expectedId);
    if (!match) throw new ConnectError("MCP_HANDSHAKE_FAILED", "لم يصل رد MCP المطابق");
    message = match;
  } else {
    throw new ConnectError("MCP_HANDSHAKE_FAILED", "نوع رد MCP غير مدعوم");
  }
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new ConnectError("MCP_HANDSHAKE_FAILED", "رد MCP غير صالح");
  }
  const record = message as Record<string, unknown>;
  if (record.jsonrpc !== "2.0" || record.id !== expectedId) {
    throw new ConnectError("MCP_HANDSHAKE_FAILED", "رد MCP لا يطابق الطلب");
  }
  if (record.error) throw new ConnectError("MCP_HANDSHAKE_FAILED", "رفض خادم MCP الطلب");
  const result = record.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new ConnectError("MCP_HANDSHAKE_FAILED", "نتيجة MCP غير صالحة");
  }
  return result as Record<string, unknown>;
}

export class McpSession {
  private sessionId: string | null = null;
  private nextId = 1;
  protocolVersion = MCP_PROTOCOL_VERSION;

  constructor(
    private readonly client: SafeHttpClient,
    readonly endpoint: string,
    private readonly options: { signal?: AbortSignal } = {},
  ) {}

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": this.protocolVersion,
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
    };
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    const response = await this.client.request(this.endpoint, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
      accept: [/^application\/(?:[a-z0-9.-]+\/+)?json/i, SSE_CONTENT, /^text\/plain/i],
      ...(this.options.signal ? { signal: this.options.signal } : {}),
    });
    if (response.status !== 202 && response.status !== 200 && response.status !== 204) {
      throw new ConnectError("MCP_HANDSHAKE_FAILED", "رفض خادم MCP إشعار التهيئة");
    }
  }

  async call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const response = await this.client.request(this.endpoint, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
      accept: [JSON_CONTENT, SSE_CONTENT],
      ...(this.options.signal ? { signal: this.options.signal } : {}),
    });
    if (response.status < 200 || response.status >= 300) {
      throw new ConnectError("MCP_HANDSHAKE_FAILED", `أعاد خادم MCP الحالة ${response.status}`);
    }
    const session = response.headers["mcp-session-id"];
    if (session && /^[A-Za-z0-9._~-]{1,256}$/.test(session)) this.sessionId = session;
    return readRpcPayload(response.text, response.contentType, id);
  }

  async initialize(clientName = "JassimConnect") {
    const result = await this.call("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: clientName, version: "0.1.0" },
    });
    const serverInfo = (result.serverInfo ?? {}) as Record<string, unknown>;
    const capabilities = (result.capabilities ?? {}) as Record<string, unknown>;
    const negotiated =
      typeof result.protocolVersion === "string" && (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(result.protocolVersion)
        ? result.protocolVersion
        : null;
    // A version outside the supported set is not silently "accepted": we stay on the version we
    // offered and record the mismatch in the returned description.
    if (negotiated) this.protocolVersion = negotiated;
    const toolsCapability = capabilities.tools as Record<string, unknown> | undefined;
    return {
      protocolVersion: this.protocolVersion,
      serverName: typeof serverInfo.name === "string" ? serverInfo.name.slice(0, 80) : "mcp-server",
      serverVersion: typeof serverInfo.version === "string" ? serverInfo.version.slice(0, 40) : "unknown",
      toolsCapability: Boolean(toolsCapability),
      listChanged: Boolean(toolsCapability?.listChanged),
      versionNegotiated: Boolean(negotiated),
    };
  }

  async listTools(): Promise<Record<string, unknown>[]> {
    const result = await this.call("tools/list", {});
    const tools = result.tools;
    if (!Array.isArray(tools)) throw new ConnectError("MCP_TOOL_INVALID", "لا تحتوي قائمة الأدوات على مصفوفة");
    if (tools.length > MAX_TOOLS) throw new ConnectError("MCP_TOOL_INVALID", "عدد الأدوات يتجاوز الحد");
    return tools.filter((tool): tool is Record<string, unknown> => Boolean(tool) && typeof tool === "object");
  }

  async callTool(name: string, args: Record<string, unknown>) {
    const result = await this.call("tools/call", { name, arguments: args });
    return result;
  }
}

/** Turns a listed tool into a proposed capability. Unusable tools are skipped, never repaired. */
export function describeTool(raw: Record<string, unknown>): McpToolDescription | null {
  if (typeof raw.name !== "string" || !/^[A-Za-z0-9_.:/-]{1,120}$/.test(raw.name)) return null;
  const annotations = (raw.annotations ?? {}) as Record<string, unknown>;
  const readOnly = annotations.readOnlyHint === true && annotations.destructiveHint !== true;
  const schema = simplifySchema(raw.inputSchema ?? { type: "object" }, {});
  if (schema.type !== "object" && schema.type !== undefined) {
    // MCP requires an object schema; anything else cannot be called with named arguments.
    return null;
  }
  const summary = sanitizeProviderText(raw.title, 120);
  const description = sanitizeProviderText(raw.description, 400);
  const injection = summary.injectionSuspected || description.injectionSuspected;
  return {
    name: raw.name,
    title: summary.text || raw.name,
    description: description.text,
    inputSchema: { type: "object", properties: schema.properties ?? {}, required: schema.required ?? [] },
    // A server may only claim READ; it can never claim its write tool is harmless.
    access: readOnly ? "READ" : "EXECUTE",
    risk: readOnly ? "LOW" : "HIGH",
    injectionSuspected: injection,
    digest: digestOf({ tool: raw.name, inputSchema: raw.inputSchema }),
  };
}

/** Probe one endpoint; returns null when the origin does not answer as an MCP server. */
export async function probeMcpEndpoint(client: SafeHttpClient, endpoint: string): Promise<McpServerDescription | null> {
  const session = new McpSession(client, endpoint);
  let info: Awaited<ReturnType<McpSession["initialize"]>>;
  try {
    info = await session.initialize();
  } catch {
    return null;
  }
  if (!info.toolsCapability) return { ...info, endpoint, tools: [], listChanged: info.listChanged };
  await session.notify("notifications/initialized");
  const tools = (await session.listTools()).map(describeTool).filter((tool): tool is McpToolDescription => tool !== null);
  const unique = new Map<string, McpToolDescription>();
  for (const tool of tools) {
    const key = sanitizeIdentifier(tool.name, "tool");
    if (!unique.has(key)) unique.set(key, tool);
  }
  return { ...info, endpoint, tools: [...unique.values()], listChanged: info.listChanged };
}
