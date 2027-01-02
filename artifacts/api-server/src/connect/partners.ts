import { storePhotoPath } from "./store-photo";
import { connectVariantsEnabled } from "./variants";
import { connectPlanGateEnabled } from "./access-gate";
import { and, eq, gt, inArray, notInArray, or, sql } from "drizzle-orm";
import { formatMinor } from "../lib/promotions";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  UniversalCardsPayloadSchema,
  type UniversalCard,
} from "@workspace/api-zod/connect";
import {
  ConnectPartnerInput,
  ConnectSiteInput,
  ConnectIntegrationInput,
  ConnectReviewInput,
  ConnectCatalogBatch,
  ConnectCatalogItem,
  ConnectCatalogReceiptSchema,
  ConnectTeamInput,
  ConnectParticipationModeInput,
  CONNECT_EXTERNAL_PURCHASE_MODES,
  CONNECT_INTERNAL_SALE_MODES,
  type ConnectParticipationMode,
} from "@workspace/api-zod/connect-platform";
import { currencyScale } from "@workspace/global";
import {
  db,
  users,
  businessProfiles,
  businessOperatingProfiles,
  businessDelegations,
  businessMemberships,
  connectPartners,
  connectSites,
  connectIntegrations,
  connectOffers,
  connectAuditEvents,
  connectIngestionBatches,
  connectTeamPermissions,
  connectSecrets,
  providerConnections,
  providerCredentials,
  marketplaceCategories,
} from "@workspace/db";
import { WebsiteObservationSchema, type WebsiteObservation } from "./website-observation";
import { retireConnectSecrets } from "./secret-lifecycle";
import { autoReviewOn } from "../lib/auto-review";
import { assertMarketLegalCapability } from "../lib/d16-readiness";
import { resolveBusinessDelegationAuthorityTx } from "../lib/business-delegations";
import { getOwnBusiness } from "../lib/business-profiles";
import {
  createProviderConnection,
  issueProviderCredential,
  assertProviderStillAuthorized,
  assertProviderScope,
  type ProviderContext,
  type ProviderTransaction,
} from "../lib/provider-connections";
import {
  categoryById,
  categoryIsRestricted,
} from "../lib/marketplace-categories";
import { tokenVariants } from "../lib/arabic-search-terms";
import { orderByRelevance, searchRelevanceEnabled } from "../lib/search-relevance";
import { isMarketAvailable, type marketFor } from "../lib/markets";
import {
  normalizeWebsiteHost,
  publicConnectAddresses,
  defaultConnectDns,
  connectOwnershipTxt,
  ConnectNetwork,
  type ConnectDns,
} from "./network";
import { connectError, validateExternalUrl } from "./provider-registry";
import { applySupplierPrices, batchRows, supplierSyncEnabled } from "./supplier-sync";
export type ConnectMarket = Awaited<ReturnType<typeof marketFor>>;
export type ConnectActor = { id: string; role?: string };
export type ConnectTx = ProviderTransaction;
export function canonicalConnectJson(value: unknown, depth = 0): string {
  if (depth > 12)
    throw connectError(
      400,
      "INVALID_PAYLOAD",
      "بنية البيانات متداخلة أكثر من الحد المسموح",
    );
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return (
      "[" +
      value.map((row) => canonicalConnectJson(row, depth + 1)).join(",") +
      "]"
    );
  const object = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(object)
      .sort()
      .filter((key) => object[key] !== undefined)
      .map(
        (key) =>
          JSON.stringify(key) +
          ":" +
          canonicalConnectJson(object[key], depth + 1),
      )
      .join(",") +
    "}"
  );
}
export const connectDigest = (value: unknown) =>
  createHash("sha256").update(canonicalConnectJson(value)).digest("hex");
export async function connectAudit(
  tx: any,
  partnerId: string,
  actorId: string | null,
  actorKind: "OWNER" | "ADMIN" | "PROVIDER" | "SYSTEM" | "CUSTOMER",
  action: string,
  details: Record<string, unknown>,
  extra: { id?: string; idempotencyKey?: string; requestDigest?: string } = {},
) {
  const id = extra.id ?? randomUUID();
  await tx
    .insert(connectAuditEvents)
    .values({ id, partnerId, actorId, actorKind, action, details, ...extra });
  return id;
}
export async function assertConnectAdmin(actor: ConnectActor, tx: any = db) {
  const [user] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actor.id))
    .limit(1);
  if (!user || user.role !== "ADMIN" || user.status !== "ACTIVE")
    throw connectError(404, "NOT_FOUND", "السجل غير موجود");
}
export async function connectAccess(
  actorId: string,
  marketId: string,
  partnerId: string,
  scope = "READ",
  tx: any = db,
  lock = false,
): Promise<{ partner: typeof connectPartners.$inferSelect; business: typeof businessProfiles.$inferSelect; role: "OWNER" | "STAFF"; allowedScopes: string[] }> {
  if (tx === db) return db.transaction(inner => connectAccess(actorId, marketId, partnerId, scope, inner, lock));
  const [actor] = await tx
    .select()
    .from(users)
    .where(eq(users.id, actorId))
    .limit(1);
  if (!actor || actor.status !== "ACTIVE" || actor.activeMarketId !== marketId)
    throw connectError(404, "NOT_FOUND", "الشريك غير موجود في سياق حسابك");
  let query = tx
    .select({ partner: connectPartners, business: businessProfiles })
    .from(connectPartners)
    .innerJoin(
      businessProfiles,
      eq(businessProfiles.id, connectPartners.businessId),
    )
    .where(
      and(
        eq(connectPartners.id, partnerId),
        eq(connectPartners.marketId, marketId),
        eq(businessProfiles.marketId, marketId),
        scope === "OWNER" || lock
          ? eq(businessProfiles.ownerUserId, actorId)
          : undefined,
      ),
    );
  const [row] = await (
    lock ? query.for("update", { of: connectPartners }) : query
  ).limit(1);
  if (!row) throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
  if (row.business.ownerUserId === actorId)
    return { ...row, role: "OWNER" as const, allowedScopes: ["CATALOG_READ", "REPORTS_READ"] };
  if (lock || !["READ", "CATALOG_READ", "REPORTS_READ"].includes(scope))
    throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
  const grants = await tx.select({ delegationId: connectTeamPermissions.delegationId })
    .from(connectTeamPermissions)
    .innerJoin(businessDelegations, eq(businessDelegations.id, connectTeamPermissions.delegationId))
    .where(and(eq(connectTeamPermissions.partnerId, partnerId), eq(businessDelegations.employeeUserId, actorId)));
  for (const grant of grants) {
    const authority = await resolveBusinessDelegationAuthorityTx(tx, {
      delegationId: grant.delegationId, marketId, principal: { type: "HUMAN", userId: actorId },
    });
    if (!authority.allowed) continue;
    const { liveRow, business, identity } = authority;
    if (identity.id !== row.business.id || business.ownerUserId !== row.business.ownerUserId ||
        liveRow.grantorActorId !== row.business.ownerUserId ||
        liveRow.resourceScope.kind !== "BUSINESS" || !liveRow.capabilities.includes("business.catalog.read")) continue;
    const [permission] = await tx.select().from(connectTeamPermissions)
      .where(and(eq(connectTeamPermissions.delegationId, grant.delegationId), eq(connectTeamPermissions.partnerId, partnerId)))
      .for("share").limit(1);
    if (!permission || permission.delegationVersion !== liveRow.version || permission.delegationVersion < 1 ||
        permission.grantedBy !== row.business.ownerUserId || permission.scopes.length < 1 ||
        permission.scopes.some((value: string) => !["CATALOG_READ", "REPORTS_READ"].includes(value)) ||
        (scope !== "READ" && !permission.scopes.includes(scope))) continue;
    return { ...row, role: "STAFF" as const, allowedScopes: permission.scopes };
  }
  throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
}
/** Check ownership in the parent query before acquiring any exclusive child lock. */
export async function lockOwnedConnectIntegration(
  tx: ConnectTx,
  actorId: string,
  market: ConnectMarket,
  integrationId: string,
) {
  const [initial] = await tx
    .select({ partnerId: connectIntegrations.partnerId })
    .from(connectIntegrations)
    .where(eq(connectIntegrations.id, integrationId));
  if (!initial) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  const access = await connectAccess(
    actorId,
    market.id,
    initial.partnerId,
    "OWNER",
    tx,
    true,
  );
  return { partnerId: initial.partnerId, access };
}
function siteView(site: typeof connectSites.$inferSelect) {
  return {
    id: site.id,
    hostname: site.hostname,
    status: site.status,
    verifiedAt: site.verifiedAt?.toISOString() ?? null,
    validUntil: site.validUntil?.toISOString() ?? null,
    challengeExpiresAt: site.challengeExpiresAt.toISOString(),
  };
}
export function integrationView(row: typeof connectIntegrations.$inferSelect) {
  return {
    id: row.id,
    partnerId: row.partnerId,
    siteId: row.siteId,
    name: row.name,
    kind: row.kind,
    status: row.status,
    mode: row.mode,
    endpointUrl: row.endpointUrl,
    capabilities: row.capabilities,
    config: row.config,
    revision: row.revision,
    approvedRevision: row.approvedRevision,
    credentialsIssued: Boolean(row.providerConnectionId),
  };
}
/**
 * What a partner's mode actually permits right now, derived from canonical records only.
 * The mode is the merchant's choice; capability also needs review, verification, a verified
 * site and an approved referral integration. Native checkout of Connect catalog items is not
 * built, so no mode enables it.
 */
