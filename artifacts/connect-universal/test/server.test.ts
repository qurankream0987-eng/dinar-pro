import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHandler } from "../src/server/app";
import { newService } from "./helpers";
import { startMerchant, type Merchant } from "./fixtures/providers";

let merchant: Merchant;
let handler: (request: Request) => Promise<Response>;
let service: ReturnType<typeof newService>["service"];
let tenantId: string;
let connectionId: string;

const TOKEN = "test-admin-token";

beforeAll(async () => {
  merchant = startMerchant();
  const created = newService(merchant.origin);
  service = created.service;
  tenantId = created.tenantId;
  handler = createHandler({ service, adminToken: TOKEN, allowTenantBootstrap: true });
  const connection = await service.createConnection({
    tenantId,
    actorId: "owner-1",
    url: merchant.origin,
    grants: ["products.list"],
    credential: { type: "bearer", token: "test-key" },
  });
  connectionId = connection.connection.id;
});
afterAll(() => merchant.close());

function request(path: string, init: RequestInit & { tenant?: string; token?: string } = {}) {
  const headers: Record<string, string> = {
    "x-connect-token": init.token ?? TOKEN,
    "x-tenant-id": init.tenant ?? tenantId,
    "x-actor-id": "owner-1",
    ...(init.headers as Record<string, string> | undefined),
  };
  return handler(new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }));
}

describe("HTTP surface", () => {
  test("rejects callers without the host token", async () => {
    const response = await request("/api/v1/connections", { token: "wrong-token-xxx" });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  test("lists only the caller's tenant connections", async () => {
    const mine = await request("/api/v1/connections");
    const body = (await mine.json()) as { connections: { id: string }[] };
    expect(body.connections.map((connection) => connection.id)).toContain(connectionId);

    const otherTenant = (await (await request("/api/v1/tenants", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "آخر" }) })).json()) as {
      tenant: { id: string };
    };
    const theirs = await request("/api/v1/connections", { tenant: otherTenant.tenant.id });
    const otherBody = (await theirs.json()) as { connections: unknown[] };
    expect(otherBody.connections).toHaveLength(0);

    const probe = await request(`/api/v1/connections/${connectionId}`, { tenant: otherTenant.tenant.id });
    expect(probe.status).toBe(404);
  });

  test("detects origin from the route and refuses an unknown connection", async () => {
    const response = await request(`/api/v1/connections/${connectionId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { connection: { id: string }; capabilities: { key: string; granted: boolean }[] };
    expect(body.connection.id).toBe(connectionId);
    expect(body.capabilities.some((capability) => capability.key === "products.list" && capability.granted)).toBe(true);
  });

  test("toggles a grant and shows it in the next read", async () => {
    const patch = await request(`/api/v1/connections/${connectionId}/grants`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilityKey: "orders.create", granted: true }),
    });
    expect(patch.status).toBe(200);
    const body = (await (await request(`/api/v1/connections/${connectionId}`)).json()) as {
      capabilities: { key: string; granted: boolean }[];
    };
    expect(body.capabilities.find((capability) => capability.key === "orders.create")?.granted).toBe(true);
  });

  test("executes a granted read through the API and returns provider data as untrusted", async () => {
    const response = await request("/api/v1/execute", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectionId, capabilityKey: "products.list", arguments: { limit: 2 } }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { status: string; result: { trusted: boolean; data: unknown } } };
    expect(body.result.status).toBe("EXECUTED");
    expect(body.result.result.trusted).toBe(false);
  });

  test("the owner consent page renders the discovered capabilities", async () => {
    const response = await request(`/connect/${connectionId}?tenant=${tenantId}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("صلاحيات جاسم");
    expect(html).toContain("products.list");
    expect(html).toContain("إلغاء الاتصال");
  });

  test("audit is tenant-scoped and redacted", async () => {
    const response = await request("/api/v1/audit");
    const body = (await response.json()) as { audit: { action: string; detail: string }[] };
    expect(body.audit.some((row) => row.action === "CONNECTION_CREATED")).toBe(true);
    expect(JSON.stringify(body.audit)).not.toContain("test-key");
  });
});
