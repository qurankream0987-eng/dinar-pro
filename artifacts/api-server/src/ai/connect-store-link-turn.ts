/**
 * Jassim Connect «اربط متجري» in the one conversation (behind DINAR_CONNECT_STORE_LINK).
 *
 *   «اربط متجري https://mystore.com» → one card: the platform read from the address, a Meta Tag
 *       code with a copy button, one «تحقق» button, and the DNS TXT record as the fallback.
 *   «تحقق من mystore.com» → one ownership check (DNS record first, then the store's Meta Tag).
 *
 * Deterministic, no model. The owner's own business only. Proving the site is not partner approval:
 * the admin review stays a separate step, and no business document is asked for here.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { aiUiBlocks, businessOperatingProfiles, businessProfiles, connectIntegrations, connectPartners, connectPublicCatalogs, connectSites, db, messages } from "@workspace/db";
import { connectAccess, connectEnabled } from "../connect/access-gate";
import { connectSiteReviewEnabled, connectStoreLinkEnabled, createConnectIntegration, createConnectSite, registerConnectPartner, submitConnectPartner, verifyConnectSite } from "../connect/partners";
import { createBusinessDraft } from "../lib/business-profiles";
import { assertMarketLegalCapability } from "../lib/d16-readiness";
import { assertConnectTestDependencyInjection, ConnectNetwork, type ConnectDns } from "../connect/network";
import { renewConnectSiteChallenge } from "../connect/sites";
import { connectEasyLinkEnabled, connectPublicPreviewEnabled, previewPublicCatalog, withdrawPublicCatalog, type PublicPreview } from "../connect/public-catalog";
import { detectStoreFromUrlAndSignals } from "../connect/url-auto-connect";
import { normalizeSearch } from "./search-context";
import { businessStatusLine, connectLinkFlowEnabled, easyLinkSurface, linkActivationSurface, linkIntroSurface, linkScanSurface } from "../connect/link-flow";
import { connectDealPaymentsEnabled } from "../lib/deal-payments/flag";
import type { ToolResult } from "./tool-registry";
import { ComposedSurfaceSchema } from "@workspace/api-zod/surface-composition";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: 1; result: ToolResult };

const DOMAIN = /(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?::\d+)?(?:[/?#][^\s]*)?/iu;
const LINK_WORDS = /(?:^|\s)(?:اربط|اربطلي|ربط|وصل|اوصل)\s+(?:لي\s+)?(?:متجري|موقعي|نشاطي|متجر|موقع)(?:\s|$)/u;
/** «أريد ربط موقعي»، «اربط موقعي الإلكتروني»: a site link with no address yet («متجري» alone stays G1's). */
const SITE_LINK_WORDS = /\s(?:اربط|اربطلي|ربط|وصل|اوصل|اضيف|اضافه|اضافة)\s+(?:لي\s+)?(?:موقعي|موقع|الموقع|تطبيقي|متجري\s+الالكتروني|موقعي\s+الالكتروني)(?:\s|$)/u;
const VERIFY_WORDS = /^(?:جاسم\s+)?(?:تحقق|تاكد|افحص)(?:\s+من)?(?:\s+(?:ملكي[هة]\s+)?(?:موقعي|متجري|الموقع|المتجر))?$/u;

/** «أخفِ متجري <رابط>»: the owner's own unverified store leaves the search. */
const HIDE_WORDS = /^(?:جاسم\s+)?(?:اخف|اخفي|اخفاء|اوقف\s+ظهور|شيل|احذف)\s+(?:متجري|موقعي|منتجات\s+متجري)(?:\s+من\s+(?:البحث|جاسم))?$/u;
/** «اربط متجري بمفتاح», «عندي رابط api وين الصقه؟»: the seller's own API link and key. «أريد مفتاح API» stays the key Jassim issues. */
const API_WORDS = /(?:^|\s)(?:ال|ب|بال)?(?:api|اي\s*بي\s*اي|ايبي\s*اي)(?:\s|$)/iu;
export function apiKeyLinkIntent(message: string): boolean {
  const said = ` ${words(message)} `;
  if (said.length > 120) return false;
  if (/\s(?:اربط|ربط|وصل|اوصل)\s+(?:لي\s+)?(?:متجري|موقعي|نظامي|محلي)\s+(?:ب|عن\s+طريق\s+|من\s+خلال\s+)(?:ال)?(?:مفتاح|رابط\s+api|api)\s/iu.test(said)) return true;
  if (!API_WORDS.test(said)) return false;
  return /\s(?:وين|اين|فين|كيف)\s/u.test(said) && /\s(?:الصق|الصقه|احط|احطه|اضع|اضعه|ادخل|ادخله|اكتب|اكتبه)\s/u.test(said)
    || /\s(?:عندي|معي|لدي)\s/u.test(said) && /\s(?:رابط|مفتاح)\s/u.test(said);
}