export function connectParticipationCapabilities(input: {
  mode: ConnectParticipationMode;
  partnerStatus: string;
  businessVerificationStatus: string;
  verifiedSite: boolean;
  approvedReferralIntegration: boolean;
}) {
  const external = CONNECT_EXTERNAL_PURCHASE_MODES.includes(input.mode);
  const internal = CONNECT_INTERNAL_SALE_MODES.includes(input.mode);
  const blockers: string[] = [];
  if (input.partnerStatus !== "APPROVED") blockers.push("يجب أن يعتمد فريق جاسم حسابك بعد المراجعة.");
  if (input.businessVerificationStatus !== "VERIFIED") blockers.push("يجب توثيق نشاطك التجاري.");
  const externalBlockers = [...blockers];
  if (!input.verifiedSite) externalBlockers.push("أثبت ملكية موقعك (سجل DNS) قبل توجيه المشترين إليه.");
  if (!input.approvedReferralIntegration) externalBlockers.push("يلزم موصل كتالوج معتمد لعروض موقعك.");
  return {
    externalPurchase: external
      ? { included: true, enabled: externalBlockers.length === 0, requirements: externalBlockers }
      : { included: false, enabled: false, requirements: ["وضعك الحالي لا يشمل الشراء من موقعك."] },
    internalSale: internal
      ? {
          included: true,
          // Selling inside DINAR is DINAR's own listings, orders and checkout (simulation only).
          enabled: blockers.length === 0,
          path: "DINAR_LISTINGS",
          requirements: [
            ...blockers,
            "تُنشر المنتجات داخل جاسم كإعلانات جاسم عادية، بأسعارها ومخزونها في جاسم.",
          ],
        }
      : { included: false, enabled: false, path: "DINAR_LISTINGS", requirements: ["وضعك الحالي لا يشمل البيع داخل جاسم."] },
    // Never derived from the mode: the merchant website's own checkout never runs inside DINAR.
    // Selling a catalog item inside DINAR is a separate, owner-confirmed import into a normal
    // DINAR listing (connect/catalog-import.ts), gated by internalSale above.
    nativeCatalogCheckout: {
      enabled: false,
      requirements: ["الدفع في موقعك لا يعمل من داخل جاسم. لبيع منتج من كتالوجك داخل جاسم استورده كإعلان جاسم عادي (يتطلب وضع «البيع داخل جاسم» أو «المختلط»)."],
    },
  };
}

export async function partnerView(
  actorId: string,
  marketId: string,
  partnerId: string,
) {
  const access = await connectAccess(actorId, marketId, partnerId);
  const sites = await db
    .select()
    .from(connectSites)
    .where(eq(connectSites.partnerId, partnerId));
  const integrations = await db
    .select()
    .from(connectIntegrations)
    .where(eq(connectIntegrations.partnerId, partnerId));
  return {
    id: access.partner.id,
    businessId: access.business.id,
    displayName: access.business.displayName,
    marketId: access.partner.marketId,
    status: access.partner.status,
    revision: access.partner.revision,
    businessVerificationStatus: access.business.verificationStatus,
    ...(supplierSyncEnabled() ? { priceFile: true as const } : {}),
    participationMode: access.partner.participationMode as ConnectParticipationMode,
    participationModeChangedAt: access.partner.participationModeChangedAt?.toISOString() ?? null,
    participation: connectParticipationCapabilities({
      mode: access.partner.participationMode as ConnectParticipationMode,
      partnerStatus: access.partner.status,
      businessVerificationStatus: access.business.verificationStatus,
      verifiedSite: sites.some((site) => site.status === "VERIFIED" && (!site.validUntil || site.validUntil > new Date())),
      approvedReferralIntegration: integrations.some(
        (integration) => integration.status === "APPROVED" && (integration.capabilities as string[]).includes("EXTERNAL_REFERRAL"),
      ),
    }),
    registrationFeeMinor: 0,
    subscriptionRequired: connectPlanGateEnabled(),
    organicDisplayFeeMinor: 0,
    basicReferralFeeMinor: 0,
    role: access.role,
    allowedScopes: access.allowedScopes,
    sites: access.role === "OWNER" ? sites.map(siteView) : [],
    integrations: access.role === "OWNER" ? integrations.map(integrationView) : [],
    commissionPolicy: "SEPARATE_ACCEPTED_PARTNER_AGREEMENT",
  };
}
export async function listConnectPartners(actorId: string, marketId: string) {
  const rows = await db.selectDistinct({ id: connectPartners.id }).from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .leftJoin(connectTeamPermissions, eq(connectTeamPermissions.partnerId, connectPartners.id))
    .leftJoin(businessDelegations, eq(businessDelegations.id, connectTeamPermissions.delegationId))
    .where(and(eq(connectPartners.marketId, marketId), or(eq(businessProfiles.ownerUserId, actorId), eq(businessDelegations.employeeUserId, actorId))))
    .limit(50);
  const visible = [];
  for (const row of rows) {
    try { visible.push(await partnerView(actorId, marketId, row.id)); }
    catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
  }
  return visible;
}
export async function registerConnectPartner(
  actorId: string,
  market: ConnectMarket,
  raw: unknown,
) {
  const input = ConnectPartnerInput.parse(raw);
  await assertMarketLegalCapability(market.id, "BUSINESS_ONBOARDING");
  await getOwnBusiness(actorId, market, input.businessId);
  return db.transaction(async (tx) => {
    const [business] = await tx
      .select()
      .from(businessProfiles)
      .where(
        and(
          eq(businessProfiles.id, input.businessId),
          eq(businessProfiles.ownerUserId, actorId),
          eq(businessProfiles.marketId, market.id),
        ),
      )
      .for("share");
    if (!business) throw connectError(404, "NOT_FOUND", "النشاط غير موجود");
    const [existing] = await tx
      .select()
      .from(connectPartners)
      .where(eq(connectPartners.businessId, input.businessId));
    if (existing) return { id: existing.id, created: false };
    const id = randomUUID();
    const [created] = await tx
      .insert(connectPartners)
      .values({ id, businessId: input.businessId, marketId: market.id, participationMode: input.participationMode ?? "BUY_ON_MERCHANT_WEBSITE" })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const [prior] = await tx
        .select()
        .from(connectPartners)
        .where(eq(connectPartners.businessId, input.businessId));
      return { id: prior!.id, created: false };
    }
    await connectAudit(tx, id, actorId, "OWNER", "PARTNER_REGISTERED_FREE", {
      businessId: input.businessId,
      feeMinor: 0,
      participationMode: created.participationMode,
    });
    return { id, created: true };
  });
}
/**
 * The owner changes how the business takes part. Owner only (staff and strangers get 404), under
 * a row lock with the revision the owner saw. A suspended, revoked or rejected partner cannot
 * change mode. Nothing is deleted: offers, agreements, referrals, orders and commission records
 * stay; what the new mode excludes simply stops being offered (enforced where offers are served).
 */
export async function changeConnectParticipationMode(
  actorId: string,
  market: ConnectMarket,
  partnerId: string,
  raw: unknown,
) {
  const input = ConnectParticipationModeInput.parse(raw);
  return db.transaction(async (tx) => {
    const access = await connectAccess(actorId, market.id, partnerId, "OWNER", tx, true);
    const partner = access.partner;
    if (["SUSPENDED", "REVOKED", "REJECTED"].includes(partner.status))
      throw connectError(409, "PARTNER_NOT_ACTIVE", "لا يمكن تغيير وضع المشاركة لحساب موقوف أو ملغى أو مرفوض.");
    if (partner.revision !== input.expectedRevision)
      throw connectError(409, "STALE_REVISION", "تغيّر الحساب منذ آخر عرض؛ حدّث الصفحة ثم أعد المحاولة.");
    if (partner.participationMode === input.mode)
      return { id: partner.id, participationMode: partner.participationMode, revision: partner.revision, changed: false };
    const changedAt = new Date();
    const [updated] = await tx
      .update(connectPartners)
      .set({ participationMode: input.mode, participationModeChangedAt: changedAt, revision: partner.revision + 1, updatedAt: changedAt })
      .where(and(eq(connectPartners.id, partner.id), eq(connectPartners.revision, partner.revision)))
      .returning();
    if (!updated) throw connectError(409, "STALE_REVISION", "تغيّر الحساب منذ آخر عرض؛ حدّث الصفحة ثم أعد المحاولة.");
    await connectAudit(tx, partner.id, actorId, "OWNER", "PARTICIPATION_MODE_CHANGED", {
      from: partner.participationMode,
      to: input.mode,
      revision: updated.revision,
    });
    return { id: updated.id, participationMode: updated.participationMode, revision: updated.revision, changed: true };
  });
}

export async function createConnectSite(
  actorId: string,
  market: ConnectMarket,
  partnerId: string,
  raw: unknown,
) {
  await assertMarketLegalCapability(market.id, "BUSINESS_ONBOARDING");
  const input = ConnectSiteInput.parse(raw);
  const host = normalizeWebsiteHost(input.hostname);
  const nonce = randomBytes(24).toString("base64url");
  const value = `dinar-connect-verification=${nonce}`;
  const digest = createHash("sha256").update(value).digest("hex");
  return db.transaction(async (tx) => {
    const access = await connectAccess(
      actorId,
      market.id,
      partnerId,
      "OWNER",
      tx,
      true,
    );
    if (access.partner.status === "REVOKED")
      throw connectError(409, "PARTNER_REVOKED", "هذا الربط ملغى");
    const existing = await tx
      .select({ id: connectSites.id })
      .from(connectSites)
      .where(eq(connectSites.partnerId, partnerId));
    if (existing.length >= 20)
      throw connectError(409, "SITE_LIMIT", "وصل عدد المواقع إلى حد الأمان");
    const [site] = await tx
      .insert(connectSites)
      .values({
        id: randomUUID(),
        partnerId,
        hostname: host,
        challengeDigest: digest,
        challengeExpiresAt: new Date(Date.now() + CONNECT_SITE_CHALLENGE_TTL_MS),
      })
      .returning();
    await connectAudit(
      tx,
      partnerId,
      actorId,
      "OWNER",
      "SITE_CHALLENGE_CREATED",
      { siteId: site!.id, hostname: host },
    );
    return {
      ...siteView(site!),
      challenge: { recordName: `_dinar-connect.${host}`, value, ...(connectStoreLinkEnabled() ? { metaTag: connectMetaTag(value) } : {}) },
    };
  });
}
// ─── Site-ownership review (behind DINAR_CONNECT_SITE_REVIEW, owner decision 2026-12-23) ───────────
/** Business documents are not required for Connect: a verified site plus the admin's partner review is. */
export function connectSiteReviewEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_SITE_REVIEW?.trim().toLowerCase() === "true";
}
const BUSINESS_BLOCKED = ["REJECTED", "SUSPENDED"];
/** Whether the business may take part in Connect: document-verified, or (flag) not rejected or suspended. */
export function connectBusinessEligible(verificationStatus: string, env: NodeJS.ProcessEnv = process.env) {
  if (verificationStatus === "VERIFIED") return true;
  return connectSiteReviewEnabled(env) && !BUSINESS_BLOCKED.includes(verificationStatus);
}
function connectBusinessEligibleSql() {
  return connectSiteReviewEnabled()
    ? notInArray(businessProfiles.verificationStatus, BUSINESS_BLOCKED)
    : eq(businessProfiles.verificationStatus, "VERIFIED");
}

