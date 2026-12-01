/**
 * Acceptance transcript across every supported integration style.
 *
 *   bun run acceptance
 *
 * Each row is labelled:
 *   REAL       — the production code path against a local synthetic provider (no vendor account)
 *   SIMULATED  — an explicit bridge fixture standing in for a browser session
 *   BLOCKED    — not runnable in this environment; the reason is printed
 *
 * No real merchant, credential or paid service is contacted.
 */
import { randomBytes } from "node:crypto";
import { defaultPolicy } from "../src/net/guard";
import { silentLogger } from "../src/core/logger";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { startMerchant, startPlainSite } from "../test/fixtures/providers";
import { startUniversalSite } from "../test/fixtures/universal";
import { createBrowserBridge, createWebMcpBridge } from "../test/fixtures/bridges";

interface Row {
  style: string;
  evidence: string;
  label: "REAL" | "SIMULATED" | "BLOCKED";
}

const rows: Row[] = [];

function serviceFor(origin: string, bridges: { webmcp?: unknown; browser?: unknown } = {}) {
  const service = new ConnectService({
    db: openTestDatabase(),
    vault: Vault.fromKey(randomBytes(32)),
    policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [origin], timeoutMs: 5_000 }),
    logger: silentLogger,
    bridges: bridges as never,
  });
  const tenant = service.store.createTenant("قبول");
  return { service, tenantId: tenant.id, actorId: "owner-1" };
}

const merchant = startMerchant();
const universal = startUniversalSite();
const plain = startPlainSite();

// 1 — OpenAPI
{
  const { service, tenantId, actorId } = serviceFor(merchant.origin);
  const report = await service.discover(merchant.origin);
  const created = await service.createConnection({
    tenantId,
    actorId,
    url: merchant.origin,
    grants: report.capabilities.map((capability) => capability.key),
    credential: { type: "bearer", token: "test-key" },
    report,
  });
  const read = await service.execute({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "products.list",
    args: { limit: 2 },
  });
  const args = { productId: "p1", quantity: 1 };
  const approval = await service.requestApproval({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "orders.create",
    args,
  });
  service.decideApproval(tenantId, approval.approvalId, "shopper-1", "APPROVED");
  const write = await service.execute({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "orders.create",
    args,
    approvalId: approval.approvalId,
    idempotencyKey: "acc-1",
  });
  rows.push({
    style: "OPENAPI",
    evidence: `${report.capabilities.length} capabilities · read ${read.status} (${read.verification.strategy}) · write ${write.status} confirmed=${write.verification.confirmed}`,
    label: "REAL",
  });
}

// 2 — MCP
{
  const { service, tenantId, actorId } = serviceFor(merchant.origin);
  const report = await service.discover(merchant.origin);
  const created = await service.createConnection({
    tenantId,
    actorId,
    url: merchant.origin,
    grants: ["mcp.catalog_search", "mcp.inventory_count"],
    report,
  });
  const page = service.runtime.search({ tenantId, query: "catalog", grantedOnly: true });
  const loaded = service.runtime.load({
    tenantId,
    capabilityIds: page.tools.map((tool) => tool.capabilityId).slice(0, 2),
  });
  const result = await service.runtime.invoke({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "mcp.catalog_search",
    args: { query: "ساعة" },
  });
  rows.push({
    style: "MCP",
    evidence: `${report.protocols.mcp.endpoints[0]!.tools} tools · loaded ${loaded.tools.length} schemas · call ${result.ok ? "ok" : "failed"} · ${result.verification.strategy}`,
    label: "REAL",
  });
}

// 3 — A2A
{
  const { service, tenantId, actorId } = serviceFor(universal.origin);
  const report = await service.discover(universal.origin);
  const created = await service.createConnection({
    tenantId,
    actorId,
    url: universal.origin,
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
  const data = outcome.result.data as { taskId: string; state: string };
  rows.push({
    style: "A2A",
    evidence: `${report.protocols.a2a!.skills} skills · task ${data.taskId.slice(0, 10)}… state=${data.state} · confirmed=${outcome.verification.confirmed}`,
    label: "REAL",
  });
}

// 4 — UCP
{
  const { service, tenantId } = serviceFor(universal.origin);
  const report = await service.discover(universal.origin);
  const ucpCapabilities = report.capabilities.filter((capability) => capability.providerId?.startsWith("ucp:"));
  rows.push({
    style: "UCP",
    evidence: `profile ${report.protocols.ucp!.version} · ${report.protocols.ucp!.declared.length} declared · ${ucpCapabilities.length} mapped to a transport · payments not executed`,
    label: "REAL",
  });
  void tenantId;
}

// 5 — WebMCP
{
  const bridge = createWebMcpBridge();
  const { service, tenantId, actorId } = serviceFor(plain.origin, { webmcp: bridge });
  const report = await service.discover(plain.origin);
  const created = await service.createConnection({
    tenantId,
    actorId,
    url: plain.origin,
    grants: ["webmcp.search_products"],
    report,
  });
  const outcome = await service.execute({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "webmcp.search_products",
    args: { query: "حذاء" },
  });
  rows.push({
    style: "WEBMCP",
    evidence: `${report.protocols.webmcp!.tools} page tools · ${outcome.status} via authorized bridge`,
    label: "SIMULATED",
  });
}

// 6 — Browser fallback
{
  const bridge = createBrowserBridge();
  const { service, tenantId, actorId } = serviceFor(plain.origin, { browser: bridge });
  const report = await service.discover(plain.origin);
  const created = await service.createConnection({
    tenantId,
    actorId,
    url: plain.origin,
    grants: ["browser.products.list"],
    report,
  });
  const outcome = await service.execute({
    tenantId,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "browser.products.list",
    args: {},
  });
  rows.push({
    style: "BROWSER",
    evidence: `${report.capabilities.length} read-only page capabilities · ${outcome.status} · obstacle handling tested separately`,
    label: "SIMULATED",
  });
}

rows.push({
  style: "REAL VENDOR",
  evidence: "لم يُختبر أي مزوّد حقيقي: لا توجد بيانات اعتماد sandbox من المالك.",
  label: "BLOCKED",
});
rows.push({
  style: "CHROME WEBMCP",
  evidence: "متصفح Chrome 155+ غير متاح لهذه الجلسة؛ العقد مُختبر بجسر وهمي فقط.",
  label: "BLOCKED",
});

console.log("\nSTYLE      | LABEL     | EVIDENCE");
console.log("-".repeat(110));
for (const row of rows) {
  console.log(`${row.style.padEnd(10)} | ${row.label.padEnd(9)} | ${row.evidence}`);
}
console.log("");

merchant.close();
plain.close();
universal.close();