const words = (message: string) =>
  normalizeSearch(message.replace(DOMAIN, " ")).replace(/[؟?!.،,«»"()]+/gu, " ").replace(/\s+/g, " ").trim();

/** «اربط متجري <url>» → LINK; «تحقق من <domain>» → VERIFY; both need the address in the message. */
export function storeLinkIntent(message: string): { kind: "LINK" | "VERIFY"; address: string } | undefined {
  const match = DOMAIN.exec(message);
  if (!match) return undefined;
  const said = words(message);
  if (VERIFY_WORDS.test(said)) return { kind: "VERIFY", address: match[0] };
  if (LINK_WORDS.test(` ${said} `)) return { kind: "LINK", address: match[0] };
  return undefined;
}

let injected: { dns?: ConnectDns; network?: ConnectNetwork } = {};
/** Tests only (disposable DB): the DNS and network the chat «تحقق» uses. */
export function setStoreLinkNetworkForTests(next: { dns?: ConnectDns; network?: ConnectNetwork }) {
  assertConnectTestDependencyInjection();
  injected = next;
}

const OAUTH_PLATFORMS: Record<string, string> = { SALLA: "سلة", ZID: "زد", SHOPIFY: "شوبيفاي" };
const NOT_APPROVAL = "توثيق ملكية الموقع لا يعني اعتماد نشاطك شريكًا؛ اعتماد الشريك مراجعة منفصلة من جاسم.";

function card(prompt: string, storeLink: Record<string, unknown> | undefined, options: { label: string; message: string }[] = [], awaitingUrl = false): Turn {
  return {
    tool: "connectStoreLink",
    version: 1,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt,
      advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(storeLink ? { storeLink } : {}), ...(options.length ? { options } : {}), ...(awaitingUrl ? { linkAwaitingUrl: true } : {}) },
    } as ToolResult,
  };
}

/** The account's own Connect businesses in this market, newest first (never a team member's). */
async function ownPartners(actorId: string, marketId: string) {
  return db.select({ id: connectPartners.id, name: businessProfiles.displayName, status: connectPartners.status }).from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(eq(businessProfiles.ownerUserId, actorId), eq(connectPartners.marketId, marketId), ne(connectPartners.status, "REVOKED")))
    .orderBy(desc(connectPartners.createdAt)).limit(10);
}

async function ownSite(partnerIds: string[], hostname: string) {
  if (!partnerIds.length) return undefined;
  const [site] = await db.select().from(connectSites)
    .where(and(inArray(connectSites.partnerId, partnerIds), eq(connectSites.hostname, hostname), ne(connectSites.status, "REVOKED")))
    .orderBy(desc(connectSites.createdAt)).limit(1);
  return site;
}

function platformOf(address: string) {
  const detected = detectStoreFromUrlAndSignals({ rawUrl: address, partnerSeed: "" });
  if (!detected.ok) return detected;
  const { hostname, platform, platformLabelAr, normalizedUrl } = detected.discovery;
  const official = OAUTH_PLATFORMS[platform];
  return {
    ok: true as const, hostname, normalizedUrl, platform, platformLabel: platform === "GENERIC_STORE" ? "موقع ويب" : platformLabelAr,
    // No official platform link is enabled yet: the card says so instead of offering a button.
    oauth: official ? { platform, label: official, available: false } : null,
  };
}

