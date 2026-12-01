/**
 * Controlled browser fallback adapter.
 *
 * This adapter executes a *fixed, discovered step list* against an authorized browser session. It
 * performs one accessibility-targeted action at a time (never a JS snippet from the provider), and
 * after the last step it re-reads the page to produce evidence. It refuses to act when the page
 * reports a login wall, MFA prompt, CAPTCHA or access denial: those require the person, and Connect
 * never bypasses them.
 *
 * Only read-only page operations are executable in this release. Checkout/submission over a browser
 * is deliberately NOT implemented: reporting a transaction as done without server-side evidence
 * would be a false claim, and the mission forbids that.
 */
import { ConnectError } from "../core/errors";
import type { BrowserAutomationBridge } from "../browser/contracts";
import type { AdapterRequest, AdapterResponse, ProtocolAdapter } from "./index";
import { digestOf } from "../core/digest";

export class BrowserAdapter implements ProtocolAdapter {
  readonly protocol = "BROWSER" as const;

  constructor(private readonly bridge: BrowserAutomationBridge | null) {}

  async invoke(_client: unknown, _policy: unknown, request: AdapterRequest): Promise<AdapterResponse> {
    if (!this.bridge || !this.bridge.available) {
      throw new ConnectError("UNSUPPORTED_PROTOCOL", "أتمتة المتصفح غير متاحة: لا توجد جلسة مصرّح بها");
    }
    const capability = request.capability;
    if (capability.access !== "READ") {
      throw new ConnectError("UNSUPPORTED_PROTOCOL", "عمليات المتصفح غير القرائية غير منفَّذة في هذا الإصدار");
    }
    const started = Date.now();
    const pageUrl = capability.operation.pageUrl;
    if (!pageUrl) throw new ConnectError("CAPABILITY_NOT_FOUND", "قدرة المتصفح بلا صفحة مصدر");

    // The first step is always the page itself; later steps come from the discovered plan.
    let snapshot = await this.bridge.open(pageUrl, { timeoutMs: 10_000, ...(request.signal ? { signal: request.signal } : {}) });
    if (snapshot.obstacle) {
      throw new ConnectError("BROWSER_OBSTACLE", `الصفحة تتطلب تدخّل المستخدم: ${snapshot.obstacle}`, {
        obstacle: snapshot.obstacle,
        pageUrl: snapshot.url,
      });
    }
    for (const step of capability.operation.steps ?? []) {
      snapshot = await this.bridge.act(
        { ...step, args: request.args },
        { timeoutMs: 10_000, ...(request.signal ? { signal: request.signal } : {}) },
      );
      if (snapshot.obstacle) {
        throw new ConnectError("BROWSER_OBSTACLE", `الصفحة تتطلب تدخّل المستخدم: ${snapshot.obstacle}`, {
          obstacle: snapshot.obstacle,
          pageUrl: snapshot.url,
        });
      }
    }

    const id = typeof request.args.id === "string" ? request.args.id : undefined;
    const products = snapshot.products ?? [];
    const data =
      capability.key.endsWith(".get") && id
        ? products.find((product) => product.id === id) ?? null
        : { products };
    return {
      status: 200,
      data,
      contentType: "application/json",
      requestUrl: snapshot.url,
      durationMs: Date.now() - started,
    };
  }
}

/** Evidence a browser result carries: page, digest, and the fact it was observed, not asserted. */
export function browserEvidence(pageUrl: string, snapshotText: string): { pageUrl: string; digest: string; observedAt: string } {
  return { pageUrl, digest: digestOf(snapshotText.slice(0, 4_000)), observedAt: new Date().toISOString() };
}
