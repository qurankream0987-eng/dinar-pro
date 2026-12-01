import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { silentLogger } from "../src/core/logger";
import { defaultPolicy } from "../src/net/guard";
import { ConnectService, type ConnectServiceDeps } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { REDIRECT_URI, startUniversalSite } from "./fixtures/universal";

function serviceFor(origin: string, oauthClient?: ConnectServiceDeps["oauthClient"]) {
  const service = new ConnectService({
    db: openTestDatabase(),
    vault: Vault.fromKey(randomBytes(32)),
    policy: defaultPolicy({ allowHttp: true, allowLoopback: true, allowedOrigins: [origin], timeoutMs: 4_000 }),
    logger: silentLogger,
    ...(oauthClient ? { oauthClient } : {}),
  });
  const tenant = service.store.createTenant("متجر OAuth");
  return { service, tenantId: tenant.id, actorId: "owner-1" };
}

async function connect(service: ConnectService, tenantId: string, origin: string) {
  const report = await service.discover(origin);
  return service.createConnection({
    tenantId,
    actorId: "owner-1",
    url: origin,
    grants: report.capabilities.map((capability) => capability.key),
    report,
  });
}

async function authorizeAndComplete(
  service: ConnectService,
  tenantId: string,
  connectionId: string,
  state?: string,
) {
  const started = await service.startOAuth(tenantId, connectionId, "owner-1", {
    redirectUri: REDIRECT_URI,
    scopes: ["products.read"],
  });
  const response = await fetch(started.authorizationUrl, { redirect: "manual" });
  const location = response.headers.get("location") ?? "";
  const code = new URL(location).searchParams.get("code") ?? "";
  const returnedState = new URL(location).searchParams.get("state") ?? "";
  return service.completeOAuth(tenantId, connectionId, "owner-1", { code, state: state ?? returnedState });
}

describe("OAuth client identity", () => {
  test("a Client ID Metadata Document is used as the client id when the server supports it", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId } = serviceFor(site.origin, {
        metadataDocumentUrl: `${site.origin}/jassim-client.json`,
      });
      const report = await service.discover(site.origin);
      expect(report.protocols.oauth.clientRegistration).toBe("CLIENT_ID_METADATA_DOCUMENT");
      const created = await connect(service, tenantId, site.origin);
      const started = await service.startOAuth(tenantId, created.connection.id, "owner-1", {
        redirectUri: REDIRECT_URI,
        scopes: ["products.read"],
      });
      expect(site.state.clientMetadataFetched).toBe(true);
      expect(decodeURIComponent(started.authorizationUrl)).toContain(`${site.origin}/jassim-client.json`);
      expect(started.authorizationUrl).toContain("code_challenge_method=S256");
    } finally {
      site.close();
    }
  });

  test("dynamic registration is a fallback, never a default", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId } = serviceFor(site.origin);
      const created = await connect(service, tenantId, site.origin);
      const started = await service.startOAuth(tenantId, created.connection.id, "owner-1", {
        redirectUri: REDIRECT_URI,
        scopes: ["products.read"],
      });
      expect(site.state.registeredClients.length).toBe(1);
      expect(decodeURIComponent(started.authorizationUrl)).toContain(site.state.registeredClients[0]!);
    } finally {
      site.close();
    }
  });

  test("a provider that requires a pre-registered application says so instead of inventing a client", async () => {
    const site = startUniversalSite({ registration: false });
    try {
      const { service, tenantId } = serviceFor(site.origin);
      const report = await service.discover(site.origin);
      expect(report.protocols.oauth.clientRegistration).toBe("PRE_REGISTERED_ONLY");
      const created = await connect(service, tenantId, site.origin);
      await expect(
        service.startOAuth(tenantId, created.connection.id, "owner-1", {
          redirectUri: REDIRECT_URI,
          scopes: ["products.read"],
        }),
      ).rejects.toMatchObject({ code: "OAUTH_NOT_SUPPORTED", details: { registrationRequired: true } });
    } finally {
      site.close();
    }
  });
});

describe("OAuth integrity and revocation", () => {
  test("a mismatched state completes nothing", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId } = serviceFor(site.origin, {
        metadataDocumentUrl: `${site.origin}/jassim-client.json`,
      });
      const created = await connect(service, tenantId, site.origin);
      await expect(
        authorizeAndComplete(service, tenantId, created.connection.id, "tampered-state"),
      ).rejects.toMatchObject({ code: "OAUTH_STATE_INVALID" });
    } finally {
      site.close();
    }
  });

  test("disconnect asks the provider to revoke, and revokes locally even if it refuses", async () => {
    const site = startUniversalSite();
    try {
      const { service, tenantId } = serviceFor(site.origin, {
        metadataDocumentUrl: `${site.origin}/jassim-client.json`,
      });
      const created = await connect(service, tenantId, site.origin);
      const completed = await authorizeAndComplete(service, tenantId, created.connection.id);
      expect(completed.connected).toBe(true);
      const disconnected = await service.disconnectOAuth(tenantId, created.connection.id, "owner-1");
      expect(disconnected.providerRevoked).toBe(true);
      expect(site.state.revokedTokens).toContain(site.state.issuedToken);
      expect(service.oauth.status(tenantId, created.connection.id).connected).toBe(false);
    } finally {
      site.close();
    }
  });

  test("an expired authorization is refused before a provider call", async () => {
    const site = startUniversalSite({ tokenMode: "expired" });
    try {
      const { service, tenantId } = serviceFor(site.origin, {
        metadataDocumentUrl: `${site.origin}/jassim-client.json`,
      });
      const report = await service.discover(site.origin);
      const created = await service.createConnection({
        tenantId,
        actorId: "owner-1",
        url: site.origin,
        grants: ["products.list"],
        report,
      });
      await authorizeAndComplete(service, tenantId, created.connection.id);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      const before = site.state.calls["/ucp/v1/products"] ?? 0;
      await expect(
        service.execute({
          tenantId,
          actorId: "shopper-1",
          connectionId: created.connection.id,
          capabilityKey: "products.list",
          args: {},
        }),
      ).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
      expect(site.state.calls["/ucp/v1/products"] ?? 0).toBe(before);
    } finally {
      site.close();
    }
  });
});