/** The page the owner pasted, on the same host, https only (its path kept: a category page is fine). */
function pageUrlOf(address: string, hostname: string) {
  try {
    const url = new URL(/^https?:\/\//i.test(address) ? address.replace(/^http:/i, "https:") : `https://${address}`);
    url.hash = "";
    return url.hostname.toLowerCase() === hostname ? url.toString() : `https://${hostname}/`;
  } catch {
    return `https://${hostname}/`;
  }
}

/** The platform read from the store's own home page, when its address does not say it. */
async function pagePlatform(hostname: string): Promise<{ platform: string; platformLabel: string } | undefined> {
  try {
    const page = await (injected.network ?? new ConnectNetwork()).request(`https://${hostname}/`, [hostname], { headers: { accept: "text/html" }, truncateAt: 120_000 });
    const found = detectStoreFromUrlAndSignals({ rawUrl: hostname, partnerSeed: "", htmlSnippet: page.text });
    return found.ok && found.discovery.platform !== "GENERIC_STORE" ? { platform: found.discovery.platform, platformLabel: found.discovery.platformLabelAr } : undefined;
  } catch {
    return undefined;
  }
}

const PREVIEW_TEXT: Record<string, string> = {
  PENDING_REVIEW: "قرأت منتجاتك من صفحة متجرك العامة وتراها هنا الآن. تظهر للمشترين بعد نظرة سريعة من جاسم على الموقع، بلا مستندات.",
  LISTED: "منتجاتك ظاهرة للمشترين كمتجر غير موثّق، والشراء على موقعك أنت.",
  REJECTED: "لم تُقبل هذه الصفحة للعرض على المشترين. إن عدّلت متجرك أرسل الرابط مرة أخرى لنراجعه.",
  HIDDEN: "هذا المتجر مخفي عن المشترين بقرار من جاسم.",
};
const previewPrompt = (preview: PublicPreview | undefined) =>
  !preview ? "" : preview.status === "UNREADABLE" ? `${preview.reason} ` : `${PREVIEW_TEXT[preview.status]} `;
const UNLOCK = "وثّق ملكية موقعك بضغطة لتفتح الطلب داخل جاسم والدفع عند الاستلام وCliQ.";

/** What the owner would otherwise request on another page: their business to review, and the product sync. */
type Advance = { submitted: boolean; sync: boolean; approved?: boolean };
const refused = (error: unknown) => {
  const status = (error as { status?: number }).status;
  if (!status || status >= 500) throw error;
  return false;
};

/**
 * Right after the site is proven, the two requests the owner had to make on /connect are made here:
 * the business goes to Jassim's review and the page already read becomes a read-only sync request.
 * Both only wait for an admin; nothing is approved, published or sent to the store. Safe to repeat.
 */
async function advanceAfterProof(actorId: string, market: Market, site: { id: string; partnerId: string; hostname: string }): Promise<Advance> {
  if (!connectInlineBusinessEnabled() || !connectSiteReviewEnabled()) return { submitted: false, sync: false };
  const [partner] = await db.select({ status: connectPartners.status }).from(connectPartners).where(eq(connectPartners.id, site.partnerId));
  if (!partner || !["DRAFT", "PENDING_REVIEW", "APPROVED"].includes(partner.status)) return { submitted: false, sync: false };
  const submitted = partner.status === "PENDING_REVIEW"
    || (partner.status === "DRAFT" && await submitConnectPartner(actorId, market, site.partnerId).then(() => true, refused));
  const [existing] = await db.select({ id: connectIntegrations.id }).from(connectIntegrations).where(eq(connectIntegrations.siteId, site.id)).limit(1);
  if (existing) return { submitted, sync: true };
  const [catalog] = await db.select({ pageUrl: connectPublicCatalogs.pageUrl, status: connectPublicCatalogs.status }).from(connectPublicCatalogs)
    .where(and(eq(connectPublicCatalogs.ownerUserId, actorId), eq(connectPublicCatalogs.marketId, market.id), eq(connectPublicCatalogs.hostname, site.hostname)));
  if (!catalog || !["PENDING_REVIEW", "LISTED"].includes(catalog.status)) return { submitted, sync: false };
  const sync = await createConnectIntegration(actorId, market, site.partnerId, {
    siteId: site.id, kind: "WEBSITE", name: `منتجات ${site.hostname}`.slice(0, 100), endpointUrl: catalog.pageUrl, websiteCategoryId: "other",
    capabilities: ["CATALOG_READ", "CATALOG_IMPORT", "EXTERNAL_REFERRAL"], mode: "SIMULATION_ONLY", allowedPathPrefixes: ["/"],
  }).then(() => true, refused);
  const [now] = await db.select({ status: connectPartners.status }).from(connectPartners).where(eq(connectPartners.id, site.partnerId));
  return { submitted, sync, approved: now?.status === "APPROVED" };
}

const advanceLine = (advance?: Advance) =>
  advance?.submitted && advance.approved
    ? `صار نشاطك شريكًا معتمدًا في جاسم كونيكت${advance.sync ? "، ومنتجاتك تتحدّث من صفحتك وحدها" : ""}؛ لا يلزمك شيء الآن. أبقِ رمز التحقق في موقعك ليتجدد التوثيق وحده.`
    : advance?.submitted
    ? `أرسلت نشاطك إلى مراجعة جاسم${advance.sync ? "، ومعه طلب مزامنة منتجاتك من صفحتك لتتحدّث وحدها بعد الاعتماد" : ""}؛ لا يلزمك شيء الآن. أبقِ رمز التحقق في موقعك ليتجدد التوثيق وحده.`
    : `${NOT_APPROVAL} الخطوة التالية: أعرض لك ما يقدّمه نشاطك لتؤكده.`;

const verified = (hostname: string, validUntil: Date | string | null, platform?: Record<string, unknown>, advance?: Advance) =>
  card(`تم توثيق ملكية ${hostname}. ${advanceLine(advance)}`, {
    view: "VERIFIED", hostname, ...(platform ?? {}),
    validUntil: validUntil ? new Date(validUntil).toISOString() : null,
  }, [...(connectEasyLinkEnabled() ? [{ label: "أضف رابط API والمفتاح", message: "اربط متجري بمفتاح" }] : []), { label: "ملف قدرات نشاطي", message: "ملف قدرات نشاطي" }, { label: "أضف خدمة لشركتي", message: "خدمات شركتي" }, ...(connectLinkFlowEnabled() ? [{ label: "حالة متجري في جاسم", message: "حالة متجري في جاسم" }] : [])]);

/**
 * «أريد ربط موقعي» with no address: the «جاسم كونيكت» card that asks for the site's link. Without it
 * the word «موقعي» ("my location") reached the settings card. Pure.
 */
export function isSiteLinkWithoutAddress(message: string) {
  return !DOMAIN.exec(message) && SITE_LINK_WORDS.test(` ${words(message)} `);
}

export function connectIntroCard(): Turn {
  const turn = card(
    "جاسم كونيكت: اربط موقعك أو متجرك الإلكتروني ليظهر في بحث جاسم. أرسل رابطه هكذا: «اربط متجري https://متجرك.com». أقرأ المنصة من الرابط وأعطيك رمز توثيق (Meta Tag) تضعه في صفحتك الرئيسية، ثم «تحقق من متجرك.com». لم يُنشأ شيء بعد.",
    undefined,
    [{ label: "الربط بمفتاح API", message: "أريد مفتاح API" }],
  );
  const surface = ComposedSurfaceSchema.parse({
    version: 1, label: "جاسم كونيكت", size: "MEDIUM", state: "READY", testId: "connect-intro",
    sections: [
      { type: "header", title: "جاسم كونيكت", subtitle: "اربط موقعك أو متجرك الإلكتروني بجاسم", badge: { label: "ربط موقع", tone: "INFO" } },
      { type: "facts", rows: [
        { label: "1. أرسل الرابط", value: "اربط متجري https://متجرك.com" },
        { label: "2. وثّق الملكية", value: "رمز Meta Tag في صفحتك الرئيسية" },
        { label: "3. مراجعة جاسم", value: "يظهر للمشترين بعد المراجعة" },
      ] },
      { type: "notice", tone: "INFO", text: "الدفع يبقى في متجرك؛ جاسم لا يمسك المال. لا يُنشأ شيء قبل أن ترسل الرابط." },
    ],
  });
  return { ...turn, result: { ...turn.result, displaySurface: surface } as ToolResult };
}

const withSurface = (turn: Turn, surface: unknown): Turn => ({ ...turn, result: { ...turn.result, displaySurface: surface } as ToolResult });

/** Link flow (DINAR_CONNECT_LINK_FLOW): «ابدأ الربط», «تابع ربط <host>», «بيانات <host> تحتاج مراجعة», «حالة متجري في جاسم». Pure. */
/** DINAR_CONNECT_LINK_INLINE_BUSINESS: a link flow without a business registers it in the chat, not on another page. */
export function connectInlineBusinessEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_LINK_INLINE_BUSINESS?.trim().toLowerCase() === "true";
}

