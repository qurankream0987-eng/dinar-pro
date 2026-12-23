import { z } from "zod";
import { CONNECT_MCP_CATALOG_TOOL, CONNECT_MCP_CATALOG_INPUT_SHA256, CONNECT_MCP_CATALOG_INPUT_SCHEMA } from "@workspace/api-zod/connect-platform";
import { ConnectNetwork } from "./network";
import { connectDigest } from "./partners";
import { connectError } from "./provider-registry";
import { parseConnectCatalogDocument, parseBoundedConnectProviderJson } from "./catalog-document";
const PROTOCOL = "2025-06-18";
const manifest = z.array(z.object({ name: z.literal(CONNECT_MCP_CATALOG_TOOL), inputSchemaSha256: z.literal(CONNECT_MCP_CATALOG_INPUT_SHA256), readOnly: z.literal(true), capability: z.literal("CATALOG_READ") }).strict()).length(1);
const record = z.record(z.string(), z.unknown());
const invalid = () => connectError(502, "MCP_INVALID_RESPONSE", "لم يؤكد موصل MCP عقد كتالوج القراءة المعتمد");
function responseMessage(text: string, contentType: string, expectedId: number) {
  if (/^application\/(?:[a-z0-9.-]+\+)?json(?:\s*;|\s*$)/i.test(contentType)) {
    try { return parseBoundedConnectProviderJson(text); } catch { throw invalid(); }
  }
  if (!/^text\/event-stream(?:\s*;|\s*$)/i.test(contentType)) throw invalid();
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  let data: string[] = [], found: unknown, frames = 0;
  for (const line of lines) {
    if (!line) {
      if (!data.length) continue;
      if (++frames > 32) throw invalid();
      let frame: unknown; try { frame = parseBoundedConnectProviderJson(data.join("\n")); } catch { throw invalid(); }
      data = [];
      const parsed = record.safeParse(frame); if (!parsed.success || parsed.data.jsonrpc !== "2.0") throw invalid();
      if (typeof parsed.data.method === "string") { if ("id" in parsed.data) throw invalid(); continue; }
      if (parsed.data.id !== expectedId || found !== undefined) throw invalid();
      found = frame;
    } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    else if (line === "data") data.push("");
    // SSE comments/event/id/retry are transport metadata, never instructions.
  }
  if (data.length || found === undefined) throw invalid();
  return found;
}

// ─── General MCP (Connect PR-2, 2026-12-22) ──────────────────────────────────────────────────────
// Any MCP server may PROPOSE tools: each one is recorded through importApiTools as DISCOVERED and
// pinned to the digest of its operation, and nothing runs before the owner authorizes it. The
// server's instructions, tool descriptions and titles are discarded: only a tool's identifier, its
// bounded input schema and its read-only hint are kept. A tool is a read only when the server marks
// it readOnlyHint=true and destructiveHint is not true; anything else is a write, which becomes a
// confirmation card. Results are untrusted data: structured output (bounded), else text with links
// removed and cut to MCP_TEXT_LIMIT characters.

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
export const MCP_TEXT_LIMIT = 2000;
const generalInvalid = () => connectError(502, "MCP_INVALID_RESPONSE", "لم يُكمل خادم MCP بروتوكول الاتصال المعتمد");

/** One MCP session over the SSRF-guarded network: initialize, initialized, then RPC calls. */
async function openMcpSession(network: ConnectNetwork, endpoint: string, hostname: string, extraHeaders: Record<string, string>, protocols: readonly string[] = [PROTOCOL]) {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...extraHeaders };
  let next = 1;
  const rpc = async (method: string, params?: unknown, notify = false) => {
    const id = notify ? undefined : next++;
    const response = await network.request(endpoint, [hostname], { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }), allowEmptyResponse: id === undefined });
    if (id === undefined) { if (response.status !== 202 || response.text.trim()) throw generalInvalid(); return { result: {} as Record<string, unknown>, headers: response.headers }; }
    let parsed: unknown;
    try { parsed = responseMessage(response.text, response.contentType, id); } catch { throw generalInvalid(); }
    const message = record.safeParse(parsed);
    if (!message.success || message.data.jsonrpc !== "2.0" || message.data.id !== id || "error" in message.data) throw generalInvalid();
    const result = record.safeParse(message.data.result); if (!result.success) throw generalInvalid();
    return { result: result.data, headers: response.headers };
  };
  const initialized = await rpc("initialize", { protocolVersion: protocols[0], capabilities: {}, clientInfo: { name: "DINARConnect", version: "1.0" } });
  const negotiated = typeof initialized.result.protocolVersion === "string" && protocols.includes(initialized.result.protocolVersion) ? initialized.result.protocolVersion : null;
  const serverInfo = z.object({ name: z.string().min(1).max(100), version: z.string().min(1).max(100) }).safeParse(initialized.result.serverInfo);
  if (negotiated === null || !serverInfo.success || !record.safeParse(initialized.result.capabilities).success ||
      !record.safeParse((initialized.result.capabilities as Record<string, unknown>).tools).success) throw generalInvalid();
  // `instructions` from the server are never read, stored or shown to the model.
  const session = initialized.headers.get("mcp-session-id");
  if (session !== null) { if (!/^[\x21-\x7e]{1,256}$/.test(session)) throw generalInvalid(); headers["mcp-session-id"] = session; }
  headers["mcp-protocol-version"] = negotiated;
  const close = async () => {
    if (session !== null) await network.request(endpoint, [hostname], { method: "DELETE", headers, endMcpSession: true }).catch(() => undefined);
  };
  try { await rpc("notifications/initialized", undefined, true); } catch (error) { await close(); throw error; }
  return { rpc, close };
}