// ─── Store link: Meta Tag ownership proof (behind DINAR_CONNECT_STORE_LINK) ─────────────────────────
export function connectStoreLinkEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_STORE_LINK?.trim().toLowerCase() === "true";
}
const META_NAME = "dinar-connect-verification";
/** The same challenge as the DNS record, as a tag the owner pastes into the store's head. */
export function connectMetaTag(challengeValue: string) {
  return `<meta name="${META_NAME}" content="${challengeValue.slice(META_NAME.length + 1)}">`;
}
/** Pure: every `dinar-connect-verification` meta content in a page, in either attribute order. */
export function metaChallengeValues(html: string): string[] {
  const values: string[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/giu) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "iu").exec(tag);
    const name = attr("name");
    if ((name?.[1] ?? name?.[2] ?? name?.[3])?.trim().toLowerCase() !== META_NAME) continue;
    const content = attr("content");
    const value = (content?.[1] ?? content?.[2] ?? content?.[3])?.trim();
    if (value) values.push(value.startsWith(`${META_NAME}=`) ? value : `${META_NAME}=${value}`);
  }
  return values.slice(0, 8);
}
/** Reads the site's home page head through the guarded Connect network; never follows redirects. */
async function connectOwnershipMeta(host: string, dns: ConnectDns, network?: ConnectNetwork): Promise<string[]> {
  const client = network ?? new ConnectNetwork(dns === defaultConnectDns ? {} : { dns });
  const page = await client.request(`https://${host}/`, [host], { headers: { accept: "text/html" }, truncateAt: 65536 });
  return metaChallengeValues(page.text);
}

/** The site's code is still published: the DNS TXT record first, then the home page's Meta Tag. */
async function ownershipProofFound(
  site: { hostname: string; challengeDigest: string },
  dns: ConnectDns,
  network?: ConnectNetwork,
): Promise<boolean> {
  await publicConnectAddresses(site.hostname, dns);
  const records: string[][] = await connectOwnershipTxt(
    site.hostname,
    dns,
  ).catch((error: unknown): string[][] => {
    if ((error as { code?: string }).code === "PROVIDER_TIMEOUT") throw error;
    return [];
  });
  const matches = (value: string) =>
    timingSafeEqual(
      createHash("sha256").update(value).digest(),
      Buffer.from(site.challengeDigest, "hex"),
    );
  let found = records.some((record) => matches(record.join("")));
  // One «تحقق» checks both proofs: the DNS record first, then the store's Meta Tag.
  if (!found && connectStoreLinkEnabled()) {
    const metas = await connectOwnershipMeta(site.hostname, dns, network).catch((error: unknown): string[] => {
      if ((error as { code?: string }).code === "PROVIDER_TIMEOUT") throw error;
      return [];
    });
    found = metas.some(matches);
  }
  return found;
}

/**
 * A verified site stays verified while its owner keeps the same code published. Without this a store
 * silently dropped out of Jassim every 30 days until the owner proved the site again by hand.
 * Only a site that already passed «تحقق» is extended, by the same check; nothing is approved here.
 */
export async function extendConnectSiteProof(siteId: string, now = new Date(), dns: ConnectDns = defaultConnectDns, network?: ConnectNetwork): Promise<boolean> {
  const [site] = await db.select().from(connectSites).where(eq(connectSites.id, siteId));
  if (!site || site.status !== "VERIFIED" || !(await ownershipProofFound(site, dns, network))) return false;
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(connectSites)
      .set({ validUntil: new Date(now.getTime() + SITE_PROOF_MS), updatedAt: now })
      .where(and(eq(connectSites.id, siteId), eq(connectSites.status, "VERIFIED"), eq(connectSites.challengeDigest, site.challengeDigest)))
      .returning({ id: connectSites.id });
    if (!updated) return false;
    await connectAudit(tx, site.partnerId, null, "SYSTEM", "SITE_OWNERSHIP_EXTENDED", { siteId, hostname: site.hostname });
    return true;
  });
}
const SITE_PROOF_MS = 30 * 86400_000;