/** «هل تم تسجيل متجري؟», «هل متجري مسجل؟»: the same status question asked as yes/no. */
const REGISTERED_QUESTION = /^(?:جاسم\s+)?(?:(?:هل\s+)?(?:(?:تم|صار)\s+(?:تسجيل|ربط|حفظ)|تسجل|انسجل|انربط)\s+(?:متجري|موقعي|نشاطي(?:\s+التجاري)?)|هل\s+(?:متجري|موقعي|نشاطي(?:\s+التجاري)?)\s+(?:مسجل|مربوط|محفوظ))(?:\s+(?:في|على|مع|عند)\s+جاسم(?:\s+كونكت)?)?(?:\s+(?:الان|او\s+لا|ولا\s+لا))?$/u;

export function linkFlowIntent(message: string): { kind: "START" } | { kind: "STATUS" } | { kind: "CONTINUE" | "FIX"; address: string } | undefined {
  const said = words(message);
  const match = DOMAIN.exec(message);
  if (!match) {
    if (/^(?:جاسم\s+)?ابدا\s+(?:ال)?ربط$/u.test(said)) return { kind: "START" };
    if (/^(?:جاسم\s+)?(?:ما\s+|شو\s+)?حال[ةه]\s+(?:متجري|موقعي|نشاطي)(?:\s+في\s+جاسم)?$/u.test(said)) return { kind: "STATUS" };
    // E2E finding: other ways owners ask the same thing went to the general model, which then cited records it never read.
    if (connectInlineBusinessEnabled() && /^(?:جاسم\s+)?(?:ما\s+|شو\s+|وش\s+|كيف\s+)?(?:هي\s+)?(?:حال[ةه]|وضع)\s+(?:ربط\s+)?(?:متجري|موقعي|نشاطي(?:\s+التجاري)?)(?:\s+(?:في|على|مع)\s+جاسم(?:\s+كونكت)?)?(?:\s+الان)?$/u.test(said)) return { kind: "STATUS" };
    if (connectInlineBusinessEnabled() && REGISTERED_QUESTION.test(said)) return { kind: "STATUS" };
    return undefined;
  }
  if (/^(?:جاسم\s+)?تابع\s+(?:ال)?ربط$/u.test(said)) return { kind: "CONTINUE", address: match[0] };
  if (/^بيانات\s+تحتاج\s+مراجع[ةه]$/u.test(said)) return { kind: "FIX", address: match[0] };
  return undefined;
}