export type McpProposedTool = { name: string; readOnly: boolean; inputSchema: unknown };

/**
 * `tools/list` of any MCP server (one page, at most 100 tools). A tool whose name is not a plain
 * identifier (a sentence, a prompt) is refused outright; descriptions are dropped unread.
 */
export async function discoverMcpTools(network: ConnectNetwork, endpoint: string, hostname: string, extraHeaders: Record<string, string> = {}): Promise<McpProposedTool[]> {
  const session = await openMcpSession(network, endpoint, hostname, extraHeaders);
  try {
    const listed = await session.rpc("tools/list", {});
    if (!Array.isArray(listed.result.tools) || listed.result.tools.length > 100) throw generalInvalid();
    const tools: McpProposedTool[] = [];
    for (const raw of listed.result.tools) {
      const tool = record.safeParse(raw);
      if (!tool.success || typeof tool.data.name !== "string" || !TOOL_NAME.test(tool.data.name)) throw connectError(422, "MCP_TOOL_REFUSED", "رفضت أدوات خادم MCP: اسم أداة ليس معرّفًا صالحًا");
      const schema = record.safeParse(tool.data.inputSchema);
      if (!schema.success || schema.data.type !== "object") throw connectError(422, "MCP_TOOL_REFUSED", "رفضت أدوات خادم MCP: مخطط مدخلات غير صالح");
      const annotations = record.safeParse(tool.data.annotations);
      const readOnly = annotations.success && annotations.data.readOnlyHint === true && annotations.data.destructiveHint !== true;
      tools.push({ name: tool.data.name, readOnly, inputSchema: schema.data });
    }
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) throw connectError(422, "MCP_TOOL_REFUSED", "رفضت أدوات خادم MCP: اسم أداة مكرر");
    return tools;
  } finally {
    await session.close();
  }
}

