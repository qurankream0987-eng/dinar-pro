import { describe, expect, test } from "bun:test";
import type { Capability } from "../src/core/types";
import { assertExecutionAllowed, capabilityState, VERIFICATION_TTL_MS } from "../src/registry/state";
import { startMerchant } from "./fixtures/providers";
import { newService } from "./helpers";

function capability(overrides: Partial<Capability> = {}): Capability {
  return {
    id: "c1",
    connectionId: "conn-1",
    siteId: "conn-1",
    key: "products.list",
    name: "Products",
    description: "",
    descriptionTrusted: false,
    owner: "shop.test",
    access: "READ",
    risk: "LOW",
    inputSchema: { type: "object", properties: {} },
    scopes: [],
    cost: { kind: "UNKNOWN" },
    version: "v1",
    digest: "d1",
    verification: "VERIFIED",
    confidence: 0.9,
    evidence: [],
    operation: { protocol: "OPENAPI", key: "GET /products", method: "GET", path: "/products" },
    reversible: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastSuccessfulTest: new Date().toISOString(),
    ...overrides,
  };
}

describe("capability lifecycle", () => {
  test("available needs a grant, a confirmed test and a live connection", () => {
    expect(capabilityState({ capability: capability(), grant: "GRANTED", connectionStatus: "ACTIVE" }).state).toBe("AVAILABLE");
    expect(capabilityState({ capability: capability(), grant: "DENIED", connectionStatus: "ACTIVE" }).state).toBe("BLOCKED");
    expect(capabilityState({ capability: capability(), grant: null, connectionStatus: "ACTIVE" }).state).toBe("BLOCKED");
  });

  test("a changed provider contract degrades even a previously verified capability", () => {
    const result = capabilityState({ capability: capability({ verification: "STALE" }), grant: "GRANTED", connectionStatus: "ACTIVE" });
    expect(result.state).toBe("DEGRADED");
    expect(result.reason).toContain("تغيّر");
  });

  test("an old successful test degrades instead of staying available", () => {
    const old = new Date(Date.now() - VERIFICATION_TTL_MS - 60_000).toISOString();
    const result = capabilityState({
      capability: capability({ lastSuccessfulTest: old }),
      grant: "GRANTED",
      connectionStatus: "ACTIVE",
    });
    expect(result.state).toBe("DEGRADED");
  });

  test("revocation, expiry and unsupported transports outrank a grant", () => {
    expect(
      capabilityState({ capability: capability(), grant: "GRANTED", connectionStatus: "REVOKED" }).state,
    ).toBe("REVOKED");
    expect(
      capabilityState({ capability: capability(), grant: "GRANTED", connectionStatus: "ACTIVE", credentialExpired: true }).state,
    ).toBe("EXPIRED");
    expect(
      capabilityState({
        capability: capability(),
        grant: "GRANTED",
        connectionStatus: "ACTIVE",
        unsupportedReason: "لا جلسة متصفح",
      }).state,
    ).toBe("UNSUPPORTED");
  });

  test("granted but never tested is AUTHORIZED; a write may not run unverified", () => {
    const untested = capability({ verification: "DISCOVERED", lastSuccessfulTest: null });
    expect(capabilityState({ capability: untested, grant: "GRANTED", connectionStatus: "ACTIVE" }).state).toBe("AUTHORIZED");
    expect(assertExecutionAllowed("AUTHORIZED", "EXECUTE")).toBeNull();
    expect(assertExecutionAllowed("DEGRADED", "WRITE")).not.toBeNull();
    expect(assertExecutionAllowed("DEGRADED", "READ")).toBeNull();
    expect(assertExecutionAllowed("DISCOVERED", "READ")).not.toBeNull();
  });
});

describe("registry search and revisions", () => {
  const merchant = startMerchant();

  test("filters by access, protocol and grant, and pages deterministically", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: report.capabilities.map((item) => item.key).filter((key) => key !== "orders.create"),
      credential: { type: "bearer", token: "test-key" },
      report,
    });

    const reads = service.runtime.search({ tenantId, query: "", access: "READ", limit: 25 });
    expect(reads.tools.length).toBeGreaterThan(0);
    expect(reads.tools.every((tool) => tool.access === "READ")).toBe(true);

    const openapi = service.runtime.search({ tenantId, query: "", protocol: "OPENAPI", limit: 25 });
    expect(openapi.tools.every((tool) => tool.protocol === "OPENAPI")).toBe(true);

    const granted = service.runtime.search({ tenantId, query: "", grantedOnly: true, limit: 25 });
    expect(granted.tools.every((tool) => tool.granted)).toBe(true);
    expect(granted.total).toBe(created.capabilities.filter((item) => item.granted).length);

    const first = service.runtime.search({ tenantId, query: "", limit: 2 });
    const second = service.runtime.search({ tenantId, query: "", limit: 2, cursor: first.nextCursor });
    expect(first.tools).toHaveLength(2);
    expect(second.tools.length).toBeGreaterThan(0);
    expect(second.tools[0]!.capabilityId).not.toBe(first.tools[0]!.capabilityId);
  });

  test("a grant change bumps the revision and expires an old cursor instead of skipping rows", async () => {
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
    const before = service.runtime.search({ tenantId, query: "", limit: 1 });
    expect(before.nextCursor).not.toBeNull();
    service.setGrant(tenantId, created.connection.id, "orders.create", true, actorId);
    const after = service.runtime.search({ tenantId, query: "", limit: 1, cursor: before.nextCursor });
    expect(after.cursorExpired).toBe(true);
    expect(after.registryRevision).not.toBe(before.registryRevision);
  });

  test("the derived state of a stored capability reflects the owner's grant", async () => {
    const { service, tenantId, actorId } = newService(merchant.origin);
    const report = await service.discover(merchant.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: merchant.origin,
      grants: ["orders.create"],
      credential: { type: "bearer", token: "test-key" },
      report,
    });
    const listed = service.listCapabilities(tenantId, created.connection.id);
    const write = listed.find((item) => item.key === "orders.create")!;
    const read = listed.find((item) => item.key === "products.list")!;
    expect(write.state).toBe("AUTHORIZED");
    expect(read.state).toBe("BLOCKED");
  });
});