async function activationTurn(actorId: string, market: Market): Promise<Turn> {
  const partners = await ownPartners(actorId, market.id);
  const [site] = partners.length
    ? await db.select().from(connectSites).where(and(inArray(connectSites.partnerId, partners.map((partner) => partner.id)), ne(connectSites.status, "REVOKED"))).orderBy(desc(connectSites.createdAt)).limit(1)
    : [];
  const [catalog] = await db.select({ hostname: connectPublicCatalogs.hostname, status: connectPublicCatalogs.status, itemCount: connectPublicCatalogs.itemCount, reviewReason: connectPublicCatalogs.reviewReason })
    .from(connectPublicCatalogs).where(and(eq(connectPublicCatalogs.ownerUserId, actorId), eq(connectPublicCatalogs.marketId, market.id)))
    .orderBy(desc(connectPublicCatalogs.observedAt)).limit(1);
  const hostname = site?.hostname ?? catalog?.hostname;
  // The business registered in the chat lives in its own table and is not a Connect partner until «تابع الربط».
  const [business] = connectInlineBusinessEnabled()
    ? await db.select({ name: businessOperatingProfiles.displayName, status: businessOperatingProfiles.status }).from(businessOperatingProfiles)
      .where(and(eq(businessOperatingProfiles.ownerUserId, actorId), eq(businessOperatingProfiles.marketId, market.id)))
      .orderBy(desc(businessOperatingProfiles.updatedAt)).limit(1)
    : [];
  const surface = linkActivationSurface({
    hostname,
    siteVerified: Boolean(site?.status === "VERIFIED" && site.validUntil && site.validUntil.getTime() > Date.now()),
    ...(catalog && (!site || catalog.hostname === site.hostname) ? { catalogStatus: catalog.status, catalogItems: catalog.itemCount, catalogLive: catalog.status === "LISTED" || (connectEasyLinkEnabled() && catalog.status === "PENDING_REVIEW" && catalog.reviewReason === null) } : {}),
    ...(partners[0] ? { partnerStatus: partners[0].status } : {}),
    ...(business ? { business } : {}),
    inJassimOrders: connectDealPaymentsEnabled(),
  });
  return withSurface(card(hostname ? `هذه حالة ${hostname} في جاسم الآن.` : business ? `${businessStatusLine(business)} لم يُربط به موقع بعد؛ لربطه اكتب «اربط متجري» مع رابط متجرك.` : "لا يوجد موقع مربوط بعد. اكتب «اربط متجري» مع رابط متجرك.", undefined), surface);
}

/** Link flow: right after Jassim asked for the address (intro or «ابدأ الربط»), a bare link is that address. */
async function awaitingUrl(conversationId: string | undefined): Promise<boolean> {
  if (!conversationId) return false;
  const [latest] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks)
    .where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  const advice = (latest?.payload as { advice?: { topic?: unknown; linkAwaitingUrl?: unknown } } | undefined)?.advice;
  if (advice?.topic === "CONNECT" && advice.linkAwaitingUrl === true) return true;
  // A visitor asked to link the store, then sent its address, then signed up: the moved conversation
  // has no cards, so the request before the address says what the address is for.
  const said = await db.select({ body: messages.body }).from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "USER"))).orderBy(desc(messages.createdAt)).limit(4);
  const before = said.find((row) => words(row.body) || !DOMAIN.test(row.body));
  return Boolean(before && asksForLinkWithoutAddress(before.body));
}

/** «اربط متجري», «أريد ربط موقعي»: the request to link, with the address still to come. */
const asksForLinkWithoutAddress = (message: string) =>
  !DOMAIN.test(message) && (LINK_WORDS.test(` ${words(message)} `) || isSiteLinkWithoutAddress(message));

/**
 * A visitor's store link (or a bare link right after asking to link): the text above the sign-up card.
 * Nothing is read or created; the same request continues once the account exists.
 */
export function guestStoreLinkMessage(message: string, earlier: readonly string[] = []): string | undefined {
  if (!connectStoreLinkEnabled() || !connectEnabled()) return undefined;
  const flow = connectLinkFlowEnabled();
  if (connectEasyLinkEnabled() && apiKeyLinkIntent(message))
    return "لربط متجرك بمفتاح تحتاج حسابًا مجانيًا. أنشئه من الزر أدناه ثم نكمل الربط. لا تكتب المفتاح في المحادثة. لم يُنشأ شيء بعد.";
  const step = flow ? linkFlowIntent(message) : undefined;
  const previous = earlier.at(-1);
  const bare = flow && DOMAIN.test(message) && !words(message) && previous !== undefined && asksForLinkWithoutAddress(previous);
  if (!step && !bare && !storeLinkIntent(message) && !isSiteLinkWithoutAddress(message)) return undefined;
  const address = DOMAIN.exec(message)?.[0];
  if (!address) return "لربط متجرك أو موقعك تحتاج حسابًا مجانيًا. أنشئه من الزر أدناه ثم نكمل الربط من هنا. لم يُنشأ شيء بعد.";
  const store = platformOf(address);
  return store.ok
    ? `وصلني رابط ${store.hostname}. أنشئ حسابك المجاني من الزر أدناه، وبعد الدخول أكمل ربط هذا المتجر من هنا. لم يُنشأ شيء بعد.`
    : `${store.reason} لم يُنشأ شيء.`;
}