export async function verifyConnectSite(
  actorId: string,
  market: ConnectMarket,
  siteId: string,
  dns: ConnectDns = defaultConnectDns,
  network?: ConnectNetwork,
) {
  const [site] = await db
    .select()
    .from(connectSites)
    .where(eq(connectSites.id, siteId));
  if (!site) throw connectError(404, "NOT_FOUND", "الموقع غير موجود");
  await connectAccess(actorId, market.id, site.partnerId, "OWNER");
  if (
    site.status === "REVOKED" ||
    site.challengeExpiresAt.getTime() <= Date.now()
  )
    throw connectError(
      409,
      "CHALLENGE_EXPIRED",
      "انتهى تحدي الموقع؛ أنشئ تحديًا جديدًا",
    );
  if (!(await ownershipProofFound(site, dns, network)))
    throw connectError(
      409,
      "OWNERSHIP_NOT_PROVEN",
      connectStoreLinkEnabled()
        ? "لم نجد رمز التحقق في الصفحة الرئيسية للمتجر ولا سجل TXT المطابق؛ لم يُوثّق الموقع"
        : "لم نجد سجل TXT المطابق؛ لم يُوثّق الموقع",
    );
  return db
    .transaction(async (tx) => {
      await connectAccess(
        actorId,
        market.id,
        site.partnerId,
        "OWNER",
        tx,
        true,
      );
      const [current] = await tx
        .select()
        .from(connectSites)
        .where(eq(connectSites.id, siteId))
        .for("update");
      if (
        !current ||
        current.challengeDigest !== site.challengeDigest ||
        current.challengeExpiresAt.getTime() <= Date.now() ||
        current.status === "REVOKED"
      )
        throw connectError(
          409,
          "CHALLENGE_EXPIRED",
          "تغيّر تحدي الموقع؛ أعد التحقق",
        );
      const [updated] = await tx
        .update(connectSites)
        .set({
          status: "VERIFIED",
          verifiedAt: new Date(),
          validUntil: new Date(Date.now() + SITE_PROOF_MS),
          updatedAt: new Date(),
        })
        .where(eq(connectSites.id, siteId))
        .returning();
      await connectAudit(
        tx,
        site.partnerId,
        actorId,
        "OWNER",
        "SITE_OWNERSHIP_VERIFIED",
        { siteId, hostname: site.hostname, method: "DNS_TXT" },
      );
      return siteView(updated!);
    })
    .catch((error: unknown) => {
      const failure = error as {
        code?: string;
        constraint?: string;
        cause?: { code?: string; constraint?: string };
      };
      const cause = failure?.cause ?? failure;
      if (
        cause?.code === "23505" &&
        cause.constraint === "connect_sites_verified_host_unique"
      )
        throw connectError(
          409,
          "SITE_ALREADY_CLAIMED",
          "الموقع موثّق لحساب شريك آخر؛ لم تتغير ملكية أي حساب",
        );
      throw error;
    });
}
async function readyPartner(tx: any, partnerId: string, exclusive = false) {
  const query = tx
    .select({
      partner: connectPartners,
      business: businessProfiles,
      owner: users,
    })
    .from(connectPartners)
    .innerJoin(
      businessProfiles,
      eq(businessProfiles.id, connectPartners.businessId),
    )
    .innerJoin(users, eq(users.id, businessProfiles.ownerUserId))
    .where(eq(connectPartners.id, partnerId));
  const [row] = await query.for(exclusive ? "update" : "share", {
    of: connectPartners,
  });
  if (row) {
    const [owner] = await tx
      .select()
      .from(users)
      .where(eq(users.id, row.business.ownerUserId))
      .for("share");
    const [business] = await tx
      .select()
      .from(businessProfiles)
      .where(eq(businessProfiles.id, row.business.id))
      .for("share");
    if (!owner || !business || business.ownerUserId !== owner.id)
      throw connectError(
        409,
        "BUSINESS_CONTEXT_CHANGED",
        "تغيّر سياق ملكية النشاط؛ أعد فتح العملية",
      );
    row.owner = owner;
    row.business = business;
  }
  if (
    !row ||
    row.partner.status !== "APPROVED" ||
    !connectBusinessEligible(row.business.verificationStatus) ||
    row.owner.status !== "ACTIVE" ||
    row.owner.activeMarketId !== row.partner.marketId
  )
    throw connectError(
      409,
      "PARTNER_NOT_READY",
      "الشريك غير مؤهّل للنشر أو تنفيذ صلاحيات الربط حاليًا",
    );
  return row;
}
/** The verified sites of a partner whose host answers on a public address (the reviewer's own network check). */
async function publicSiteIds(partnerId: string, dns: ConnectDns, creating = false): Promise<Set<string>> {
  // A lookup only when there is a request to approve.
  const [waiting] = creating ? [{}] : await db.select({ id: connectIntegrations.id }).from(connectIntegrations)
    .where(and(eq(connectIntegrations.partnerId, partnerId), eq(connectIntegrations.status, "PENDING_REVIEW"))).limit(1);
  if (!waiting) return new Set();
  const rows = await db
    .select({ id: connectSites.id, hostname: connectSites.hostname })
    .from(connectSites)
    .where(and(eq(connectSites.partnerId, partnerId), eq(connectSites.status, "VERIFIED"), gt(connectSites.validUntil, new Date())));
  const checked = await Promise.all(rows.map((row) => publicConnectAddresses(row.hostname, dns).then(() => row.id, () => null)));
  return new Set(checked.filter((id): id is string => id !== null));
}
/** DINAR_AUTO_REVIEW: first-time requests of an approved partner on a proven, public site need no reviewer. */
async function approveWaitingIntegrations(tx: any, partnerId: string, siteIds: string[]) {
  if (!siteIds.length) return;
  const rows = await tx
    .update(connectIntegrations)
    .set({ status: "APPROVED", revision: sql`${connectIntegrations.revision} + 1`, approvedRevision: sql`${connectIntegrations.revision} + 1`, updatedAt: new Date() })
    .where(and(eq(connectIntegrations.partnerId, partnerId), eq(connectIntegrations.status, "PENDING_REVIEW"), inArray(connectIntegrations.siteId, siteIds)))
    .returning();
  for (const row of rows)
    await connectAudit(tx, partnerId, null, "SYSTEM", "INTEGRATION_APPROVED", { integrationId: row.id, revision: row.revision - 1, reason: "AUTO_REVIEW", capabilities: row.capabilities });
}
export async function submitConnectPartner(
  actorId: string,
  market: ConnectMarket,
  partnerId: string,
  dns: ConnectDns = defaultConnectDns,
) {
  const autoApproves =
    autoReviewOn() &&
    (await assertMarketLegalCapability(market.id, "BUSINESS_ONBOARDING").then(
      () => true,
      () => false,
    ));
  const publicSites = autoApproves ? await publicSiteIds(partnerId, dns) : new Set<string>();
  return db.transaction(async (tx) => {
    const access = await connectAccess(
      actorId,
      market.id,
      partnerId,
      "OWNER",
      tx,
      true,
    );
    if (!connectBusinessEligible(access.business.verificationStatus))
      throw connectError(
        409,
        "BUSINESS_NOT_VERIFIED",
        connectSiteReviewEnabled() ? "هذا النشاط موقوف أو مرفوض في جاسم؛ لا يمكن إرساله للمراجعة" : "أكمل توثيق النشاط في جاسم أولًا",
      );
    const sites = await tx
      .select()
      .from(connectSites)
      .where(
        and(
          eq(connectSites.partnerId, partnerId),
          eq(connectSites.status, "VERIFIED"),
          gt(connectSites.validUntil, new Date()),
        ),
      );
    if (!sites.length)
      throw connectError(
        409,
        "SITE_NOT_VERIFIED",
        "أثبت ملكية موقع صالح أولًا",
      );
    if (!["DRAFT", "REJECTED"].includes(access.partner.status))
      throw connectError(
        409,
        "STATE_CONFLICT",
        "لا يمكن إرسال هذه الحالة للمراجعة",
      );
    await tx
      .update(connectPartners)
      .set({
        status: "PENDING_REVIEW",
        revision: access.partner.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(connectPartners.id, partnerId));
    await connectAudit(tx, partnerId, actorId, "OWNER", "PARTNER_SUBMITTED", {
      revision: access.partner.revision + 1,
    });
    // Owner decision 2027-01-02: no review for Connect. The checks above are the reviewer's own; a
    // partner an admin rejected or suspended before stays with the admin.
    if (!autoApproves || access.partner.status !== "DRAFT") return;
    await tx
      .update(connectPartners)
      .set({ status: "APPROVED", revision: access.partner.revision + 2, updatedAt: new Date() })
      .where(eq(connectPartners.id, partnerId));
    await connectAudit(tx, partnerId, null, "SYSTEM", "PARTNER_APPROVED", { reason: "AUTO_REVIEW", revision: access.partner.revision + 1 });
    await approveWaitingIntegrations(tx, partnerId, sites.filter((site) => publicSites.has(site.id)).map((site) => site.id));
  });
}
export async function reviewConnectPartner(
  actor: ConnectActor,
  market: ConnectMarket,
  partnerId: string,
  raw: unknown,
) {
  const input = ConnectReviewInput.parse(raw);
  await assertMarketLegalCapability(market.id, "BUSINESS_ONBOARDING");
  await db.transaction(async (tx) => {
    await assertConnectAdmin(actor, tx);
    const [row] = await tx
      .select({ partner: connectPartners, business: businessProfiles })
      .from(connectPartners)
      .innerJoin(
        businessProfiles,
        eq(businessProfiles.id, connectPartners.businessId),
      )
      .where(
        and(
          eq(connectPartners.id, partnerId),
          eq(connectPartners.marketId, market.id),
        ),
      )
      .for("update", { of: connectPartners });
    if (!row || row.business.ownerUserId === actor.id)
      throw connectError(
        404,
        "NOT_FOUND",
        "الشريك غير موجود للمراجعة المستقلة",
      );
    if (row.partner.revision !== input.expectedRevision)
      throw connectError(
        409,
        "STALE_REVIEW",
        "تغيّرت بيانات الشريك؛ حدّث المراجعة",
      );
    if (input.decision === "APPROVE") {
      if (
        !["PENDING_REVIEW", "SUSPENDED"].includes(row.partner.status) ||
        !connectBusinessEligible(row.business.verificationStatus)
      )
        throw connectError(
          409,
          "BUSINESS_NOT_VERIFIED",
          "لا يمكن اعتماد شريك لم يكتمل توثيقه وإرساله",
        );
      const [site] = await tx
        .select()
        .from(connectSites)
        .where(
          and(
            eq(connectSites.partnerId, partnerId),
            eq(connectSites.status, "VERIFIED"),
            gt(connectSites.validUntil, new Date()),
          ),
        )
        .limit(1);
      if (!site)
        throw connectError(409, "SITE_NOT_VERIFIED", "لا يوجد موقع موثّق صالح");
    }
    const status =
      input.decision === "APPROVE"
        ? "APPROVED"
        : input.decision === "SUSPEND"
          ? "SUSPENDED"
          : "REJECTED";
    await tx
      .update(connectPartners)
      .set({
        status,
        revision: row.partner.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(connectPartners.id, partnerId));
    await connectAudit(tx, partnerId, actor.id, "ADMIN", "PARTNER_" + status, {
      reason: input.reason,
      revision: input.expectedRevision,
    });
  });
  const [p] = await db
    .select()
    .from(connectPartners)
    .where(eq(connectPartners.id, partnerId));
  return {
    id: p!.id,
    businessId: p!.businessId,
    status: p!.status,
    revision: p!.revision,
    registrationFeeMinor: 0,
    subscriptionRequired: false,
  };
}
function prefixes(values: string[]) {
  return values.map((path) => {
    if (
      !/^\/(?!\/)[A-Za-z0-9/_~.-]*$/.test(path) ||
      path.includes("..") ||
      /\/(?:redirect|logout|callback)(?:\/|$)/i.test(path)
    )
      throw connectError(400, "UNSAFE_PATH", "مسار الرابط الخارجي غير مسموح");
    return path;
  });
}
export function connectOfferDestination(
  integration: Pick<typeof connectIntegrations.$inferSelect, "config">,
  site: Pick<typeof connectSites.$inferSelect, "hostname">,
  path: string,
  referralId?: string,
) {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[?#[\]\\\u0000-\u0020]/u.test(path) ||
    /%(?:2f|5c|2e|0[0-9a-f]|1[0-9a-f]|7f)/i.test(path)
  )
    throw connectError(400, "UNSAFE_EXTERNAL_URL", "مسار العرض غير مسموح");
  const allowed = prefixes(
    (integration.config.allowedPathPrefixes as string[]) ?? [],
  );
  const url = new URL(path, `https://${site.hostname}`);
  if (
    !allowed.some((prefix) => url.pathname.startsWith(prefix)) ||
    url.hostname !== site.hostname
  )
    throw connectError(
      400,
      "UNSAFE_EXTERNAL_URL",
      "وجهة العرض لا تطابق المسارات المعتمدة",
    );
  if (referralId) {
    const parameter = integration.config.referralParameter;
    if (
      typeof parameter !== "string" ||
      !/^[a-z][a-z0-9_]{0,39}$/.test(parameter) ||
      /url|redirect|return|callback|target/i.test(parameter)
    )
      throw connectError(
        409,
        "ATTRIBUTION_NOT_SUPPORTED",
        "المزوّد لا يملك قالب إحالة معتمدًا",
      );
    url.searchParams.set(parameter, referralId);
    return validateExternalUrl(url.href, [site.hostname], [parameter]);
  }
  return validateExternalUrl(url.href, [site.hostname]);
}
export async function createConnectIntegration(
  actorId: string,
  market: ConnectMarket,
  partnerId: string,
  raw: unknown,
  dns: ConnectDns = defaultConnectDns,
) {
  const input = ConnectIntegrationInput.parse(raw);
  const [site] = await db
    .select()
    .from(connectSites)
    .where(
      and(
        eq(connectSites.id, input.siteId),
        eq(connectSites.partnerId, partnerId),
      ),
    );
  if (!site) throw connectError(404, "NOT_FOUND", "الموقع غير موجود");
  const endpoint = input.endpointUrl
    ? validateExternalUrl(input.endpointUrl, [site.hostname])
    : null;
  const pushOnlyApi =
    input.kind === "API" && input.capabilities.includes("CATALOG_IMPORT");
  if (input.kind !== "WEBSITE" && !pushOnlyApi && !endpoint)
    throw connectError(
      400,
      "ENDPOINT_REQUIRED",
      "يلزم عنوان موصل صالح لهذا النوع",
    );
  if (
    input.referralParameter &&
    /url|redirect|return|callback|target/i.test(input.referralParameter)
  )
    throw connectError(400, "UNSAFE_TEMPLATE", "اسم معامل الإحالة غير مسموح");
  const oauth = input.oauth ? {
    ...input.oauth,
    authorizationEndpoint: validateExternalUrl(input.oauth.authorizationEndpoint, [site.hostname]),
    tokenEndpoint: validateExternalUrl(input.oauth.tokenEndpoint, [site.hostname]),
  } : undefined;
  const config = {
    allowedPathPrefixes: prefixes(input.allowedPathPrefixes),
    ...(oauth ? { oauth } : {}),
    ...(input.websiteCategoryId ? { websiteCategoryId: input.websiteCategoryId } : {}),
    ...(input.referralParameter
      ? { referralParameter: input.referralParameter }
      : {}),
    ...(input.reviewedTools ? { reviewedTools: input.reviewedTools } : {}),
  };
  const publicSites = autoReviewOn() ? await publicSiteIds(partnerId, dns, true) : new Set<string>();
  return db.transaction(async (tx) => {
    const access = await connectAccess(
      actorId,
      market.id,
      partnerId,
      "OWNER",
      tx,
      true,
    );
    if (access.partner.status === "REVOKED")
      throw connectError(409, "PARTNER_REVOKED", "الشريك ملغى");
    // Recheck under the parent lock: revocation may have committed after the
    // endpoint/hostname validation above, before this transaction began.
    const [currentSite] = await tx.select().from(connectSites)
      .where(and(eq(connectSites.id, site.id), eq(connectSites.partnerId, partnerId))).for("share");
    if (!currentSite || currentSite.status === "REVOKED")
      throw connectError(409, "SITE_REVOKED", "لا يمكن إنشاء موصل لموقع ملغى");
    if (input.websiteCategoryId) await assertConnectCatalogCategory(tx, market, input.websiteCategoryId);
    const [row] = await tx
      .insert(connectIntegrations)
      .values({
        id: randomUUID(),
        partnerId,
        siteId: site.id,
        name: input.name,
        kind: input.kind,
        mode: input.mode,
        endpointUrl: endpoint,
        capabilities: [...new Set(input.capabilities)],
        config,
      })
      .returning();
    await connectAudit(
      tx,
      partnerId,
      actorId,
      "OWNER",
      "INTEGRATION_REQUESTED",
      {
        integrationId: row!.id,
        kind: row!.kind,
        capabilities: row!.capabilities,
        revision: 1,
      },
    );
    if (publicSites.has(site.id) && access.partner.status === "APPROVED") {
      await approveWaitingIntegrations(tx, partnerId, [site.id]);
      const [approved] = await tx.select().from(connectIntegrations).where(eq(connectIntegrations.id, row!.id));
      return integrationView(approved!);
    }
    return integrationView(row!);
  });
}
export async function readyConnectIntegration(
  tx: any,
  integrationId: string,
  capability?: string,
  exclusiveParent = false,
) {
  const [initial] = await tx
    .select({ partnerId: connectIntegrations.partnerId })
    .from(connectIntegrations)
    .where(eq(connectIntegrations.id, integrationId));
  if (!initial)
    throw connectError(
      409,
      "INTEGRATION_NOT_APPROVED",
      "الموصل غير موجود أو غير معتمد",
    );
  const partner = await readyPartner(tx, initial.partnerId, exclusiveParent);
  const [row] = await tx
    .select()
    .from(connectIntegrations)
    .where(
      and(
        eq(connectIntegrations.id, integrationId),
        eq(connectIntegrations.partnerId, initial.partnerId),
      ),
    )
    .for("update");
  if (
    !row ||
    row.status !== "APPROVED" ||
    row.approvedRevision !== row.revision ||
    (capability && !row.capabilities.includes(capability))
  )
    throw connectError(
      409,
      "INTEGRATION_NOT_APPROVED",
      "الموصل أو صلاحياته غير معتمدة حاليًا",
    );
  const [site] = await tx
    .select()
    .from(connectSites)
    .where(
      and(
        eq(connectSites.id, row.siteId),
        eq(connectSites.partnerId, row.partnerId),
      ),
    )
    .for("share");
  if (
    !site ||
    site.status !== "VERIFIED" ||
    !site.validUntil ||
    site.validUntil.getTime() <= Date.now()
  )
    throw connectError(
      409,
      "SITE_NOT_VERIFIED",
      "انتهى إثبات ملكية الموقع أو أُلغي",
    );
  if (row.providerConnectionId) {
    const [connection] = await tx
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.id, row.providerConnectionId));
    if (
      !connection ||
      connection.status !== "ACTIVE" ||
      connection.namespace !== "CONNECT"
    )
      throw connectError(409, "INTEGRATION_REVOKED", "أُلغي ربط المزوّد");
  }
  return { integration: row, site, ...partner };
}
export async function reviewConnectIntegration(
  actor: ConnectActor,
  market: ConnectMarket,
  integrationId: string,
  raw: unknown,
  dns: ConnectDns = defaultConnectDns,
) {
  const input = ConnectReviewInput.parse(raw);
  await assertConnectAdmin(actor);
  const [before] = await db
    .select()
    .from(connectIntegrations)
    .where(eq(connectIntegrations.id, integrationId));
  if (!before) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  const [site] = await db
    .select()
    .from(connectSites)
    .where(eq(connectSites.id, before.siteId));
  if (input.decision === "APPROVE" && site)
    await publicConnectAddresses(site.hostname, dns);
  return db.transaction(async (tx) => {
    await assertConnectAdmin(actor, tx);
    const parent = await readyPartner(tx, before.partnerId, true);
    const [row] = await tx
      .select()
      .from(connectIntegrations)
      .where(
        and(
          eq(connectIntegrations.id, integrationId),
          eq(connectIntegrations.partnerId, before.partnerId),
        ),
      )
      .for("update");
    if (!row || row.revision !== input.expectedRevision)
      throw connectError(409, "STALE_REVIEW", "تغيّرت إعدادات الموصل");
    if (row.status === "REVOKED")
      throw connectError(
        409,
        "INTEGRATION_REVOKED",
        "لا يمكن إعادة اعتماد ربط مُلغى؛ أنشئ ربطًا جديدًا",
      );
    if (
      parent.partner.marketId !== market.id ||
      parent.business.ownerUserId === actor.id
    )
      throw connectError(
        404,
        "NOT_FOUND",
        "الموصل غير موجود للمراجعة المستقلة",
      );
    const [site] = await tx
      .select()
      .from(connectSites)
      .where(eq(connectSites.id, row.siteId));
    if (
      input.decision === "APPROVE" &&
      (!site ||
        site.status !== "VERIFIED" ||
        !site.validUntil ||
        site.validUntil.getTime() <= Date.now())
    )
      throw connectError(409, "SITE_NOT_VERIFIED", "يلزم إثبات ملكية صالح");
    const status =
      input.decision === "APPROVE"
        ? "APPROVED"
        : input.decision === "SUSPEND"
          ? "SUSPENDED"
          : "REJECTED";
    const [updated] = await tx
      .update(connectIntegrations)
      .set({
        status,
        revision: row.revision + 1,
        approvedRevision:
          status === "APPROVED" ? row.revision + 1 : row.approvedRevision,
        updatedAt: new Date(),
      })
      .where(eq(connectIntegrations.id, integrationId))
      .returning();
    await connectAudit(
      tx,
      row.partnerId,
      actor.id,
      "ADMIN",
      "INTEGRATION_" + status,
      {
        integrationId,
        revision: row.revision,
        reason: input.reason,
        capabilities: row.capabilities,
      },
    );
    return integrationView(updated!);
  });
}
export async function setConnectIntegrationStatus(
  actorId: string,
  market: ConnectMarket,
  integrationId: string,
  status: "SUSPENDED" | "REVOKED" | "APPROVED",
) {
  return db.transaction(async (tx) => {
    const [initial] = await tx
      .select({ partnerId: connectIntegrations.partnerId })
      .from(connectIntegrations)
      .where(eq(connectIntegrations.id, integrationId));
    if (!initial) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
    await connectAccess(
      actorId,
      market.id,
      initial.partnerId,
      "OWNER",
      tx,
      true,
    );
    const [row] = await tx
      .select()
      .from(connectIntegrations)
      .where(
        and(
          eq(connectIntegrations.id, integrationId),
          eq(connectIntegrations.partnerId, initial.partnerId),
        ),
      )
      .for("update");
    if (!row) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
    if (
      row.status === "REVOKED" ||
      (status === "APPROVED" &&
        (row.status !== "SUSPENDED" || row.approvedRevision !== row.revision))
    )
      throw connectError(
        409,
        "INTEGRATION_REVIEW_REQUIRED",
        "يلزم موصل جديد أو مراجعة مستقلة قبل الاستئناف",
      );
    const [updated] = await tx
      .update(connectIntegrations)
      .set({ status, updatedAt: new Date() })
      .where(eq(connectIntegrations.id, integrationId))
      .returning();
    if (status === "REVOKED" || status === "SUSPENDED") await retireConnectSecrets(tx, integrationId);
    if (status === "REVOKED" && row.providerConnectionId) {
      await tx
        .update(providerCredentials)
        .set({ revokedAt: new Date() })
        .where(eq(providerCredentials.connectionId, row.providerConnectionId));
      await tx
        .update(providerConnections)
        .set({
          status: "REVOKED",
          revokedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, row.providerConnectionId));
    }
    await connectAudit(
      tx,
      row.partnerId,
      actorId,
      "OWNER",
      "INTEGRATION_" + status,
      { integrationId },
    );
    // Pausing retires every key on purpose, so a resumed link that had one works again only after
    // the owner connects it once more. Say so instead of looking connected.
    const keys = status === "APPROVED"
      ? await tx.select({ revokedAt: connectSecrets.revokedAt }).from(connectSecrets).where(eq(connectSecrets.integrationId, integrationId))
      : [];
    return { ...integrationView(updated!), ...(status === "APPROVED" ? { reconnectRequired: keys.length > 0 && keys.every((key) => key.revokedAt) } : {}) };
  });
}
export async function issueConnectCredential(
  actorId: string,
  market: ConnectMarket,
  integrationId: string,
) {
  return db.transaction(async (tx) => {
    const { access, partnerId } = await lockOwnedConnectIntegration(
      tx,
      actorId,
      market,
      integrationId,
    );
    const ready = await readyConnectIntegration(
      tx,
      integrationId,
      undefined,
      true,
    );
    if (ready.partner.id !== partnerId)
      throw connectError(
        409,
        "BUSINESS_CONTEXT_CHANGED",
        "تغيّر سياق الموصل؛ أعد فتح العملية",
      );
    const scopes = [
      ...(ready.integration.capabilities.includes("CATALOG_IMPORT")
        ? ["connect:catalog:write"]
        : []),
      ...(ready.integration.capabilities.includes("TRANSACTION_REPORT")
        ? ["connect:events:write"]
        : []),
    ];
    if (!scopes.length)
      throw connectError(
        409,
        "NO_API_SCOPE",
        "الموصل لا يحتاج مفتاح تنفيذ؛ لا صلاحيات API معتمدة",
      );
    let connectionId = ready.integration.providerConnectionId;
    if (!connectionId) {
      const connection = await createProviderConnection(
        {
          ownerId: actorId,
          name: ready.integration.name.slice(0, 80),
          scopes,
          requestedMarketId: market.id,
          namespace: "CONNECT",
        },
        tx,
      );
      connectionId = connection.id;
      await tx
        .update(connectIntegrations)
        .set({ providerConnectionId: connectionId })
        .where(eq(connectIntegrations.id, integrationId));
    } else
      await tx
        .update(providerConnections)
        .set({ scopes })
        .where(eq(providerConnections.id, connectionId));
    const issued = await issueProviderCredential(
      {
        ownerId: access.business.ownerUserId,
        connectionId,
        namespace: "CONNECT",
      },
      tx,
    );
    await connectAudit(
      tx,
      ready.partner.id,
      actorId,
      "OWNER",
      "CONNECT_CREDENTIAL_ROTATED",
      { integrationId, keyPrefix: issued.keyPrefix, scopes },
    );
    return {
      key: issued.key,
      keyPrefix: issued.keyPrefix,
      scopes,
      rotated: issued.rotated,
      warning:
        "احفظ المفتاح الآن؛ لن يظهر مجددًا. لا يمنح صلاحية لطلبات جاسم الداخلية أو تسوية مال حقيقي.",
    };
  });
}
export async function providerConnectIntegration(
  context: ProviderContext,
  tx: any,
  scope: "connect:catalog:write" | "connect:events:write",
  capability: string,
) {
  assertProviderScope(context, scope);
  if (context.connection.namespace !== "CONNECT")
    throw connectError(403, "SCOPE_DENIED", "هذا المفتاح ليس لربط خارجي");
  const [row] = await tx
    .select()
    .from(connectIntegrations)
    .where(eq(connectIntegrations.providerConnectionId, context.connection.id));
  if (!row) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  const ready = await readyConnectIntegration(tx, row.id, capability);
  if (
    ready.partner.marketId !== context.connection.marketId ||
    ready.business.ownerUserId !== context.owner.id
  )
    throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  await assertProviderStillAuthorized(tx, context);
  return ready;
}
export async function assertConnectCatalogCategory(tx: ConnectTx, market: ConnectMarket, categoryId: string) {
    const category = await categoryById(categoryId, tx);
    if (
      !category ||
      !category.isActive ||
      categoryIsRestricted(market, category)
    )
      throw connectError(
        400,
        "CATEGORY_NOT_ALLOWED",
        "تصنيف غير مسموح في هذا السوق",
      );
    return category;
}
async function importBatch(
  tx: any,
  ready: Awaited<ReturnType<typeof readyConnectIntegration>>,
  raw: unknown,
  market: ConnectMarket,
  actorId: string | null,
  website?: { observationDigest: string; observedAt: string; hiddenCount: number },
) {
  if (ready.integration.kind === "WEBSITE" && !website) throw connectError(409, "WEBSITE_OBSERVATION_REQUIRED", "يلزم فحص صفحة المصدر بواسطة الخادم؛ لا تقبل هذه الصفة دفعات يدوية");
  if (website && ready.integration.kind !== "WEBSITE") throw connectError(409, "SOURCE_CONTEXT_CHANGED", "تغير نوع المصدر");
  const body = (website ? ConnectCatalogBatch.extend({ items: ConnectCatalogItem.array().max(100) }) : ConnectCatalogBatch).parse(raw);
  const digest = connectDigest(body);
  const [prior] = await tx
    .select()
    .from(connectIngestionBatches)
    .where(
      and(
        eq(connectIngestionBatches.integrationId, ready.integration.id),
        eq(connectIngestionBatches.externalBatchId, body.batchId),
      ),
    );
  if (prior) {
    if (prior.payloadDigest !== digest)
      throw connectError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "رقم دفعة مستخدم لمحتوى مختلف",
      );
    return ConnectCatalogReceiptSchema.parse({ ...prior.receipt, duplicate: true });
  }
  if (
    new Set(body.items.map((item) => item.externalId)).size !==
    body.items.length
  )
    throw connectError(
      400,
      "DUPLICATE_EXTERNAL_ID",
      "تحتوي الدفعة على معرّف عرض مكرر",
    );
  for (const item of body.items) {
    await assertConnectCatalogCategory(tx, market, item.categoryId);
    connectOfferDestination(ready.integration, ready.site, item.targetPath);
    if (
      item.price &&
      currencyScale(item.price.currency) !== item.price.minorUnitScale
    )
      throw connectError(
        400,
        "CURRENCY_SCALE_MISMATCH",
        "مقياس العملة لا يطابق بياناتها",
      );
    const checked = Date.parse(item.sourceCheckedAt);
    if (
      checked > Date.now() + 5 * 60_000 ||
      checked < Date.now() - 7 * 86400_000
    )
      throw connectError(
        400,
        "STALE_SOURCE_TIMESTAMP",
        "بيانات المصدر قديمة أو تحمل وقتًا مستقبليًا",
      );
    const hash = connectDigest(item);
    const [current] = await tx
      .select()
      .from(connectOffers)
      .where(
        and(
          eq(connectOffers.integrationId, ready.integration.id),
          eq(connectOffers.externalId, item.externalId),
        ),
      )
      .for("update");
    if (current && item.sourceVersion <= current.sourceVersion) {
      if (
        item.sourceVersion === current.sourceVersion &&
        hash === current.payloadDigest
      )
        continue;
      throw connectError(
        409,
        "SOURCE_VERSION_CONFLICT",
        "إصدار المصدر قديم أو استُخدم لمحتوى مختلف",
      );
    }
    const values = {
      partnerId: ready.partner.id,
      integrationId: ready.integration.id,
      externalId: item.externalId,
      kind: item.kind,
      title: item.title,
      description: item.description,
      categoryId: item.categoryId,
      priceMinor: item.price?.amountMinor ?? null,
      currencyCode: item.price?.currency ?? null,
      minorUnitScale: item.price?.minorUnitScale ?? null,
      availability: item.availability,
      targetPath: item.targetPath,
      attributes: item.attributes,
      deal: dealOf(item),
      options: item.options?.length ? item.options : null,
      imageUrl: item.imageUrl ?? null,
      sourceVersion: item.sourceVersion,
      sourceCheckedAt: new Date(item.sourceCheckedAt),
      payloadDigest: hash,
      status: "PUBLISHED",
      updatedAt: new Date(),
    };
    if (current)
      await tx
        .update(connectOffers)
        .set(values)
        .where(eq(connectOffers.id, current.id));
    else await tx.insert(connectOffers).values({ id: randomUUID(), ...values });
  }
  const receipt = ConnectCatalogReceiptSchema.parse({
    ...(website ? { source: "WEBSITE", websiteStatus: body.items.length ? "OBSERVED" : "NO_VERIFIABLE_DATA", observedAt: website.observedAt, hiddenCount: website.hiddenCount, observationDigest: website.observationDigest } : {}),
    batchId: body.batchId,
    accepted: body.items.length,
    duplicate: false,
    internalListingsCreated: 0,
  });
  await tx.insert(connectIngestionBatches).values({
    id: randomUUID(),
    integrationId: ready.integration.id,
    externalBatchId: body.batchId,
    payloadDigest: digest,
    receipt,
  });
  await connectAudit(
    tx,
    ready.partner.id,
    actorId,
    actorId ? "OWNER" : "PROVIDER",
    "EXTERNAL_CATALOG_IMPORTED",
    {
      integrationId: ready.integration.id,
      batchId: body.batchId,
      count: body.items.length,
      payloadDigest: digest,
    },
  );
  return receipt;
}
export async function importConnectProviderCatalog(
  context: ProviderContext,
  raw: unknown,
  market: ConnectMarket,
) {
  return db.transaction(async (tx) => {
    const ready = await providerConnectIntegration(
      context,
      tx,
      "connect:catalog:write",
      "CATALOG_IMPORT",
    );
    await assertMarketLegalCapability(market.id, "LISTING_PUBLICATION", tx);
    return importBatch(tx, ready, raw, market, null);
  });
}
export async function importConnectOwnerCatalog(
  actorId: string,
  market: ConnectMarket,
  integrationId: string,
  raw: unknown,
  sourceSnapshot?: { /** A price file (supplier-sync.ts): no catalog items, only prices for the owner's own listings. */ priceFile?: { rows: Parameters<typeof applySupplierPrices>[1]["rows"]; fileId: string }; revision: number; endpointUrl: string; siteId: string; oauthGrantId?: string; oauthGrantExpiresAt?: string; websiteObservation?: WebsiteObservation },
) {
  return db.transaction(async (tx) => {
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
    if (ready.partner.id !== partnerId)
      throw connectError(
        409,
        "BUSINESS_CONTEXT_CHANGED",
        "تغيّر سياق الموصل؛ أعد فتح العملية",
      );
    if (sourceSnapshot && (ready.integration.revision !== sourceSnapshot.revision ||
        ready.integration.endpointUrl !== sourceSnapshot.endpointUrl || ready.site.id !== sourceSnapshot.siteId))
      throw connectError(409, "STALE_INTEGRATION", "تغير الموصل أثناء جلب المصدر؛ لم يُستورد المحتوى");
    if (sourceSnapshot?.oauthGrantId) {
      const [grant] = await tx.select().from(connectSecrets).where(and(eq(connectSecrets.id, sourceSnapshot.oauthGrantId), eq(connectSecrets.integrationId, integrationId))).for("share");
      if (!grant || grant.kind !== "OAUTH_GRANT" || grant.revokedAt || grant.revision !== ready.integration.revision ||
          !sourceSnapshot.oauthGrantExpiresAt || !(Date.parse(sourceSnapshot.oauthGrantExpiresAt) > Date.now()))
        throw connectError(409, "OAUTH_GRANT_UNAVAILABLE", "تغير تفويض الحساب أثناء القراءة؛ لم يُستورد المحتوى");
    }
    await assertMarketLegalCapability(market.id, "LISTING_PUBLICATION", tx);
    if (sourceSnapshot?.websiteObservation) {
      const observation = WebsiteObservationSchema.parse(sourceSnapshot.websiteObservation);
      if (ready.integration.kind !== "WEBSITE" || ready.integration.config.websiteCategoryId !== observation.categoryId || observation.items.some(item => item.categoryId !== observation.categoryId))
        throw connectError(409, "SOURCE_CONTEXT_CHANGED", "تغير ربط الصفحة أو التصنيف المراجع");
      await assertConnectCatalogCategory(tx, market, observation.categoryId);
      if (Date.parse(observation.observedAt) > Date.now() + 5 * 60_000 || Date.parse(observation.observedAt) < Date.now() - 7 * 86400_000)
        throw connectError(409, "STALE_WEBSITE_OBSERVATION", "انتهت صلاحية فحص الصفحة");
      const batchId = `web-${observation.id}`, digest = connectDigest(observation);
      const [prior] = await tx.select().from(connectIngestionBatches).where(and(eq(connectIngestionBatches.integrationId, integrationId), eq(connectIngestionBatches.externalBatchId, batchId)));
      if (prior) {
        if (prior.receipt.observationDigest !== digest) throw connectError(409, "IDEMPOTENCY_CONFLICT", "معرّف فحص مستخدم لمحتوى مختلف");
        return ConnectCatalogReceiptSchema.parse({ ...prior.receipt, duplicate: true });
      }
      const [newer] = await tx.select({ id: connectIngestionBatches.id }).from(connectIngestionBatches).where(and(
        eq(connectIngestionBatches.integrationId, integrationId), sql`${connectIngestionBatches.receipt}->>'source' = 'WEBSITE'`,
        sql`(${connectIngestionBatches.receipt}->>'observedAt')::timestamptz > ${observation.observedAt}::timestamptz`,
      )).limit(1);
      if (newer) throw connectError(409, "STALE_WEBSITE_OBSERVATION", "يوجد فحص أحدث؛ لم يُستبدل بسجل أقدم");
      const current = await tx.select({ externalId: connectOffers.externalId, version: connectOffers.sourceVersion }).from(connectOffers).where(eq(connectOffers.integrationId, integrationId)).for("update");
      const versions = new Map(current.map(row => [row.externalId, row.version]));
      const hidden = await tx.update(connectOffers).set({ status: "HIDDEN", updatedAt: new Date() }).where(and(
        eq(connectOffers.integrationId, integrationId), eq(connectOffers.status, "PUBLISHED"),
        observation.items.length ? notInArray(connectOffers.externalId, observation.items.map(item => item.externalId)) : undefined,
      )).returning({ id: connectOffers.id });
      const items = observation.items.map(item => ({ ...item, sourceCheckedAt: observation.observedAt, sourceVersion: (versions.get(item.externalId) ?? 0) + 1 }));
      return importBatch(tx, ready, { batchId, items }, market, actorId, { observationDigest: digest, observedAt: observation.observedAt, hiddenCount: hidden.length });
    }
    const prices = (rows: Parameters<typeof applySupplierPrices>[1]["rows"]) =>
      applySupplierPrices(tx, { ownerId: actorId, partnerId, integrationId, market: market as never, rows });
    if (sourceSnapshot?.priceFile)
      return ConnectCatalogReceiptSchema.parse({ batchId: `prices-${sourceSnapshot.priceFile.fileId}`, accepted: 0, duplicate: false, internalListingsCreated: 0, prices: await prices(sourceSnapshot.priceFile.rows) });
    const receipt = await importBatch(tx, ready, raw, market, actorId);
    const rows = supplierSyncEnabled() ? batchRows(ConnectCatalogBatch.parse(raw)) : [];
    return rows.length ? { ...receipt, prices: await prices(rows) } : receipt;
  });
}
/**
 * How long a site's DNS TXT challenge stays valid. A business adds the record at its DNS provider,
 * often through support or a slow dashboard, and DNS takes time to propagate: 15 minutes (the old
 * value) expired before most real records were visible. 72 hours, as common ownership checks allow.
 * Only the digest is stored, so a renewal still issues a new value.
 */