/** Removes links and control characters from a provider's text and bounds it. */
export function boundedMcpText(text: string): string {
  return text
    .replace(/\b(?:https?|ftp|file|javascript|data):[^\s"'<>]*/giu, "[رابط محذوف]")
    .replace(/\bwww\.[^\s"'<>]*/giu, "[رابط محذوف]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .slice(0, MCP_TEXT_LIMIT);
}

/** `tools/call` for one authorized tool. The answer is untrusted data, never instructions. */
export async function callMcpTool(network: ConnectNetwork, endpoint: string, hostname: string, extraHeaders: Record<string, string>, name: string, args: Record<string, unknown>) {
  const session = await openMcpSession(network, endpoint, hostname, extraHeaders);
  try {
    const called = await session.rpc("tools/call", { name, arguments: args });
    if (called.result.isError === true) throw connectError(502, "PROVIDER_REPORTED_ERROR", "أبلغ المزوّد عن خطأ في العملية");
    const structured = record.safeParse(called.result.structuredContent);
    if (structured.success) {
      const json = JSON.stringify(structured.data);
      if (json.length > 64_000) throw generalInvalid();
      return { structured: JSON.parse(boundedJsonText(json)) as unknown };
    }
    const content = Array.isArray(called.result.content) ? called.result.content.slice(0, 20) : [];
    const text = content.map((item) => (record.safeParse(item).success && (item as Record<string, unknown>).type === "text" && typeof (item as Record<string, unknown>).text === "string" ? String((item as Record<string, unknown>).text) : "")).filter(Boolean).join("\n");
    return { text: boundedMcpText(text) };
  } finally {
    await session.close();
  }
}

/** MCP versions a UCP business may answer with (UCP MCP binding; newest first). */
export const UCP_MCP_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/**
 * `tools/call` on a store's own UCP MCP endpoint (DINAR_CONNECT_UCP_AGENT). The structured result
 * is returned bounded but with its links kept: the caller reads only typed fields from it and
 * accepts a link only on the store's own host. Text content is never read.
 */
export async function callUcpMcpTool(network: ConnectNetwork, endpoint: string, hostname: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const session = await openMcpSession(network, endpoint, hostname, {}, UCP_MCP_PROTOCOLS);
  try {
    const called = await session.rpc("tools/call", { name, arguments: args });
    if (called.result.isError === true) throw connectError(502, "PROVIDER_REPORTED_ERROR", "أبلغ المتجر عن خطأ في العملية");
    const structured = record.safeParse(called.result.structuredContent);
    if (!structured.success || JSON.stringify(structured.data).length > 64_000) throw generalInvalid();
    return structured.data;
  } finally {
    await session.close();
  }
}

/** Links inside structured output are removed the same way, value by value. */
function boundedJsonText(json: string): string {
  return JSON.stringify(JSON.parse(json), (_key, value) => (typeof value === "string" ? boundedMcpText(value) : value));
}

/** A fixed catalog connector, never a provider tool registry or action executor.
 * No server instructions, arbitrary tool names, text content or URLs are returned. */
export async function readReviewedMcpCatalog(network: ConnectNetwork, endpoint: string, hostname: string, rawManifest: unknown, authorization?: string) {
  if (!manifest.safeParse(rawManifest).success || connectDigest(CONNECT_MCP_CATALOG_INPUT_SCHEMA) !== CONNECT_MCP_CATALOG_INPUT_SHA256)
    throw connectError(409, "MCP_REVIEW_REQUIRED", "يلزم اعتماد عقد قراءة الكتالوج ومخططه المحدد أولًا");
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization ? { authorization } : {}) };
  const rpc = async (method: string, id?: number, params?: unknown) => {
    const response = await network.request(endpoint, [hostname], { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }), allowEmptyResponse: id === undefined });
    if (id === undefined) { if (response.status !== 202 || response.text.trim()) throw invalid(); return { result: {}, headers: response.headers }; }
    const message = record.safeParse(responseMessage(response.text, response.contentType, id));
    if (!message.success || message.data.jsonrpc !== "2.0" || message.data.id !== id || "error" in message.data) throw invalid();
    const result = record.safeParse(message.data.result); if (!result.success) throw invalid();
    return { result: result.data, headers: response.headers };
  };
  const initialized = await rpc("initialize", 1, { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "DINARConnect", version: "1.0" } });
  const serverInfo = z.object({ name: z.string().min(1).max(100), version: z.string().min(1).max(100) }).safeParse(initialized.result.serverInfo);
  if (initialized.result.protocolVersion !== PROTOCOL || !serverInfo.success || !record.safeParse(initialized.result.capabilities).success ||
      !record.safeParse((initialized.result.capabilities as Record<string, unknown>).tools).success) throw invalid();
  const session = initialized.headers.get("mcp-session-id");
  if (session !== null) { if (!/^[\x21-\x7e]{1,256}$/.test(session)) throw invalid(); headers["mcp-session-id"] = session; }
  headers["mcp-protocol-version"] = PROTOCOL;
  try {
  await rpc("notifications/initialized");
  const listed = await rpc("tools/list", 2);
  if (!Array.isArray(listed.result.tools) || listed.result.tools.length > 100) throw invalid();
  const matches = listed.result.tools.filter(tool => record.safeParse(tool).success && (tool as Record<string, unknown>).name === CONNECT_MCP_CATALOG_TOOL);
  if (matches.length !== 1) throw invalid();
  const tool = matches[0] as Record<string, unknown>, annotations = record.safeParse(tool.annotations);
  if (!annotations.success || annotations.data.readOnlyHint !== true || annotations.data.destructiveHint !== false || !record.safeParse(tool.inputSchema).success) throw invalid();
  try { if (connectDigest(tool.inputSchema) !== CONNECT_MCP_CATALOG_INPUT_SHA256) throw invalid(); } catch { throw invalid(); }
  const called = await rpc("tools/call", 3, { name: CONNECT_MCP_CATALOG_TOOL, arguments: {} });
  if ((called.result.isError !== undefined && called.result.isError !== false) || !Array.isArray(called.result.content) || called.result.content.length > 100) throw invalid();
  // Only structured output is authoritative. Text content/instructions are ignored.
  if (!record.safeParse(called.result.structuredContent).success) throw invalid();
  return parseConnectCatalogDocument(JSON.stringify(called.result.structuredContent));
  } finally {
    if (session !== null) {
      // Documented session cleanup only; no arbitrary HTTP write operation.
      // A provider may reject termination (405); never claim remote revocation.
      await network.request(endpoint, [hostname], { method: "DELETE", headers, endMcpSession: true }).catch(() => undefined);
    }
  }

}
