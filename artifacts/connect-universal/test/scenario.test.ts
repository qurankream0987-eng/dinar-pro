/**
 * The acceptance scenario from the brief, executed end to end against a synthetic merchant:
 *
 *   owner adds a store → discovery → grants everything except order creation → a shopper searches
 *   (real provider data) → a shopper tries to buy (refused, because the grant is missing) →
 *   the owner grants it → the shopper approves → the order is created and verified.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { errorCode, newService } from "./helpers";
import { startMerchant, type Merchant } from "./fixtures/providers";

let merchant: Merchant;
beforeAll(() => {
  merchant = startMerchant();
});
afterAll(() => merchant.close());

describe("merchant onboarding and partial authorization", () => {
  test("runs the whole scenario with server-side enforcement", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);

    // 1. The owner submits their store URL; Connect discovers what actually exists.
    const report = await service.discover(merchant.origin);
    const discovered = report.capabilities.map((capability) => capability.key);
    expect(discovered).toContain("products.list");
    expect(discovered).toContain("orders.create");

    // 2. The owner grants everything except creating orders, and seals their API key.
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: discovered.filter((key) => key !== "orders.create"),
      credential: { type: "bearer", token: "test-key" },
      report,
    });
    expect(created.connection.status).toBe("ACTIVE");
    const grantFor = (key: string) => created.capabilities.find((capability) => capability.key === key)?.granted;
    expect(grantFor("products.list")).toBe(true);
    expect(grantFor("orders.create")).toBe(false);
    // A harmless read proved the key before anything else ran.
    expect(created.verification.credentialsProven).toBe(true);

    // 3. A shopper asks Jassim for a product: the answer comes from the provider itself.
    const search = service.search(tenantId, "products");
    const readTool = search.find((tool) => tool.key === "products.list")!;
    expect(readTool.granted).toBe(true);
    const read = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: { limit: 5 },
    });
    expect(read.status).toBe("EXECUTED");
    expect(read.verification.confirmed).toBe(true);
    const items = (read.result.data as { items: { title: string }[] }).items;
    expect(items.some((item) => item.title.includes("ساعة"))).toBe(true);

    // 4. The shopper asks to buy. The grant is missing, so nothing is sent to the store.
    const callsBefore = merchant.state.calls["/api/orders"] ?? 0;
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p1", quantity: 1 },
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_NOT_GRANTED" });
    expect(merchant.state.calls["/api/orders"] ?? 0).toBe(callsBefore);

    // 5. The owner grants it later; now the person must approve the exact operation.
    service.setGrant(tenantId, created.connection.id, "orders.create", true, actorId);
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "orders.create",
        args: { productId: "p1", quantity: 2 },
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });

    const approval = await service.requestApproval({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 2 },
    });
    expect(approval.summary).toContain("orders.create");
    service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");

    const order = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 2 },
      approvalId: approval.approvalId,
      idempotencyKey: `order-${approval.approvalId}`,
    });
    expect(order.status).toBe("EXECUTED");
    // The write is only reported as succeeded because the provider's own read confirmed it.
    expect(order.verification.strategy).toBe("READ_BACK");
    expect(order.verification.confirmed).toBe(true);
    expect(merchant.state.orders.length).toBeGreaterThan(0);

    // 6. The same idempotency key replays the recorded answer without a second order.
    const ordersAfter = merchant.state.orders.length;
    const replay = await service.execute({
      tenantId,
      actorId: "shopper-1",
      connectionId: created.connection.id,
      capabilityKey: "orders.create",
      args: { productId: "p1", quantity: 2 },
      approvalId: approval.approvalId,
      idempotencyKey: `order-${approval.approvalId}`,
    });
    expect(replay.replayed).toBe(true);
    expect(merchant.state.orders.length).toBe(ordersAfter);

    // 7. Revoking the connection stops everything immediately.
    service.revoke(tenantId, created.connection.id, actorId);
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "CONNECTION_REVOKED" });

    const audit = service.store.listAudit(tenantId, 50).map((row) => row.action);
    expect(audit).toContain("CONNECTION_CREATED");
    expect(audit).toContain("EXECUTION_REFUSED");
    expect(audit).toContain("EXECUTION_SUCCEEDED");
    expect(audit).toContain("CONNECTION_REVOKED");
  });

  test("executes an MCP tool through the same engine, with consent for the write", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: ["mcp.catalog_search", "mcp.checkout_order"],
      credential: { type: "bearer", token: "test-key" },
    });
    const read = await service.execute({
      tenantId,
      actorId: "shopper-2",
      connectionId: created.connection.id,
      capabilityKey: "mcp.catalog_search",
      args: { query: "ساعة" },
    });
    expect(read.status).toBe("EXECUTED");
    expect(read.verification.confirmed).toBe(true);

    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-2",
        connectionId: created.connection.id,
        capabilityKey: "mcp.checkout_order",
        args: { productId: "p1", quantity: 1 },
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  });

  test("completes an OAuth authorization and executes with the issued token", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: ["products.list"],
      oauth: { clientId: "jassim-connect", redirectUri: "https://jassim.ai/oauth/callback", scopes: ["products.read"] },
    });
    expect(created.authorizationUrl).toBeTruthy();
    const authorizationUrl = new URL(created.authorizationUrl!);
    const state = authorizationUrl.searchParams.get("state")!;
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");

    // The owner approves at the provider; the provider redirects back with a code.
    const redirect = await fetch(authorizationUrl.href, { redirect: "manual" });
    const location = new URL(redirect.headers.get("location")!);
    const code = location.searchParams.get("code")!;

    const connected = await service.completeOAuth(tenantId, created.connection.id, actorId, { code, state });
    expect(connected.connected).toBe(true);
    expect(service.oauth.status(tenantId, created.connection.id).connected).toBe(true);

    const read = await service.execute({
      tenantId,
      actorId: "shopper-3",
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: {},
    });
    expect(read.status).toBe("EXECUTED");
    expect(merchant.state.lastAuthorization).toMatch(/^Bearer oauth-/);

    // A replayed callback cannot be exchanged twice.
    await expect(service.completeOAuth(tenantId, created.connection.id, actorId, { code, state })).rejects.toMatchObject({
      code: "OAUTH_STATE_INVALID",
    });
    service.oauth.disconnect(tenantId, created.connection.id, actorId);
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-3",
        connectionId: created.connection.id,
        capabilityKey: "products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_REFUSED" });
  });
});

describe("error codes are stable", () => {
  test("a missing connection is reported as not found, not as forbidden", async () => {
    const { service, tenantId } = newService(merchant.origin);
    try {
      await service.execute({
        tenantId,
        actorId: "shopper",
        connectionId: "00000000-0000-0000-0000-000000000000",
        capabilityKey: "products.list",
        args: {},
      });
      throw new Error("should have thrown");
    } catch (error) {
      expect(errorCode(error)).toBe("CONNECTION_NOT_FOUND");
    }
  });
});