export const CONNECT_SITE_CHALLENGE_TTL_MS = 72 * 60 * 60_000;

// ─── Search S3: deals ───────────────────────────────────────────────────────────────────────────────

/** Pure: a deal is kept only when it is coherent with the price; anything else is no deal. */
export function dealOf(item: { price: { amountMinor: number; currency: string; minorUnitScale: number } | null; deal?: { regularPrice: { amountMinor: number; currency: string; minorUnitScale: number }; endsAt: string | null; label: string | null } | null }) {
  const deal = item.deal;
  if (!deal || !item.price) return null;
  if (deal.regularPrice.currency !== item.price.currency || deal.regularPrice.minorUnitScale !== item.price.minorUnitScale) return null;
  if (deal.regularPrice.amountMinor <= item.price.amountMinor) return null;
  return { regularPriceMinor: deal.regularPrice.amountMinor, endsAt: deal.endsAt, label: deal.label };
}
/** The card's deal lines, only while the price is fresh and the deal has not ended. */
function dealFacts(offer: typeof connectOffers.$inferSelect, stale: boolean): { label: string; value: string | null }[] {
  const deal = offer.deal;
  if (!deal || stale || offer.priceMinor === null || offer.minorUnitScale === null) return [];
  if (deal.endsAt && new Date(deal.endsAt).getTime() <= Date.now()) return [];
  return [
    { label: "عرض", value: deal.label ?? `خصم ${dealPercent(Number(offer.priceMinor), deal.regularPriceMinor)}%` },
    { label: "السعر قبل العرض", value: `${formatMinor(deal.regularPriceMinor, offer.minorUnitScale)} ${offer.currencyCode}` },
    ...(deal.endsAt ? [{ label: "ينتهي العرض", value: deal.endsAt.slice(0, 10) }] : []),
  ];
}
/** Pure: whole-percent discount, rounded down (never overstated). */
export function dealPercent(priceMinor: number, regularPriceMinor: number) {
  return Math.floor(((regularPriceMinor - priceMinor) * 100) / regularPriceMinor);
}

