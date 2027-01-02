import { Router } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { aiResultSets, connectOffers, conversations, db } from "@workspace/db";
import {
  UniversalCardsPayloadSchema,
  ConnectOutboundInputSchema,
} from "@workspace/api-zod/connect";
import { requireAuth } from "../lib/auth";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { marketFor, isMarketAvailable } from "../lib/markets";
import { normalizeDomain } from "../connect/domains";
import {
  connectError,
  externalDestination,
  validateExternalUrl,
} from "../connect/provider-registry";
import { discoverMcpTools } from "../connect/mcp-catalog";
import * as oauth from "../connect/oauth";
import { syncConnectCatalog } from "../connect/catalog-pull";
import { ConnectNetwork } from "../connect/network";
import * as sites from "../connect/sites";
import * as team from "../connect/team";
import { connectCapabilityProfile, setConnectKindHint } from "../connect/capability-profile";
import * as partners from "../connect/partners";
import * as agreements from "../connect/agreements";
import * as apiConnector from "../connect/api-connector";
import * as binding from "../connect/binding";
import { connectEasyLinkEnabled } from "../connect/public-catalog";
import { cachedStorePhoto, isStorePhoto, readStorePhoto } from "../connect/store-photo";
import * as vault from "../connect/credential-vault";
import * as manual from "../connect/manual-link";
import { latestWebhookEvents } from "../connect/webhook-receiver";
import * as toolCards from "../connect/tool-cards";
import * as paymentLink from "../connect/payment-link";
import * as workflows from "../connect/workflows";
import { connectIntegrations as connectIntegrationsTable, connectTools } from "@workspace/db";
import { ConnectFinancialReceiptSchema } from "@workspace/api-zod/connect-platform";
import { connectDiagnostics } from "../connect/diagnostics";
import { importConnectOffer, previewConnectImport } from "../connect/catalog-import";
import { connectPartnerReport } from "../connect/reports";
import {
  receiveConnectEvent,
  financeConnectTransaction,
} from "../connect/finance";
import {
  assertConnectTestDependencyInjection,
  publicConnectAddresses,
} from "../connect/network";
import { authenticateProviderKey } from "../lib/provider-connections";
import { markets } from "@workspace/db";
import { resolveMarket } from "../lib/markets";
import { assertMarketLegalCapability } from "../lib/d16-readiness";
import { assertConnectPlan, connectEnabled, isConnectPath } from "../connect/access-gate";
const router = Router();
// Connect stays hidden until the owner switches DINAR_CONNECT_ENABLED on: same JSON 404 as an unknown path.
router.use((req, res, next) => {
  if (!connectEnabled() && isConnectPath(req.path)) return void res.status(404).json({ error: "Not found" });
  next();
});
router.get("/connect/partners/:id/diagnostics",requireAuth,async(req,res)=>res.set("Cache-Control","no-store").json(await connectDiagnostics(req.actor!,await marketFor(req),idParam(req.params.id),req.query)));
router.get("/admin/connect/partners/:id/diagnostics",requireAuth,async(req,res)=>res.set("Cache-Control","no-store").json(await connectDiagnostics(req.actor!,await marketFor(req),idParam(req.params.id),req.query,true)));

