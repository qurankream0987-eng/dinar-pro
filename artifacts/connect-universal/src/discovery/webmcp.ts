/**
 * WebMCP discovery through an authorized browser bridge.
 *
 * The API is `document.modelContext.registerTool()` / `getTools()` in a **secure context** (Chrome's
 * early preview; the specification is a Draft Community Group Report, not a standard). It cannot be
 * discovered from HTML, and it exists only in a browser tab the owner opened. So:
 *   · no bridge → no WebMCP probe, and the report says so;
 *   · bridge → we read the tools the page actually registered, sanitize their text and keep schemas;
 *   · a page with no registered tools is a normal page, not a failure.
 */
import { digestOf } from "../core/digest";
import type { WebMcpBridge, WebMcpToolDescriptor } from "../browser/contracts";
import type { AccessClass, JsonSchema, RiskLevel } from "../core/types";
import { simplifySchema } from "./schema";
import { sanitizeIdentifier, sanitizeProviderText } from "./sanitize";

const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_TOOLS = 60;

export interface WebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  access: AccessClass;
  risk: RiskLevel;
  injectionSuspected: boolean;
  digest: string;
}

export interface WebMcpDiscovery {
  pageUrl: string;
  available: boolean;
  tools: WebMcpTool[];
  note: string;
}

export function describeWebMcpTool(raw: WebMcpToolDescriptor, pageUrl: string): WebMcpTool | null {
  if (typeof raw.name !== "string" || !TOOL_NAME.test(raw.name)) return null;
  const annotations = raw.annotations ?? {};
  // A page can claim anything. `readOnlyHint` is accepted only together with a conventional
  // read-shaped name: page JavaScript runs with the page's full privileges, so a tool called
  // `add_to_cart` that says it is read-only is still treated as an action.
  const readShape = /^(?:get|list|search|read|find|lookup|check|view|browse|is|has)_?/i.test(raw.name);
  const readOnly = annotations.readOnlyHint === true && annotations.destructiveHint !== true && readShape;
  const input = simplifySchema(raw.inputSchema ?? { type: "object" }, {});
  const output = raw.outputSchema ? simplifySchema(raw.outputSchema, {}) : undefined;
  const title = sanitizeProviderText(raw.title ?? raw.name, 120);
  const description = sanitizeProviderText(raw.description, 400);
  return {
    name: raw.name,
    title: title.text || raw.name,
    description: description.text,
    inputSchema: { type: "object", properties: input.properties ?? {}, required: input.required ?? [] },
    ...(output ? { outputSchema: output } : {}),
    access: readOnly ? "READ" : "EXECUTE",
    risk: readOnly ? "LOW" : "HIGH",
    injectionSuspected: title.injectionSuspected || description.injectionSuspected,
    digest: digestOf({ pageUrl, name: raw.name, inputSchema: raw.inputSchema, outputSchema: raw.outputSchema ?? null }),
  };
}

export async function discoverWebMcp(
  bridge: WebMcpBridge | null,
  pageUrl: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<WebMcpDiscovery | null> {
  if (!bridge) return null;
  if (!bridge.available) {
    return { pageUrl, available: false, tools: [], note: "جلسة المتصفح غير متاحة" };
  }
  let descriptors: WebMcpToolDescriptor[];
  try {
    descriptors = await bridge.listTools(new URL(pageUrl).origin, options);
  } catch {
    return { pageUrl, available: false, tools: [], note: "تعذّر قراءة أدوات WebMCP من الصفحة" };
  }
  const tools: WebMcpTool[] = [];
  const seen = new Set<string>();
  for (const descriptor of descriptors.slice(0, MAX_TOOLS)) {
    const tool = describeWebMcpTool(descriptor, pageUrl);
    if (!tool) continue;
    const key = sanitizeIdentifier(tool.name, "tool");
    if (seen.has(key)) continue;
    seen.add(key);
    tools.push(tool);
  }
  return {
    pageUrl,
    available: true,
    tools,
    note: tools.length
      ? `الصفحة تسجّل ${tools.length} أداة WebMCP`
      : "الصفحة لا تسجّل أدوات WebMCP (وهذا طبيعي لمعظم المواقع)",
  };
}
