import { describe, expect, test } from "bun:test";
import { startMerchant } from "./fixtures/providers";
import { newService } from "./helpers";

async function onboard(service: ReturnType<typeof newService>["service"], tenantId: string, actorId: string) {
  const report = await service.discover(merchant.origin);
  return service.createConnection({
    tenantId,
    actorId,
    url: merchant.origin,
    grants: report.capabilities.map((item) => item.key),
    credential: { type: "bearer", token: "test-key" },
    report,
  });
}

const merchant = startMerchant();

describe("tool runtime: progressive discovery", () => {
  test("search returns summaries under a token budget and never a schema", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    await onboard(service, tenantId, actorId);
    const page = service.runtime.search({ tenantId, query: "", limit: 25, maxTokens: 200 });
    expect(page.tools.length).toBeGreaterThan(0);
    expect(page.tools.length).toBeLessThan(25);
    expect(page.tokenEstimate).toBeLessThanOrEqual(200);
    expect(page.nextCursor).not.toBeNull();
    expect(page.tools[0]).not.toHaveProperty("inputSchema");
    expect(page.tools.every((tool) => tool.description.length <= 240)).toBe(true);
  });

  test("load is the only way to get a schema, and only for granted capabilities", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: ["products.list"],
      credential: { type: "bearer", token: "test-key" },
      report,
    });
    const page = service.runtime.search({ tenantId, query: "products", limit: 10 });
    const grantedId = `${created.connection.id}:products.list`;
    const blocked = page.tools.find((tool) => !tool.granted);
    const loaded = service.runtime.load({ tenantId, capabilityIds: [grantedId, ...(blocked ? [blocked.capabilityId] : [])] });
    expect(loaded.tools).toHaveLength(1);
    expect(loaded.tools[0]!.capabilityId).toBe(grantedId);
    expect(loaded.tools[0]!.inputSchema.type).toBe("object");
    expect(loaded.tools[0]!.provenance.provider).toBe("127.0.0.1");
    if (blocked) expect(loaded.unavailable[0]!.state).toBe("BLOCKED");
    // No secret may ever appear in a tool definition the model can see.
    expect(JSON.stringify(loaded)).not.toContain("test-key");
  });

  test("load reports unknown and foreign ids instead of dropping them", async () => {
    const { service, tenantId } = newService(merchant.origin);
    const loaded = service.runtime.load({
      tenantId,
      capabilityIds: ["00000000-0000-0000-0000-000000000000:products.list", "not-an-id"],
    });
    expect(loaded.tools).toHaveLength(0);
    expect(loaded.unavailable).toHaveLength(2);
    expect(loaded.unavailable.every((item) => item.state === "NOT_FOUND")).toBe(true);
  });
});

describe("tool runtime: invocation", () => {
  test("invoke executes through the adapter and returns untrusted provenance", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId);
    const result = await service.runtime.invoke({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: { limit: 2 },
    });
    expect(result.ok).toBe(true);
    expect(result.provenance).toMatchObject({ source: "PROVIDER", trusted: false });
    expect(result.verification.confirmed).toBe(true);
    expect((result.data as { items: unknown[] }).items.length).toBe(2);
  });

  test("another tenant cannot invoke a connection it does not own", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId);
    await expect(
      service.runtime.invoke({
        tenantId: "99999999-9999-9999-9999-999999999999",
        actorId: "intruder",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CONNECTION_NOT_FOUND" });
  });

  test("a pre-aborted invocation never reaches the provider", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId);
    const controller = new AbortController();
    controller.abort();
    const before = merchant.state.calls["/api/products"] ?? 0;
    await expect(
      service.runtime.invoke({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(merchant.state.calls["/api/products"] ?? 0).toBe(before);
  });

  test("cancelling an unknown request id reports false rather than pretending", () => {
    const { service } = newService(merchant.origin);
    expect(service.runtime.cancel("does-not-exist")).toBe(false);
  });

  test("stats are tenant scoped", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    await onboard(service, tenantId, actorId);
    const stats = service.runtime.stats(tenantId);
    expect(stats.connections).toBe(1);
    expect(stats.capabilities).toBeGreaterThan(0);
    expect(stats.granted).toBeGreaterThan(0);
    const other = service.runtime.stats("99999999-9999-9999-9999-999999999999");
    expect(other).toMatchObject({ connections: 0, capabilities: 0, granted: 0 });
  });
});