// ─── Search S2: Arabic-folded partner search (behind DINAR_CONNECT_SEARCH_PLUS) ─────────────────────

export function connectSearchPlusEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_SEARCH_PLUS?.trim().toLowerCase() === "true";
}
const ARABIC_MARKS = "[\u064B-\u0652\u0640]";
/** Pure: the spelling-insensitive form used on both sides of a partner search. */
export function foldSearchText(text: string) {
  return text
    .toLowerCase()
    .replace(new RegExp(ARABIC_MARKS, "gu"), "")
    .replace(/[أإآ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/ة/gu, "ه")
    .replace(/\s+/gu, " ")
    .trim();
}
/**
 * Pure: the words of a query that must all appear. Light stemming only: the article is dropped from
 * longer words and a feminine or sound plural ending (ه / ات) is cut, so «الطاولات» finds «طاولة».
 */
export function searchTokens(query: string) {
  const stem = (word: string) => {
    let out = word.length > 4 && word.startsWith("ال") ? word.slice(2) : word;
    if (out.length > 4 && out.endsWith("ات")) out = out.slice(0, -2);
    else if (out.length > 3 && out.endsWith("ه")) out = out.slice(0, -1);
    return out;
  };
  return [...new Set(foldSearchText(query).replace(/[^\p{L}\p{N}\s]/gu, " ").split(" ").filter((word) => word.length >= 2).map(stem))].slice(0, 6);
}
/** With DINAR_SEARCH_RELEVANCE, this many matching store items are read and the closest 12 shown. */
const CONNECT_RELEVANCE_POOL = 60;
/** DINAR_CONNECT_SEARCH_SYNONYMS (off by default): connected stores also match everyday Arabic synonyms. */
export function connectSearchSynonymsEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_SEARCH_SYNONYMS?.trim().toLowerCase() === "true";
}
/**
 * Pure: per query word, what may appear in the text. Off: the stem anywhere, as before. With
 * synonyms on, a pattern: a word starting with the stem, or a whole word from the marketplace's own
 * word list, so «موبايل» also finds «هاتف» and «ساعة» no longer finds «مساعد». A word with digits
 * (a model number) keeps the plain match. The pattern reads the same in JavaScript and PostgreSQL.
 */