router.get("/connect/partners/:id/team", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await team.listConnectTeam(req.actor!.id, await marketFor(req), idParam(req.params.id))));
router.post("/connect/partners/:id/team", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await team.grantConnectTeam(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body)));
router.delete("/connect/partners/:id/team/:delegationId", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await team.removeConnectTeam(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.delegationId), req.body)));
router.get("/connect/partners/:id/catalog", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await team.connectTeamCatalog(req.actor!.id, await marketFor(req), idParam(req.params.id))));
// Mode A: owner-confirmed move of one Connect catalog offer into a normal DINAR listing (free).
router.get("/connect/partners/:id/offers/:offerId/import", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await previewConnectImport({ actorId: req.actor!.id, market: await marketFor(req), partnerId: idParam(req.params.id), offerId: idParam(req.params.offerId) })));
router.post("/connect/partners/:id/offers/:offerId/import", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await importConnectOffer({ actorId: req.actor!.id, market: await marketFor(req), partnerId: idParam(req.params.id), offerId: idParam(req.params.offerId), body: req.body })));
router.get("/connect/partners/:id/report", requireAuth, async (req, res) =>
  res
    .set("Cache-Control", "no-store")
    .json(
      await connectPartnerReport(
        req.actor!,
        await marketFor(req),
        idParam(req.params.id),
        req.query,
      ),
    ),
);
router.get(
  "/admin/connect/partners/:id/report",
  requireAuth,
  async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(
        await connectPartnerReport(
          req.actor!,
          await marketFor(req),
          idParam(req.params.id),
          req.query,
          true,
        ),
      ),
);
router.post(
  "/admin/connect/partners/:id/agreements",
  requireAuth,
  async (req, res) =>
    res
      .status(201)
      .json(
        await agreements.proposeConnectAgreement(
          req.actor!,
          await marketFor(req),
          idParam(req.params.id),
          req.body,
        ),
      ),
);
router.get("/connect/partners/:id/agreements", requireAuth, async (req, res) =>
  res.json(
    await agreements.listConnectAgreements(
      req.actor!.id,
      await marketFor(req),
      idParam(req.params.id),
    ),
  ),
);
router.post("/connect/agreements/:id/accept", requireAuth, async (req, res) =>
  res.json(
    await agreements.acceptConnectAgreement(
      req.actor!.id,
      await marketFor(req),
      idParam(req.params.id),
      req.body,
    ),
  ),
);
router.get(
  "/connect/offers/:id/referral-terms",
  requireAuth,
  async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(
        await agreements.connectReferralTerms(
          await marketFor(req),
          idParam(req.params.id),
        ),
      ),
);
router.post("/connect/privacy/attribution", requireAuth, async (req, res) => {
  z.object({ granted: z.literal(false) })
    .strict()
    .parse(req.body);
  res.json(await agreements.withdrawConnectAttribution(req.actor!.id));
});
router.get("/admin/connect/review", requireAuth, async (req, res) =>
  res.json(await partners.connectReviewQueue(req.actor!, await marketFor(req))),
);
const idParam = (value: unknown) => z.string().uuid().parse(value);
function dnsFor(req: import("express").Request) {
  if (req.app.locals.connectDns) assertConnectTestDependencyInjection();
  return req.app.locals.connectDns;
}
router.get("/connect/partners", requireAuth, async (req, res) =>
  res.json(
    await partners.listConnectPartners(
      req.actor!.id,
      (await marketFor(req)).id,
    ),
  ),
);
router.post("/connect/partners", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  const registered = await partners.registerConnectPartner(
    req.actor!.id,
    market,
    req.body,
  );
  res
    .status(201)
    .json(await partners.partnerView(req.actor!.id, market.id, registered.id));
});
router.get("/connect/partners/:id", requireAuth, async (req, res) =>
  res.json(
    await partners.partnerView(
      req.actor!.id,
      (await marketFor(req)).id,
      idParam(req.params.id),
    ),
  ),
);
router.post("/connect/partners/:id/sites", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  res.status(201).json(await partners.createConnectSite(req.actor!.id, market, idParam(req.params.id), req.body));
});
function connectNetworkFor(req: import("express").Request) {
  const injected = req.app.locals.connectNetwork;
  if (injected) assertConnectTestDependencyInjection();
  return injected instanceof ConnectNetwork ? injected : undefined;
}
export function configuredConnectAppOrigin(): string | null {
  let url: URL;
  try {
    url = new URL(process.env.APP_ORIGIN ?? "");
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol === "http:" && url.hostname === "127.0.0.1") {
    try {
      assertConnectTestDependencyInjection();
      return url.origin;
    } catch {
      return null;
    }
  }
  return url.protocol === "https:" ? url.origin : null;
}
router.get("/connect/integrations/:id/oauth/status", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await oauth.connectOAuthStatus(req.actor!.id, await marketFor(req), idParam(req.params.id))));
router.post("/connect/integrations/:id/oauth/start", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  res.set("Cache-Control", "no-store").json(await oauth.startConnectOAuth(req.actor!.id, market, idParam(req.params.id), req.body));
});
router.post("/connect/integrations/:id/oauth/refresh", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await oauth.refreshConnectOAuth(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body, connectNetworkFor(req))));
router.post("/connect/integrations/:id/oauth/disconnect", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await oauth.disconnectConnectOAuth(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body)));
router.get("/connect/oauth/callback", requireAuth, async (req, res) => {
  const appOrigin = configuredConnectAppOrigin();
  if (!appOrigin) throw connectError(503, "OAUTH_ORIGIN_UNCONFIGURED", "يلزم أصل HTTPS ثابت للعودة من المزوّد");
  await oauth.completeConnectOAuth(req.actor!.id, await marketFor(req), req.query, connectNetworkFor(req));
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").redirect(303, new URL(`/ai?ask=${encodeURIComponent("كتالوج كونكت")}`, appOrigin).href);
});
router.post("/connect/integrations/:id/sync", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await syncConnectCatalog(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body, connectNetworkFor(req)));
});
router.post("/connect/sites/:id/challenge", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await sites.renewConnectSiteChallenge(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body)));
router.post("/connect/sites/:id/revoke", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(await sites.revokeConnectSite(req.actor!.id, await marketFor(req), idParam(req.params.id), req.body)));
router.post("/connect/sites/:id/verify", requireAuth, async (req, res) =>
  res.json(
    await partners.verifyConnectSite(
      req.actor!.id,
      await marketFor(req),
      idParam(req.params.id),
      dnsFor(req),
      connectNetworkFor(req),
    ),
  ),
);
router.post("/connect/partners/:id/participation-mode", requireAuth, async (req, res) =>
  res.set("Cache-Control", "no-store").json(
    await partners.changeConnectParticipationMode(
      req.actor!.id,
      await marketFor(req),
      idParam(req.params.id),
      req.body,
    ),
  ),
);
// What the business does (delivery, restaurant…): display and routing only, it grants nothing.
router.post("/connect/partners/:id/kind", requireAuth, async (req, res) => {
  const body = z.object({ kind: z.string().max(20) }).strict().parse(req.body);
  const id = idParam(req.params.id);
  await partners.connectAccess(req.actor!.id, (await marketFor(req)).id, id, "OWNER");
  res.json(await setConnectKindHint(req.actor!.id, id, body.kind));
});
router.post("/connect/partners/:id/submit", requireAuth, async (req, res) =>
  res.json(
    await partners.submitConnectPartner(
      req.actor!.id,
      await marketFor(req),
      idParam(req.params.id),
      dnsFor(req),
    ),
  ),
);
router.post(
  "/admin/connect/partners/:id/review",
  requireAuth,
  async (req, res) =>
    res.json(
      await partners.reviewConnectPartner(
        req.actor!,
        await marketFor(req),
        idParam(req.params.id),
        req.body,
      ),
    ),
);
router.post(
  "/connect/partners/:id/integrations",
  requireAuth,
  async (req, res) =>
    res
      .status(201)
      .json(
        await partners.createConnectIntegration(
          req.actor!.id,
          await marketFor(req),
          idParam(req.params.id),
          req.body,
          dnsFor(req),
        ),
      ),
);
router.post(
  "/admin/connect/integrations/:id/review",
  requireAuth,
  async (req, res) =>
    res.json(
      await partners.reviewConnectIntegration(
        req.actor!,
        await marketFor(req),
        idParam(req.params.id),
        req.body,
        dnsFor(req),
      ),
    ),
);
router.post(
  "/connect/integrations/:id/credentials",
  requireAuth,
  async (req, res) =>
    res
      .status(201)
      .json(
        await partners.issueConnectCredential(
          req.actor!.id,
          await marketFor(req),
          idParam(req.params.id),
        ),
      ),
);
for (const [path, status] of [
  ["suspend", "SUSPENDED"],
  ["revoke", "REVOKED"],
  ["resume", "APPROVED"],
] as const)
  router.post(
    `/connect/integrations/:id/${path}`,
    requireAuth,
    async (req, res) =>
      res.json(
        await partners.setConnectIntegrationStatus(
          req.actor!.id,
          await marketFor(req),
          idParam(req.params.id),
          status,
        ),
      ),
  );
