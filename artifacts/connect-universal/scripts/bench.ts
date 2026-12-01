/**
 * Repeatable local measurements (not a benchmark claim).
 *
 *   bun run bench            # prints JSON
 *   bun run bench --write    # also writes docs/performance.json
 *
 * Measures: discovery against a local provider, registry search at 1,000 capabilities, context
 * reduction from loading one tool, and 20 concurrent invocations.
 */
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Capability } from "../src/core/types";
import { silentLogger } from "../src/core/logger";
import { defaultPolicy } from "../src/net/guard";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { startMerchant } from "../test/fixtures/providers";

const merchant = startMerchant();

function service() {
  return new ConnectService({
    db: openTestDatabase(),
    vault: Vault.fromKey(randomBytes(32)),
    policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [merchant.origin], timeoutMs: 5_000 }),
    logger: silentLogger,
  });
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]! * 100) / 100;
}

function drafts(count: number): Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">[] {
  return Array.from({ length: count }, (_, index) => ({
    key: `group${index % 20}.op${index}`,
    name: `Operation ${index}`,
    description: `Synthetic capability ${index} in group ${index % 20} for products orders inventory`,
    descriptionTrusted: false,
    owner: "127.0.0.1",
    access: index % 5 === 0 ? "READ" : "WRITE",
    risk: "LOW",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    scopes: [],
    cost: { kind: "UNKNOWN" as const },
    version: "v1",
    digest: `digest-${index}`,
    verification: "DISCOVERED" as const,
    confidence: 0.9,
    evidence: [],
    operation: { protocol: "OPENAPI" as const, key: `GET /synthetic/${index}`, method: "GET" as const, path: `/synthetic/${index}` },
    reversible: true,
    providerId: "openapi:127.0.0.1",
    executionContext: "SERVER" as const,
    financialImpact: "NONE" as const,
    idempotency: "NONE" as const,
    providerVersion: "v1",
    discoveryTimestamp: new Date().toISOString(),
    authorizationStatus: "PENDING" as const,
    lastSuccessfulTest: null,
    state: "DISCOVERED" as const,
  }));
}

const svc = service();
const tenant = svc.store.createTenant("قياس");

// discovery
const discoveryTimes: number[] = [];
for (let run = 0; run < 5; run += 1) {
  const started = performance.now();
  await svc.discover(merchant.origin);
  discoveryTimes.push(performance.now() - started);
}

// registry
const connection = svc.store.insertConnection({
  tenantId: tenant.id,
  siteUrl: merchant.origin,
  hostname: "127.0.0.1",
  endpoint: merchant.origin,
  protocol: "OPENAPI",
  platform: "synthetic",
  discoveryDigest: "bench",
  report: {},
});
svc.store.replaceCapabilities(tenant.id, connection.id, "127.0.0.1", drafts(1_000));
svc.store.setGrant(tenant.id, connection.id, "group0.op0", "GRANTED", "owner-1");

const searchTimes: number[] = [];
for (let run = 0; run < 200; run += 1) {
  const started = performance.now();
  svc.runtime.search({ tenantId: tenant.id, query: "group3", limit: 10 });
  searchTimes.push(performance.now() - started);
}

const fullRegistryTokens = Math.ceil(JSON.stringify(svc.store.listCapabilities(tenant.id)).length / 4);
const loaded = svc.runtime.load({ tenantId: tenant.id, capabilityIds: [`${connection.id}:group0.op0`] });

// invocation concurrency
const live = service();
const liveTenant = live.store.createTenant("تزامن");
const report = await live.discover(merchant.origin);
const created = await live.createConnection({
  tenantId: liveTenant.id,
  actorId: "owner-1",
  url: merchant.origin,
  grants: ["products.list"],
  credential: { type: "bearer", token: "test-key" },
  report,
});
const invocationStarted = performance.now();
await Promise.all(
  Array.from({ length: 20 }, (_, index) =>
    live.execute({
      tenantId: liveTenant.id,
      actorId: `shopper-${index}`,
      connectionId: created.connection.id,
      capabilityKey: "products.list",
      args: { limit: 1 },
    }),
  ),
);
const invocationMs = performance.now() - invocationStarted;

const result = {
  measuredAt: new Date().toISOString(),
  runtime: { bun: Bun.version, platform: process.platform },
  discovery: {
    runs: discoveryTimes.length,
    p50Ms: percentile(discoveryTimes, 0.5),
    p95Ms: percentile(discoveryTimes, 0.95),
  },
  registry: {
    capabilities: 1_000,
    searchRuns: searchTimes.length,
    searchP50Ms: percentile(searchTimes, 0.5),
    searchP95Ms: percentile(searchTimes, 0.95),
    fullRegistryTokens,
    singleToolTokens: loaded.tokenEstimate,
    contextReduction: Number((1 - loaded.tokenEstimate / fullRegistryTokens).toFixed(4)),
  },
  invocation: {
    concurrent: 20,
    totalMs: Math.round(invocationMs * 100) / 100,
    perCallMs: Math.round((invocationMs / 20) * 100) / 100,
  },
};

console.log(JSON.stringify(result, null, 2));
if (process.argv.includes("--write")) {
  const path = join(import.meta.dir, "..", "docs", "performance.json");
  await writeFile(path, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(`written: ${path}`);
}

merchant.close();