export async function executeStoreLinkTurn(input: { actorId?: string; market: Market; message: string; conversationId?: string }): Promise<Turn | null> {
  if (!connectStoreLinkEnabled() || !connectEnabled()) return null;
  const flow = connectLinkFlowEnabled();
  const easy = connectEasyLinkEnabled();
  if (easy && apiKeyLinkIntent(input.message)) {
    if (!input.actorId) return card("سجّل حسابًا في جاسم أولًا، ثم اكتب «اربط متجري بمفتاح».", undefined);
    const turn = card("الصق رابط الـAPI والمفتاح في هذه البطاقة، واختر ما تسمح به، ثم اضغط «اختبار». لا تكتب المفتاح في المحادثة.", undefined);
    return { ...turn, result: { ...turn.result, advice: { ...(turn.result as { advice: object }).advice, connectKey: true } } as ToolResult };
  }
  if (easy && input.actorId && DOMAIN.test(input.message) && HIDE_WORDS.test(words(input.message))) {
    const store = platformOf(DOMAIN.exec(input.message)![0]);
    if (!store.ok) return card(store.reason, undefined);
    const hidden = await withdrawPublicCatalog(input.actorId, input.market, store.hostname);
    if (hidden.stillShown)
      return card(`${hidden.removed ? `أوقفت ظهور ${store.hostname} من حسابك، لكنه ما زال يظهر` : `${store.hostname} ليس مربوطًا من حسابك، ويظهر`} في البحث لأن حسابًا آخر أضاف رابطه. إن كان المتجر لك فأثبت ذلك ليصبح تحت إدارتك.`, undefined, [{ label: "أثبت أن المتجر لي", message: `تابع ربط ${store.hostname}` }]);
    return hidden.removed
      ? card(`أوقفت ظهور ${store.hostname} في بحث جاسم. متجرك نفسه لم يتغير.`, undefined, [{ label: "أظهره من جديد", message: `اربط متجري ${store.hostname}` }])
      : card(`${store.hostname} غير ظاهر في بحث جاسم من حسابك. لم يتغير شيء.`, undefined);
  }
  if (isSiteLinkWithoutAddress(input.message))
    return flow ? withSurface(card("اربط نشاطك بجاسم: أرسل رابط موقعك أو متجرك أو تطبيقك. لم يُنشأ شيء بعد.", undefined, [], true), linkIntroSurface()) : connectIntroCard();
  const step = flow ? linkFlowIntent(input.message) : undefined;
  if (step?.kind === "START")
    return card("أرسل رابط موقعك أو متجرك الآن، مثل https://متجرك.com. أفحصه وأعرض لك ما وجدت قبل أي خطوة.", undefined, [], true);
  if (step?.kind === "STATUS") {
    if (!input.actorId) return card("سجّل حسابًا في جاسم أولًا. لم يُنشأ شيء.", undefined);
    return activationTurn(input.actorId, input.market);
  }
  if (step?.kind === "FIX")
    return card("عدّل المنتجات أو الأسعار في متجرك نفسه (جاسم لا يغيّرها)، وتأكد أن صفحة المنتجات عامة وفيها بيانات المنتج (schema.org Product)، ثم أرسل الرابط مرة أخرى لأقرأه من جديد.", undefined, [{ label: "أعد الفحص", message: `اربط متجري ${DOMAIN.exec(step.address)?.[1] ?? step.address}` }]);
  const intent: { kind: "LINK" | "VERIFY"; address: string; proceed?: boolean } | undefined =
    step?.kind === "CONTINUE" ? { kind: "LINK", address: step.address, proceed: true }
      : storeLinkIntent(input.message)
        ?? (flow && !words(input.message) && DOMAIN.test(input.message) && await awaitingUrl(input.conversationId) ? { kind: "LINK", address: DOMAIN.exec(input.message)![0] } : undefined);
  if (!intent) return null;
  if (!input.actorId) return card("سجّل حسابًا في جاسم أولًا، ثم اكتب «اربط متجري» مع رابط متجرك. لم يُنشأ شيء.", undefined);
  const actorId = input.actorId;
  const store = platformOf(intent.address);
  if (!store.ok) return card(`${store.reason} لم يُنشأ شيء.`, undefined);
  const { hostname } = store;
  const seen = easy && store.platform === "GENERIC_STORE" && (intent.kind === "VERIFY" || intent.proceed) ? await pagePlatform(hostname) : undefined;
  const platform = { platform: store.platform, platformLabel: store.platformLabel, oauth: store.oauth, ...seen, ...(easy ? { easy: true } : {}) };

  const access = await connectAccess(actorId, input.market);
  if (!access.allowed)
    return card("ربط المتجر جزء من جاسم كونكت. اطلبه أولًا لتبدأ تجربتك المجانية، ثم أعد إرسال الرابط. لم يُنشأ شيء.", undefined, [{ label: "أريد جاسم كونكت", message: "أريد جاسم كونكت" }]);
  let partners = await ownPartners(actorId, input.market.id);
  // DINAR_CONNECT_LINK_INLINE_BUSINESS: a business registered in this chat is not yet a Connect partner.
  // The owner's own «تابع الربط» registers it (free, idempotent, owner-only) instead of sending them to /connect.
  const [ownBusiness] = !partners.length && connectInlineBusinessEnabled()
    ? await db.select({ id: businessProfiles.id }).from(businessProfiles)
      .where(and(eq(businessProfiles.ownerUserId, actorId), eq(businessProfiles.marketId, input.market.id)))
      .orderBy(desc(businessProfiles.createdAt)).limit(1)
    : [];
  if (intent.kind === "LINK" && intent.proceed && !partners.length && connectInlineBusinessEnabled()) {
    // No business yet: the scan card said a free draft under the site's own name would be registered.
    let businessId = ownBusiness?.id;
    if (!businessId) {
      await assertMarketLegalCapability(input.market.id, "BUSINESS_ONBOARDING");
      const key = createHash("sha256").update(`${actorId}:${input.market.id}:${hostname}`).digest("hex").slice(0, 32);
      businessId = (await createBusinessDraft(actorId, input.market, { displayName: hostname.slice(0, 120), categoryKey: "OTHER", idempotencyKey: `connect-link:${key}` })).business.id;
    }
    await registerConnectPartner(actorId, input.market, { businessId });
    partners = await ownPartners(actorId, input.market.id);
  }
  const ownedSite = await ownSite(partners.map((partner) => partner.id), hostname);
  const alreadyVerified = ownedSite?.status === "VERIFIED" && Boolean(ownedSite.validUntil && ownedSite.validUntil.getTime() > Date.now());
  // Public preview (DINAR_CONNECT_PUBLIC_PREVIEW): the same message reads the store's public page,
  // with or without a Jassim business, and never sends anything to the store. A site whose ownership
  // is already verified uses the partner catalog instead, so it is never read or queued here.
  const preview = intent.kind === "LINK" && !intent.proceed && !alreadyVerified && connectPublicPreviewEnabled()
    ? await previewPublicCatalog({ actorId, market: input.market, hostname, pageUrl: pageUrlOf(intent.address, hostname), ...(injected.network ? { network: injected.network } : {}) })
    : undefined;
  // Link flow: the first message is the scan; the ownership code waits for «موافق على الكل، تابع الربط».
  if (easy && flow && preview) {
    const read = preview.status !== "UNREADABLE" ? preview : undefined;
    return withSurface(
      card(
        read?.live ? `قرأت ${read.itemCount} من منتجاتك، وهي ظاهرة الآن للمشترين كمتجر غير موثّق. زر الشراء يفتح موقعك.`
          : read ? previewPrompt(preview).trim() || `قرأت منتجات ${hostname}.`
            : `فتحت ${hostname} ولم أستطع قراءة منتجاته. ${(preview as { reason: string }).reason}`,
        undefined),
      easyLinkSurface({ hostname, platform: store.platform, platformLabel: store.platformLabel, preview, hasBusiness: partners.length > 0 || Boolean(ownBusiness), inlineBusiness: connectInlineBusinessEnabled() }),
    );
  }
  if (flow && intent.kind === "LINK" && !intent.proceed && !alreadyVerified)
    return withSurface(
      card(`اكتمل فحص ${hostname}. راجع ما وجدته، ثم تابع الربط لأعطيك رمز توثيق الملكية.`, undefined),
      linkScanSurface({ hostname, platform: store.platform, platformLabel: store.platformLabel, ...(store.oauth ? { oauthLabel: store.oauth.label } : {}), ...(preview ? { preview } : {}), hasBusiness: partners.length > 0 || Boolean(ownBusiness), inlineBusiness: connectInlineBusinessEnabled() }),
    );
  if (!partners.length && preview)
    return card(
      connectInlineBusinessEnabled()
        ? `${previewPrompt(preview)}لتوثيق الموقع وفتح الطلب داخل جاسم والدفع عند الاستلام وCliQ، سجّل نشاطك التجاري هنا في المحادثة (مجانًا): اكتب «متجري اسمه …»، ثم أعد إرسال الرابط. لن أطلب منك كلمة مرور متجرك أبدًا.`
        : `${previewPrompt(preview)}لتوثيق الموقع وفتح الطلب داخل جاسم والدفع عند الاستلام وCliQ، أضف نشاطك في «جاسم كونكت» (مجانًا) ثم أعد إرسال الرابط. لن أطلب منك كلمة مرور متجرك أبدًا.`,
      { view: "PREVIEW_ONLY", hostname, ...platform, preview },
    );
  if (!partners.length && connectInlineBusinessEnabled())
    return card(`لتوثيق ${hostname} أحتاج نشاطك التجاري في جاسم أولًا، وتسجيله هنا في المحادثة مجاني. اكتب: «متجري اسمه …»، ثم أعد إرسال الرابط. لن أطلب منك كلمة مرور متجرك أبدًا. لم يُنشأ شيء بعد.`, undefined, [{ label: "سجّل نشاطي التجاري", message: "سجّل نشاطي التجاري" }]);
  if (!partners.length)
    return card("أضف نشاطك في صفحة «جاسم كونكت» أولًا (الإضافة مجانية)، ثم أعد إرسال رابط متجرك هنا. لن أطلب منك كلمة مرور متجرك أبدًا. لم يُنشأ شيء.", undefined);
  const site = ownedSite;

  if (intent.kind === "VERIFY") {
    if (!site) return card(`لا يوجد طلب ربط لـ ${hostname}. اكتب «اربط متجري ${hostname}» لأعطيك رمز التحقق.`, undefined, [{ label: "اربط متجري", message: `اربط متجري ${hostname}` }]);
    if (site.status === "VERIFIED" && site.validUntil && site.validUntil.getTime() > Date.now()) return verified(hostname, site.validUntil, platform);
    try {
      const result = await verifyConnectSite(actorId, input.market, site.id, injected.dns, injected.network);
      return verified(hostname, result.validUntil ?? null, platform, await advanceAfterProof(actorId, input.market, site));
    } catch (error) {
      const failure = error as { status?: number; message?: string };
      if (failure.status !== 409 && failure.status !== 400) throw error;
      if (easy && (failure as { code?: string }).code !== "CHALLENGE_EXPIRED")
        return card(`لم أجد الرمز في ${hostname} بعد. تأكد أنك حفظت التعديل ونشرته، وأن الرمز في الصفحة الرئيسية، ثم اضغط «تحقق مرة أخرى».`, {
          view: "NOT_YET", hostname, siteId: site.id, ...platform, challengeExpiresAt: site.challengeExpiresAt.toISOString(),
        }, [{ label: "تحقق مرة أخرى", message: `تحقق من ${hostname}` }, { label: "أعطني رمزًا جديدًا", message: `تابع ربط ${hostname}` }]);
      return card(`${failure.message ?? "لم يكتمل التحقق"}. تأكد أن الرمز في رأس الصفحة الرئيسية (head) ومنشور، ثم اضغط «تحقق» مرة أخرى.`, {
        view: "NOT_YET", hostname, siteId: site.id, ...platform, challengeExpiresAt: site.challengeExpiresAt.toISOString(),
      }, [{ label: "تحقق مرة أخرى", message: `تحقق من ${hostname}` }, { label: "رمز جديد", message: `اربط متجري ${hostname}` }]);
    }
  }

  if (site?.status === "VERIFIED" && site.validUntil && site.validUntil.getTime() > Date.now()) return verified(hostname, site.validUntil, platform, await advanceAfterProof(actorId, input.market, site));
  // A new link, or a fresh code for an unverified one (the code is never stored readable, so it is reissued).
  const issued = site
    ? await renewConnectSiteChallenge(actorId, input.market, site.id, { confirm: true })
    : await createConnectSite(actorId, input.market, partners[0]!.id, { hostname });
  const challenge = issued.challenge as { recordName: string; value: string; metaTag?: string };
  const official = store.oauth ? ` متجرك على ${store.oauth.label}؛ الربط الرسمي معها غير مفعّل بعد، فالرمز هو الطريق الآن.` : "";
  if (easy && challenge.metaTag)
    return card(`نثبت أن ${hostname} لك: انسخ الرمز، وضعه حيث تشير الخطوات، ثم اضغط «تحقق».${site ? " هذا رمز جديد يحلّ محل السابق." : ""}`, {
      view: "CODE", hostname, siteId: issued.id, ...platform, metaTag: challenge.metaTag, dns: { recordName: challenge.recordName, value: challenge.value },
      challengeExpiresAt: issued.challengeExpiresAt, business: partners[0]!.name,
    }, [{ label: "تحقق", message: `تحقق من ${hostname}` }]);
  return card(
    preview
      ? `${previewPrompt(preview)}${UNLOCK} انسخ رمز التحقق وضعه في إعدادات موقعك (Header Code أو Custom HTML أو إعدادات SEO)، ثم اضغط «تحقق».${official}${site ? " هذا رمز جديد يحلّ محل السابق." : ""} ${NOT_APPROVAL}`
      : `لربط ${hostname}: انسخ رمز التحقق وضعه في إعدادات موقعك (Header Code أو Custom HTML أو إعدادات SEO)، ثم اضغط «تحقق».${official}${site ? " هذا رمز جديد يحلّ محل السابق." : ""} ${NOT_APPROVAL}`,
    {
      view: "CODE", hostname, siteId: issued.id, ...platform, ...(preview ? { preview } : {}),
      metaTag: challenge.metaTag, dns: { recordName: challenge.recordName, value: challenge.value },
      challengeExpiresAt: issued.challengeExpiresAt,
      business: partners[0]!.name,
    },
    [{ label: "تحقق", message: `تحقق من ${hostname}` }],
  );
}