export function searchTokenForms(query: string, synonyms = connectSearchSynonymsEnabled()): { stem: string; pattern: string | null }[] {
  if (!synonyms) return searchTokens(query).map((stem) => ({ stem, pattern: null }));
  const words = foldSearchText(query).replace(/[^\p{L}\p{N}\s]/gu, " ").split(" ").filter((word) => word.length >= 2);
  return [...new Set(words)].slice(0, 6).flatMap((word): { stem: string; pattern: string | null }[] => {
    const stem = searchTokens(word)[0];
    if (!stem) return [];
    if (!/^[ء-يa-z]+$/u.test(stem)) return [{ stem, pattern: null }];
    const forms = [...new Set(tokenVariants(word).map(foldSearchText))].filter((form) => /^[ء-يa-z]{3,}$/u.test(form)).slice(0, 40);
    return [{ stem, pattern: `(^|[^ء-يa-z0-9])[وفبلك]?(ال)?(${stem}${forms.length ? `|(${forms.join("|")})(ه|ات|ي|يه)?($|[^ء-يa-z0-9])` : ""})` }];
  });
}
export function matchesTokenForms(foldedText: string, tokens: ReturnType<typeof searchTokenForms>): boolean {
  return tokens.every(({ stem, pattern }) => (pattern === null ? foldedText.includes(stem) : new RegExp(pattern, "u").test(foldedText)));
}
function foldedSql(column: ReturnType<typeof sql>) {
  return sql`translate(regexp_replace(lower(${column}), ${ARABIC_MARKS}, '', 'g'), 'أإآىة', 'ااايه')`;
}
/** The market's approved connected businesses whose name matches (folded), for «ابحث في منتجات X». */
export async function connectBusinessesNamed(marketId: string, name: string) {
  const folded = foldSearchText(name).replace(/^(?:شركه|شركة|محل|متجر|مطعم)\s+/u, "");
  if (folded.length < 2) return [];
  const rows = await db
    .select({ id: connectPartners.id, name: businessProfiles.displayName })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(eq(connectPartners.marketId, marketId), eq(connectPartners.status, "APPROVED")))
    .limit(500);
  return rows.filter((row) => {
    const own = foldSearchText(row.name);
    return own.includes(folded) || (own.length >= 3 && folded.includes(own));
  });
}

