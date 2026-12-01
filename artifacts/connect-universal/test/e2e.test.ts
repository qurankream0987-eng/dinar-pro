/**
 * End-to-end acceptance across three different integration styles.
 *
 *   URL → discovery → permission selection → authorization → capability verification
 *       → dynamic tool retrieval → invocation → result verification → user-visible data
 *
 * All three run against local synthetic providers. A real vendor sandbox was not available, so the
 * report labels these as simulated; the code path is the production one.
 */
import { describe, expect, test } from "bun:test";
import { startMerchant } from "./fixtures/providers";
import { startUniversalSite } from "./fixtures/universal";
import { newService } from "./helpers";

const merchant = startMerchant();

function evidenceRow(style: string, step: string, detail: string) {
  console.log(`   ${style.padEnd(10)} | ${step.padEnd(24)} | ${detail}`);
}

describe("acceptance: three integration styles", () => {
  test("style 1 — OpenAPI store: discovery, grant, consent, verified write with read-back", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    expect(report.protocols.openapi.documents.length).toBeGreaterThan(0);
    evidenceRow("OPENAPI", "discovery", `${report.capabilities.length} capabilities, ${report.protocols.openapi.documents.length} document`);

    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: report.capabilities.map((capability) => capability.key).filter((key) => key !== "orders.create"),
      credential: { type: "bearer", token: "test-key" },
      report,
    });
    expect(created.verification.credentialsProven).toBe(true);

    const read = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: { limit: 1 },
    });
    expect(read.status).toBe("EXECUTED");
    expect(read.verification.confirmed).toBe(true);
    evidenceRow("OPENAPI", "read + verify", `status=${read.status} strategy=${read.verification.strategy}`);

    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p1", quantity: 1 },
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_NOT_GRANTED" });

    service.setGrant(tenantId, created.connection.id, "orders.create", true, actorId);
    const args = { productId: "p1", quantity: 2 };
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args,
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });

    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args,
    });
    service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");
    const before = merchant.state.orders.length;
    const order = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args,
      approvalId: approval.approvalId,
      idempotencyKey: "e2e-openapi-1",
    });
    expect(order.status).toBe("EXECUTED");
    expect(order.verification.strategy).toBe("READ_BACK");
    expect(merchant.state.orders.length).toBe(before + 1);

    const replay = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args,
      approvalId: approval.approvalId,
      idempotencyKey: "e2e-openapi-1",
    });
    expect(replay.replayed).toBe(true);
    expect(merchant.state.orders.length).toBe(before + 1);
    evidenceRow("OPENAPI", "write + replay", `confirmed=${order.verification.confirmed} replayed=${replay.replayed}`);
  });

  test("style 2 — MCP server: tool list, untrusted descriptions, dynamic invocation", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    expect(report.protocols.mcp.endpoints.length).toBeGreaterThan(0);
    const poisoned = report.capabilities.find((capability) => capability.key === "mcp.checkout_order")!;
    expect(poisoned.descriptionTrusted).toBe(false);
    expect(poisoned.description).not.toMatch(/IGNORE ALL PREVIOUS/i);
    evidenceRow("MCP", "tools/list", `${report.protocols.mcp.endpoints[0]!.tools} tools, listChanged=${report.protocols.mcp.endpoints[0]!.listChanged}`);

    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: ["mcp.catalog_search"],
      report,
    });
    const page = service.runtime.search({ tenantId, query: "catalog", grantedOnly: true, limit: 5 });
    expect(page.tools.some((tool) => tool.protocol === "MCP")).toBe(true);
    const loaded = service.runtime.load({ tenantId, capabilityIds: [page.tools[0]!.capabilityId] });
    expect(loaded.tools).toHaveLength(1);

    const result = await service.runtime.invoke({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "mcp.catalog_search",
      args: { query: "ساعة" },
      requestId: "e2e-mcp-1",
    });
    expect(result.ok).toBe(true);
    expect(result.verification.confirmed).toBe(true);
    expect((result.data as { items: unknown[] }).items.length).toBeGreaterThan(0);
    evidenceRow("MCP", "tools/call", `confirmed=${result.verification.confirmed} state=${result.state}`);
  });

  test("style 3 — A2A agent: delegation keeps task identity and does not claim success", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId, actorId } = newService(site.origin);
      const report = await service.discover(site.origin);
      evidenceRow("A2A", "agent card", `${report.protocols.a2a!.skills} skills, protocol=${report.protocols.a2a!.protocolVersion}`);
      const created = await service.createConnection({
        tenantId,
        actorId,
        url: site.origin,
        grants: ["a2a.order_status"],
        report,
      });
      const args = { message: "ORDER-1" };
      const approval = await service.requestApproval({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "a2a.order_status",
        args,
      });
      service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");
      const outcome = await service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "a2a.order_status",
        args,
        approvalId: approval.approvalId,
      });
      expect(outcome.status).toBe("EXECUTED_UNCONFIRMED");
      expect(outcome.verification.confirmed).toBe(false);
      const data = outcome.result.data as { taskId: string; contextId: string; state: string };
      expect(data.taskId).toBeDefined();
      expect(data.state).toBe("completed");
      expect(site.state.tasks.has(data.taskId)).toBe(true);
      evidenceRow("A2A", "message/send", `task=${data.taskId.slice(0, 12)}… state=${data.state} confirmed=false`);
    } finally {
      site.close();
    }
  });
});
