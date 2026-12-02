/**
 * HTTP surface.
 *
 * Identity is supplied by the host (JassimAI) through headers; this process never invents a user.
 * Every handler requires a tenant id and passes it straight into the store, so one tenant can
 * never address another's connection.
 */
import { ConnectError, toPublicError } from "../core/errors";
import { createHash, randomBytes } from "node:crypto";
import type { ConnectService } from "../service/connect-service";
import type { CommerceEngine } from "../commerce/engine";
import { commerceRoute } from "./commerce-routes";
import { renderConsentPage } from "./page";

export interface AppOptions {
  service: ConnectService;
  /** Shared secret the host presents. In production this is JassimAI's service token. */
  adminToken: string;
  /** Allows POST /api/v1/tenants for local setup and the acceptance run only. */
  allowTenantBootstrap?: boolean;
  /** Commerce surface (products, cart, checkout orchestration). Off when omitted. */
  commerce?: CommerceEngine;
}

/** One-shot page tokens (5 minutes), bound to nothing but the form they were rendered in. */
const CSRF = new Map<string, number>();

function issueCsrf(): string {
  const token = randomBytes(16).toString("hex");
  const now = Date.now();
  for (const [key, expires] of CSRF) if (expires < now) CSRF.delete(key);
  CSRF.set(token, now + 5 * 60_000);
  return token;
}

function consumeCsrf(token: string): boolean {
  const expires = CSRF.get(token);
  if (!expires || expires < Date.now()) return false;
  CSRF.delete(token);
  return true;
}

interface Context {
  tenantId: string;
  actorId: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!/application\/json/i.test(type)) throw new ConnectError("INVALID_REQUEST", "المطلوب JSON");
  const text = await request.text();
  if (text.length > 512 * 1024) throw new ConnectError("INVALID_REQUEST", "حجم الطلب كبير");
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    return parsed as Record<string, unknown>;
  } catch {
    throw new ConnectError("INVALID_REQUEST", "JSON غير صالح");
  }
}

