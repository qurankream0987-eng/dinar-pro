/**
 * Safe outbound HTTP client.
 *
 * Everything the engine fetches — a merchant site, an OpenAPI document, a token endpoint, an MCP
 * server — goes through here. The client:
 *   · rewrites every hop to the validated IP (no DNS-rebinding window),
 *   · re-validates every redirect (scheme, host, resolved address),
 *   · refuses to follow redirects on non-idempotent requests,
 *   · bounds wall-clock time, redirect count and response size,
 *   · enforces an explicit content-type allow list.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { ConnectError } from "../core/errors";
import { createLogger, type Logger } from "../core/logger";
import { assertUrlAllowed, resolveTarget, type NetworkPolicy } from "./guard";

export interface SafeRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  /** Allowed response content types; the first match wins. Rejects everything else. */
  accept?: RegExp[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Aborts the in-flight request; the caller sees CANCELLED, never a partial success. */
  signal?: AbortSignal;
}

export interface SafeResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  text: string;
  contentType: string;
  bytes: number;
  redirects: string[];
  durationMs: number;
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

export class SafeHttpClient {
  constructor(
    private readonly policy: NetworkPolicy,
    private readonly logger: Logger = createLogger("http"),
  ) {}

  async request(rawUrl: string, options: SafeRequestOptions = {}): Promise<SafeResponse> {
    const started = Date.now();
    const method = options.method ?? "GET";
    const maxRedirects = options.maxRedirects ?? this.policy.maxRedirects;
    const redirects: string[] = [];
    let currentUrl = rawUrl;
    let currentMethod = method;
    let body = options.body;
    let headers = { ...(options.headers ?? {}) };

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (options.signal?.aborted) throw new ConnectError("CANCELLED", "أُلغي الطلب");
      const target = await resolveTarget(assertUrlAllowed(currentUrl, this.policy), this.policy);
      const response = await this.sendOnce(target, currentMethod, headers, body, options);

      if (!REDIRECT_STATUS.has(response.status) || !response.headers.location) {
        this.logger.debug("fetch", { host: target.hostname, status: response.status, bytes: response.bytes, ms: Date.now() - started });
        return { ...response, redirects, durationMs: Date.now() - started };
      }

      if (currentMethod !== "GET" && currentMethod !== "HEAD") {
        // A write that comes back as a redirect may already have been applied upstream.
        throw new ConnectError("REDIRECT_BLOCKED", "رُفض متابعة إعادة توجيه لعملية غير قراءة");
      }

      let next: string;
      try {
        next = new URL(response.headers.location, target.url.href).href;
      } catch {
        throw new ConnectError("REDIRECT_BLOCKED", "إعادة توجيه غير صالحة");
      }
      assertUrlAllowed(next, this.policy);
      redirects.push(next);
      this.logger.debug("redirect", { to: new URL(next).hostname });
      currentUrl = next;
      // 303 changes the method; 301/302 on GET stay GET.
      if (response.status === 303) currentMethod = "GET";
      if (currentMethod === "GET") body = undefined;
      headers = { ...headers };
      delete headers["content-type"];
      delete headers["content-length"];
    }

    throw new ConnectError("TOO_MANY_REDIRECTS", "عدد إعادات التوجيه تجاوز الحد");
  }

  private sendOnce(
    target: Awaited<ReturnType<typeof resolveTarget>>,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
    options: SafeRequestOptions,
  ): Promise<SafeResponse> {
    const timeoutMs = options.timeoutMs ?? this.policy.timeoutMs;
    const maxBytes = options.maxBytes ?? this.policy.maxBytes;
    const hostHeader = target.port === (target.secure ? 443 : 80) ? target.hostname : `${target.hostname}:${target.port}`;
    const payload = body === undefined ? undefined : Buffer.from(body, "utf8");
    const requestHeaders: Record<string, string> = {
      "user-agent": "JassimConnect/0.1 (+https://jassim.ai/connect)",
      "accept-encoding": "identity",
      ...(payload ? { "content-length": String(payload.length) } : {}),
      ...headers,
      host: hostHeader,
    };
    delete requestHeaders["connection"];

    return new Promise<SafeResponse>((resolve, reject) => {
      const transport = target.secure ? httpsRequest : httpRequest;
      const request = transport(
        {
          host: target.address,
          port: target.port,
          method,
          path: `${target.url.pathname}${target.url.search}`,
          headers: requestHeaders,
          ...(target.secure
            ? { servername: target.hostname, rejectUnauthorized: true, ALPNProtocols: ["http/1.1"] }
            : {}),
          // The address is already resolved and validated: never let Node resolve again.
          lookup: ((_host: string, _options: unknown, callback: (...args: unknown[]) => void) =>
            callback(null, target.address, target.family)) as never,
        } as never,
        (response) => {
          const status = response.statusCode ?? 0;
          const responseHeaders: Record<string, string> = {};
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            responseHeaders[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          let settled = false;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) {
              response.destroy();
              reject(error);
              return;
            }
            const buffer = Buffer.concat(chunks);
            const text = buffer.toString("utf8");
            const contentType = responseHeaders["content-type"] ?? "";
            // A redirect, an accepted notification (202) or an empty body carries no content contract.
            const bodyless = REDIRECT_STATUS.has(status) || status === 202 || status === 204 || status === 205 || bytes === 0;
            if (options.accept && options.accept.length && !bodyless) {
              const allowed = options.accept.some((pattern) => pattern.test(contentType));
              if (!allowed) {
                reject(
                  new ConnectError("UNSUPPORTED_CONTENT_TYPE", `نوع استجابة غير مسموح (${contentType.slice(0, 60) || "غير محدد"})`),
                );
                return;
              }
            }
            resolve({
              url: target.url.href,
              finalUrl: target.url.href,
              status,
              headers: responseHeaders,
              text,
              contentType,
              bytes,
              redirects: [],
              durationMs: 0,
            });
          };
          const timer = setTimeout(() => finish(new ConnectError("UPSTREAM_TIMEOUT", "تجاوز الخادم المهلة الزمنية")), timeoutMs);

          response.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              finish(new ConnectError("RESPONSE_TOO_LARGE", "استجابة الخادم تجاوزت الحد المسموح"));
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () => finish());
          response.on("error", (error) => finish(new ConnectError("UPSTREAM_UNAVAILABLE", `تعذّر قراءة الاستجابة: ${error.message.slice(0, 80)}`)));
        },
      );

      request.setTimeout(timeoutMs, () => {
        request.destroy(new ConnectError("UPSTREAM_TIMEOUT", "تجاوز الخادم المهلة الزمنية"));
      });
      if (options.signal) {
        const abort = () => request.destroy(new ConnectError("CANCELLED", "أُلغي الطلب"));
        if (options.signal.aborted) abort();
        else options.signal.addEventListener("abort", abort, { once: true });
        request.on("close", () => options.signal?.removeEventListener("abort", abort));
      }
      request.on("error", (error) => {
        if (error instanceof ConnectError) return reject(error);
        reject(new ConnectError("UPSTREAM_UNAVAILABLE", "تعذّر الاتصال بالخادم"));
      });
      if (payload) request.write(payload);
      request.end();
    });
  }
}
