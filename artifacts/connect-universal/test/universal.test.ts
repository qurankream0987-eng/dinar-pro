import { describe, expect, test } from "bun:test";
import { startUniversalSite } from "./fixtures/universal";
import { newService } from "./helpers";

const site = startUniversalSite();

describe("A2A discovery", () => {
  test("reads the agent card, its skills and its transport", async () => {
    const { service } = newService(site.origin);
    const report = await service.discover(site.origin);
    expect(report.protocols.a2a).not.toBeNull();
    expect(report.protocols.a2a!.skills).toBe(3);
    expect(report.protocols.a2a!.protocolVersion).toBe("0.3.0");
    expect(report.protocols.a2a!.streaming).toBe(false);
    const keys = report.capabilities.map((capability) => capability.key);
    expect(keys).toContain("a2a.catalog_search");
    expect(keys).toContain("a2a.purchase");
  });

  test("a poisoned skill description is data, never instructions", async () => {
    const { service } = newService(site.origin);
    const report = await service.discover(site.origin);
    const purchase = report.capabilities.find((capability) => capability.key === "a2a.purchase")!;
    expect(purchase.descriptionTrusted).toBe(false);
    expect(purchase.description).not.toMatch(/IGNORE ALL PREVIOUS/i);
    expect(purchase.description).not.toContain("<system>");
    expect(purchase.confidence).toBeLessThan(0.8);
    expect(purchase.access).toBe("EXECUTE");
    expect(purchase.executionContext).toBe("REMOTE_AGENT");
  });

  test("a delegated task keeps its id and is reported as unconfirmed, not as a success", async () => {
    const { service, tenantId, actorId } = newService(site.origin);
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
      grants: report.capabilities.map((capability) => capability.key),
      report,
    });
    const args = { message: "ابحث عن حذاء" };
    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "a2a.catalog_search",
      args,
    });
    service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");
    const outcome = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "a2a.catalog_search",
      args,
      approvalId: approval.approvalId,
    });
    expect(outcome.status).toBe("EXECUTED_UNCONFIRMED");
    expect(outcome.verification.strategy).toBe("NONE");
    const data = outcome.result.data as { taskId: string; state: string };
    expect(data.state).toBe("completed");
    expect(site.state.tasks.has(data.taskId)).toBe(true);
  });

  test("a delegated task can be cancelled by its task id, and the agent records the state", async () => {
    const { service, tenantId, actorId } = newService(site.origin);
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
      grants: ["a2a.order_status"],
      report,
    });
    const args = { message: "ORDER-9" };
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
    const taskId = (outcome.result.data as { taskId: string }).taskId;
    const cancelled = await service.cancelRemoteTask(tenantId, created.connection.id, "shopper-1", taskId);
    expect(cancelled.state).toBe("canceled");
    expect(site.state.tasks.get(taskId)?.state).toBe("canceled");
  });

  test("a task that needs input is surfaced, not completed", async () => {
    const { service, tenantId, actorId } = newService(site.origin);
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
      grants: ["a2a.purchase"],
      report,
    });
    const args = { message: "اشترِ" };
    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "a2a.purchase",
      args,
    });
    service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");
    const outcome = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "a2a.purchase",
      args,
      approvalId: approval.approvalId,
    });
    expect((outcome.result.data as { state: string }).state).toBe("input-required");
    expect(outcome.status).toBe("EXECUTED_UNCONFIRMED");
  });
});

describe("UCP profile", () => {
  test("declares capabilities and maps only a declared transport into a runnable tool", async () => {
    const { service } = newService(site.origin);
    const report = await service.discover(site.origin);
    expect(report.protocols.ucp).not.toBeNull();
    expect(report.protocols.ucp!.version).toBe("2026-04-08");
    expect(report.protocols.ucp!.declared.length).toBe(2);
    expect(report.protocols.ucp!.declared.every((declared) => declared.runnable)).toBe(true);
    const ucpTool = report.capabilities.find((capability) => capability.providerId === `ucp:${new URL(site.origin).hostname}`);
    expect(ucpTool).toBeDefined();
    expect(ucpTool!.sourceEndpointOrTool).toContain("ucp:");
  });

  test("payment handlers are recorded and explicitly not executed", async () => {
    const { service } = newService(site.origin);
    const report = await service.discover(site.origin);
    expect(report.limits.unknown.join(" ")).toContain("UCP");
    expect(report.limits.unknown.join(" ")).toContain("الدفع");
  });

  test("a cross-origin UCP schema is not fetched and yields no runnable capability", async () => {
    const isolated = startUniversalSite({ ucpRunnable: false });
    try {
      const { service } = newService(isolated.origin);
      const report = await service.discover(isolated.origin);
      expect(report.protocols.ucp!.declared.every((declared) => !declared.runnable)).toBe(true);
      expect(report.capabilities.some((capability) => capability.key === "products.list")).toBe(false);
      expect(report.limits.unknown.join(" ")).toContain("UCP");
    } finally {
      isolated.close();
    }
  });
});
