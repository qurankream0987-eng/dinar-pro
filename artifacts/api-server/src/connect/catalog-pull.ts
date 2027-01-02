import { db } from "@workspace/db";
import { ConnectCatalogSyncInput } from "@workspace/api-zod/connect-platform";
import { assertMarketLegalCapability } from "../lib/d16-readiness";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { parseConnectCatalogDocument } from "./catalog-document";
import { readWebsiteCatalog } from "./website-catalog";
import { readReviewedMcpCatalog } from "./mcp-catalog";
import { readConnectOAuthGrant } from "./oauth";
import { isMarketAvailable } from "../lib/markets";
import {
  recordConnectSyncObservation,
  safeConnectSyncFailure,
} from "./sync-observations";
import { ConnectNetwork } from "./network";
import { readSupplierSource, supplierSyncEnabled } from "./supplier-sync";
import { connectError } from "./provider-registry";
import {
  lockOwnedConnectIntegration,
  readyConnectIntegration,
  importConnectOwnerCatalog,
  assertConnectCatalogCategory,
  type ConnectMarket,
} from "./partners";
/** Bounded JSON only. Provider documents cannot register prompts/tools or choose
 * navigation hosts, credentials, internal orders or another ingestion runtime. */
export async function readStructuredConnectCatalog(
  network: ConnectNetwork,
  endpoint: string,
  hostname: string,
  authorization?: string,
) {
  const response = await network.request(
    endpoint,
    [hostname],
    authorization ? { headers: { authorization } } : {},
  );
  if (
    !/^application\/(?:[a-z0-9.-]+\+)?json(?:\s*;|\s*$)/i.test(
      response.contentType,
    )
  )
    throw connectError(
      502,
      "PROVIDER_INVALID_CONTENT_TYPE",
      "يلزم كتالوج JSON موثق؛ لم تُفسر صفحة أو تعليمات المزوّد",
    );
  return parseConnectCatalogDocument(response.text);
}
export async function syncConnectCatalog(
  actorId: string,
  market: ConnectMarket,
  integrationId: string,
  raw: unknown,
  network = new ConnectNetwork(),
  options: { automatic?: boolean } = {},
) {
  const input = ConnectCatalogSyncInput.parse(raw);
  const source = await db.transaction(async (tx) => {
    const { partnerId } = await lockOwnedConnectIntegration(
      tx,
      actorId,
      market,
      integrationId,
    );
    const ready = await readyConnectIntegration(
      tx,
      integrationId,
      "CATALOG_IMPORT",
      true,
    );
    if (
      ready.partner.id !== partnerId ||
      ready.integration.revision !== input.expectedRevision
    )
      throw connectError(
        409,
        "STALE_INTEGRATION",
        "تغيرت نسخة الموصل؛ راجعها مجددًا",
      );
    if (!isMarketAvailable(market))
      throw connectError(409, "MARKET_UNAVAILABLE", "السوق غير متاح");
    if (
      !["FEED", "API", "OAUTH", "MCP", "WEBSITE"].includes(
        ready.integration.kind,
      ) ||
      !ready.integration.endpointUrl ||
      !ready.integration.capabilities.includes("CATALOG_READ")
    )
      throw connectError(
        409,
        "STRUCTURED_PULL_NOT_CONFIGURED",
        "يلزم موصل API أو تغذية JSON للقراءة مع عنوان معتمد",
      );
    await assertMarketLegalCapability(market.id, "LISTING_PUBLICATION", tx);
    const websiteCategoryId =
      ready.integration.kind === "WEBSITE" &&
      typeof ready.integration.config.websiteCategoryId === "string"
        ? ready.integration.config.websiteCategoryId
        : undefined;
    if (ready.integration.kind === "WEBSITE") {
      if (!websiteCategoryId)
        throw connectError(
          409,
          "WEBSITE_MAPPING_REQUIRED",
          "يلزم تصنيف صريح تمت مراجعته لفهرسة الصفحة",
        );
      await assertConnectCatalogCategory(tx, market, websiteCategoryId);
    }
    const oauth =
      ready.integration.kind === "OAUTH" || ready.integration.config.oauth
        ? await readConnectOAuthGrant(tx, integrationId, ready)
        : null;
    return {
      kind: ready.integration.kind,
      websiteCategoryId,
      allowedPathPrefixes: ready.integration.config
        .allowedPathPrefixes as string[],
      reviewedTools: ready.integration.config.reviewedTools,
      revision: ready.integration.revision,
      endpointUrl: ready.integration.endpointUrl,
      siteId: ready.site.id,
      hostname: ready.site.hostname,
      ...(oauth
        ? {
            oauthGrantId: oauth.row.id,
            oauthGrantExpiresAt: oauth.grant.expiresAt,
            authorization: `Bearer ${oauth.grant.accessToken}`,
          }
        : {}),
    };
  });
  // Search S1: the automatic refresh has its own buckets, so it never spends the owner's manual
  // quota, and still at most a few reads per business host.
  const limited = options.automatic
    ? await consumeRateLimit(
        [
          { scope: "connect-catalog-auto", value: integrationId },
          { scope: "connect-catalog-auto-host", value: source.hostname },
        ],
        60,
        5,
      )
    : await consumeRateLimit(
        [
          { scope: "connect-catalog-pull", value: integrationId },
          { scope: "connect-catalog-pull-owner", value: actorId },
          { scope: "connect-catalog-pull-host", value: source.hostname },
        ],
        60,
        10,
      );
  if (limited)
    throw connectError(429, "RATE_LIMITED", "طلبات مزامنة كثيرة؛ حاول لاحقًا");
  // Never hold database locks while a provider is responding. The shared import
  // path rechecks current ownership, approval, site and revision before commit.
  const started = performance.now();
  try {
    const supplier =
      supplierSyncEnabled() && ["FEED", "API", "OAUTH"].includes(source.kind)
        ? await readSupplierSource(network, source.endpointUrl, source.hostname, source.authorization)
        : undefined;
    const receipt =
      supplier
        ? "batch" in supplier
          ? await importConnectOwnerCatalog(actorId, market, integrationId, supplier.batch, source)
          : await importConnectOwnerCatalog(actorId, market, integrationId, null, { ...source, priceFile: supplier })
        :
      source.kind === "WEBSITE"
        ? await importConnectOwnerCatalog(
            actorId,
            market,
            integrationId,
            null,
            {
              ...source,
              websiteObservation: await readWebsiteCatalog(
                network,
                source.endpointUrl,
                {
                  hostname: source.hostname,
                  allowedPathPrefixes: source.allowedPathPrefixes,
                  categoryId: source.websiteCategoryId!,
                },
              ),
            },
          )
        : await importConnectOwnerCatalog(
            actorId,
            market,
            integrationId,
            source.kind === "MCP"
              ? await readReviewedMcpCatalog(
                  network,
                  source.endpointUrl,
                  source.hostname,
                  source.reviewedTools,
                  source.authorization,
                )
              : await readStructuredConnectCatalog(
                  network,
                  source.endpointUrl,
                  source.hostname,
                  source.authorization,
                ),
            source,
          );
    await recordConnectSyncObservation(actorId, market, {
      integrationId,
      outcome: "COMPLETED",
      reason: null,
      reviewedRevision: source.revision,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    });
    return receipt;
  } catch (error) {
    await recordConnectSyncObservation(actorId, market, {
      integrationId,
      outcome: "FAILED",
      reason: safeConnectSyncFailure(error),
      reviewedRevision: source.revision,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    });
    throw error;
  }
}
