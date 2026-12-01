/**
 * Bridge contracts for execution contexts Connect cannot host itself.
 *
 * WebMCP tools and browser automation run in a browser the *owner* authorized. Connect never
 * launches an invisible browser with someone's cookies: the host (a browser extension, a desktop
 * agent, or the JassimAI browser runtime) implements these interfaces and passes an instance in.
 * The engine then treats the bridge exactly like any other adapter — with the same grants,
 * consent, schema validation and verification.
 *
 * Keeping the contract here (not in the browser) means the server cannot be tricked into thinking
 * a tool ran: `callTool` returns a typed result, and the capability's outputSchema still has to
 * match before the result is reported as verified.
 */
import type { BrowserObstacle, BrowserStep } from "../core/types";

export interface WebMcpToolDescriptor {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  origin?: string;
}

export interface WebMcpCallResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface WebMcpBridge {
  readonly available: boolean;
  /** `document.modelContext.getTools()` in a compatible, secure browser context. */
  listTools(origin: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<WebMcpToolDescriptor[]>;
  /** `document.modelContext.executeTool(tool, input, { signal })`. */
  callTool(
    origin: string,
    name: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<WebMcpCallResult>;
  /** Navigates the controlled tab; used to reach the page that registers the tools. */
  navigate?(origin: string, url: string): Promise<void>;
}

export interface BrowserProduct {
  id: string;
  title: string;
  price?: number;
  url?: string;
}

export interface BrowserPageSnapshot {
  url: string;
  title: string;
  /** Visible text, already reduced by the bridge; treated as untrusted provider content. */
  text: string;
  obstacle: BrowserObstacle | null;
  products?: BrowserProduct[];
}

/**
 * A controlled browser context. `act` performs one accessibility-targeted step at a time so the
 * server decides the sequence; the bridge never receives free-form instructions to interpret.
 */
export interface BrowserAutomationBridge {
  readonly available: boolean;
  open(url: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<BrowserPageSnapshot>;
  act(
    step: BrowserStep & { args?: Record<string, unknown> },
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<BrowserPageSnapshot>;
  close(): Promise<void>;
}
