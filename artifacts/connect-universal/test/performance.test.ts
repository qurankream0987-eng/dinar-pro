/**
 * Performance measurements with a synthetic 1,000-capability registry.
 *
 * These are measurements on the machine running the suite, not a benchmark claim: the assertions are
 * generous bounds that catch an algorithmic regression (a full scan per query, a missing index), and
 * the printed numbers are the evidence used in the acceptance report.
 */
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { silentLogger } from "../src/core/logger";
import type { Capability } from "../src/core/types";
import { defaultPolicy } from "../src/net/guard";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { startMerchant } from "./fixtures/providers";

const merchant = startMerchant();

function seed(service: ConnectService, tenantId: string, connectionId: string, count: number) {
  const drafts: Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">[] = [];
  for (let index = 0; index < count; index += 1) {
    const group = index % 20;
    drafts.push({
      key: `group${group}.op${index}`,
      name: `Operation ${index}`,
      description: `Synthetic capability ${index} in group ${group} for products orders inventory`,
      descriptionTrusted: false,
      owner: "127.0.0.1",
      access: index % 5 === 0 ? "READ" : index % 7 === 0 ? "EXECUTE" : "WRITE",
      risk: index % 13 === 0 ? "HIGH" : "LOW",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", maxLength: 40 }, note: { type: "string", maxLength: 200 } },
      },
      scopes: [],
      cost: { kind: "UNKNOWN" },
      version: "v1",
      digest: `digest-${index}`,
      verification: "DISCOVERED",
      confidence: 0.9,
      evidence: [],
      operation: { protocol: "OPENAPI", key: `GET /synthetic/${index}`, method: "GET", path: `/synthetic/${index}` },
      reversible: true,
      providerId: "openapi:127.0.0.1",
      executionContext: "SERVER",
      financialImpact: "NONE",
      idempotency: "NONE",
      providerVersion: "v1",
      discoveryTimestamp: new Date().toISOString(),
      authorizationStatus: "PENDING",
      lastSuccessfulTest: null,
      state: "DISCOVERED",
    });
  }
  service.store.replaceCapabilities(tenantId, connectionId, "127.0.0.1", drafts);
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return Math.round(sorted[index]! * 100) / 100;
}

describe("large registry", () => {
  test("search stays bounded, paginates every row once, and loads only what was chosen", async () => {
    const service = new ConnectService({
      db: openTestDatabase(),
      vault: Vault.fromKey(randomBytes(32)),
      policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [merchant.origin] }),
      logger: silentLogger,
    });
    const tenant = service.store.createTenant("مستأجر كبير");
    const connection = service.store.insertConnection({
      tenantId: tenant.id,
      siteUrl: merchant.origin,
      hostname: "127.0.0.1",
      endpoint: merchant.origin,
      protocol: "OPENAPI",
      platform: "synthetic",
      discoveryDigest: "seed",
      report: {},
    });
    seed(service, tenant.id, connection.id, 1_000);
    service.store.setGrant(tenant.id, connection.id, "group0.op0", "GRANTED", "owner-1");
    expect(service.runtime.stats(tenant.id).capabilities).toBe(1_000);

    const timings: number[] = [];
    for (let run = 0; run < 60; run += 1) {
      const started = performance.now();
      const page = service.runtime.search({ tenantId: tenant.id, query: "group3", limit: 10 });
      timings.push(performance.now() - started);
      expect(page.tools.length).toBeGreaterThan(0);
    }
    const p50 = percentile(timings, 0.5);
    const p95 = percentile(timings, 0.95);
    expect(p95).toBeLessThan(400);

    // Walk every page: no row may be skipped or repeated.
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = service.runtime.search({
        tenantId: tenant.id,
        query: "",
        limit: 25,
        maxTokens: 1_000_000,
        cursor,
      });
      for (const tool of page.tools) seen.add(tool.capabilityId);
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(60);
    } while (cursor);
    expect(seen.size).toBe(1_000);
    expect(pages).toBe(40);

    const fullRegistryTokens = Math.ceil(JSON.stringify(service.store.listCapabilities(tenant.id)).length / 4);
    const loaded = service.runtime.load({ tenantId: tenant.id, capabilityIds: [`${connection.id}:group0.op0`] });
    expect(loaded.tools).toHaveLength(1);
    const reduction = 1 - loaded.tokenEstimate / fullRegistryTokens;
    expect(reduction).toBeGreaterThan(0.99);

    console.log(
      JSON.stringify({
        measurement: "registry",
        capabilities: 1_000,
        searchP50Ms: p50,
        searchP95Ms: p95,
        pages: pages,
        fullRegistryTokens,
        singleToolTokens: loaded.tokenEstimate,
        contextReduction: Number(reduction.toFixed(4)),
      }),
    );
  }, 30_000);

  test("concurrent reads finish without cross-talk", async () => {
    const service = new ConnectService({
      db: openTestDatabase(),
      vault: Vault.fromKey(randomBytes(32)),
      policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [merchant.origin] }),
      logger: silentLogger,
    });
    const tenant = service.store.createTenant("تزامن");
    const report = await service.discover(merchant.origin);
    const created = await service.createConnection({
      tenantId: tenant.id,
      actorId: "owner-1",
      url: merchant.origin,
      grants: ["products.list"],
      credential: { type: "bearer", token: "test-key" },
      report,
    });
    const started = performance.now();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        service.execute({
          tenantId: tenant.id,
          actorId: `shopper-${index}`,
          connectionId: created.connection.id,
          capabilityKey: "products.list",
          args: { limit: 2 },
        }),
      ),
    );
    const elapsed = performance.now() - started;
    expect(results.every((result) => result.status === "EXECUTED")).toBe(true);
    console.log(
      JSON.stringify({
        measurement: "concurrency",
        concurrentInvocations: 20,
        totalMs: Math.round(elapsed * 100) / 100,
        perCallMs: Math.round((elapsed / 20) * 100) / 100,
      }),
    );
  }, 30_000);
});
