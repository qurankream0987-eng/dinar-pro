/**
 * WebMCP adapter.
 *
 * WebMCP is an early-preview browser API: `document.modelContext.registerTool()` in a secure
 * context, with `getTools()`/`executeTool()` available to an authorized agent harness. Ordinary
 * websites do not have it, and it cannot be discovered by fetching HTML. Connect therefore treats
 * it as a *feature-gated* adapter fed by a bridge the host supplies; when no bridge is present the
 * capability is reported as unsupported rather than guessed.
 *
 * Security: the page's JavaScript executes inside the page's own origin, so the bridge must only
 * expose tools from a page the owner opened. The adapter never receives page secrets, and the
 * result is still schema-checked by the execution engine.
 */
import { ConnectError } from "../core/errors";
import type { WebMcpBridge } from "../browser/contracts";
import type { AdapterRequest, AdapterResponse, ProtocolAdapter } from "./index";

export class WebMcpAdapter implements ProtocolAdapter {
  readonly protocol = "WEBMCP" as const;

  constructor(private readonly bridge: WebMcpBridge | null) {}

  async invoke(_client: unknown, _policy: unknown, request: AdapterRequest): Promise<AdapterResponse> {
    if (!this.bridge || !this.bridge.available) {
      throw new ConnectError("UNSUPPORTED_PROTOCOL", "WebMCP غير متاح: لا توجد جلسة متصفح مصرّح بها");
    }
    const operation = request.capability.operation;
    const pageUrl = operation.pageUrl;
    if (!pageUrl) throw new ConnectError("CAPABILITY_NOT_FOUND", "قدرة WebMCP بلا صفحة مصدر");
    const started = Date.now();
    const result = await this.bridge.callTool(new URL(pageUrl).origin, operation.toolName ?? operation.key, request.args, {
      timeoutMs: 8_000,
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (!result.ok) {
      throw new ConnectError("PROVIDER_ERROR", "رفضت الصفحة تنفيذ الأداة");
    }
    return {
      status: 200,
      data: result.result ?? null,
      contentType: "application/json",
      requestUrl: pageUrl,
      durationMs: Date.now() - started,
    };
  }
}
