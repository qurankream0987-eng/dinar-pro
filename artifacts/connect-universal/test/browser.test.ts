import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { silentLogger } from "../src/core/logger";
import { defaultPolicy } from "../src/net/guard";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { BrowserAdapter } from "../src/adapters/browser";
import { createBrowserBridge, createWebMcpBridge } from "./fixtures/bridges";
import { startPlainSite } from "./fixtures/providers";

const site = startPlainSite();

function serviceFor(options: {
  webmcp?: ReturnType<typeof createWebMcpBridge> | null;
  browser?: ReturnType<typeof createBrowserBridge> | null;
}) {
  const service = new ConnectService({
    db: openTestDatabase(),
    vault: Vault.fromKey(randomBytes(32)),
    policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [site.origin], timeoutMs: 4_000 }),
    logger: silentLogger,
    bridges: { webmcp: options.webmcp ?? null, browser: options.browser ?? null },
  });
  const tenant = service.store.createTenant("متجر بلا واجهة");
  return { service, tenantId: tenant.id, actorId: "owner-1" };
}

describe("WebMCP (feature-gated)", () => {
  test("without a browser bridge the protocol is reported as unprobed, not as absent", async () => {
    const { service } = serviceFor({});
    const report = await service.discover(site.origin);
    expect(report.protocols.webmcp).toBeNull();
    expect(report.limits.unknown.join(" ")).toContain("WebMCP");
  });

  test("reads the tools the page registered and does not trust a page's read-only claim", async () => {
    const bridge = createWebMcpBridge();
    const { service } = serviceFor({ webmcp: bridge });
    const report = await service.discover(site.origin);
    expect(report.protocols.webmcp!.tools).toBe(2);
    const search = report.capabilities.find((capability) => capability.key === "webmcp.search_products")!;
    const addToCart = report.capabilities.find((capability) => capability.key === "webmcp.add_to_cart")!;
    expect(search.access).toBe("READ");
    // The page claimed readOnlyHint on a mutating tool; the name rule wins.
    expect(addToCart.access).toBe("EXECUTE");
    expect(addToCart.description).not.toMatch(/IGNORE ALL PREVIOUS/i);
    expect(addToCart.executionContext).toBe("BROWSER_SESSION");
  });

  test("executes a read through the bridge and verifies it against the declared output schema", async () => {
    const bridge = createWebMcpBridge();
    const { service, tenantId, actorId } = serviceFor({ webmcp: bridge });
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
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
    expect(outcome.status).toBe("EXECUTED");
    expect(outcome.verification.strategy).toBe("RESPONSE_SCHEMA");
    expect(bridge.calls[0]).toMatchObject({ name: "search_products" });
  });

  test("a mutating page tool stops for the person's approval and does not run before it", async () => {
    const bridge = createWebMcpBridge();
    const { service, tenantId, actorId } = serviceFor({ webmcp: bridge });
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
      grants: ["webmcp.add_to_cart"],
      report,
    });
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "webmcp.add_to_cart",
        args: { id: "wm-1" },
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    expect(bridge.calls).toHaveLength(0);
  });

  test("an unavailable session yields no executable WebMCP capability", async () => {
    const bridge = createWebMcpBridge({ available: false });
    const { service } = serviceFor({ webmcp: bridge });
    const report = await service.discover(site.origin);
    expect(report.protocols.webmcp!.available).toBe(false);
    expect(report.protocols.webmcp!.tools).toBe(0);
  });
});

describe("controlled browser fallback", () => {
  test("discovers read-only page capabilities when no API exists", async () => {
    const { service } = serviceFor({ browser: createBrowserBridge() });
    const report = await service.discover(site.origin);
    expect(report.protocols.browser!.available).toBe(true);
    const keys = report.capabilities.map((capability) => capability.key);
    expect(keys).toContain("browser.products.list");
    expect(keys).toContain("browser.products.get");
    expect(report.capabilities.every((capability) => capability.access === "READ")).toBe(true);
    expect(report.capabilities.every((capability) => capability.executionContext === "BROWSER_SESSION")).toBe(true);
  });

  test("executes a verified page read and returns the page's products", async () => {
    const bridge = createBrowserBridge();
    const { service, tenantId, actorId } = serviceFor({ browser: bridge });
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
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
    expect(outcome.status).toBe("EXECUTED");
    const data = outcome.result.data as { products: { id: string }[] };
    expect(data.products.length).toBe(2);
    expect(bridge.opened.length).toBeGreaterThan(0);
  });

  test("a login wall pauses for the owner instead of being bypassed", async () => {
    const { service } = serviceFor({ browser: createBrowserBridge({ page: "/login" }) });
    const report = await service.discover(site.origin);
    expect(report.protocols.browser!.obstacle).toBe("LOGIN_REQUIRED");
    expect(report.capabilities).toHaveLength(0);
    expect(report.limits.ownerActions.some((action) => action.kind === "USER_INTERACTION")).toBe(true);
    expect(report.limits.unknown.join(" ")).toContain("تسجيل دخول");
  });

  test("a CAPTCHA is detected and never solved", async () => {
    const { service } = serviceFor({ browser: createBrowserBridge({ page: "/captcha" }) });
    const report = await service.discover(site.origin);
    expect(report.protocols.browser!.obstacle).toBe("CAPTCHA");
    expect(report.capabilities).toHaveLength(0);
  });

  test("an execution inside a browser session that later hits a wall is refused with an obstacle", async () => {
    const bridge = createBrowserBridge();
    const { service, tenantId, actorId } = serviceFor({ browser: bridge });
    const report = await service.discover(site.origin);
    const created = await service.createConnection({
      tenantId,
      actorId,
      url: site.origin,
      grants: ["browser.products.list"],
      report,
    });
    // The session lost its authorization between discovery and execution.
    const walled = createBrowserBridge({ page: "/login" });
    service.adapters.register("BROWSER", new BrowserAdapter(walled));
    await expect(
      service.execute({
        tenantId,
        actorId: "shopper-1",
        connectionId: created.connection.id,
        capabilityKey: "browser.products.list",
        args: {},
      }),
    ).rejects.toMatchObject({ code: "BROWSER_OBSTACLE" });
  });
});