export function createHandler(options: AppOptions): (request: Request) => Promise<Response> {
  const { service, adminToken } = options;
  /** In-flight executions that the host can cancel by its own request id. */
  const inflight = new Map<string, AbortController>();

  const authenticate = (request: Request): Context => {
    const token = request.headers.get("x-connect-token") ?? "";
    const expected = Buffer.from(adminToken, "utf8");
    const provided = Buffer.from(token, "utf8");
    if (expected.length !== provided.length || !createHash("sha256").update(provided).digest().equals(createHash("sha256").update(expected).digest())) {
      throw new ConnectError("UNAUTHORIZED", "غير مصرح");
    }
    const tenantId = request.headers.get("x-tenant-id");
    const actorId = request.headers.get("x-actor-id");
    if (!tenantId || !/^[A-Za-z0-9-]{8,64}$/.test(tenantId)) throw new ConnectError("UNAUTHORIZED", "هوية المستأجر مطلوبة");
    if (!actorId || actorId.length > 120) throw new ConnectError("UNAUTHORIZED", "هوية المنفّذ مطلوبة");
    return { tenantId, actorId };
  };

  const route = async (request: Request, url: URL): Promise<Response> => {
    // ── tenant bootstrap (local/dev only) ─────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/tenants" && request.method === "POST") {
      if (!options.allowTenantBootstrap) throw new ConnectError("INVALID_REQUEST", "غير متاح");
      const body = await readJson(request);
      const name = typeof body.name === "string" ? body.name : "متجر";
      return json({ tenant: service.store.createTenant(name) }, 201);
    }

    // ── owner consent page ───────────────────────────────────────────────────────────────────
    const pageMatch = /^\/connect\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (pageMatch) {
      const connectionId = pageMatch[1]!;
      const tenantId = url.searchParams.get("tenant") ?? "";
      const connection = service.store.getConnection(tenantId, connectionId);
      if (!connection) return html("<p>الاتصال غير موجود.</p>", 404);
      const capabilities = service.listCapabilities(tenantId, connectionId);
      if (request.method === "GET") {
        const csrf = issueCsrf();
        return html(
          renderConsentPage({
            connectionId,
            hostname: connection.hostname,
            csrf,
            capabilities: capabilities.map((capability) => ({
              key: capability.key,
              name: capability.name,
              access: capability.access,
              risk: capability.risk,
              granted: capability.granted,
              scopes: capability.scopes,
            })),
          }),
        );
      }
      if (request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (!consumeCsrf(form.get("csrf") ?? "")) return html("<p>رمز حماية الصفحة غير صالح.</p>", 400);
        if (form.get("action") === "revoke") {
          service.revoke(tenantId, connectionId, "owner-page");
          return html("<p>تم إلغاء الاتصال. يمكنك إغلاق الصفحة.</p>");
        }
        const granted = new Set(form.getAll("grant"));
        for (const capability of capabilities) {
          service.setGrant(tenantId, connectionId, capability.key, granted.has(capability.key), "owner-page");
        }
        return html("<p>تم حفظ الصلاحيات على الخادم. يمكنك إغلاق الصفحة.</p>");
      }
    }

    // Liveness only: no tenant data, no token required.
    if (url.pathname === "/api/v1/health") return json({ ok: true, service: "jassim-connect" });

    if (!url.pathname.startsWith("/api/v1/")) return json({ error: { code: "NOT_FOUND", message: "غير موجود" } }, 404);
    const context = authenticate(request);

    // ── commerce ─────────────────────────────────────────────────────────────────────────────
    if (options.commerce && url.pathname.startsWith("/api/v1/commerce/")) {
      return commerceRoute(request, url, context, options.commerce);
    }

    // ── discovery ─────────────────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/discover" && request.method === "POST") {
      const body = await readJson(request);
      if (typeof body.url !== "string") throw new ConnectError("INVALID_REQUEST", "أدخل رابط الموقع");
      const report = await service.discover(body.url);
      service.store.audit({
        tenantId: context.tenantId,
        actorType: "OWNER",
        actorId: context.actorId,
        action: "DISCOVERY_RUN",
        detail: { host: report.site.hostname, capabilities: report.capabilities.length },
        outcome: "OK",
      });
      return json({ report });
    }

    // ── connections ───────────────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/connections" && request.method === "GET") {
      return json({ connections: service.listConnections(context.tenantId) });
    }
    if (url.pathname === "/api/v1/connections" && request.method === "POST") {
      const body = await readJson(request);
      if (typeof body.url !== "string") throw new ConnectError("INVALID_REQUEST", "أدخل رابط الموقع");
      const grants = body.grants === "all" || body.grants === "none" ? body.grants : Array.isArray(body.grants) ? body.grants.filter((key): key is string => typeof key === "string") : "none";
      const created = await service.createConnection({
        tenantId: context.tenantId,
        actorId: context.actorId,
        url: body.url,
        grants,
        ...(body.credential ? { credential: body.credential } : {}),
        ...(body.oauth && typeof body.oauth === "object" ? { oauth: body.oauth as never } : {}),
      });
      return json(created, 201);
    }

    const taskCancelMatch = /^\/api\/v1\/connections\/([0-9a-f-]{36})\/a2a\/tasks\/([A-Za-z0-9_.:-]{1,120})\/cancel$/.exec(url.pathname);
    if (taskCancelMatch && request.method === "POST") {
      return json(
        await service.cancelRemoteTask(context.tenantId, taskCancelMatch[1]!, context.actorId, taskCancelMatch[2]!),
      );
    }

    const connectionMatch = /^\/api\/v1\/connections\/([0-9a-f-]{36})(?:\/(grants|credentials|refresh|oauth|oauth\/start|oauth\/status))?$/.exec(url.pathname);
    if (connectionMatch) {
      const connectionId = connectionMatch[1]!;
      const action = connectionMatch[2];
      if (request.method === "GET" && !action) return json(service.getConnection(context.tenantId, connectionId));
      if (request.method === "DELETE" && !action) {
        return json(service.revoke(context.tenantId, connectionId, context.actorId));
      }
      if (action === "grants" && request.method === "PATCH") {
        const body = await readJson(request);
        if (typeof body.capabilityKey !== "string" || typeof body.granted !== "boolean") {
          throw new ConnectError("INVALID_REQUEST", "حدد القدرة والقرار");
        }
        return json(service.setGrant(context.tenantId, connectionId, body.capabilityKey, body.granted, context.actorId));
      }
      if (action === "credentials" && request.method === "POST") {
        const body = await readJson(request);
        return json(service.sealCredential(context.tenantId, connectionId, body.credential), 201);
      }
      if (action === "refresh" && request.method === "POST") {
        return json(await service.refreshConnection(context.tenantId, connectionId, context.actorId));
      }
      if (action === "oauth" && request.method === "DELETE") {
        return json(await service.disconnectOAuth(context.tenantId, connectionId, context.actorId));
      }
      if (action === "oauth/start" && request.method === "POST") {
        const body = await readJson(request);
        if (typeof body.redirectUri !== "string") throw new ConnectError("INVALID_REQUEST", "عنوان العودة مطلوب");
        return json(
          await service.startOAuth(context.tenantId, connectionId, context.actorId, {
            redirectUri: body.redirectUri,
            scopes: Array.isArray(body.scopes) ? body.scopes.filter((scope): scope is string => typeof scope === "string") : [],
            ...(typeof body.clientId === "string" ? { clientId: body.clientId } : {}),
            ...(typeof body.clientSecret === "string" ? { clientSecret: body.clientSecret } : {}),
          }),
        );
      }
      if (action === "oauth/status" && request.method === "GET") {
        service.store.requireConnection(context.tenantId, connectionId);
        return json(service.oauth.status(context.tenantId, connectionId));
      }
    }

    // ── capability registry ──────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/tools" && request.method === "GET") {
      const query = (url.searchParams.get("q") ?? "").slice(0, 120);
      return json({ tools: service.search(context.tenantId, query, Number(url.searchParams.get("limit") ?? 10)) });
    }
    if (url.pathname === "/api/v1/tools/search" && request.method === "GET") {
      const access = url.searchParams.get("access");
      return json({
        page: service.runtime.search({
          tenantId: context.tenantId,
          query: (url.searchParams.get("q") ?? "").slice(0, 120),
          ...(url.searchParams.get("intent") ? { intent: (url.searchParams.get("intent") ?? "").slice(0, 200) } : {}),
          ...(url.searchParams.get("connectionId") ? { connectionId: url.searchParams.get("connectionId") ?? undefined } : {}),
          ...(access === "READ" || access === "WRITE" || access === "EXECUTE" ? { access } : {}),
          ...(url.searchParams.get("grantedOnly") === "1" ? { grantedOnly: true } : {}),
          ...(url.searchParams.get("cursor") ? { cursor: url.searchParams.get("cursor") } : {}),
          limit: Number(url.searchParams.get("limit") ?? 10),
          ...(url.searchParams.get("maxTokens") ? { maxTokens: Number(url.searchParams.get("maxTokens")) } : {}),
        }),
      });
    }
    if (url.pathname === "/api/v1/tools/load" && request.method === "POST") {
      const body = await readJson(request);
      const ids = Array.isArray(body.capabilityIds)
        ? body.capabilityIds.filter((id): id is string => typeof id === "string").slice(0, 25)
        : [];
      return json(service.runtime.load({ tenantId: context.tenantId, capabilityIds: ids }));
    }
    if (url.pathname === "/api/v1/tools/stats" && request.method === "GET") {
      return json({ stats: service.runtime.stats(context.tenantId) });
    }

    // ── approvals ────────────────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/approvals" && request.method === "POST") {
      const body = await readJson(request);
      return json(
        await service.requestApproval({
          tenantId: context.tenantId,
          actorId: context.actorId,
          connectionId: String(body.connectionId ?? ""),
          capabilityKey: String(body.capabilityKey ?? ""),
          args: (body.arguments ?? {}) as Record<string, unknown>,
        }),
        201,
      );
    }
    const approvalMatch = /^\/api\/v1\/approvals\/([0-9a-f-]{36})\/decision$/.exec(url.pathname);
    if (approvalMatch && request.method === "POST") {
      const body = await readJson(request);
      const decision = body.decision === "APPROVED" ? "APPROVED" : "DENIED";
      return json(service.decideApproval(context.tenantId, approvalMatch[1]!, context.actorId, decision));
    }

    // ── execution ────────────────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/execute" && request.method === "POST") {
      const body = await readJson(request);
      if (typeof body.connectionId !== "string" || typeof body.capabilityKey !== "string") {
        throw new ConnectError("INVALID_REQUEST", "حدد الاتصال والقدرة");
      }
      const requestId = typeof body.requestId === "string" ? body.requestId.slice(0, 120) : null;
      const controller = requestId ? new AbortController() : null;
      if (requestId && controller) inflight.set(requestId, controller);
      try {
        const outcome = await service.execute({
          tenantId: context.tenantId,
          actorId: context.actorId,
          connectionId: body.connectionId,
          capabilityKey: body.capabilityKey,
          args: (body.arguments ?? {}) as Record<string, unknown>,
          ...(typeof body.approvalId === "string" ? { approvalId: body.approvalId } : {}),
          ...(typeof body.idempotencyKey === "string" ? { idempotencyKey: body.idempotencyKey } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
        return json({ result: outcome });
      } finally {
        if (requestId) inflight.delete(requestId);
      }
    }
    const cancelMatch = /^\/api\/v1\/execute\/([A-Za-z0-9_.:-]{1,120})\/cancel$/.exec(url.pathname);
    if (cancelMatch && request.method === "POST") {
      const controller = inflight.get(cancelMatch[1]!);
      if (!controller) return json({ cancelled: false, reason: "NOT_RUNNING" });
      controller.abort();
      return json({ cancelled: true });
    }

    // ── audit / observability ────────────────────────────────────────────────────────────────
    if (url.pathname === "/api/v1/executions" && request.method === "GET") {
      return json({ executions: service.store.listExecutions(context.tenantId) });
    }
    if (url.pathname === "/api/v1/audit" && request.method === "GET") {
      return json({ audit: service.store.listAudit(context.tenantId) });
    }
    return json({ error: { code: "NOT_FOUND", message: "المسار غير موجود" } }, 404);
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // OAuth callback carries no tenant header: the state secret identifies the connection.
    if (url.pathname === "/oauth/callback" && request.method === "GET") {
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const connectionId = url.searchParams.get("connection") ?? "";
      const tenantId = url.searchParams.get("tenant") ?? "";
      try {
        const result = await service.completeOAuth(tenantId, connectionId, "oauth-callback", { code, state });
        return html(`<p>تم ربط الحساب. النطاق: ${result.scope || "غير محدد"}</p>`);
      } catch (error) {
        const publicError = toPublicError(error);
        return html(`<p>تعذّر إكمال الربط (${(publicError.body as { error: { code: string } }).error.code}).</p>`, publicError.status);
      }
    }
    try {
      return await route(request, url);
    } catch (error) {
      const { status, body } = toPublicError(error);
      return json(body, status);
    }
  };
}
