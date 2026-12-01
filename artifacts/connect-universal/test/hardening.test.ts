/**
 * Hardening checks added with the expansion: MCP list-changed metadata, tool-list drift on refresh,
 * and cross-tenant isolation for the new protocols and the runtime loader.
 */
import { describe, expect, test } from "bun:test";
import { startMerchant } from "./fixtures/providers";
import { startUniversalSite } from "./fixtures/universal";
import { newService } from "./helpers";

const merchant = startMerchant();

describe("tool-list drift", () => {
  test("MCP advertises list_changed only when the server really does", async () => {
    const { service } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    expect(report.protocols.mcp.endpoints[0]!.listChanged).toBe(false);
    expect(report.protocols.mcp.endpoints[0]!.protocolVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("a refresh that sees a different operation digest degrades the capability and blocks it", async () => {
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
    // Simulate the provider republishing the operation with a different contract.
    service.store.replaceCapabilities(
      tenantId,
      created.connection.id,
      report.site.hostname,
      report.capabilities.map((capability) =>
        capability.key === "products.list" ? { ...capability, digest: `${capability.digest}-v2` } : capability,
      ),
    );
    const listed = service.listCapabilities(tenantId, created.connection.id);
    const drifted = listed.find((capability) => capability.key === "products.list")!;
    expect(drifted.verification).toBe("STALE");
    expect(drifted.state).toBe("DEGRADED");
    await expect(
      service.runtime.invoke({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
    const loaded = service.runtime.load({ tenantId, capabilityIds: [`${created.connection.id}:products.list`] });
    expect(loaded.tools).toHaveLength(0);
  });
});

describe("cross-tenant isolation on new protocols", () => {
  test("an A2A connection from one tenant is invisible to another tenant's registry", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId, actorId } = newService(site.origin);
      const report = await service.discover(site.origin);
      const created = await service.createConnection({
        tenantId,
        actorId,
        url: site.origin,
        grants: ["a2a.catalog_search"],
        report,
      });
      const intruder = "99999999-9999-9999-9999-999999999999";
      const page = service.runtime.search({ tenantId: intruder, query: "a2a", limit: 10 });
      expect(page.tools).toHaveLength(0);
      await expect(
        service.execute({
          tenantId: intruder,
          actorId: "intruder",
          connectionId: created.connection.id,
          capabilityKey: "a2a.catalog_search",
          args: { message: "hi" },
        }),
      ).rejects.toMatchObject({ code: "CONNECTION_NOT_FOUND" });
    } finally {
      site.close();
    }
  });

  test("the UCP payment handler is never turned into a callable tool", async () => {
    const site = startUniversalSite();
    try {
      const { service } = newService(site.origin);
      const report = await service.discover(site.origin);
      const keys = report.capabilities.map((capability) => capability.key);
      expect(keys.some((key) => key.includes("payment_handlers") || key.includes("com.google.pay"))).toBe(false);
    } finally {
      site.close();
    }
  });
});
