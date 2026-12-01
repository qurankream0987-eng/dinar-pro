/**
 * Isolation, freshness, failure handling and secret hygiene.
 * These are the tests that must fail loudly if a later change weakens the engine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { errorCode, newService } from "./helpers";
import { startMerchant, type Merchant } from "./fixtures/providers";
import { aadFor, Vault } from "../src/vault/vault";
import { randomBytes } from "node:crypto";

let merchant: Merchant;
beforeAll(() => {
  merchant = startMerchant();
});
afterAll(() => merchant.close());

async function onboard(service: ReturnType<typeof newService>["service"], tenantId: string, actorId: string, grants: string[] = ["all"]) {
  const report = await service.discover(merchant.origin);
  return service.createConnection({
    tenantId,
    actorId,
    url: merchant.origin,
    grants: grants[0] === "all" ? "all" : grants,
    credential: { type: "bearer", token: "test-key" },
    report,
  });
}

describe("tenant isolation", () => {
  test("one tenant cannot see, search or execute another tenant's connection", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["products.list"]);
    const other = service.store.createTenant("متجر آخر");

    expect(service.store.getConnection(other.id, created.connection.id)).toBeNull();
    expect(service.store.listCapabilities(other.id)).toHaveLength(0);
    expect(service.search(other.id, "products")).toHaveLength(0);

    await expect(
      service.execute({
        tenantId: other.id,
        actorId: "intruder",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CONNECTION_NOT_FOUND" });

    // The owner's own view is unaffected.
    expect(service.getConnection(tenantId, created.connection.id).connection.status).toBe("ACTIVE");
  });

  test("an undiscovered key is not found, and a discovered but ungranted one is denied", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["products.list"]);
    // Not present in this connection at all.
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "products.archive",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND" });
    // Present (MCP server exposes it) but the owner did not grant it.
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "mcp.checkout_order",
        args: { productId: "p1", quantity: 1 },
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_NOT_GRANTED" });
  });
});

describe("refresh and schema drift", () => {
  test("a changed operation description marks the capability stale and blocks it", async () => {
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
    // The provider republished /api/products with different arguments.
    service.store.replaceCapabilities(
      tenantId,
      created.connection.id,
      report.site.hostname,
      report.capabilities.map((capability) =>
        capability.key === "products.list" ? { ...capability, digest: `${capability.digest}-changed` } : capability,
      ),
    );
    const capability = service.store.getCapability(tenantId, created.connection.id, "products.list")!;
    expect(capability.verification).toBe("STALE");
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
  });
});

describe("provider failures", () => {
  test("a provider 500 is a failure, and recovery works on the next attempt", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["orders.create", "orders.get"]);
    merchant.state.failNextOrder = true;
    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p2", quantity: 1 },
    });
    service.decideApproval(tenantId, approval.approvalId, "shopper", "APPROVED");
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p2", quantity: 1 },
        approvalId: approval.approvalId,
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });

    const second = await service.requestApproval({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p2", quantity: 1 },
    });
    service.decideApproval(tenantId, second.approvalId, "shopper", "APPROVED");
    const retried = await service.execute({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p2", quantity: 1 },
      approvalId: second.approvalId,
    });
    expect(retried.status).toBe("EXECUTED");
  });

  test("a provider that says 201 but stores nothing is reported as unconfirmed", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["orders.create", "orders.get"]);
    merchant.state.dropOrders = true;
    try {
      const approval = await service.requestApproval({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p3", quantity: 1 },
      });
      service.decideApproval(tenantId, approval.approvalId, "shopper", "APPROVED");
      const outcome = await service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p3", quantity: 1 },
        approvalId: approval.approvalId,
      });
      expect(outcome.status).toBe("EXECUTED_UNCONFIRMED");
      expect(outcome.verification.confirmed).toBe(false);
      expect(outcome.verification.strategy).toBe("READ_BACK");
      const actions = service.store.listAudit(tenantId, 20).map((row) => row.action);
      expect(actions).toContain("EXECUTION_UNCONFIRMED");
    } finally {
      merchant.state.dropOrders = false;
    }
  });
});

describe("consent integrity", () => {
  test("an approval is bound to its exact arguments and used once", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["orders.create", "orders.get"]);
    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 1 },
    });
    service.decideApproval(tenantId, approval.approvalId, "shopper", "APPROVED");
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p1", quantity: 9 },
        approvalId: approval.approvalId,
      }),
    ).rejects.toMatchObject({ code: "CONSENT_INVALID" });

    const ok = await service.execute({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 1 },
      approvalId: approval.approvalId,
    });
    expect(ok.status).toBe("EXECUTED");

    await expect(
      service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p1", quantity: 1 },
        approvalId: approval.approvalId,
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  });

  test("another user cannot use or decide someone else's approval", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["orders.create"]);
    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper-a",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 1 },
    });
    expect(() => service.decideApproval(tenantId, approval.approvalId, "shopper-b", "APPROVED")).toThrow();
  });
});

describe("secret hygiene", () => {
  test("secrets are never returned and never appear in audit rows", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["products.list"]);
    const view = service.getConnection(tenantId, created.connection.id);
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("test-key");
    expect(view.secrets.length).toBe(1);
    expect(view.secrets[0]!.fingerprint).toHaveLength(12);
    expect(view.credentials.sealed).toBe(true);

    await service.execute({
      tenantId,
      actorId: "shopper",
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: {},
    });
    const audit = JSON.stringify(service.store.listAudit(tenantId, 100));
    expect(audit).not.toContain("test-key");
    const executions = JSON.stringify(service.store.listExecutions(tenantId));
    expect(executions).not.toContain("test-key");
  });

  test("a ciphertext is bound to its connection", () => {
    const vault = Vault.fromKey(randomBytes(32));
    const sealed = vault.seal("hello", aadFor("connection-a", "API_CREDENTIAL"));
    expect(vault.open(sealed, aadFor("connection-a", "API_CREDENTIAL"))).toBe("hello");
    expect(() => vault.open(sealed, aadFor("connection-b", "API_CREDENTIAL"))).toThrow();
    expect(() => vault.open(sealed, aadFor("connection-a", "OAUTH_GRANT"))).toThrow();
  });
});

describe("rate limiting", () => {
  test("a burst of executions is throttled per capability", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await onboard(service, tenantId, actorId, ["products.list"]);
    let limited = false;
    for (let index = 0; index < 34; index += 1) {
      try {
        await service.execute({
          tenantId,
          actorId: "shopper",
          connectionId: created.connection.id,
          capabilityKey: "products.list",
          args: {},
        });
      } catch (error) {
        if (errorCode(error) === "RATE_LIMITED") {
          limited = true;
          break;
        }
        throw error;
      }
    }
    expect(limited).toBe(true);
  });
});