export async function discoverConnectCatalog(
  market: ConnectMarket,
  query: string,
  options: { businessIds?: string[]; dealsOnly?: boolean; folded?: boolean } = {},
) {
  await assertMarketLegalCapability(market.id, "BROWSING");
  if (!isMarketAvailable(market))
    return UniversalCardsPayloadSchema.parse({
      version: 1,
      cards: [],
      note: "السوق غير متاح حاليًا.",
    });
  const needle = query.trim().slice(0, 120);
  const connectRelevance = searchRelevanceEnabled() && searchTokens(needle).length > 0;
  const rows = await db
    .select({
      offer: connectOffers,
      integration: connectIntegrations,
      site: connectSites,
      partner: connectPartners,
      business: businessProfiles,
      owner: users,
    })
    .from(connectOffers)
    .leftJoin(marketplaceCategories, eq(marketplaceCategories.id, connectOffers.categoryId))
    .innerJoin(
      connectIntegrations,
      eq(connectIntegrations.id, connectOffers.integrationId),
    )
    .innerJoin(connectSites, eq(connectSites.id, connectIntegrations.siteId))
    .innerJoin(connectPartners, eq(connectPartners.id, connectOffers.partnerId))
    .innerJoin(
      businessProfiles,
      eq(businessProfiles.id, connectPartners.businessId),
    )
    .innerJoin(users, eq(users.id, businessProfiles.ownerUserId))
    .where(
      and(
        eq(connectPartners.marketId, market.id),
        eq(connectPartners.status, "APPROVED"),
        // Only merchants whose mode includes buying on their own website are offered externally.
        inArray(connectPartners.participationMode, [...CONNECT_EXTERNAL_PURCHASE_MODES]),
        connectBusinessEligibleSql(),
        eq(users.status, "ACTIVE"),
        eq(connectIntegrations.status, "APPROVED"),
        eq(connectSites.status, "VERIFIED"),
        gt(connectSites.validUntil, new Date()),
        eq(connectOffers.status, "PUBLISHED"),
        sql`${connectIntegrations.revision}=${connectIntegrations.approvedRevision}`,
        ...(connectSearchPlusEnabled() || options.folded
          ? [
              // Search S2: Arabic spelling folded on both sides, every word must appear, and
              // optionally only the named businesses.
              ...searchTokenForms(needle).map(({ stem, pattern }) => {
                const text = foldedSql(sql`${connectOffers.title} || ' ' || ${connectOffers.description} || ' ' || ${businessProfiles.displayName} || ' ' || coalesce(${marketplaceCategories.label}, '')`);
                return pattern === null ? sql`position(${stem} in ${text})>0` : sql`${text} ~ ${pattern}`;
              }),
              ...(options.businessIds ? [inArray(connectPartners.id, options.businessIds.length ? options.businessIds : ["-"])] : []),
              // Search S3: only live deals (no end, or an end still ahead).
              ...(options.dealsOnly ? [sql`${connectOffers.deal} IS NOT NULL AND (${connectOffers.deal} ->> 'endsAt' IS NULL OR (${connectOffers.deal} ->> 'endsAt')::timestamptz > now())`] : []),
            ]
          : [sql`position(lower(${needle}) in lower(${connectOffers.title} || ' ' || ${connectOffers.description}))>0`]),
      ),
    )
    .orderBy(connectOffers.id)
    .limit(connectRelevance ? CONNECT_RELEVANCE_POOL : 12);
  // DINAR_SEARCH_RELEVANCE: the closest titles first (search-relevance.ts), instead of the order the rows were added.
  if (connectRelevance) {
    const tokens = searchTokens(needle);
    rows.splice(0, rows.length, ...orderByRelevance(rows, (row) => foldSearchText(String(row.offer.title ?? "")), tokens).slice(0, 12));
  }
  const cards: UniversalCard[] = [];
  const verifiedHosts = new Set<string>();
  for (const row of rows) {
    verifiedHosts.add(row.site.hostname);
    if (!row.integration.capabilities.includes("EXTERNAL_REFERRAL")) continue;
    const category = await categoryById(row.offer.categoryId);
    if (
      !category ||
      !category.isActive ||
      categoryIsRestricted(market, category)
    )
      continue;
    if (row.integration.providerConnectionId) {
      const [connection] = await db
        .select()
        .from(providerConnections)
        .where(
          eq(providerConnections.id, row.integration.providerConnectionId),
        );
      if (connection?.status !== "ACTIVE") continue;
    }
    try {
      connectOfferDestination(row.integration, row.site, row.offer.targetPath);
    } catch {
      continue;
    }
    const stale =
      row.offer.sourceCheckedAt.getTime() < Date.now() - 24 * 60 * 60_000;
    cards.push({
      version: 1,
      id: row.offer.id,
      kind:
        row.offer.kind === "SERVICE" ? "EXTERNAL_SERVICE" : "EXTERNAL_PRODUCT",
      commerceMode: "EXTERNAL_REFERRAL",
      title: row.offer.title,
      description: row.offer.description,
      ...(row.offer.imageUrl ? { photo: storePhotoPath("offer", row.offer.id, row.offer.imageUrl) } : {}),
      providerId: row.partner.id,
      sourceLabel: `${row.business.displayName} — ${row.integration.kind === "WEBSITE" ? "بيانات الصفحة" : "بيانات المزوّد"}`,
      facts: [...dealFacts(row.offer, stale), ...(connectVariantsEnabled() ? (row.offer.options ?? []).map((option) => ({ label: option.name, value: option.values.join("، ").slice(0, 300) })) : []), ...row.offer.attributes].slice(0, 12).map((fact) => ({
        ...fact,
        source:
          fact.value === null
            ? ("UNKNOWN" as const)
            : ("PROVIDER_RECORD" as const),
      })),
      price:
        stale || row.offer.priceMinor === null
          ? null
          : {
              amountMinor: row.offer.priceMinor,
              currency: row.offer.currencyCode!,
              minorUnitScale: row.offer.minorUnitScale!,
            },
      availability: stale
        ? "UNKNOWN"
        : (row.offer.availability as UniversalCard["availability"]),
      checkedAt: row.offer.sourceCheckedAt.toISOString(),
      externalActions: [
        {
          kind: "EXTERNAL_LINK",
          providerId: row.partner.id,
          targetId: row.offer.id,
          intent: "VIEW_ON_PROVIDER",
          label: `شراء من ${row.business.displayName.slice(0, 40)}`,
        },
      ],
      disclosure: `الشراء والدفع خارج جاسم. ${row.integration.mode === "SIMULATION_ONLY" ? "هذا تكامل اختبار وليس عملية شراء أو عمولة حقيقية. " : ""}لا تُستحق عمولة من مجرد فتح الرابط؛ يلزم اتفاق مقبول وتحويل موثّق.`,
    });
  }
  // Connect public preview (DINAR_CONNECT_PUBLIC_PREVIEW): stores an admin listed after a quick look,
  // always after the approved partners, never for deals or a named business, marked unverified.
  let unverified = 0;
  if (!options.dealsOnly && !options.businessIds) {
    const { publicCatalogCards } = await import("./public-catalog");
    const extra = await publicCatalogCards(market, needle, { excludeHosts: verifiedHosts, limit: 12 - cards.length });
    unverified = extra.length;
    cards.push(...extra);
  }
  return UniversalCardsPayloadSchema.parse({
    version: 1,
    cards,
    note: unverified
      ? "عروض الشركاء المعتمدين أولًا، ثم متاجر غير موثّقة من صفحاتها العامة بعد مراجعة جاسم؛ الشراء والدفع على موقع المتجر نفسه، ولا تدخل سلة جاسم الداخلية."
      : "هذه بيانات شركاء معتمدين بمصدر ووقت فحص؛ القيم المجهولة ليست أسعارًا أو توفرًا مؤكدًا. لا تدخل هذه العروض سلة جاسم الداخلية.",
  });
}
export async function approvedConnectOffer(
  tx: any,
  offerId: string,
  market: ConnectMarket,
) {
  const [offer] = await tx
    .select()
    .from(connectOffers)
    .where(eq(connectOffers.id, offerId));
  if (!offer || offer.status !== "PUBLISHED")
    throw connectError(404, "OFFER_UNAVAILABLE", "العرض الخارجي غير متاح");
  const ready = await readyConnectIntegration(
    tx,
    offer.integrationId,
    "EXTERNAL_REFERRAL",
  );
  if (ready.partner.marketId !== market.id)
    throw connectError(404, "OFFER_UNAVAILABLE", "العرض غير متاح في هذا السوق");
  // Re-checked at click time: a mode change away from website purchases closes old cards too.
  if (!CONNECT_EXTERNAL_PURCHASE_MODES.includes(ready.partner.participationMode as ConnectParticipationMode))
    throw connectError(404, "OFFER_UNAVAILABLE", "التاجر لا يستقبل مشتريات خارجية حاليًا");
  const category = await categoryById(offer.categoryId, tx);
  if (!category || !category.isActive || categoryIsRestricted(market, category))
    throw connectError(404, "OFFER_UNAVAILABLE", "العرض غير متاح");
  return { offer, ...ready };
}

export async function connectReviewQueue(
  actor: ConnectActor,
  market: ConnectMarket,
) {
  await assertConnectAdmin(actor);
  const partners = await db
    .select({
      id: connectPartners.id,
      status: connectPartners.status,
      revision: connectPartners.revision,
      displayName: businessProfiles.displayName,
      businessVerificationStatus: businessProfiles.verificationStatus,
      ownerUserId: businessProfiles.ownerUserId,
    })
    .from(connectPartners)
    .innerJoin(
      businessProfiles,
      eq(businessProfiles.id, connectPartners.businessId),
    )
    .where(eq(connectPartners.marketId, market.id))
    .limit(100);
  const integrations = await db
    .select({ integration: connectIntegrations, site: connectSites })
    .from(connectIntegrations)
    .innerJoin(
      connectPartners,
      eq(connectPartners.id, connectIntegrations.partnerId),
    )
    .innerJoin(connectSites, eq(connectSites.id, connectIntegrations.siteId))
    .where(eq(connectPartners.marketId, market.id))
    .limit(100);
  return {
    partners,
    integrations: integrations.map((row) => ({
      ...integrationView(row.integration),
      hostname: row.site.hostname,
      siteStatus: row.site.status,
      siteValidUntil: row.site.validUntil?.toISOString() ?? null,
    })),
  };
}