router.post(
  "/connect/integrations/:id/catalog",
  requireAuth,
  async (req, res) =>
    res.json(
      await partners.importConnectOwnerCatalog(
        req.actor!.id,
        await marketFor(req),
        idParam(req.params.id),
        req.body,
      ),
    ),
);
/** A store's own product photo, read by this server for a card (published items only; see store-photo.ts). */
router.get("/connect/store-photo/:source/:id/:key", async (req, res) => {
  const source = z.enum(["public", "offer"]).safeParse(req.params.source), id = z.string().uuid().safeParse(req.params.id), key = z.string().regex(/^[0-9a-f]{24}$/).safeParse(req.params.key);
  const missing = () => void res.status(404).set("Cache-Control", "no-store").end();
  if (!source.success || !id.success || !key.success) return missing();
  let url: string | undefined;
  if (source.data === "public") url = await (await import("../connect/public-catalog")).publicCatalogPhoto(id.data, key.data);
  else {
    const [offer] = await db.select({ imageUrl: connectOffers.imageUrl, status: connectOffers.status }).from(connectOffers).where(eq(connectOffers.id, id.data));
    if (offer?.status === "PUBLISHED" && isStorePhoto(offer.imageUrl, key.data)) url = offer.imageUrl;
  }
  if (!url) return missing();
  let photo = cachedStorePhoto(url);
  if (!photo) {
    if (await consumeRateLimit([{ scope: "connect-store-photo", value: req.ip ?? "unknown" }], 60, 120)) return void res.status(429).end();
    try { photo = await readStorePhoto(url, connectNetworkFor(req)); } catch { photo = undefined; }
  }
  if (!photo) return missing();
  res.set({ "Content-Type": photo.type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" }).send(photo.bytes);
});
/**
 * A shown store's own logo for its store card (DINAR_CONNECT_STORE_CARD), read by this server like product
 * photos: only while the store is still shown (a listed public store, or an approved partner with a
 * verified site), and only when the bytes are a raster image.
 */
router.get("/connect/store-logo/:source/:id", async (req, res) => {
  const source = z.enum(["public", "partner"]).safeParse(req.params.source), id = z.string().uuid().safeParse(req.params.id);
  const missing = () => void res.status(404).set("Cache-Control", "no-store").end();
  const card = await import("../connect/store-card");
  if (!card.connectStoreCardEnabled() || !source.success || !id.success) return missing();
  const hostname = source.data === "public"
    ? await (await import("../connect/public-catalog")).publicCatalogHost(id.data)
    : (await card.verifiedPartnerHost(id.data))?.hostname;
  if (!hostname) return missing();
  if (await consumeRateLimit([{ scope: "connect-store-photo", value: req.ip ?? "unknown" }], 60, 120)) return void res.status(429).end();
  const url = (await card.storeIdentity(hostname)).logoUrl;
  if (!url) return missing();
  let photo = cachedStorePhoto(url);
  if (!photo) {
    try { photo = await readStorePhoto(url, connectNetworkFor(req)); } catch { photo = undefined; }
  }
  if (!photo) return missing();
  res.set({ "Content-Type": photo.type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" }).send(photo.bytes);
});
router.get("/connect/catalog", requireAuth, async (req, res) =>
  res.json(
    await partners.discoverConnectCatalog(
      await marketFor(req),
      z
        .string()
        .max(120)
        .parse(req.query.search ?? ""),
    ),
  ),
);
async function connectProviderRequest(req: import("express").Request) {
  const context = await authenticateProviderKey(
    /^Bearer\s+(\S+)$/i.exec(req.get("authorization") ?? "")?.[1],
  );
  const limited = await consumeRateLimit(
    [{ scope: "connect-provider-key", value: context.credentialId }],
    10,
    20,
  );
  if (limited)
    throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  const [row] = await db
    .select()
    .from(markets)
    .where(eq(markets.id, context.connection.marketId));
  if (!row) throw connectError(404, "NOT_FOUND", "السوق غير موجود");
  return { context, market: await resolveMarket(row) };
}
router.post("/connect/provider/events", async (req, res) => {
  const { context, market } = await connectProviderRequest(req);
  res.json(
    ConnectFinancialReceiptSchema.parse(
      await receiveConnectEvent(context, market, req.body),
    ),
  );
});
router.post(
  "/admin/connect/transactions/:id/finance",
  requireAuth,
  async (req, res) =>
    res.json(
      ConnectFinancialReceiptSchema.parse(
        await financeConnectTransaction(
          req.actor!,
          await marketFor(req),
          idParam(req.params.id),
          req.body,
        ),
      ),
    ),
);
router.post("/connect/provider/catalog", async (req, res) => {
  const { context, market } = await connectProviderRequest(req);
  res.json(
    await partners.importConnectProviderCatalog(context, req.body, market),
  );
});
const outboundInput = ConnectOutboundInputSchema;

async function ownedResult(id: string, actorId: string, marketId: string) {
  const [row] = await db
    .select({ result: aiResultSets })
    .from(aiResultSets)
    .innerJoin(conversations, eq(conversations.id, aiResultSets.conversationId))
    .where(
      and(
        eq(aiResultSets.id, id),
        eq(conversations.ownerUserId, actorId),
        eq(aiResultSets.marketId, marketId),
      ),
    );
  if (
    !row ||
    (row.result.expiresAt && row.result.expiresAt.getTime() <= Date.now())
  )
    throw connectError(
      404,
      "CARD_UNAVAILABLE",
      "البطاقة غير متاحة أو انتهت صلاحيتها؛ أعد البحث في المحادثة.",
    );
  return row.result;
}
router.post("/connect/outbound", requireAuth, async (req, res) => {
  const body = outboundInput.parse(req.body);
  const market = await marketFor(req);
  await assertMarketLegalCapability(market.id, "BROWSING");
  if (req.actor!.status !== "ACTIVE" || !isMarketAvailable(market))
    throw connectError(
      403,
      "CONNECTION_UNAVAILABLE",
      "هذه الإحالة غير متاحة في سياق الحساب الحالي.",
    );
  const limited = await consumeRateLimit(
    [{ scope: "connect-outbound-actor", value: req.actor!.id }],
    60,
    20,
  );
  if (limited)
    throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  const source = await ownedResult(body.resultSetId, req.actor!.id, market.id);
  if (source.query.kind !== "CONNECT")
    throw connectError(404, "CARD_UNAVAILABLE", "بطاقة الإحالة غير موجودة.");
  const payload = UniversalCardsPayloadSchema.parse(
    source.query.universalCards,
  );
  const card = payload.cards.find((card) => card.id === body.cardId);
  if (
    !card ||
    card.commerceMode !== "EXTERNAL_REFERRAL" ||
    card.externalActions.length !== 1 ||
    card.externalActions[0]!.targetId !== body.cardId
  )
    throw connectError(
      404,
      "CARD_UNAVAILABLE",
      "هذه البطاقة لا تمنح إجراء إحالة خارجيًا.",
    );
  let destinationRecord: Record<string, string>;
  let attribution:
    { referralId: string; agreementId: string; expiresAt: string } | undefined;
  const { isPublicCatalogCard, publicCatalogDestination } = await import("../connect/public-catalog");
  if (isPublicCatalogCard(card.providerId)) {
    // Unverified public preview: no referral agreement, no tracking; re-checked at open time.
    if (body.trackingConsent)
      throw connectError(409, "ATTRIBUTION_NOT_SUPPORTED", "لا يوجد اتفاق إحالة مع متجر غير موثّق؛ تابع دون تتبع");
    const destination = await publicCatalogDestination(market, card.id);
    destinationRecord = { providerId: destination.providerId, publicCardId: card.id };
  } else if (card.domain) {
    if (body.trackingConsent)
      throw connectError(
        409,
        "ATTRIBUTION_NOT_SUPPORTED",
        "لا يوجد اتفاق إحالة مع هذا المزوّد؛ تابع دون تتبع",
      );
    const domain = normalizeDomain(card.domain.domain);
    externalDestination(card.domain.providerId, domain);
    destinationRecord = { providerId: card.domain.providerId, domain };
  } else {
    await db.transaction(async (tx) => {
      const ready = await partners.approvedConnectOffer(
        tx,
        idParam(card.id),
        market,
      );
      if (ready.partner.id !== card.providerId)
        throw connectError(404, "CARD_UNAVAILABLE", "مصدر البطاقة غير متاح");
      partners.connectOfferDestination(
        ready.integration,
        ready.site,
        ready.offer.targetPath,
      );
    });
    destinationRecord = { providerId: card.providerId!, offerId: card.id };
    if (body.trackingConsent) {
      attribution = await agreements.createConnectReferral({
        actorId: req.actor!.id,
        market,
        offerId: card.id,
        conversationId: source.conversationId,
        resultSetId: source.id,
        cardId: card.id,
        expectedAgreementId: body.expectedAgreementId,
        expectedTermsDigest: body.expectedTermsDigest,
        expectedPrivacyPolicyVersion: body.expectedPrivacyPolicyVersion,
      });
      destinationRecord.referralId = attribution.referralId;
    }
  }
  const id = randomUUID();
  // Reuse the existing owner-scoped, expiring conversation record infrastructure.
  // This is a navigation capability, not an order, pending purchase or commission event.
  await db.insert(aiResultSets).values({
    id,
    conversationId: source.conversationId,
    marketId: source.marketId,
    messageId: source.messageId,
    query: {
      kind: "CONNECT_OUTBOUND",
      ...destinationRecord,
      sourceResultSetId: source.id,
      sourceCardId: card.id,
    },
    resourceIds: [],
    expiresAt: new Date(Date.now() + 5 * 60_000),
  });
  // In-chat checkout (DINAR_CONNECT_INLINE_CHECKOUT): only when the store's own page allows framing.
  const { connectInlineCheckoutEnabled, storeAllowsFraming } = await import("../connect/inline-checkout");
  let inlineCheckout = false;
  if (connectInlineCheckoutEnabled()) {
    const appOrigin = configuredConnectAppOrigin();
    const target = appOrigin
      ? await outboundTarget(req, market, { query: { kind: "CONNECT_OUTBOUND", ...destinationRecord, sourceResultSetId: source.id } }).catch(() => null)
      : null;
    inlineCheckout = appOrigin && target ? await storeAllowsFraming(connectNetworkFor(req) ?? new ConnectNetwork(), target, appOrigin) : false;
  }
  res
    .status(201)
    .set("Cache-Control", "no-store")
    .json({
      ...(inlineCheckout ? { inlineCheckout: true } : {}),
      openPath: `/api/connect/outbound/${id}`,
      tracking: attribution ? "CONSENTED" : "NOT_TRACKED",
      ...(attribution ?? {}),
      checkoutLocation: "EXTERNAL",
      internalOrderCreated: false,
      ...((await import("../connect/public-catalog")).connectBuyWindowEnabled() ? { returnPrompt: true } : {}),
    });
});
// Connect buy window: one tap to pay for an unverified store's basket on the store's own site.
router.post("/connect/public-cart", requireAuth, async (req, res) => {
  const { connectBuyWindowEnabled, publicCartPlan } = await import("../connect/public-catalog");
  if (!connectBuyWindowEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  const body = z.object({
    resultSetId: z.string().uuid(),
    lines: z.array(z.object({ cardId: z.string().min(1).max(80), quantity: z.number().int().min(1).max(20) }).strict()).min(1).max(20),
  }).strict().parse(req.body);
  const market = await marketFor(req);
  await assertMarketLegalCapability(market.id, "BROWSING");
  if (req.actor!.status !== "ACTIVE" || !isMarketAvailable(market))
    throw connectError(403, "CONNECTION_UNAVAILABLE", "السلة غير متاحة في سياق الحساب الحالي.");
  if (await consumeRateLimit([{ scope: "connect-outbound-actor", value: req.actor!.id }], 60, 20))
    throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  const source = await ownedResult(body.resultSetId, req.actor!.id, market.id);
  if (source.query.kind !== "CONNECT") throw connectError(404, "CARD_UNAVAILABLE", "السلة غير موجودة.");
  const shown = new Set(UniversalCardsPayloadSchema.parse(source.query.universalCards).cards.map((card) => card.id));
  if (body.lines.some((line) => !shown.has(line.cardId))) throw connectError(404, "CARD_UNAVAILABLE", "منتج ليس من هذه النتائج.");
  const plan = await publicCartPlan(market, body.lines, connectNetworkFor(req) ?? new ConnectNetwork(), { createCart: true });
  const record = async (extra: Record<string, unknown>) => {
    const id = randomUUID();
    await db.insert(aiResultSets).values({
      id, conversationId: source.conversationId, marketId: source.marketId, messageId: source.messageId,
      query: { kind: "CONNECT_OUTBOUND", providerId: plan.providerId, sourceResultSetId: source.id, ...extra },
      resourceIds: [], expiresAt: new Date(Date.now() + 15 * 60_000),
    });
    return `/api/connect/outbound/${id}`;
  };
  // In-chat checkout (DINAR_CONNECT_INLINE_CHECKOUT) for a basket: only a WooCommerce add-to-cart link,
  // whose store page is checked without its query (so the check adds nothing to any cart). A Shopify cart
  // or a UCP permalink redirects to the store's checkout, which is not checked here: it opens in the window.
  const { connectInlineCheckoutEnabled, storeAllowsFraming } = await import("../connect/inline-checkout");
  const appOrigin = connectInlineCheckoutEnabled() ? configuredConnectAppOrigin() : null;
  const inlineCheckout = Boolean(appOrigin && plan.cartUrl && plan.via !== "UCP" && plan.items.every((item) => item.cartKind === "WOO") &&
    await storeAllowsFraming(connectNetworkFor(req) ?? new ConnectNetwork(), plan.cartUrl, appOrigin));
  res.status(201).set("Cache-Control", "no-store").json(
    plan.cartUrl
      ? { mode: "STORE_CART", hostname: plan.hostname, openPath: await record({ publicCart: body.lines, sourceCardId: body.lines[0]!.cardId, ...("ucpCart" in plan && plan.ucpCart ? { ucpCartUrl: plan.cartUrl } : {}) }), checkoutLocation: "EXTERNAL", internalOrderCreated: false, ...(plan.via === "UCP" ? { via: "UCP" } : {}), ...(inlineCheckout ? { inlineCheckout: true } : {}) }
      : {
          mode: "ONE_BY_ONE", hostname: plan.hostname, checkoutLocation: "EXTERNAL", internalOrderCreated: false,
          items: await Promise.all(plan.items.map(async (item) => ({ title: item.title, quantity: item.quantity, openPath: await record({ publicCardId: item.cardId, sourceCardId: item.cardId }) }))),
        },
  );
});
/** The store page a Connect navigation record opens, re-checked now (shared by the redirect and the in-chat checkout). */
async function outboundTarget(req: import("express").Request, market: Awaited<ReturnType<typeof marketFor>>, link: { query: Record<string, unknown> }): Promise<string> {
  let target: string;
  if (Array.isArray(link.query.publicCart)) {
    const { connectBuyWindowEnabled, publicCartPlan } = await import("../connect/public-catalog");
    if (!connectBuyWindowEnabled()) throw connectError(404, "CARD_UNAVAILABLE", "الرابط غير موجود.");
    const plan = await publicCartPlan(market, link.query.publicCart as { cardId: string; quantity: number }[], connectNetworkFor(req) ?? new ConnectNetwork());
    // A UCP cart session made on the buyer's tap is reopened as is (on the store's host), never created again.
    const stored = typeof link.query.ucpCartUrl === "string" ? link.query.ucpCartUrl : null;
    const storedOk = stored !== null && (() => { try { const url = new URL(stored); return url.protocol === "https:" && url.hostname === plan.hostname && !url.username && !url.password; } catch { return false; } })();
    if (plan.providerId !== link.query.providerId || (!plan.cartUrl && !storedOk))
      throw connectError(404, "CARD_UNAVAILABLE", "سلة المتجر لم تعد متاحة؛ أعد البحث.");
    await publicConnectAddresses(plan.hostname, dnsFor(req));
    target = storedOk ? stored! : plan.cartUrl!;
  } else if (typeof link.query.publicCardId === "string") {
    const { publicCatalogDestination } = await import("../connect/public-catalog");
    const destination = await publicCatalogDestination(market, link.query.publicCardId);
    if (destination.providerId !== link.query.providerId)
      throw connectError(404, "CARD_UNAVAILABLE", "مصدر البطاقة غير متاح");
    await publicConnectAddresses(destination.host, dnsFor(req));
    target = destination.url;
  } else if (typeof link.query.domain === "string")
    target = externalDestination(
      String(link.query.providerId),
      normalizeDomain(link.query.domain),
    );
  else {
    const destination = await db.transaction(async (tx) => {
      const ready = await partners.approvedConnectOffer(
        tx,
        idParam(link.query.offerId),
        market,
      );
      if (ready.partner.id !== link.query.providerId)
        throw connectError(404, "CARD_UNAVAILABLE", "مصدر البطاقة غير متاح");
      const referral =
        typeof link.query.referralId === "string"
          ? await agreements.connectReferralForNavigation(
              tx,
              idParam(link.query.referralId),
              req.actor!.id,
              ready.offer.id,
            )
          : null;
      return {
        url: partners.connectOfferDestination(
          ready.integration,
          ready.site,
          ready.offer.targetPath,
          referral?.id,
        ),
        host: ready.site.hostname,
      };
    });
    await publicConnectAddresses(destination.host, dnsFor(req));
    target = destination.url;
  }
  return target;
}
// Jassim's UCP platform profile (DINAR_CONNECT_UCP_AGENT): public, static, what stores fetch from meta["ucp-agent"].profile.
router.get("/connect/ucp/agent.json", async (_req, res) => {
  const { connectUcpAgentEnabled, ucpAgentProfile } = await import("../connect/ucp");
  if (!connectUcpAgentEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  res.set({ "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" }).type("application/json").send(JSON.stringify(ucpAgentProfile()));
});
router.get("/connect/outbound/:id", requireAuth, async (req, res) => {
  if (Object.keys(req.query).length)
    throw connectError(
      400,
      "UNSAFE_EXTERNAL_URL",
      "لا تُقبل معاملات إعادة توجيه في رابط الإحالة.",
    );
  const market = await marketFor(req);
  await assertMarketLegalCapability(market.id, "BROWSING");
  const id = z.string().uuid().parse(req.params.id);
  if (req.actor!.status !== "ACTIVE" || !isMarketAvailable(market))
    throw connectError(
      403,
      "CONNECTION_UNAVAILABLE",
      "الإحالة غير متاحة حاليًا.",
    );
  const link = await ownedResult(id, req.actor!.id, market.id);
  if (
    link.query.kind !== "CONNECT_OUTBOUND" ||
    typeof link.query.providerId !== "string"
  )
    throw connectError(404, "CARD_UNAVAILABLE", "الرابط غير موجود.");
  await ownedResult(
    String(link.query.sourceResultSetId),
    req.actor!.id,
    market.id,
  );
  const target = await outboundTarget(req, market, link);
  res
    .set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    })
    .redirect(303, target);
});
// Connect public preview: an admin's quick look before an unverified store reaches buyers.
router.get("/admin/connect/public-catalogs", requireAuth, async (req, res) => {
  const { connectPublicPreviewEnabled, publicCatalogQueue } = await import("../connect/public-catalog");
  if (!connectPublicPreviewEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  res.set("Cache-Control", "no-store").json({ queue: await publicCatalogQueue(req.actor!, await marketFor(req), 10) });
});
router.post("/admin/connect/public-catalogs/:id/review", requireAuth, async (req, res) => {
  const { connectPublicPreviewEnabled, reviewPublicCatalog } = await import("../connect/public-catalog");
  if (!connectPublicPreviewEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  const body = z.object({ decision: z.enum(["LIST", "REJECT", "HIDE"]), expectedDigest: z.string().regex(/^[0-9a-f]{64}$/), reason: z.string().max(300).optional() }).strict().parse(req.body);
  res.json(await reviewPublicCatalog(req.actor!, await marketFor(req), idParam(req.params.id), body));
});
// ─── Stage 3: API connectors (owner only). Discovery proposes; the owner authorizes; writes need confirmation.
const toolArguments = z.record(z.string().max(64), z.unknown());
router.post("/connect/integrations/:id/api-tools", requireAuth, async (req, res) => {
  const body = z.union([
    z.object({ source: z.literal("OPENAPI"), document: z.record(z.string(), z.unknown()) }).strict(),
    z.object({ source: z.literal("DISCOVER") }).strict(),
    z.object({ source: z.literal("GRAPHQL"), operations: z.array(z.unknown()).max(100) }).strict(),
    // The connector's endpoint is an MCP server: its listed tools are proposed for review.
    z.object({ source: z.literal("MCP") }).strict(),
  ]).parse(req.body);
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  const id = idParam(req.params.id);
  let proposed;
  if (body.source === "GRAPHQL") proposed = apiConnector.proposeGraphqlTools(body.operations);
  else if (body.source === "OPENAPI") proposed = apiConnector.proposeOpenApiTools(body.document);
  else if (body.source === "MCP") {
    const [row] = await db.select().from(connectIntegrationsTable).where(eq(connectIntegrationsTable.id, id));
    if (!row?.endpointUrl) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
    await partners.connectAccess(req.actor!.id, market.id, row.partnerId, "OWNER");
    const endpoint = new URL(validateExternalUrl(row.endpointUrl, [new URL(row.endpointUrl).hostname]));
    const listed = await discoverMcpTools(connectNetworkFor(req) ?? new ConnectNetwork(), endpoint.href, endpoint.hostname, await vault.credentialHeaders(id));
    proposed = apiConnector.proposeMcpTools(listed);
  } else {
    const [row] = await db.select().from(connectIntegrationsTable).where(eq(connectIntegrationsTable.id, id));
    if (!row?.endpointUrl) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
    await partners.connectAccess(req.actor!.id, market.id, row.partnerId, "OWNER");
    const found = await apiConnector.discoverOpenApiDocument(connectNetworkFor(req) ?? new ConnectNetwork(), row.endpointUrl);
    if (!found) throw connectError(404, "API_DESCRIPTION_NOT_FOUND", "لم يُعثر على وصف OpenAPI في المسارات المعروفة للموصل");
    proposed = apiConnector.proposeOpenApiTools(found.document);
  }
  res.status(201).json(await apiConnector.importApiTools(req.actor!.id, market, id, proposed));
});
router.get("/connect/integrations/:id/api-tools", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const id = idParam(req.params.id);
  const [row] = await db.select().from(connectIntegrationsTable).where(eq(connectIntegrationsTable.id, id));
  if (!row) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  await partners.connectAccess(req.actor!.id, market.id, row.partnerId, "OWNER");
  const tools = await db.select().from(connectTools).where(eq(connectTools.integrationId, id));
  // The owner reviews the full operation and its digest before authorizing; credentials never appear.
  res.set("Cache-Control", "no-store").json({
    lifecycle: row.lifecycle,
    kind: (await connectCapabilityProfile(row.partnerId))?.kindHint ?? null,
    verificationFailure: row.verificationFailure,
    credential: await vault.connectCredentialStatus(id),
    grantedCapabilities: row.grantedCapabilities,
    tools: tools.map((tool) => ({ id: tool.id, name: tool.name, capability: tool.capability, access: tool.access, status: tool.status, digest: tool.inputSchemaSha256, operation: tool.operation, openToCustomers: tool.access === "READ" ? tool.publicRead : tool.customerWrite })),
  });
});
// Connect PR-4: the manual link, for a business with no system.
router.post("/connect/integrations/:id/manual/setup", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  const id = idParam(req.params.id);
  res.set("Cache-Control", "no-store").status(201).json(await manual.setupManualConnector(req.actor!.id, market, id, (proposed) => apiConnector.importApiTools(req.actor!.id, market, id, proposed)));
});
router.get("/connect/manual-requests/:id", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await manual.requesterManualRequest(req.actor!.id, idParam(req.params.id)));
});
router.post("/connect/manual-requests/:id/cancel", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  res.json(await manual.cancelManualRequest(req.actor!.id, idParam(req.params.id)));
});
// The business's side: no account; the link itself is the only credential and reaches one request.
async function manualLinkLimited(token: string) {
  return consumeRateLimit([{ scope: "connect-manual-link", value: createHash("sha256").update(token).digest("hex") }], 60, 30);
}
router.get("/connect/manual/:token", async (req, res) => {
  const token = String(req.params.token);
  if (await manualLinkLimited(token)) throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").json(await manual.viewManualRequest(token));
});
router.post("/connect/manual/:token/status", async (req, res) => {
  const token = String(req.params.token);
  if (await manualLinkLimited(token)) throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  res.set("Cache-Control", "no-store").json(await manual.answerManualRequest(token, req.body));
});
router.post("/connect/manual/:token/location", async (req, res) => {
  const token = String(req.params.token);
  if (await manualLinkLimited(token)) throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  res.set("Cache-Control", "no-store").json(await manual.shareManualLocation(token, req.body));
});
// Connect G6: hidden contact on the request link (no number either way).
router.get("/connect/manual/:token/messages", async (req, res) => {
  const token = String(req.params.token);
  if (await manualLinkLimited(token)) throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  const { relayThreadByToken } = await import("../connect/hidden-contact");
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").json(await relayThreadByToken(token));
});
router.post("/connect/manual/:token/messages", async (req, res) => {
  const token = String(req.params.token);
  if (await manualLinkLimited(token)) throw connectError(429, "RATE_LIMITED", "طلبات كثيرة؛ حاول لاحقًا.");
  const { replyFromBusiness } = await import("../connect/hidden-contact");
  res.set("Cache-Control", "no-store").status(201).json(await replyFromBusiness(token, req.body));
});
// Connect PR-3: the owner issues the secret their system signs webhooks with (shown once).
router.post("/connect/integrations/:id/webhook-secret", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  res.set("Cache-Control", "no-store").status(201).json({ ...(await vault.issueWebhookSecret(req.actor!.id, market, idParam(req.params.id))), signing: "HMAC-SHA256 over `${x-dinar-timestamp}.${rawBody}`, hex in x-dinar-signature, ±5 minutes" });
});
router.get("/connect/integrations/:id/webhook-events", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const id = idParam(req.params.id);
  const [row] = await db.select().from(connectIntegrationsTable).where(eq(connectIntegrationsTable.id, id));
  if (!row) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  await partners.connectAccess(req.actor!.id, market.id, row.partnerId, "OWNER");
  res.set("Cache-Control", "no-store").json({ events: await latestWebhookEvents(row.partnerId, id) });
});
router.post("/connect/integrations/:id/capabilities", requireAuth, async (req, res) => {
  const body = z.object({ capabilities: z.array(z.string().max(16)).max(14) }).strict().parse(req.body);
  res.json(await binding.grantConnectCapabilities(req.actor!.id, await marketFor(req), idParam(req.params.id), body.capabilities));
});
router.post("/connect/integrations/:id/api-tools/:toolId/authorize", requireAuth, async (req, res) => {
  const body = z.object({ reviewedDigest: z.string().regex(/^[0-9a-f]{64}$/) }).strict().parse(req.body);
  res.json(await binding.authorizeConnectTool(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.toolId), body.reviewedDigest));
});
router.post("/connect/integrations/:id/api-tools/:toolId/revoke", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  res.json(await binding.revokeConnectTool(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.toolId)));
});
router.post("/connect/integrations/:id/api-tools/call", requireAuth, async (req, res) => {
  const body = z.object({ toolName: z.string().min(1).max(64), arguments: toolArguments }).strict().parse(req.body);
  const result = await apiConnector.callConnectTool({ actorId: req.actor!.id, market: await marketFor(req), integrationId: idParam(req.params.id), toolName: body.toolName, arguments: body.arguments, network: connectNetworkFor(req) });
  res.set("Cache-Control", "no-store").status(result.status === "CONFIRMATION_REQUIRED" ? 202 : result.status === "REFUSED" ? 409 : 200).json(result);
});
// DINAR_CONNECT_EASY_LINK: «اختبار» before anything is saved.
router.post("/connect/api-check", requireAuth, async (req, res) => {
  if (!connectEasyLinkEnabled()) return void res.status(404).json({ error: "Not found" });
  await assertConnectPlan(req.actor!.id, await marketFor(req));
  res.set("Cache-Control", "no-store").json(await vault.checkApiLink(req.actor!.id, req.body, connectNetworkFor(req) ?? new ConnectNetwork()));
});
// Stage 5a: the owner seals their system's key (never returned) and verifies with one read tool.
router.post("/connect/integrations/:id/credential", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  await assertConnectPlan(req.actor!.id, market);
  res.set("Cache-Control", "no-store").status(201).json(await vault.sealConnectCredential(req.actor!.id, market, idParam(req.params.id), req.body));
});
router.post("/connect/integrations/:id/verify", requireAuth, async (req, res) => {
  const body = z.object({ toolId: z.string().uuid(), arguments: toolArguments.optional() }).strict().parse(req.body);
  res.set("Cache-Control", "no-store").json(await vault.verifyConnectBinding(req.actor!.id, await marketFor(req), idParam(req.params.id), body, connectNetworkFor(req) ?? new ConnectNetwork()));
});
// Smart cards from the store's system: the owner maps a READ tool and may open it to customers.
router.post("/connect/integrations/:id/api-tools/:toolId/card", requireAuth, async (req, res) => {
  res.json(await toolCards.setConnectToolCard(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.toolId), req.body));
});
// Store payment link in the conversation: the owner maps where a WRITE tool returns the store's checkout URL.
router.post("/connect/integrations/:id/api-tools/:toolId/payment-link", requireAuth, async (req, res) => {
  res.json(await paymentLink.setConnectToolPaymentLink(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.toolId), req.body));
});
router.get("/connect/action-confirmations/:id", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await paymentLink.readOwnConfirmation(req.actor!.id, idParam(req.params.id)));
});
router.post("/connect/integrations/:id/api-tools/:toolId/customer-access", requireAuth, async (req, res) => {
  res.json(await toolCards.setConnectToolCustomerAccess(req.actor!.id, await marketFor(req), idParam(req.params.id), idParam(req.params.toolId), req.body));
});
router.post("/smart-store/cards/from-connector", requireAuth, async (req, res) => {
  const body = z.object({ integrationId: z.string().uuid(), toolId: z.string().uuid(), arguments: toolArguments.optional(), conversationId: z.string().min(1).max(80).optional() }).strict().parse(req.body);
  res.status(201).set("Cache-Control", "no-store").json(await toolCards.issueCardFromConnector({ actorId: req.actor!.id, market: await marketFor(req), ...body, network: connectNetworkFor(req) }));
});
// Multi-company workflows: proposed (nothing sent), confirmed once by the same person, run in order.
router.post("/connect/workflows", requireAuth, async (req, res) => {
  res.status(202).set("Cache-Control", "no-store").json(await workflows.proposeConnectWorkflow({ actorId: req.actor!.id, market: await marketFor(req), raw: req.body }));
});
router.post("/connect/workflows/:id/confirm", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  res.set("Cache-Control", "no-store").json(await workflows.confirmConnectWorkflow({ actorId: req.actor!.id, market: await marketFor(req), workflowId: idParam(req.params.id), network: connectNetworkFor(req) }));
});
router.post("/connect/workflows/:id/cancel", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  res.json(await workflows.cancelConnectWorkflow({ actorId: req.actor!.id, workflowId: idParam(req.params.id) }));
});
router.post("/connect/action-confirmations/:id/confirm", requireAuth, async (req, res) => {
  // conversationId (optional): where a manual request's status changes are said; kept only if it is the person's own.
  const body = z.object({ conversationId: z.string().uuid().optional() }).strict().parse(req.body ?? {});
  const result = await apiConnector.confirmToolCall({ actorId: req.actor!.id, market: await marketFor(req), confirmationId: idParam(req.params.id), network: connectNetworkFor(req), conversationId: body.conversationId });
  res.set("Cache-Control", "no-store").status(result.status === "REFUSED" ? 409 : 200).json(result);
});
router.post("/connect/action-confirmations/:id/cancel", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  res.json(await apiConnector.cancelToolCall({ actorId: req.actor!.id, confirmationId: idParam(req.params.id) }));
});

export default router;
