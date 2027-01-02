/**
 * Jassim Ads — the conversation turn as the server serves it.
 *
 * This is the one place the unified conversation meets the campaign layer: it reads the stored task
 * snapshot from the conversation's own messages, reads the catalog and the subject from the
 * database, builds one draft, prices it, and returns the turn the route stores. It owns no second
 * engine, no second price and no second lifecycle: the draft rules live in
 * `lib/ads/conversational-campaign.ts`, the task rules in `task-session.ts`, and the lifecycle in
 * `lib/promotions.ts`.
 *
 * Server rules held here:
 *  - the actor is the signed-in user; ownership of the listing or the store is read from the
 *    database and never taken from the message or the model;
 *  - a refused turn returns the state it came in with, and the route stores nothing for it;
 *  - a campaign never reaches ACTIVE: the wallet is not connected, so a prepared campaign waits at
 *    AWAITING_PAYMENT_INTEGRATION;
 *  - stopping a campaign re-reads it as this seller's own campaign and asks for an explicit
 *    confirmation before it changes any row.
 */

import { daysLabel } from "../../lib/promotion-campaigns";
import { singlePromotions } from "../../lib/unpaid-promotions";
import { campaignDaysLeft, categorySponsorshipHolder, paidCampaignForDraft, payCampaignFromWallet, payStoreCampaignFromWallet, raiseCampaignBudgetFromWallet, readAdWallet, walletCopy } from "../../lib/ads/ad-wallet.ts";
import { soldRefundPolicy, stopReturnPreview, UNUSED_DAYS_LABEL, UNUSED_DAYS_TO_CREDIT } from "../../lib/ads/unused-days-refund.ts";
import { seasonForRun, upcomingSeasons } from "../../lib/ads/seasons.ts";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { listingPromotedOffer, missingOfferMessage, promotedOfferIntent } from "../../lib/ads/promoted-offer.ts";
import { aiResultSets, aiUiBlocks, businessProfiles, db, listingPromotions, messages, offers, promotionCampaigns, promotionProducts } from "@workspace/db";
import { AD_PLACEMENT_LABELS } from "../../lib/ads/catalog-cells.ts";
import { parseListingReference, resolveListingReference, stripListingReferenceText } from "../../lib/ads/listing-reference.ts";
import {
  SLOT_CATALOG_PLACEMENT,
  applyDraftChoice,
  campaignHasActivePlacement,
  emptyCampaignDraft,
  quoteCampaignDraft,
  type AdSlot,
  type CampaignDraft,
  type CampaignQuote,
  type CatalogRow,
  type WalletSnapshot,
  SLOT_LABELS,
} from "../../lib/ads/conversational-campaign.ts";
import { subjectMayUsePlacement } from "../../lib/ads/placement-policy.ts";
import {
  ADS_PENDING_STOP_KEY,
  adsPendingStopAfterStop,
  adsPendingStopConsumed,
  adsPendingStopFor,
  adsPendingStopFromMessages,
  type AdsPendingStop,
} from "./ads-stop-confirmation.ts";
import { campaignResults, quoteCampaign, startCampaignCheckout, stopStorePlacementsWithRefund, type CampaignResult } from "../../lib/promotion-campaigns.ts";
import { mayServe } from "../../lib/ads/moderation.ts";
import { approveCleanCreative, gateCampaignCreative } from "./ads-creative-gate.ts";
import { recordCreativeSubmission } from "../../lib/ads/ad-review-store.ts";
import { clickTotalsForCampaign } from "../../lib/ads/ad-click-store.ts";
import { clickSummaryLine } from "../../lib/ads/click-summary.ts";
import { SHELF_PROFILES, shelfPlacementNamed } from "../../lib/ads/shelf.ts";
import { changePromotion } from "../../lib/promotions.ts";
import { promotionPaymentAvailability } from "../../lib/promotion-payments.ts";
import type { marketFor } from "../../lib/markets.ts";
import { adsSellerCard, applyAdsCampaignTurn, restoreAdsTurn, type AdsSellerCard } from "./ads-campaign-turn.ts";
import { adsCampaignAction, adsDaysIn, adsSlotIn, normalizeAdsSentence, type AdsConversationAction } from "./ads-conversation-intent.ts";
import { serializeTaskSession, type TaskActor, type TaskSessionState } from "./task-session.ts";
import type { ConversationMessageRow } from "./task-session-store.ts";
import { notBirdCampaign } from "../../lib/ads/bird-exclusion.ts";
import { promotableListings, promotionRefusalLine } from "../../lib/promotions.ts";

type Market = Awaited<ReturnType<typeof marketFor>>;

export { ADS_PENDING_STOP_KEY, ADS_PENDING_STOP_TTL_MINUTES } from "./ads-stop-confirmation.ts";

export type AdsTurnOutcome = {
  /** The turn the conversation route returns and stores. */
  turn: {
    tool: string;
    version: number;
    result: {
      kind: "SURFACE";
      surface: string;
      resultSetId: string;
      resourceIds: string[];
      query: Record<string, unknown>;
      listings: [];
      prompt: string;
    };
  };
  /** The snapshot to store beside the assistant message, or null when nothing may change. */
  taskSession: ReturnType<typeof serializeTaskSession> | null;
  pendingStop: AdsPendingStop | null;
  card: AdsSellerCard | null;
  refusal: string | null;
  /** The slot on the card is this turn's own default, not the seller's choice. */
  slotSuggested?: boolean;
  /** The list of products was asked only because none was named (no spot, period or price question either). */
  unnamedSubject?: boolean;
};

/**
 * The wallet of Jassim Ads, read from the server's ledger (never a client claim). Outside the
 * sandbox the answer is the honest one: unavailable. Read-only; it never invents a balance.
 */
export async function adsWalletSnapshot(actorId?: string, market?: { id: string; currencyCode: string; minorUnitScale: number }): Promise<WalletSnapshot> {
  // The Jassim Ads wallet is the seller's commercial ledger account (sandbox credit in this
  // release). Read only: the quote never changes a balance.
  if (!actorId || !market) return { status: "UNAVAILABLE", reason: "WALLET_UNAVAILABLE" };
  const wallet = await readAdWallet(actorId, market);
  return wallet.status === "AVAILABLE"
    ? { status: "AVAILABLE", availableMinor: wallet.availableMinor, heldMinor: wallet.heldMinor, currencyCode: wallet.currencyCode }
    : { status: "UNAVAILABLE", reason: wallet.reason };
}

const moneyOf = (minor: number, market: { minorUnitScale: number; currencyCode: string }) =>
  `${(minor / 10 ** market.minorUnitScale).toLocaleString("en-US", { maximumFractionDigits: market.minorUnitScale })} ${market.currencyCode}`;

/**
 * The refund term a fixed price is sold with from the wallet (item 6, 2026-12-18), told before
 * «موافق»; null for a product without that term, which keeps its own wording.
 */
async function walletRefundTerm(productId: string | undefined): Promise<string | null> {
  if (!productId) return null;
  const [product] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, productId));
  return product && soldRefundPolicy(product, "WALLET") === UNUSED_DAYS_TO_CREDIT ? `${UNUSED_DAYS_LABEL}.` : null;
}

/** The market's own enabled catalog, in the shape the quote reads. Prices come only from here. */
export async function adsCatalogRows(marketId: string, now = new Date()): Promise<CatalogRow[]> {
  const rows = (await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, marketId), eq(promotionProducts.enabled, true))))
    // A Product Boost row stored on FEATURED before 0101 is not sold: Product Boost has its own
    // placement now, and the FEATURED row would sell it into the sidebar.
    .filter((row) => !(row.productType === "PRODUCT_BOOST" && row.placement !== "PRODUCT_BOOST"));
  return rows.map((row) => ({
    productId: row.id,
    placement: row.placement,
    subjectKinds: row.subjectKinds ?? ["LISTING"],
    pricingUnit: row.pricingUnit === "DAY" ? "DAY" : "PERIOD",
    priceMinor: row.priceMinor,
    durationDays: row.durationDays,
    ...(row.minDays === null ? {} : { minDays: row.minDays }),
    ...(row.maxDays === null ? {} : { maxDays: row.maxDays }),
    currencyCode: row.currencyCode,
    available:
      (!row.effectiveFrom || row.effectiveFrom.getTime() <= now.getTime()) &&
      (!row.effectiveTo || row.effectiveTo.getTime() > now.getTime()),
    ...(row.effectiveTo && row.effectiveTo.getTime() <= now.getTime() ? { reason: "سعر هذا الموضع لم يعد ساريًا." } : {}),
    ...(row.chargingMode === "PREPAID_BUDGET" && row.unitChargeMinor ? { perClickMinor: row.unitChargeMinor } : {}),
  }));
}

/** «كم سعر الترويج؟», «أسعار الترويج», «بكم الإعلان»: a price question. */
const ASKS_PRICE = /(?:سعر|اسعار|بكم|كم يكلف|كم تكلف|تكلفه|price)/u;

/**
 * The lowest price one paid period costs in this market's approved catalog for this kind of
 * subject (per-click rows excluded: they have no fixed price), as a money label; null when none.
 */
async function lowestCatalogPrice(market: { id: string; minorUnitScale: number; currencyCode: string }, kind: string) {
  const subjectKind = kind === "STORE" ? "STORE" : "LISTING";
  const prices = (await adsCatalogRows(market.id))
    .filter((row) => row.available && row.subjectKinds.includes(subjectKind) && !row.perClickMinor && row.currencyCode === market.currencyCode)
    .map((row) => (row.pricingUnit === "DAY" ? row.priceMinor * Math.max(1, row.minDays ?? 1) : row.priceMinor))
    .filter((minor) => minor > 0);
  return prices.length ? moneyOf(Math.min(...prices), market) : null;
}

type OwnSubject = { kind: "LISTING" | "STORE"; id: string; title: string } | null;

/** How many of the seller's own listings are offered as other choices (newest published first). */
const OTHER_CHOICES = 60;

/**
 * The seller's own listings with their publication time, newest first. A reference («المنتج اللي
 * نشرته قبل 100 يوم», a title) is resolved over all of them, so this reads every one of the
 * seller's listings in the market, but only the few small columns a reference needs.
 */
async function ownListings(input: { actorId: string; marketId: string; statuses: string[] }, limit?: number) {
  const published = sql<Date>`coalesce(${offers.publishedAt}, ${offers.createdAt})`;
  const query = db
    .select({ id: offers.id, title: sql<string | null>`${offers.data}->>'title'`, status: offers.status, publishedAt: published })
    .from(offers)
    .where(and(eq(offers.sellerId, input.actorId), eq(offers.marketId, input.marketId), inArray(offers.status, input.statuses)))
    .orderBy(desc(published), desc(offers.id));
  const rows = limit === undefined ? await query : await query.limit(limit);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    title: typeof row.title === "string" && row.title ? row.title : "إعلان",
    publishedAt: row.publishedAt instanceof Date ? row.publishedAt : new Date(String(row.publishedAt)),
  }));
}

/**
 * The subject this seller may promote: an owned published listing or an owned published store.
 * Without a subject id the seller's only subject is chosen; with several, none is (the caller asks).
 */
export async function ownSubject(input: {
  actorId: string;
  marketId: string;
  kind: "LISTING" | "STORE";
  subjectId?: string | null;
}): Promise<{ subject: OwnSubject; others: { id: string; title: string }[] }> {
  if (input.kind === "STORE") {
    const rows = await db
      .select({ id: businessProfiles.id, name: businessProfiles.displayName, status: businessProfiles.publicationStatus })
      .from(businessProfiles)
      .where(and(eq(businessProfiles.ownerUserId, input.actorId), eq(businessProfiles.marketId, input.marketId)));
    const published = rows.filter((row) => row.status === "PUBLISHED").map((row) => ({ id: row.id, title: row.name }));
    const chosen = input.subjectId ? published.find((row) => row.id === input.subjectId) : published.length === 1 ? published[0] : undefined;
    return { subject: chosen ? { kind: "STORE", ...chosen } : null, others: published };
  }
  if (input.subjectId) {
    // Ownership and eligibility are re-read for the one listing named, whatever its age.
    const [row] = await db
      .select({ id: offers.id, data: offers.data })
      .from(offers)
      .where(and(eq(offers.id, input.subjectId), eq(offers.sellerId, input.actorId), eq(offers.marketId, input.marketId), eq(offers.status, "PUBLISHED")))
      .limit(1);
    const others = (await ownListings({ ...input, statuses: ["PUBLISHED"] }, OTHER_CHOICES)).map(({ id, title }) => ({ id, title }));
    if (!row) return { subject: null, others };
    return { subject: { kind: "LISTING", id: row.id, title: typeof row.data?.title === "string" ? row.data.title : "إعلان" }, others };
  }
  // The choices offered are capped; a named listing (subjectId, above) is read on its own, whatever its age.
  const published = (await ownListings({ ...input, statuses: ["PUBLISHED"] }, OTHER_CHOICES)).map(({ id, title }) => ({ id, title }));
  // Scenario C: the newest listing is never assumed. One listing is that listing; several are the
  // seller's choice.
  const chosen = published.length === 1 ? published[0] : undefined;
  return { subject: chosen ? { kind: "LISTING", ...chosen } : null, others: published };
}

/** The seller's own listing in view in this conversation (the latest card naming exactly one). */
async function ownListingInView(conversationId: string, ownedIds: ReadonlySet<string>): Promise<string | null> {
  const blocks = await db
    .select({ payload: aiUiBlocks.payload })
    .from(aiUiBlocks)
    .where(eq(aiUiBlocks.conversationId, conversationId))
    .orderBy(desc(aiUiBlocks.createdAt))
    .limit(10);
  for (const block of blocks) {
    const payload = (block.payload ?? {}) as { resourceId?: unknown; resourceIds?: unknown };
    const ids = [payload.resourceId, ...(Array.isArray(payload.resourceIds) ? payload.resourceIds : [])].filter((id): id is string => typeof id === "string");
    const owned = [...new Set(ids.filter((id) => ownedIds.has(id)))];
    if (owned.length === 1) return owned[0]!;
    if (owned.length > 1) return null;
  }
  return null;
}

/**
 * The seller's own listing list this conversation showed last («اعرض إعلاناتي»), in its shown
 * order, so «روّج الثاني» names the second of it. Only the newest list counts: when it holds
 * anything not the seller's (a search), there is no own list in front of the seller.
 */
async function ownListingListInView(conversationId: string, actorId: string, marketId: string): Promise<string[] | null> {
  const blocks = await db
    .select({ payload: aiUiBlocks.payload })
    .from(aiUiBlocks)
    .where(eq(aiUiBlocks.conversationId, conversationId))
    .orderBy(desc(aiUiBlocks.createdAt))
    .limit(10);
  for (const block of blocks) {
    const ids = (block.payload as { resourceIds?: unknown } | null)?.resourceIds;
    if (!Array.isArray(ids) || !ids.length) continue;
    const shown = ids.filter((id): id is string => typeof id === "string");
    if (shown.length !== ids.length) return null;
    const mine = await db
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.sellerId, actorId), eq(offers.marketId, marketId), inArray(offers.id, shown)));
    return mine.length === new Set(shown).size ? shown : null;
  }
  return null;
}

/** The listing of the seller's previous campaign in this market, if any. */
async function previousCampaignListing(actorId: string, marketId: string): Promise<string | null> {
  const [row] = await db
    .select({ listingId: listingPromotions.listingId })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.marketId, marketId)))
    .orderBy(desc(listingPromotions.createdAt))
    .limit(1);
  return row?.listingId ?? null;
}

/** How long a product choice the seller was shown stays answerable by «الأول». */
const SUBJECT_PICK_TTL_MS = 24 * 60 * 60 * 1000;

/** The record stored beside the assistant message that asked «أي منتج تقصد؟». */
export function subjectPickRecord(input: { conversationId: string; actorId: string; ids: string[]; campaignType: "PRODUCT" | "STORE" }) {
  return { conversationId: input.conversationId, ownerId: input.actorId, subjectIds: input.ids, campaignType: input.campaignType, askedAt: new Date().toISOString() };
}

/** The product list the newest assistant message asked this seller to choose from, if any. */
async function pendingSubjectPick(conversationId: string, actorId: string, rows?: readonly ConversationMessageRow[]) {
  const ordered = [...(rows ?? (await conversationRows(conversationId)))].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const newest = ordered.find((row) => row.actor === "ASSISTANT");
  const record = (newest?.metadata?.adsSubjectPick ?? null) as { conversationId?: unknown; ownerId?: unknown; subjectIds?: unknown; campaignType?: unknown; askedAt?: unknown } | null;
  if (!record || record.conversationId !== conversationId || record.ownerId !== actorId || !Array.isArray(record.subjectIds)) return null;
  const askedAt = Date.parse(String(record.askedAt));
  if (!Number.isFinite(askedAt) || Date.now() - askedAt > SUBJECT_PICK_TTL_MS) return null;
  return {
    ids: record.subjectIds.filter((id): id is string => typeof id === "string"),
    campaignType: (record.campaignType === "STORE" ? "STORE" : "PRODUCT") as "STORE" | "PRODUCT",
  };
}

/**
 * A short reply («الأول», «الثاني», a product name) that answers the product choice this
 * conversation just showed this seller. Lets the router hand it to the Ads turn before any other
 * handler reads «الأول» as something else.
 */
export async function answersPendingAdsPick(input: { conversationId: string; actorId?: string; message: string }): Promise<boolean> {
  if (!input.actorId) return false;
  const words = input.message.trim().split(/\s+/u).filter(Boolean);
  if (!words.length || words.length > 6) return false;
  return (await pendingSubjectPick(input.conversationId, input.actorId)) !== null;
}

const LISTING_STATUS_LABEL: Record<string, string> = {
  PAUSED: "موقوف مؤقتًا",
  SOLD_OUT: "نفدت كميته",
  DRAFT: "مسودة لم تُنشر",
  ARCHIVED: "مؤرشف",
  MODERATION_HIDDEN: "مخفي بانتظار المراجعة",
  MODERATION_REMOVED: "أزيل بقرار المراجعة",
};

export type ListingPick =
  | { status: "CHOSEN"; id: string; title: string; via: string }
  | { status: "ASK"; ids: string[]; titles: string[]; prompt: string }
  | { status: "NONE"; prompt: string }
  | { status: "UNSPECIFIED" };

/**
 * Scenarios A, B and C: which of the seller's own published listings the sentence names. Reads the
 * seller's listings, the listing in view, the previous campaign and a pending choice on the
 * server; the sentence only describes. Two equally plausible listings are always asked about.
 */
export async function resolveListingForCampaign(input: {
  conversationId: string;
  actorId: string;
  marketId: string;
  message: string;
  now?: Date;
}): Promise<ListingPick> {
  const now = input.now ?? new Date();
  const reference = parseListingReference(input.message);
  const candidates = await ownListings({ actorId: input.actorId, marketId: input.marketId, statuses: ["PUBLISHED"] });
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const needsView = reference?.kind === "IN_VIEW";
  const needsPrevious = reference?.kind === "PREVIOUS_CAMPAIGN";
  const pick =
    reference?.kind === "ORDINAL"
      ? ((await pendingSubjectPick(input.conversationId, input.actorId)) ??
        (await ownListingListInView(input.conversationId, input.actorId, input.marketId).then((ids) => (ids ? { ids } : null))))
      : null;
  const resolution = resolveListingReference({
    message: input.message,
    reference,
    candidates,
    now,
    inViewId: needsView ? await ownListingInView(input.conversationId, new Set(byId.keys())) : null,
    previousCampaignListingId: needsPrevious ? await previousCampaignListing(input.actorId, input.marketId) : null,
    pendingPickIds: pick?.ids ?? null,
  });
  const list = (ids: string[]) => ids.map((id, index) => `${index + 1}. «${byId.get(id)?.title ?? "إعلان"}»`).join("\n");
  const askAll = (lead: string): ListingPick =>
    candidates.length
      ? { status: "ASK", ids: candidates.slice(0, 8).map((c) => c.id), titles: candidates.slice(0, 8).map((c) => c.title), prompt: `${lead}\nأي منتج تقصد؟\n${list(candidates.slice(0, 8).map((c) => c.id))}\nقل مثلًا «الأول».` }
      : { status: "NONE", prompt: "لا توجد لديك إعلانات منشورة في هذا السوق. انشر إعلانك أولًا، ثم أجهز حملته." };

  if (resolution.status === "UNIQUE") {
    const chosen = byId.get(resolution.id)!;
    return { status: "CHOSEN", id: chosen.id, title: chosen.title, via: resolution.via };
  }
  if (resolution.status === "UNSPECIFIED") return candidates.length ? { status: "UNSPECIFIED" } : askAll("");
  if (resolution.status === "AMBIGUOUS") {
    const ids = resolution.ids.slice(0, 8);
    const lead =
      resolution.via === "WINDOW"
        ? "وجدت أكثر من منتج نشرته في ذلك الوقت، ولن أختار عنك."
        : resolution.via === "LATEST"
          ? "نشرت أكثر من منتج في الوقت نفسه تقريبًا، ولن أختار عنك."
          : "أكثر من منتج يطابق كلامك، ولن أختار عنك.";
    return { status: "ASK", ids, titles: ids.map((id) => byId.get(id)?.title ?? "إعلان"), prompt: `${lead}\nأي منتج تقصد؟\n${list(ids)}\nقل مثلًا «الأول».` };
  }
  // NONE: say why, and check whether the listing exists but may not be promoted.
  if (resolution.reason === "NO_LISTINGS") return askAll("");
  if (resolution.via === "WINDOW" || resolution.via === "LATEST" || resolution.via === "TITLE") {
    const blocked = await ownListings({ actorId: input.actorId, marketId: input.marketId, statuses: Object.keys(LISTING_STATUS_LABEL) });
    const ineligible = resolveListingReference({ message: input.message, reference, candidates: blocked, now });
    if (ineligible.status === "UNIQUE") {
      const row = blocked.find((item) => item.id === ineligible.id)!;
      return askAll(`«${row.title}» ${LISTING_STATUS_LABEL[row.status] ?? "غير منشور"}، ولا يمكن ترويجه الآن. أعد نشره أولًا، أو اختر منتجًا منشورًا.`);
    }
  }
  const why =
    resolution.via === "WINDOW"
      ? "لم أجد منتجًا منشورًا نشرته في ذلك الوقت."
      : resolution.via === "IN_VIEW"
        ? "لا أرى منتجًا من منتجاتك مفتوحًا في هذه المحادثة."
        : resolution.via === "PREVIOUS_CAMPAIGN"
          ? "لا أجد حملة سابقة لمنتج منشور من منتجاتك."
          : resolution.via === "ORDINAL"
            ? resolution.reason === "GONE"
              ? "المنتج الذي تقصده من القائمة السابقة لم يعد منشورًا، ولن أختار غيره عنك."
              : "لا توجد قائمة منتجات أمامنا الآن لأختار منها بالترتيب."
            : "لم أجد منتجًا منشورًا يطابق كلامك.";
  return askAll(why);
}

/** A live campaign on this listing (pending payment, active or paused): surfaced, never duplicated. */
async function liveCampaignOn(listingId: string) {
  const rows = await db
    .select({ placement: listingPromotions.placementSnapshot, status: listingPromotions.status, expiresAt: listingPromotions.expiresAt })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.listingId, listingId), inArray(listingPromotions.status, ["PENDING_PAYMENT", "ACTIVE", "PAUSED"])));
  return rows;
}

async function conversationRows(conversationId: string): Promise<ConversationMessageRow[]> {
  const rows = await db
    .select({ id: messages.id, actor: messages.actor, createdAt: messages.createdAt, metadata: messages.metadata })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(20);
  return rows.map((row) => ({ id: row.id, actor: row.actor, createdAt: row.createdAt, metadata: (row.metadata ?? null) as Record<string, unknown> | null }));
}

/**
 * D7 concurrency: claims the stop confirmation on the message that asked, in one conditional update.
 * Postgres locks that row and re-checks the condition after a competing update, so of two
 * simultaneous confirmations exactly one sees a row and the other sees none. The record stays where
 * it already lived: no new table, no migration and no new infrastructure.
 */
async function claimPendingStop(input: {
  messageId: string;
  conversationId: string;
  pending: AdsPendingStop;
}): Promise<boolean> {
  const consumed = adsPendingStopConsumed(input.pending);
  const [claimed] = await db
    .update(messages)
    .set({
      metadata: sql`jsonb_set(${messages.metadata}, ${`{${ADS_PENDING_STOP_KEY}}`}, ${JSON.stringify(consumed)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.id, input.messageId),
        eq(messages.conversationId, input.conversationId),
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'campaignId') = ${input.pending.campaignId}`,
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'requestedAt') = ${input.pending.requestedAt}`,
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'consumedAt') IS NULL`,
      ),
    )
    .returning({ id: messages.id });
  return Boolean(claimed);
}

/** Gives the record back when the stop changed nothing, so the seller can answer again. */
async function releasePendingStopClaim(input: {
  messageId: string;
  pending: AdsPendingStop;
  metadataBefore: Record<string, unknown> | null;
}): Promise<void> {
  await db
    .update(messages)
    .set({ metadata: { ...(input.metadataBefore ?? {}), [ADS_PENDING_STOP_KEY]: input.pending } })
    .where(
      and(
        eq(messages.id, input.messageId),
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'campaignId') = ${input.pending.campaignId}`,
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'requestedAt') = ${input.pending.requestedAt}`,
        sql`jsonb_extract_path_text(${messages.metadata}, ${ADS_PENDING_STOP_KEY}, 'consumedAt') IS NOT NULL`,
      ),
    );
}


/** A plain SURFACE answer on the Ads card path (no draft, nothing stored or changed). */
export function adsNoticeTurn(actorId: string, prompt: string, view = "NOTICE") {
  return surfaceTurn({ resultSetId: randomUUID(), resourceIds: [], prompt, query: { kind: "ADS_CAMPAIGN", ownerId: actorId, view } });
}

const surfaceTurn = (input: { resultSetId: string; resourceIds: string[]; prompt: string; query: Record<string, unknown> }) => ({
  tool: "sellerListingManagement",
  version: 1,
  result: {
    kind: "SURFACE" as const,
    surface: "PROMOTION",
    resultSetId: input.resultSetId,
    resourceIds: input.resourceIds,
    query: input.query,
    listings: [] as [],
    prompt: input.prompt,
  },
});

const NO_WALLET = "لا توجد بعد محفظة إعلانات متصلة بحسابك في هذه النسخة، لذلك لا أستطيع أن أؤكد أن رصيدك يكفي. لم يُحسب أي خصم أو حجز.";

/**
 * Active means a placement is delivering now; past means none is. D6: a PAUSED campaign is not
 * active, so it is not listed under the active scope and is not counted as active.
 */
function lifecycleOfCampaign(campaign: CampaignResult): "ACTIVE" | "PAST" {
  return campaignHasActivePlacement(campaign.placements.map((item) => item.status)) ? "ACTIVE" : "PAST";
}

function campaignLine(campaign: CampaignResult, index: number): string {
  const live = lifecycleOfCampaign(campaign) === "ACTIVE";
  const remaining = campaign.placements.map((item) => item.remainingDays).filter((days): days is number => typeof days === "number");
  const days = remaining.length ? ` — متبقٍ ${Math.max(...remaining)} يومًا` : "";
  return `${index + 1}. «${campaign.subjectTitle}» — ${campaign.statusLabel}${days} — ${campaign.totalLabel} — ${campaign.placements.map((item) => item.where).join(" + ")}${live ? "" : " (غير نشطة الآن)"}`;
}

/** Campaign lifecycle: list, read, and stop — through the existing promotion service only. */
async function lifecycleTurn(input: {
  conversationId: string;
  actorId: string;
  market: Market;
  action: AdsConversationAction;
  rows: readonly ConversationMessageRow[];
  state: TaskSessionState | null;
}): Promise<AdsTurnOutcome | null> {
  const { action, actorId, market } = input;
  const query = (extra: Record<string, unknown>) => ({
    kind: "ADS_CAMPAIGN",
    ownerId: actorId,
    ...extra,
  });
  const resultSetId = randomUUID();

  if (action.kind === "LIST_CAMPAIGNS") {
    let campaigns: CampaignResult[] = [];
    try {
      campaigns = await campaignResults(actorId, market);
    } catch {
      campaigns = [];
    }
    const wanted = campaigns.filter((campaign) => {
      const live = lifecycleOfCampaign(campaign) === "ACTIVE";
      return action.scope === "ALL" ? true : action.scope === "ACTIVE" ? live : !live;
    });
    // Promotions bought one by one («إعلان مميز», «VIP») are the seller's campaigns too.
    const singles = (await singlePromotions(actorId, market).catch((): Awaited<ReturnType<typeof singlePromotions>> => [])).filter((item) => {
      const live = ["ACTIVE", "PAUSED", "SCHEDULED", "PENDING_PAYMENT"].includes(item.effectiveStatus);
      return action.scope === "ALL" ? true : action.scope === "ACTIVE" ? live : !live;
    });
    const unpaid = singles.some((item) => item.effectiveStatus === "PENDING_PAYMENT") || wanted.some((campaign) => campaign.status === "PENDING_PAYMENT");
    const singleLines = singles.slice(0, 10).map((item) => {
      const state = { ACTIVE: "نشط", PAUSED: "موقوف مؤقتًا", SCHEDULED: "مجدول", PENDING_PAYMENT: "بانتظار الدفع، لم يُخصم شيء", CANCELLED: "ملغى" }[item.effectiveStatus as string] ?? "انتهى";
      return `• «${item.listingTitle}» — ${item.productTypeLabel} — ${state}${["ACTIVE", "PAUSED"].includes(item.effectiveStatus) ? ` حتى ${item.expiresAt.slice(0, 10)}` : ""} — ${item.priceLabel}`;
    });
    const singleText = [
      ...(singleLines.length ? [wanted.length ? "ترويج إعلاناتك المفردة:" : action.scope === "PAST" ? "ترويجك السابق:" : "ترويج إعلاناتك:", ...singleLines, ""] : []),
      ...(unpaid ? ["لإكمال ما لم يُدفع قل «أكمل دفع الترويج»، ولإزالته قل «ألغِ الترويج غير المدفوع»."] : []),
    ];
    const prompt = !wanted.length && singleLines.length
      ? singleText.join("\n").trim()
      : wanted.length
      ? [
          action.scope === "ACTIVE" ? "هذه حملاتك النشطة الآن:" : action.scope === "PAST" ? "هذه حملاتك السابقة:" : "هذه حملاتك:",
          ...wanted.map((campaign, index) => campaignLine(campaign, index)),
          "",
          ...singleText,
          "لإيقاف حملة قل «أوقف الحملة الأولى». لتفاصيل حملة قل «تفاصيل الحملة الأولى».",
        ].join("\n")
      : action.scope === "PAST"
        ? "لا توجد لديك حملات سابقة في هذا السوق."
        : "لا توجد لديك حملات نشطة الآن. أستطيع تجهيز حملة جديدة من إعلاناتك.";
    return {
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt, query: query({ view: "CAMPAIGN_LIST", scope: action.scope, campaignIds: wanted.map((campaign) => campaign.campaignId) }) }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    };
  }

  if (action.kind === "CAMPAIGN_DETAILS") {
    let campaigns: CampaignResult[] = [];
    try {
      campaigns = await campaignResults(actorId, market);
    } catch {
      campaigns = [];
    }
    const index = action.index ? action.index - 1 : 0;
    const campaign = action.campaignId ? campaigns.find((item) => item.campaignId === action.campaignId) : campaigns[index];
    if (!campaign)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا توجد حملة بهذا الرقم في حسابك. قل «حملاتي» لعرض القائمة.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    const clicks = await clickTotalsForCampaign(campaign.campaignId).catch(() => null);
    const prompt = [
      `حملة «${campaign.subjectTitle}» — ${campaign.statusLabel} (${campaign.totalLabel}).`,
      campaign.paymentNote,
      ...campaign.placements.map((item) => `• ${item.where}: ${item.statusLabel}${item.remainingDays !== null ? ` — متبقٍ ${item.remainingDays} يومًا` : ""} — ظهور ${item.impressions}، تفاعل ${item.engagements}${item.orders === null ? "، الطلبات غير متاحة لهذا الموضع" : `، طلبات ${item.orders}`}`),
      "",
      ...(clicks ? [clickSummaryLine(clicks)] : []),
      "كل الأرقام من أحداث سجلها الخادم فقط.",
    ].join("\n");
    return {
      turn: surfaceTurn({
        resultSetId,
        resourceIds: [],
        prompt,
        query: query({
          view: "CAMPAIGN_DETAILS",
          campaignId: campaign.campaignId,
          ...(clicks ? { clicks: { measured: clicks.measured, qualified: clicks.qualified, rejected: clicks.rejected } } : {}),
        }),
      }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    };
  }

  const campaigns = await campaignResults(actorId, market).catch(() => [] as CampaignResult[]);

  if (action.kind === "STOP_CAMPAIGN") {
    // The seller is asked about a campaign that is running now, not about the newest past one.
    // «أوقف هذا الإعلان» in a conversation means the campaign authorised in this conversation first.
    const here = new Set(
      (
        await db
          .select({ id: promotionCampaigns.id })
          .from(promotionCampaigns)
          .where(and(eq(promotionCampaigns.sellerId, actorId), eq(promotionCampaigns.conversationId, input.conversationId), notBirdCampaign()))
      ).map((row) => row.id),
    );
    const running = campaigns.filter((candidate) => lifecycleOfCampaign(candidate) === "ACTIVE");
    // PR-A1c: «أوقف الحملة الثانية» names the position in «اعرض حملاتي» (every campaign, newest first).
    const named = action.index ? campaigns[action.index - 1] : undefined;
    const campaign = action.index ? (named && lifecycleOfCampaign(named) === "ACTIVE" ? named : undefined) : running.find((candidate) => here.has(candidate.campaignId)) ?? running[0];
    if (!campaign)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا توجد حملة نشطة لك لأوقفها. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    const pending = adsPendingStopFor({
      conversationId: input.conversationId,
      campaignId: campaign.campaignId,
      title: campaign.subjectTitle,
    });
    // What a stop now would put back: the whole days left of a fixed price sold with that term
    // (item 6, 2026-12-18), and the unspent part of a click budget. The stop itself posts it.
    const returnable = await stopReturnPreview(actorId, campaign.campaignId).catch(() => 0);
    const returnNote = returnable > 0 ? `ويعود إلى رصيد محفظة الإعلانات ما لم يُستخدم منها: ${moneyOf(returnable, market)} لو أوقفتها الآن` : "ولا يعود أي مبلغ إلى رصيدك";
    return {
      turn: surfaceTurn({
        resultSetId,
        resourceIds: [],
        prompt: `سأوقف حملة «${campaign.subjectTitle}» (${campaign.statusLabel}). هذا يوقف ظهورها فورًا، ${returnNote}. قل «نعم أوقفها» للتأكيد، أو «لا» للإبقاء عليها.`,
        query: query({ view: "CAMPAIGN_STOP_CONFIRM", campaignId: campaign.campaignId }),
      }),
      taskSession: null,
      pendingStop: pending,
      card: null,
      refusal: null,
    };
  }

  if (action.kind === "PAUSE_CAMPAIGN" || action.kind === "RESUME_CAMPAIGN") {
    const pause = action.kind === "PAUSE_CAMPAIGN";
    const answer = (prompt: string, campaignId?: string) => ({
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt, query: query({ view: "CAMPAIGN_LIST", ...(campaignId ? { campaignId } : {}) }) }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    });
    let campaigns: CampaignResult[] = [];
    try {
      campaigns = await campaignResults(actorId, market);
    } catch {
      campaigns = [];
    }
    const wanted = pause ? "ACTIVE" : "PAUSED";
    const hasWanted = (candidate: CampaignResult) => candidate.placements.some((item) => item.status === wanted);
    const campaign = action.index ? campaigns[action.index - 1] : campaigns.find(hasWanted);
    if (!campaign)
      return answer(
        action.index
          ? `لا توجد حملة بالرقم ${action.index} في قائمة حملاتك. قل «اعرض حملاتي» لترى الأرقام. لم يتغير شيء.`
          : pause
            ? "لا توجد حملة نشطة لك لأوقفها مؤقتًا. لم يتغير شيء."
            : "لا توجد حملة موقوفة مؤقتًا لأستأنفها. لم يتغير شيء.",
      );
    if (campaign.subjectKind !== "LISTING")
      return answer(`إيقاف حملة المتجر مؤقتًا غير متاح بعد. تستطيع إيقافها نهائيًا بقول «أوقف الحملة». لم يتغير شيء.`, campaign.campaignId);
    // Through the existing promotion service only: it checks ownership, market, term and eligibility.
    const placements = await db
      .select({ id: listingPromotions.id })
      .from(listingPromotions)
      .where(and(eq(listingPromotions.campaignId, campaign.campaignId), eq(listingPromotions.sellerId, actorId), eq(listingPromotions.marketId, market.id)));
    let changed = 0;
    let refusal: string | null = null;
    for (const placement of placements) {
      try {
        const result = await changePromotion({ actorId, market, promotionId: placement.id, action: pause ? "PAUSE" : "RESUME" });
        if (result.changed) changed += 1;
      } catch (error) {
        refusal ??= error instanceof Error ? error.message : null;
      }
    }
    if (!changed)
      return answer(
        refusal && !hasWanted(campaign)
          ? `حملة «${campaign.subjectTitle}» ${pause ? "ليست نشطة الآن" : "ليست موقوفة مؤقتًا"}. لم يتغير شيء.`
          : refusal
            ? `${refusal} لم يتغير شيء.`
            : `حملة «${campaign.subjectTitle}» ${pause ? "موقوفة مؤقتًا بالفعل" : "نشطة بالفعل"}. لم يتغير شيء.`,
        campaign.campaignId,
      );
    return answer(
      pause
        ? `أوقفت حملة «${campaign.subjectTitle}» مؤقتًا. توقف ظهورها فورًا، ومدتها الأصلية مستمرة ولا تُمدد عند الاستئناف. قل «استأنف الحملة» لإعادتها.`
        : `استأنفت حملة «${campaign.subjectTitle}» ضمن مدتها الأصلية دون تمديد.`,
      campaign.campaignId,
    );
  }

  if (action.kind === "CANCEL_STOP") {
    return {
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "تمام، لم أوقف أي حملة. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    };
  }

  if (action.kind === "CONFIRM_STOP") {
    // D7: the confirmation must be this conversation's, for that campaign, recent, and unused.
    const lookup = adsPendingStopFromMessages(input.rows, { conversationId: input.conversationId });
    if (lookup.status === "CONSUMED")
      return {
        turn: surfaceTurn({
          resultSetId,
          resourceIds: [],
          prompt: `استُخدم تأكيد إيقاف حملة «${lookup.pending.title}» من قبل؛ لم يتغير شيء. قل «أوقف الحملة» من جديد إن أردت طلبًا جديدًا.`,
          query: query({ view: "CAMPAIGN_LIST" }),
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "STOP_CONFIRMATION_ALREADY_USED",
      };
    if (lookup.status === "EXPIRED")
      return {
        turn: surfaceTurn({
          resultSetId,
          resourceIds: [],
          prompt: `انتهت صلاحية طلب إيقاف حملة «${lookup.pending.title}»؛ لم يتغير شيء. قل «أوقف الحملة» من جديد لأسألك مرة أخرى.`,
          query: query({ view: "CAMPAIGN_LIST" }),
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "STOP_CONFIRMATION_EXPIRED",
      };
    if (lookup.status === "NONE")
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا يوجد طلب إيقاف معلّق. قل «أوقف الحملة» أولًا. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    const pending = lookup.pending;
    // The campaign is read again as this seller's own: a stranger's campaign id never resolves.
    let owned: CampaignResult | undefined;
    try {
      [owned] = await campaignResults(actorId, market, pending.campaignId);
    } catch {
      owned = undefined;
    }
    if (!owned)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "هذه الحملة ليست في حسابك. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "CAMPAIGN_NOT_OWNED",
      };
    // D7: the confirmation is claimed before any row changes. A request that loses the claim
    // stops nothing and says so; it never reports a stop it did not make.
    const claimed = await claimPendingStop({
      messageId: lookup.messageId,
      conversationId: input.conversationId,
      pending,
    });
    if (!claimed)
      return {
        turn: surfaceTurn({
          resultSetId,
          resourceIds: [],
          prompt: `استُخدم تأكيد إيقاف حملة «${pending.title}» من قبل؛ لم يتغير شيء. قل «أوقف الحملة» من جديد إن أردت طلبًا جديدًا.`,
          query: query({ view: "CAMPAIGN_LIST" }),
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "STOP_CONFIRMATION_ALREADY_USED",
      };
    const askRow = input.rows.find((row) => row.id === lookup.messageId);
    const listings = await db
      .select({ id: listingPromotions.id, status: listingPromotions.status })
      .from(listingPromotions)
      .where(and(eq(listingPromotions.campaignId, owned.campaignId), eq(listingPromotions.sellerId, actorId)));
    const stopped: string[] = [];
    const kept: string[] = [];
    let returnedMinor = 0;
    for (const row of listings) {
      if (row.status !== "ACTIVE" && row.status !== "PAUSED") {
        kept.push(row.status === "CANCELLED" ? "أحد المواضع ملغى بالفعل" : "أحد المواضع انتهى");
        continue;
      }
      const outcome = await changePromotion({ actorId, market, promotionId: row.id, action: "CANCEL" });
      // Only the server's own answer counts as success.
      if (outcome.changed) stopped.push(row.id);
      else kept.push("لم يتغير أحد المواضع");
      returnedMinor += outcome.returnedMinor;
    }
    // A store campaign's placements are its own store_promotions rows. They are stopped in one
    // conditional statement that names the seller and the campaign, so no other row can move.
    let storeStopped: string[] = [];
    let storeStopFailed = false;
    try {
      const storeStop = await stopStorePlacementsWithRefund({ actorId, market, campaignId: owned.campaignId });
      storeStopped = storeStop.ids;
      returnedMinor += storeStop.refundedMinor;
    } catch {
      storeStopFailed = true;
    }
    const stoppedCount = stopped.length + storeStopped.length;
    if (!stoppedCount && askRow)
      // D7: a stop that changed nothing spends nothing; the seller may confirm again. Without the
      // original row the claim stays in place: a spent confirmation is safer than a rewritten one.
      await releasePendingStopClaim({ messageId: lookup.messageId, pending, metadataBefore: askRow.metadata }).catch(() => undefined);
    const recheck = await campaignResults(actorId, market, owned.campaignId).catch(() => [] as CampaignResult[]);
    const status = recheck[0]?.statusLabel ?? owned.statusLabel;
    const prompt = [
      stoppedCount ? `أوقفت ${stoppedCount} ${stoppedCount === 1 ? "موضعًا" : "مواضع"} من حملة «${owned.subjectTitle}».` : "لم يتغير شيء.",
      ...(storeStopFailed ? ["لم أتمكن من إيقاف مواضع المتجر في هذه الحملة؛ بقيت كما هي."] : []),
      ...kept,
      `حالة الحملة الآن كما يسجلها الخادم: ${status}.`,
      ...(stoppedCount ? [returnedMinor > 0 ? `عاد إلى رصيد محفظة الإعلانات ${moneyOf(returnedMinor, market)} (لا تنتقل أموال حقيقية).` : "لم يعد أي مبلغ إلى رصيدك."] : []),
    ]
      .filter(Boolean)
      .join("\n");
    return {
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt, query: query({ view: "CAMPAIGN_STOPPED", campaignId: owned.campaignId, stoppedIds: [...stopped, ...storeStopped] }) }),
      taskSession: null,
      // D7: a stop that changed a placement consumes its confirmation; a stop that changed
      // nothing writes no record, so the pending request is not spent by a failure.
      pendingStop: adsPendingStopAfterStop({ pending, stoppedCount }),
      card: null,
      refusal: null,
    };
  }

  return null;
}

// ─── Card continuity and extension (2026-12-16) ─────────────────────────────────────────────────

const EXTENSION_TTL_MS = 30 * 60 * 1000;

/** `priceMinor` is the amount quoted to the seller; «موافق» authorises that amount and no other. */
type PendingExtension = { listingId: string; productId: string; days: number; key: string; priceMinor: number };

/** The renewal the newest assistant message quoted to this seller and is waiting for «موافق». */
function pendingExtension(conversationId: string, actorId: string, rows: readonly ConversationMessageRow[]): PendingExtension | null {
  const newest = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).find((row) => row.actor === "ASSISTANT");
  const record = (newest?.metadata?.adsPendingExtension ?? null) as Record<string, unknown> | null;
  if (!record || record.conversationId !== conversationId || record.ownerId !== actorId) return null;
  const askedAt = Date.parse(String(record.askedAt));
  if (!Number.isFinite(askedAt) || Date.now() - askedAt > EXTENSION_TTL_MS) return null;
  if (typeof record.listingId !== "string" || typeof record.productId !== "string" || typeof record.key !== "string" || typeof record.days !== "number" || typeof record.priceMinor !== "number") return null;
  return { listingId: record.listingId, productId: record.productId, days: record.days, key: record.key, priceMinor: record.priceMinor };
}

/** The seller's own recent listing campaigns, newest first, with the conversation each was bought in. */
async function recentCampaigns(actorId: string, marketId: string) {
  const rows = await db
    .select({
      promotionId: listingPromotions.id,
      campaignId: listingPromotions.campaignId,
      listingId: listingPromotions.listingId,
      placement: listingPromotions.placementSnapshot,
      status: listingPromotions.status,
      expiresAt: listingPromotions.expiresAt,
      startsAt: listingPromotions.startsAt,
      durationDaysSnapshot: listingPromotions.durationDaysSnapshot,
      budgetMinor: listingPromotions.budgetMinor,
      spentMinor: listingPromotions.spentMinor,
      unitChargeMinor: listingPromotions.unitChargeMinorSnapshot,
      idempotencyKey: listingPromotions.idempotencyKey,
      data: offers.data,
      conversationId: promotionCampaigns.conversationId,
    })
    .from(listingPromotions)
    .innerJoin(offers, eq(offers.id, listingPromotions.listingId))
    .leftJoin(promotionCampaigns, eq(promotionCampaigns.id, listingPromotions.campaignId))
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.marketId, marketId), inArray(listingPromotions.status, ["ACTIVE", "PAUSED", "EXPIRED", "CANCELLED"])))
    .orderBy(desc(listingPromotions.createdAt), desc(listingPromotions.id))
    .limit(24);
  const now = Date.now();
  // One line per listing and placement: its newest campaign.
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      const key = `${row.listingId}:${row.placement}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((row) => ({ ...row, live: (row.status === "ACTIVE" || row.status === "PAUSED") && row.expiresAt.getTime() > now, title: typeof row.data?.title === "string" ? row.data.title : "إعلان" }));
}

type RecentCampaign = Awaited<ReturnType<typeof recentCampaigns>>[number];

/**
 * Which campaign «الحملة السابقة» / «هذه الحملة» means, read from the server: one the sentence names
 * by its product, then the one this conversation's draft paid for, then the newest bought in this
 * conversation, then the seller's only one. Several and no name: ask.
 */
function campaignMeant(input: { campaigns: RecentCampaign[]; conversationId: string; draftId?: string; message: string }): { status: "ONE"; campaign: RecentCampaign } | { status: "NONE" } | { status: "AMBIGUOUS" } {
  const { campaigns } = input;
  if (!campaigns.length) return { status: "NONE" };
  const text = normalizeAdsSentence(input.message);
  const named = campaigns.filter((item) => {
    const title = normalizeAdsSentence(item.title);
    return title.length >= 3 && text.includes(title);
  });
  if (named.length === 1) return { status: "ONE", campaign: named[0]! };
  const fromDraft = input.draftId ? campaigns.find((item) => item.idempotencyKey === `ads-wallet:${input.draftId}`) : undefined;
  if (fromDraft) return { status: "ONE", campaign: fromDraft };
  const here = campaigns.find((item) => item.conversationId === input.conversationId);
  if (here) return { status: "ONE", campaign: here };
  if (campaigns.length === 1) return { status: "ONE", campaign: campaigns[0]! };
  return { status: "AMBIGUOUS" };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

function noticeOutcome(actorId: string, prompt: string, view: string, extra: Record<string, unknown> = {}, refusal: string | null = null): AdsTurnOutcome {
  return {
    turn: surfaceTurn({ resultSetId: randomUUID(), resourceIds: [], prompt, query: { kind: "ADS_CAMPAIGN", ownerId: actorId, view, ...extra } }),
    taskSession: null,
    pendingStop: null,
    card: null,
    refusal,
  };
}

/**
 * «مدّد الحملة السابقة» / «زد ميزانية الحملة» / «جدّد الحملة». A fixed-price campaign's window is
 * fixed once it starts (a database rule: a new purchase is a new campaign), so a live campaign is
 * not stretched: the seller is told when it ends and how to renew it then. An ended or stopped
 * campaign is renewed as a new paid period on the same product and placement, with nothing re-entered.
 */
async function extensionQuoteTurn(input: { conversationId: string; actorId: string; market: Market; message: string; days?: number; draftId?: string; budget?: boolean; amount?: number }): Promise<AdsTurnOutcome> {
  const campaigns = await recentCampaigns(input.actorId, input.market.id);
  const meant = campaignMeant({ campaigns, conversationId: input.conversationId, draftId: input.draftId, message: input.message });
  const where = (placement: string) => AD_PLACEMENT_LABELS[placement as keyof typeof AD_PLACEMENT_LABELS] ?? placement;
  if (meant.status === "NONE")
    return noticeOutcome(input.actorId, "لا توجد لديك حملة سابقة لأجددها. أستطيع تجهيز حملة جديدة لأي منتج من منتجاتك. لم يُخصم شيء.", "EXTEND_NONE", {}, "NO_CAMPAIGN");
  if (meant.status === "AMBIGUOUS")
    return noticeOutcome(
      input.actorId,
      [
        "أي حملة تقصد؟",
        ...campaigns.map((item, index) => `${index + 1}. «${item.title}» على ${where(item.placement)} ${item.live ? `قائمة حتى ${day(item.expiresAt)}` : "انتهت"}`),
        `قل مثلًا: «جدّد حملة ${campaigns[0]!.title} أسبوعًا». لم يُخصم شيء.`,
      ].join("\n"),
      "EXTEND_PICK",
      { promotionIds: campaigns.map((item) => item.promotionId) },
      "AMBIGUOUS_CAMPAIGN",
    );
  const campaign = meant.campaign;
  // More budget for a live per-click campaign (2026-12-18). A fixed-price campaign has no budget to
  // raise; it is answered as before (its window is fixed, renew it when it ends).
  if (input.budget && campaign.live && campaign.budgetMinor != null && campaign.unitChargeMinor != null)
    return raiseQuoteTurn({ ...input, campaign: { ...campaign, budgetMinor: campaign.budgetMinor, unitChargeMinor: campaign.unitChargeMinor } });
  const periods = (await adsCatalogRows(input.market.id)).filter((row) => row.placement === campaign.placement && row.pricingUnit === "PERIOD" && row.available).sort((a, b) => a.durationDays - b.durationDays);
  const money = (minor: number) => `${(minor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${input.market.currencyCode}`;
  const choices = periods.map((row) => `${row.durationDays} يومًا بـ${money(row.priceMinor)}`).join("، ");
  if (campaign.live)
    return noticeOutcome(
      input.actorId,
      [
        `حملة «${campaign.title}» على ${where(campaign.placement)} قائمة حتى ${day(campaign.expiresAt)}.`,
        "مدة الحملة القائمة ثابتة بعد بدئها، فلا أمددها ولا أكرر الموضع نفسه الآن، ولم يُخصم شيء.",
        `عند انتهائها قل «جدّد الحملة» وأجهز التجديد بالمنتج والموضع نفسيهما دون إعادة أي اختيار${choices ? ` (المتاح: ${choices})` : ""}. وإن أردت ظهورًا أكثر الآن أستطيع إضافة موضع آخر للمنتج نفسه.`,
      ].join("\n"),
      "EXTEND_LIVE",
      { promotionId: campaign.promotionId, expiresAt: campaign.expiresAt.toISOString() },
      "LIVE_WINDOW_FIXED",
    );
  if (!periods.length)
    return noticeOutcome(input.actorId, `موضع «${where(campaign.placement)}» لا يُباع بمدة ثابتة الآن، فلا أجدد هذه الحملة. لم يُخصم شيء.`, "EXTEND_REFUSED", { promotionId: campaign.promotionId }, "NOT_FIXED_PRICE");
  // One question at a time: without a duration, ask for it and list what the catalog sells.
  if (!input.days)
    return noticeOutcome(
      input.actorId,
      `حملة «${campaign.title}» على ${where(campaign.placement)} انتهت. لكم يوم تريد تجديدها؟ المتاح من الكتالوج: ${choices}. قل مثلًا «جدّد الحملة أسبوعًا».`,
      "EXTEND_DAYS",
      { promotionId: campaign.promotionId },
    );
  const period = periods.find((row) => row.durationDays === input.days);
  if (!period)
    return noticeOutcome(input.actorId, `لا يبيع الكتالوج ${input.days} يومًا على ${where(campaign.placement)}. المتاح: ${choices}. لم يُخصم شيء.`, "EXTEND_DAYS", { promotionId: campaign.promotionId }, "DURATION_NOT_SOLD");
  const wallet = await readAdWallet(input.actorId, input.market).catch(() => null);
  // A wallet that cannot be read is not a wallet that is short: say so, and quote nothing to approve.
  if (wallet?.status !== "AVAILABLE")
    return noticeOutcome(
      input.actorId,
      `تجديد حملة «${campaign.title}» لمدة ${daysLabel(period.durationDays)} بسعر ${money(period.priceMinor)}، لكني لا أستطيع قراءة رصيد محفظة الإعلانات الآن، فلا أطلب موافقتك على الخصم. لم يُخصم شيء، وجرّب لاحقًا.`,
      "EXTEND_REFUSED",
      { promotionId: campaign.promotionId },
      "WALLET_UNAVAILABLE",
    );
  const available = wallet.availableMinor;
  const enough = available >= period.priceMinor;
  const key = `renew-${campaign.promotionId}-${randomUUID()}`;
  const prompt = [
    `تجديد حملة «${campaign.title}» على ${where(campaign.placement)} لمدة ${daysLabel(period.durationDays)}، تبدأ عند موافقتك.`,
    `السعر من كتالوج السوق: ${money(period.priceMinor)}. المنتج والموضع كما في الحملة السابقة، دون إعادة أي اختيار.`,
    ...[await walletRefundTerm(period.productId)].filter((line): line is string => !!line),
    enough ? walletCopy(`رصيد المحفظة التجريبي يكفي (المتاح ${money(available)}). قل «موافق» لأخصم المبلغ وأبدأ الحملة.`) : `الرصيد لا يكفي: ينقص ${money(period.priceMinor - available)}. لم يُخصم شيء.`,
  ].join("\n");
  return noticeOutcome(
    input.actorId,
    prompt,
    "EXTEND_REVIEW",
    {
      promotionId: campaign.promotionId,
      productId: period.productId,
      days: period.durationDays,
      priceMinor: period.priceMinor,
      ...(enough
        ? { adsPendingExtension: { conversationId: input.conversationId, ownerId: input.actorId, listingId: campaign.listingId, productId: period.productId, days: period.durationDays, priceMinor: period.priceMinor, key, askedAt: new Date().toISOString() } }
        : {}),
    },
    enough ? null : "INSUFFICIENT",
  );
}

type PendingRaise = { promotionId: string; amountMinor: number; budgetMinor: number; key: string };

/** The budget raise the newest assistant message quoted to this seller and is waiting for «موافق». */
function pendingRaise(conversationId: string, actorId: string, rows: readonly ConversationMessageRow[]): PendingRaise | null {
  const newest = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).find((row) => row.actor === "ASSISTANT");
  const record = (newest?.metadata?.adsPendingRaise ?? null) as Record<string, unknown> | null;
  if (!record || record.conversationId !== conversationId || record.ownerId !== actorId) return null;
  const askedAt = Date.parse(String(record.askedAt));
  if (!Number.isFinite(askedAt) || Date.now() - askedAt > EXTENSION_TTL_MS) return null;
  if (typeof record.promotionId !== "string" || typeof record.key !== "string" || typeof record.amountMinor !== "number" || typeof record.budgetMinor !== "number") return null;
  return { promotionId: record.promotionId, amountMinor: record.amountMinor, budgetMinor: record.budgetMinor, key: record.key };
}

/**
 * «زد ميزانية حملتي 3 دنانير» on a live per-click campaign: with no sum, name the budget and what was
 * spent and ask how much; with a sum, quote the new total, how the raise is spread over the days left,
 * the unchanged click price and the wallet. Nothing is reserved until «موافق».
 */
async function raiseQuoteTurn(input: {
  conversationId: string;
  actorId: string;
  market: Market;
  amount?: number;
  campaign: RecentCampaign & { budgetMinor: number; unitChargeMinor: number };
}): Promise<AdsTurnOutcome> {
  const { campaign } = input;
  const where = AD_PLACEMENT_LABELS[campaign.placement as keyof typeof AD_PLACEMENT_LABELS] ?? campaign.placement;
  const money = (minor: number) => `${(minor / 10 ** input.market.minorUnitScale).toLocaleString("en-US", { maximumFractionDigits: input.market.minorUnitScale })} ${input.market.currencyCode}`;
  const daysLeft = campaignDaysLeft(campaign, new Date());
  if (input.amount === undefined)
    return noticeOutcome(
      input.actorId,
      [
        `حملة «${campaign.title}» على ${where} تعمل بميزانية ${money(campaign.budgetMinor)} (صُرف منها ${money(campaign.spentMinor)}) حتى ${day(campaign.expiresAt)}.`,
        `كم تريد أن تضيف إلى ميزانيتها؟ قل مثلًا «زد ميزانية حملتي 3 دنانير». لم يُخصم شيء.`,
      ].join("\n"),
      "RAISE_AMOUNT",
      { promotionId: campaign.promotionId },
    );
  const amountMinor = Math.round(input.amount * 10 ** input.market.minorUnitScale);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < campaign.unitChargeMinor)
    return noticeOutcome(input.actorId, `المبلغ المضاف يجب ألا يقل عن سعر نقرة واحدة (${money(campaign.unitChargeMinor)}). لم يُخصم شيء.`, "RAISE_REFUSED", { promotionId: campaign.promotionId }, "AMOUNT_INVALID");
  const wallet = await readAdWallet(input.actorId, input.market).catch(() => null);
  if (wallet?.status !== "AVAILABLE")
    return noticeOutcome(
      input.actorId,
      `زيادة ميزانية حملة «${campaign.title}» بـ${money(amountMinor)}، لكني لا أستطيع قراءة رصيد محفظة الإعلانات الآن، فلا أطلب موافقتك على الحجز. لم يُخصم شيء، وجرّب لاحقًا.`,
      "RAISE_REFUSED",
      { promotionId: campaign.promotionId },
      "WALLET_UNAVAILABLE",
    );
  const enough = wallet.availableMinor >= amountMinor;
  const dailyAdd = Math.floor(amountMinor / Math.max(1, daysLeft));
  const key = `raise-${campaign.promotionId}-${randomUUID()}`;
  const prompt = [
    `إضافة ${money(amountMinor)} إلى ميزانية حملة «${campaign.title}» على ${where}: تصبح الميزانية ${money(campaign.budgetMinor + amountMinor)}.`,
    `تُوزَّع الإضافة على ما بقي من الحملة (${daysLeft} أيام)، أي ${money(dailyAdd)} أكثر لكل يوم، وما لا يُصرف منها يعود إلى رصيدك عند انتهاء الحملة أو إيقافها. سعر النقرة يبقى ${money(campaign.unitChargeMinor)}.`,
    enough
      ? walletCopy(`رصيد المحفظة التجريبي يكفي (المتاح ${money(wallet.availableMinor)}). قل «موافق» لأحجز المبلغ.`)
      : `الرصيد لا يكفي: ينقص ${money(amountMinor - wallet.availableMinor)}. لم يُخصم شيء.`,
  ].join("\n");
  return noticeOutcome(
    input.actorId,
    prompt,
    "RAISE_REVIEW",
    {
      promotionId: campaign.promotionId,
      amountMinor,
      ...(enough
        ? { adsPendingRaise: { conversationId: input.conversationId, ownerId: input.actorId, promotionId: campaign.promotionId, amountMinor, budgetMinor: campaign.budgetMinor, key, askedAt: new Date().toISOString() } }
        : {}),
    },
    enough ? null : "INSUFFICIENT",
  );
}

/** The seller's «موافق» to a quoted raise: one idempotent reserve from the wallet. */
async function raiseApprovalTurn(input: { conversationId: string; actorId: string; market: Market; pending: PendingRaise }): Promise<AdsTurnOutcome> {
  const result = await raiseCampaignBudgetFromWallet({
    actorId: input.actorId,
    market: input.market,
    promotionId: input.pending.promotionId,
    amountMinor: input.pending.amountMinor,
    idempotencyKey: input.pending.key,
    expectedBudgetMinor: input.pending.budgetMinor,
  });
  const money = (minor: number) => `${(minor / 10 ** input.market.minorUnitScale).toLocaleString("en-US", { maximumFractionDigits: input.market.minorUnitScale })} ${input.market.currencyCode}`;
  if (result.status === "REFUSED")
    return noticeOutcome(
      input.actorId,
      result.code === "BUDGET_CHANGED" ? `${result.message} قل «زد ميزانية حملتي» مع المبلغ لأعرضها عليك من جديد.` : result.message,
      "RAISE_REFUSED",
      { code: result.code },
      result.code,
    );
  const prompt = result.created
    ? walletCopy(`بموافقتك حجزتُ ${money(result.amountMinor)} إضافية من رصيدك التجريبي (لا تنتقل أموال حقيقية). ميزانية الحملة الآن ${money(result.budgetMinor)}، والمتاح في محفظتك ${money(result.availableMinor)}.`)
    : ["هذه الزيادة حُجزت من قبل بالموافقة نفسها؛ لم أحجز مرة ثانية.", replayStateNote(result.campaignStatus)].filter(Boolean).join(" ");
  return noticeOutcome(input.actorId, prompt, "RAISED", { promotionId: result.promotionId });
}

/** The seller's «موافق» to a quoted renewal: one idempotent wallet payment for a new period. */
async function extensionApprovalTurn(input: { conversationId: string; actorId: string; market: Market; pending: PendingExtension }): Promise<AdsTurnOutcome> {
  const result = await payCampaignFromWallet({
    actorId: input.actorId,
    market: input.market,
    listingId: input.pending.listingId,
    productId: input.pending.productId,
    idempotencyKey: input.pending.key,
    conversationId: input.conversationId,
    expectedAmountMinor: input.pending.priceMinor,
  });
  const money = (minor: number) => `${(minor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${input.market.currencyCode}`;
  if (result.status === "REFUSED")
    return noticeOutcome(
      input.actorId,
      result.code === "PRICE_CHANGED" ? `${result.message} قل «جدّد الحملة» لأعرض عليك التجديد بالسعر الجديد.` : result.message,
      "EXTEND_REFUSED",
      { code: result.code },
      result.code,
    );
  const prompt = result.created
    ? walletCopy(`بموافقتك خصمتُ ${money(result.amountMinor)} من رصيدك التجريبي (لا تنتقل أموال حقيقية) وجدّدتُ الحملة ${input.pending.days} يومًا. المتاح الآن ${money(result.availableMinor)}.`)
    : ["هذا التجديد تم من قبل بالموافقة نفسها؛ لم أخصم مرة ثانية.", replayStateNote(result.campaignStatus)].filter(Boolean).join(" ");
  return noticeOutcome(input.actorId, prompt, "EXTENDED", { promotionId: result.promotionId, campaignId: result.campaignId });
}

/** A replayed payment names the campaign's state now when it is no longer live, so a retry never
 * tells the seller that a paused, cancelled or ended campaign is running. */
const REPLAY_STATE_AR: Record<string, string> = {
  PAUSED: "الحملة الآن موقوفة مؤقتًا، ولا تظهر حتى تستأنفها.",
  CANCELLED: "الحملة الآن ملغاة ولا تظهر.",
  EXPIRED: "الحملة الآن منتهية ولا تظهر.",
  BUDGET_EXHAUSTED: "الحملة الآن استنفدت ميزانيتها ولا تظهر.",
  PAYMENT_FAILED: "الحملة الآن متوقفة لتعذّر الدفع ولا تظهر.",
};
function replayStateNote(status: string | undefined): string | null {
  return status ? REPLAY_STATE_AR[status] ?? null : null;
}

/** «أخفِ بطاقة الحملة»: the card leaves the conversation; the campaign, its draft and its money stay. */
async function hideCardTurn(input: { conversationId: string; actorId: string; restored: ReturnType<typeof restoreAdsTurn> }): Promise<AdsTurnOutcome | null> {
  if (!input.restored) {
    const [linked] = await db
      .select({ id: promotionCampaigns.id })
      .from(promotionCampaigns)
      .where(and(eq(promotionCampaigns.sellerId, input.actorId), eq(promotionCampaigns.conversationId, input.conversationId), notBirdCampaign()))
      .limit(1);
    // No campaign card of this seller in this conversation: another card's hide is not ours.
    if (!linked) return null;
  }
  const taskSession = input.restored ? serializeTaskSession(input.restored.state) : null;
  return {
    turn: surfaceTurn({
      resultSetId: randomUUID(),
      resourceIds: [],
      prompt: "أخفيتُ بطاقة الحملة من المحادثة. الحملة نفسها لم تتغير ولم تُحذف، ولم يُخصم شيء. قل «أعد بطاقة حملتي» لتعود بآخر حالة على الخادم.",
      query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "CARD_HIDDEN", ...(taskSession ? { taskSession } : {}) },
    }),
    taskSession,
    pendingStop: null,
    card: null,
    refusal: null,
  };
}

/**
 * One conversational Ads turn. Returns null when the sentence is not an Ads campaign sentence, so
 * the rest of the conversation keeps its own routing.
 */
export async function adsCampaignConversationTurn(input: {
  conversationId: string;
  actorId: string;
  market: Market;
  message: string;
  /**
   * P1: a choice the caller already read from the sentence (a legacy path's intent routed here), and
   * the seller's own listing it named. Ownership is still re-read from the database below.
   */
  forced?: AdsConversationAction;
  subjectId?: string;
}): Promise<AdsTurnOutcome | null> {
  let action = input.forced ?? adsCampaignAction(input.message);
  let pickedSubjectId: string | undefined;
  const rows = await conversationRows(input.conversationId);
  const restored = restoreAdsTurn({ conversationId: input.conversationId, rows });
  // «اعرض البطاقة», «أخفِ البطاقة», «جدد» or «renew» with no campaign word are Ads sentences only in a
  // conversation that already holds this seller's campaign; anywhere else (a bank card, a reward
  // card, «renew my passport») they keep their own routing and no Ads notice answers them.
  if (
    !input.forced &&
    action &&
    (action.kind === "SHOW_CARD" || action.kind === "HIDE_CARD" || action.kind === "EXTEND") &&
    !/(?:حمل|اعلان|ترويج|campaign|\bads?\b)/iu.test(normalizeAdsSentence(input.message)) &&
    !restored
  ) {
    const [linked] = await db
      .select({ id: promotionCampaigns.id })
      .from(promotionCampaigns)
      .where(and(eq(promotionCampaigns.sellerId, input.actorId), eq(promotionCampaigns.conversationId, input.conversationId), notBirdCampaign()))
      .limit(1);
    if (!linked && !pendingExtension(input.conversationId, input.actorId, rows)) action = null;
  }
  // The answer to «أي منتج تقصد؟»: «الثاني» or the product's name opens the campaign for it. Only
  // a choice list this conversation showed this seller, as its latest answer, is answered this way.
  if (!action) {
    const pending = await pendingSubjectPick(input.conversationId, input.actorId, rows);
    if (pending) {
      const pick = await resolveListingForCampaign({ conversationId: input.conversationId, actorId: input.actorId, marketId: input.market.id, message: input.message });
      if (pick.status === "CHOSEN" && pick.via !== "ONLY_ONE") {
        action = { kind: "OPEN", campaignType: "PRODUCT" };
        pickedSubjectId = pick.id;
      }
    }
  }
  // «موافق» right after a quoted extension authorises that extension, and nothing else.
  if (action && (action.kind === "APPROVE" || (action.kind === "CONFIRM_STOP" && /(?:موافق|وافق|اعتمد|نعم|اكيد|تمام)/u.test(normalizeAdsSentence(input.message))))) {
    const extension = pendingExtension(input.conversationId, input.actorId, rows);
    // The renewal quote is the newest assistant message, so this «موافق» answers it and not an older stop.
    if (extension && adsPendingStopFromMessages(rows, { conversationId: input.conversationId }).status !== "PENDING")
      return extensionApprovalTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, pending: extension });
    const raise = pendingRaise(input.conversationId, input.actorId, rows);
    if (raise && adsPendingStopFromMessages(rows, { conversationId: input.conversationId }).status !== "PENDING")
      return raiseApprovalTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, pending: raise });
  }
  if (action?.kind === "EXTEND")
    return extensionQuoteTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, message: input.message, days: action.days, draftId: restored?.draft.draftId, budget: action.budget === true, amount: action.amount });
  if (action?.kind === "HIDE_CARD") return hideCardTurn({ conversationId: input.conversationId, actorId: input.actorId, restored });
  let showCard = false;
  if (action?.kind === "SHOW_CARD") {
    if (restored) {
      // The card is rebuilt from the stored draft and the server's own rows, never from the old card.
      action = { kind: "RESUME_DRAFT" };
      showCard = true;
    } else {
      const [linked] = await db
        .select({ id: promotionCampaigns.id })
        .from(promotionCampaigns)
        .where(and(eq(promotionCampaigns.sellerId, input.actorId), eq(promotionCampaigns.marketId, input.market.id), eq(promotionCampaigns.conversationId, input.conversationId), notBirdCampaign()))
        .orderBy(desc(promotionCampaigns.createdAt))
        .limit(1);
      const [latest] = linked
        ? [linked]
        : await db
            .select({ id: promotionCampaigns.id })
            .from(promotionCampaigns)
            .where(and(eq(promotionCampaigns.sellerId, input.actorId), eq(promotionCampaigns.marketId, input.market.id), notBirdCampaign()))
            .orderBy(desc(promotionCampaigns.createdAt))
            .limit(1);
      if (!latest) return noticeOutcome(input.actorId, "لا توجد لديك حملة لأعرض بطاقتها. أستطيع تجهيز حملة جديدة لأي منتج من منتجاتك.", "NO_CAMPAIGN", {}, "NO_CAMPAIGN");
      return lifecycleTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, action: { kind: "CAMPAIGN_DETAILS", campaignId: latest.id }, rows, state: null });
    }
  }
  // A slot, a duration or a budget question is an Ads turn only inside a campaign this
  // conversation already holds: outside it, the rest of the conversation keeps its routing.
  // An approval word is an Ads approval only inside a campaign this conversation already holds;
  // elsewhere it belongs to a negotiation, a deal or another review.
  if (!restored && action && ["SLOT", "DAYS", "BUDGET", "APPROVE", "PAY_PROVIDER"].includes(action.kind)) return null;
  // «موافق» alone is both a stop confirmation and an approval word. With no stop pending and a
  // campaign draft open in this conversation, it is the seller authorising that draft.
  if (
    action?.kind === "CONFIRM_STOP" &&
    restored &&
    /(?:موافق|وافق|اعتمد)/u.test(normalizeAdsSentence(input.message)) &&
    adsPendingStopFromMessages(rows, { conversationId: input.conversationId }).status === "NONE"
  )
    action = { kind: "APPROVE" };
  // A bare yes/no answers a stop question only when one is pending in this conversation.
  if (
    action &&
    (action.kind === "CONFIRM_STOP" || action.kind === "CANCEL_STOP") &&
    adsPendingStopFromMessages(rows, { conversationId: input.conversationId }).status === "NONE"
  )
    return null;
  const lifecycle = ["LIST_CAMPAIGNS", "CAMPAIGN_DETAILS", "STOP_CAMPAIGN", "PAUSE_CAMPAIGN", "RESUME_CAMPAIGN", "CONFIRM_STOP", "CANCEL_STOP"].includes(action?.kind ?? "");
  if (lifecycle && action) {
    // «نعم» (and the other confirm/cancel words) are shared with the promotion review flow.
    // Defer to the promotion turn only when a commerce promotion review is pending in this
    // conversation; otherwise the Ads stop flow keeps its own «no pending stop» answer.
    if (action.kind === "CONFIRM_STOP" || action.kind === "CANCEL_STOP") {
      const sets = await db.select({ query: aiResultSets.query }).from(aiResultSets).where(eq(aiResultSets.conversationId, input.conversationId)).orderBy(desc(aiResultSets.createdAt)).limit(1);
      const latestQuery = (sets[0]?.query ?? null) as { kind?: unknown; ownerId?: unknown; action?: unknown; status?: unknown } | null;
      const hasPendingCommerceReview =
        latestQuery?.kind === "COMMERCE" &&
        latestQuery?.ownerId === input.actorId &&
        Boolean(latestQuery?.action) &&
        (latestQuery?.status ?? "PENDING") === "PENDING";
      if (hasPendingCommerceReview) return null;
    }
    return lifecycleTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, action, rows, state: restored?.state ?? null });
  }
  // One shared shelf, four shapes: a sentence that names a shelf type is a campaign sentence even
  // when it carries no other choice, and it sets the slot and the subject kind together.
  const shelfNamed = shelfPlacementNamed(input.message);
  if (!action && !restored && !shelfNamed) return null;
  if (!action && restored && !shelfNamed) {
    // A sentence that names no change and no task: let the other handlers answer it; the draft stays.
    return null;
  }
  const resolved: AdsConversationAction = action ?? { kind: "OPEN", campaignType: "PRODUCT" };
  // While the older CampaignBuilder is on, a store sentence keeps its store plan there (HERO/SIDEBAR
  // options and commerce analytics) unless the seller named a shelf shape. With it off (PR-A1a),
  // this card serves the store too: store placements, catalog price, wallet payment.

  const catalog = await adsCatalogRows(input.market.id);
  if (!catalog.length) {
    return {
      turn: surfaceTurn({
        resultSetId: randomUUID(),
        resourceIds: [],
        prompt: "لا توجد مواضع إعلانية مفعّلة في سوقك حاليًا. لم أحسب أي سعر ولم أجهز حملة.",
        query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "NO_CATALOG" },
      }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: "NO_CATALOG",
    };
  }

  let draft: CampaignDraft = restored?.draft ?? emptyCampaignDraft(`ads-${randomUUID()}`);
  const note: string[] = [];
  if (shelfNamed) draft = applyDraftChoice(draft, { kind: "SHELF_TYPE", placement: shelfNamed }).draft;

  if (resolved.kind === "RESUME_DRAFT") {
    // «كمل الإعلان» with no campaign in progress is the seller's listing draft, not an ad: it is
    // left to the rest of the conversation. Only a sentence that names a campaign is answered here.
    if (!restored && !/حمل[ةه]|الترويج/u.test(input.message)) return null;
    if (!restored) {
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: [],
          prompt: "لا توجد حملة كنا نجهزها في هذه المحادثة. قل «أريد أن أروج بضاعتي» لنبدأ واحدة.",
          query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "NO_DRAFT" },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "NO_DRAFT",
      };
    }
    note.push(showCard ? "هذه بطاقة حملتك من جديد، بآخر حالة محفوظة على الخادم." : "هذه هي الحملة التي كنا نجهزها، باختياراتك المحفوظة.");
  }

  if (resolved.kind === "OPEN") {
    // A named shelf shape already set the type and the subject kind; it is not overwritten here.
    if (!shelfNamed) draft = applyDraftChoice(draft, { kind: "TYPE", campaignType: resolved.campaignType }).draft;
    // «روّج لهذا المنتج في الواجهة الرئيسية لمدة أسبوع»: the spot and the time said with the product count.
    const said = stripListingReferenceText(normalizeAdsSentence(input.message));
    const slotSaid = shelfNamed ? null : adsSlotIn(said);
    const daysSaid = slotSaid ? adsDaysIn(said) : null;
    const placementSaid = slotSaid && SLOT_CATALOG_PLACEMENT[slotSaid];
    if (slotSaid && placementSaid && subjectMayUsePlacement(placementSaid, resolved.campaignType === "STORE" ? "STORE" : "LISTING")) {
      draft = applyDraftChoice(draft, { kind: "SLOT", slot: slotSaid }).draft;
      if (daysSaid) draft = applyDraftChoice(draft, { kind: "DAYS", days: daysSaid }).draft;
    }
    const kind = shelfNamed ? SHELF_PROFILES[shelfNamed].subject : resolved.campaignType === "STORE" ? "STORE" : "LISTING";
    let subjectId = input.subjectId ?? pickedSubjectId ?? null;
    if (!subjectId && kind === "LISTING") {
      // Scenarios A–C: «المنتج الذي نشرته قبل يومين», «هالمنتج», «نفس المنتج السابق» are resolved
      // over the seller's own published listings; a sentence that names none keeps the draft's.
      const pick = await resolveListingForCampaign({ conversationId: input.conversationId, actorId: input.actorId, marketId: input.market.id, message: input.message });
      if (pick.status === "CHOSEN") subjectId = pick.id;
      else if (pick.status === "ASK")
        return {
          turn: surfaceTurn({
            resultSetId: randomUUID(),
            resourceIds: pick.ids,
            prompt: pick.prompt,
            query: {
              kind: "ADS_CAMPAIGN",
              ownerId: input.actorId,
              view: "SUBJECT_PICK",
              subjectIds: pick.ids,
              campaignType: "PRODUCT",
              adsSubjectPick: subjectPickRecord({ conversationId: input.conversationId, actorId: input.actorId, ids: pick.ids, campaignType: "PRODUCT" }),
            },
          }),
          taskSession: null,
          pendingStop: null,
          card: null,
          refusal: null,
        };
      else if (pick.status === "NONE")
        return {
          turn: surfaceTurn({ resultSetId: randomUUID(), resourceIds: [], prompt: pick.prompt, query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "NO_SUBJECT" } }),
          taskSession: null,
          pendingStop: null,
          card: null,
          refusal: "NO_SUBJECT",
        };
      else subjectId = draft.subjectId ?? null;
    } else if (!subjectId) subjectId = draft.subjectId ?? null;
    const owned = await ownSubject({ actorId: input.actorId, marketId: input.market.id, kind, subjectId });
    if (!owned.others.length)
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: [],
          prompt:
            kind === "STORE"
              ? "لا يوجد لديك متجر منشور في هذا السوق. أنشئ متجرك وانشره أولًا، أو قل «أريد أن أروج بضاعتي» لترويج منتج."
              : "لا توجد لديك إعلانات منشورة في هذا السوق. انشر إعلانك أولًا، ثم أجهز حملته.",
          query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "NO_SUBJECT" },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "NO_SUBJECT",
      };
    if (!owned.subject) {
      // «كم سعر الترويج؟» before a subject: the price depends on the subject and placement, so the
      // question is still asked, led by the lowest price in the market's approved catalog.
      const startingAt = ASKS_PRICE.test(normalizeAdsSentence(input.message)) ? await lowestCatalogPrice(input.market, kind) : null;
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: owned.others.map((item) => item.id),
          prompt: `${startingAt ? `أسعار الترويج تبدأ من ${startingAt} حسب الموضع والمدة. ` : ""}أي ${kind === "STORE" ? "متجر" : "إعلان"} تريد ترويجه؟\n${owned.others.map((item, index) => `${index + 1}. «${item.title}»`).join("\n")}\nقل مثلًا «الأول».`,
          query: {
            kind: "ADS_CAMPAIGN",
            ownerId: input.actorId,
            view: "SUBJECT_PICK",
            subjectIds: owned.others.map((item) => item.id),
            campaignType: kind === "STORE" ? "STORE" : "PRODUCT",
            adsSubjectPick: subjectPickRecord({ conversationId: input.conversationId, actorId: input.actorId, ids: owned.others.map((item) => item.id), campaignType: kind === "STORE" ? "STORE" : "PRODUCT" }),
          },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
        unnamedSubject: kind === "LISTING" && !startingAt && !shelfNamed && !draft.slot && !promotedOfferIntent(input.message),
      };
    }
    draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: owned.subject.id, subjectTitle: owned.subject.title }).draft;
    if (owned.subject.kind === "LISTING") {
      // PR-A7: «روّج عرض الجملة على …» promotes an offer the listing already holds. One that does not
      // exist (or a discount that ended) is refused here, before any price or payment.
      const askedOffer = promotedOfferIntent(input.message);
      if (askedOffer) {
        const [row] = await db.select({ unitPriceMinor: offers.unitPriceMinor, pricingMode: offers.pricingMode, data: offers.data }).from(offers).where(eq(offers.id, owned.subject.id));
        if (!row || !listingPromotedOffer(row, input.market, askedOffer))
          return noticeOutcome(input.actorId, missingOfferMessage(askedOffer, owned.subject.title), "OFFER_MISSING", { code: "OFFER_MISSING" }, missingOfferMessage(askedOffer, owned.subject.title));
      }
      // An existing campaign on this product is shown, never silently duplicated.
      const live = await liveCampaignOn(owned.subject.id);
      if (live.length)
        note.push(
          `«${owned.subject.title}» عليه حملة ${live.map((row) => `${row.status === "ACTIVE" ? "نشطة" : row.status === "PAUSED" ? "موقوفة مؤقتًا" : "بانتظار الدفع"} في «${AD_PLACEMENT_LABELS[row.placement as keyof typeof AD_PLACEMENT_LABELS] ?? row.placement}» حتى ${row.expiresAt.toISOString().slice(0, 10)}`).join("، ")}. لن أنشئ حملة مكررة على الموضع نفسه؛ قل «تفاصيل الحملة» لرؤيتها.`,
        );
    }
  }

  if (resolved.kind === "SLOT") {
    draft = applyDraftChoice(draft, { kind: "SLOT", slot: resolved.slot }).draft;
    const days = adsDaysIn(stripListingReferenceText(normalizeAdsSentence(input.message)));
    if (days) draft = applyDraftChoice(draft, { kind: "DAYS", days }).draft;
  }
  if (resolved.kind === "DAYS") {
    draft = applyDraftChoice(draft, { kind: "DAYS", days: resolved.days }).draft;
  }

  // A slot named before the type is still the seller's slot: keep it, and keep every other choice.
  if (!draft.subjectId) {
    const kind = draft.campaignType === "STORE" ? "STORE" : "LISTING";
    const owned = await ownSubject({ actorId: input.actorId, marketId: input.market.id, kind });
    if (owned.subject) draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: owned.subject.id, subjectTitle: owned.subject.title }).draft;
    else if (owned.others.length > 1) {
      // Still no product chosen: the one missing answer is asked again, never guessed, and no
      // campaign is prepared or priced for a product the seller did not pick.
      const ids = owned.others.slice(0, 8).map((item) => item.id);
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: ids,
          prompt: `قبل ذلك: أي ${kind === "STORE" ? "متجر" : "منتج"} تريد ترويجه؟\n${owned.others.slice(0, 8).map((item, index) => `${index + 1}. «${item.title}»`).join("\n")}\nقل مثلًا «الأول».`,
          query: {
            kind: "ADS_CAMPAIGN",
            ownerId: input.actorId,
            view: "SUBJECT_PICK",
            subjectIds: ids,
            campaignType: kind === "STORE" ? "STORE" : "PRODUCT",
            adsSubjectPick: subjectPickRecord({ conversationId: input.conversationId, actorId: input.actorId, ids, campaignType: kind === "STORE" ? "STORE" : "PRODUCT" }),
          },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    }
  }
  // The rule VIP and featured use: a listing that cannot be promoted now gets the reason and what to
  // do, before any placement, price or payment is prepared for it.
  if (draft.subjectId && draft.campaignType !== "STORE") {
    const refused = await promotionRefusalLine(input.actorId, input.market, draft.subjectId).catch(() => null);
    if (refused) {
      const others = (await promotableListings(input.actorId, input.market).catch(() => [])).slice(0, 8);
      const ids = others.map((item) => item.id);
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: ids,
          prompt: others.length ? `${refused}\nلم أختر غيره. إن أردت منتجًا آخر:\n${others.map((item, index) => `${index + 1}. «${item.title}»`).join("\n")}\nقل مثلًا «الأول».` : refused,
          query: {
            kind: "ADS_CAMPAIGN",
            ownerId: input.actorId,
            view: others.length ? "SUBJECT_PICK" : "NO_SUBJECT",
            ...(others.length ? { subjectIds: ids, campaignType: "PRODUCT", adsSubjectPick: subjectPickRecord({ conversationId: input.conversationId, actorId: input.actorId, ids, campaignType: "PRODUCT" }) } : {}),
          },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "NO_SUBJECT",
      };
    }
  }
  const slotSuggested = !draft.slot;
  if (!draft.slot) {
    const preferred: AdSlot[] = ["MAIN", "SIDEBAR", "TOP_BAR"];
    const subjectKind = draft.campaignType === "STORE" ? "STORE" : "LISTING";
    const configured = preferred.find((slot) => {
      const placement = SLOT_CATALOG_PLACEMENT[slot];
      // D2: a default slot is never one this subject may not buy (a store never defaults to TOP_BAR).
      if (!placement || !subjectMayUsePlacement(placement, subjectKind)) return false;
      return catalog.some((row) => row.placement === placement && row.available);
    });
    if (configured) draft = applyDraftChoice(draft, { kind: "SLOT", slot: configured }).draft;
  }
  // PR-A1c (gap G1): a ready plan on the first turn. With a slot and no duration yet, the shortest
  // duration the approved catalog sells for that slot is preset, said as a suggestion the seller can
  // change. The price still comes from the catalog row for that duration; nothing is bought here.
  // The same when the seller moves to a spot that does not sell the duration they had.
  const daysNamed = adsDaysIn(stripListingReferenceText(normalizeAdsSentence(input.message))) !== null;
  if (draft.slot && draft.subjectId && (draft.days === null || (resolved.kind === "SLOT" && !daysNamed))) {
    const placement = draft.slot === "SHELF" ? (draft.shelfPlacement ?? null) : SLOT_CATALOG_PLACEMENT[draft.slot];
    const rows = catalog.filter((row) => row.placement === placement && row.available);
    const periods = rows.filter((row) => row.pricingUnit === "PERIOD" && !row.perClickMinor).map((row) => row.durationDays);
    const byDay = rows.find((row) => row.pricingUnit === "DAY" || Boolean(row.perClickMinor));
    const suggested = draft.days !== null && (byDay || !periods.length || periods.includes(draft.days))
      ? null
      : periods.length
      ? Math.min(...periods)
      : byDay
        ? Math.min(Math.max(7, byDay.minDays ?? 1), byDay.maxDays ?? 7)
        : null;
    if (suggested) {
      draft = applyDraftChoice(draft, { kind: "DAYS", days: suggested }).draft;
      note.push(`اقترحت مدة ${suggested} أيام في «${SLOT_LABELS[draft.slot!]}». قل مثلًا «اجعلها 14 يومًا» أو «الشريط الجانبي» لتغييرها.`);
    }
  }

  const quote: CampaignQuote = quoteCampaignDraft({ draft, catalog, wallet: await adsWalletSnapshot(input.actorId, input.market) });
  const actor: TaskActor = {
    actorId: input.actorId,
    role: "SELLER",
    ownsListing: Boolean(draft.subjectId) && (await ownSubject({ actorId: input.actorId, marketId: input.market.id, kind: draft.campaignType === "STORE" ? "STORE" : "LISTING", subjectId: draft.subjectId })).subject !== null,
  };
  // Creative rules and moderation (lib/ads): a campaign is prepared only for a creative that passes
  // the content rules, and a prepared campaign waits for a reviewer before it may serve.
  const preparing = resolved.kind === "PREPARE" || resolved.kind === "APPROVE" || resolved.kind === "PAY_PROVIDER";
  let review: { state: string; servable: boolean } | null = null;
  if (preparing && quote.status === "QUOTED" && draft.subjectId && draft.campaignType !== "STORE") {
    const gate = await gateCampaignCreative({
      campaignId: draft.draftId,
      advertiserId: input.actorId,
      marketId: input.market.id,
      listingId: draft.subjectId,
      slot: draft.slot,
    });
    if (gate && !gate.ok) {
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: [draft.subjectId],
          prompt: `لم أجهز الحملة: ${gate.message} عدّل إعلانك ثم قل «جهّز الإعلان». لم يتغير أي شيء.`,
          query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "REFUSED", code: "CREATIVE_INVALID", issues: gate.issues.map((issue) => ({ field: issue.field, code: issue.code })) },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: "CREATIVE_INVALID",
      };
    }
    if (gate?.ok) {
      // The record is stored, not only computed: serving reads it, and only a reviewer can move it
      // to APPROVED. A listing with a record is not shown until then.
      // With DINAR_AUTO_REVIEW the word filter is that reviewer; anything it doubts waits as before.
      const decided = await approveCleanCreative(input.market.id, draft.subjectId, gate.review);
      await recordCreativeSubmission({ listingId: draft.subjectId, advertiserId: input.actorId, review: decided });
      review = { state: decided.state, servable: mayServe(decided) };
    }
  }
  const turn = applyAdsCampaignTurn({
    conversationId: input.conversationId,
    state: restored?.state ?? null,
    actor,
    draft,
    quote,
    prepare: preparing,
    // «ادفع بالبطاقة» is the seller's authorisation too, for the provider page instead of the wallet.
    approve: resolved.kind === "APPROVE" || resolved.kind === "PAY_PROVIDER",
  });
  const card = adsSellerCard({ draft, quote, turn });
  // PR-A7: the offer the sponsored card will carry, from the listing's own server terms (never stored).
  if (draft.subjectId && draft.campaignType !== "STORE") {
    const [row] = await db.select({ unitPriceMinor: offers.unitPriceMinor, pricingMode: offers.pricingMode, data: offers.data }).from(offers).where(eq(offers.id, draft.subjectId));
    card.offer = row ? listingPromotedOffer(row, input.market, promotedOfferIntent(input.message)) ?? listingPromotedOffer(row, input.market) : null;
  }
  const resultSetId = randomUUID();
  const resourceIds = draft.subjectId ? [draft.subjectId] : [];

  if (turn.refusal) {
    return {
      turn: surfaceTurn({
        resultSetId,
        resourceIds,
        prompt: `${turn.refusal.message} لم يتغير أي شيء.`,
        query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "REFUSED", code: turn.refusal.code },
      }),
      // A refused turn stores no new state: the conversation keeps exactly what it had.
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: turn.refusal.code,
    };
  }

  const lines: string[] = [...note];
  // Merchant authorisation («وافقت»/«فعّل») pays the quoted fixed price from the sandbox wallet, in
  // one idempotent transaction keyed by this draft. A creative still waits for its reviewer: payment
  // never approves a creative, and a listing under review is not shown by any placement.
  let walletPayment: Awaited<ReturnType<typeof payCampaignFromWallet>> | null = null;
  const storeDraft = draft.campaignType === "STORE";
  if (
    resolved.kind === "APPROVE" &&
    quote.status === "QUOTED" &&
    quote.budget.status === "SUFFICIENT" &&
    draft.subjectId &&
    quote.lines.length === 1 &&
    storeDraft &&
    // A store card is built by the server from the store's name and its own product photo; the
    // owner writes no creative, so there is no creative record to wait for (2026-12-18).
    !quote.lines[0]!.perClickMinor
  ) {
    walletPayment = await payStoreCampaignFromWallet({
      actorId: input.actorId,
      market: input.market,
      businessId: draft.subjectId,
      productId: quote.lines[0]!.productId,
      idempotencyKey: draft.draftId,
      conversationId: input.conversationId,
      ...(restored?.shownTotalMinor != null ? { expectedAmountMinor: restored.shownTotalMinor } : {}),
    });
  } else if (
    resolved.kind === "APPROVE" &&
    quote.status === "QUOTED" &&
    quote.budget.status === "SUFFICIENT" &&
    draft.subjectId &&
    !storeDraft &&
    quote.lines.length === 1 &&
    // Payment only after the creative is on record for a reviewer, so a paid campaign can never
    // serve unreviewed.
    review !== null
  ) {
    walletPayment = await payCampaignFromWallet({
      actorId: input.actorId,
      market: input.market,
      listingId: draft.subjectId,
      productId: quote.lines[0]!.productId,
      idempotencyKey: draft.draftId,
      conversationId: input.conversationId,
      ...(quote.lines[0]!.perClickMinor ? { days: quote.lines[0]!.days } : {}),
      // The total the seller was shown before this «موافق»; a different total today is asked again.
      ...(restored?.shownTotalMinor != null ? { expectedAmountMinor: restored.shownTotalMinor } : {}),
    });
  }
  // PR-A3: the provider page for a fixed-price listing campaign, through the existing promotion
  // checkout (startCampaignCheckout): the provider is the one the market's policy names, so it can be
  // swapped without touching this card. The campaign stays PENDING_PAYMENT until the provider's signed
  // confirmation; a payment for a listing that became ineligible meanwhile never starts it.
  let providerCheckout: { url: string; promotionId: string; providerKey: string; providerName: string; amountLabel: string; created: boolean } | null = null;
  let providerRefusal: string | null = null;
  const providerAvailability = quote.status === "QUOTED" ? await promotionPaymentAvailability(input.market).catch(() => null) : null;
  // One fixed-price placement: the seller can pay it with the provider, a store as well as a listing.
  const payable = Boolean(providerAvailability?.available && quote.status === "QUOTED" && draft.subjectId && quote.lines.length === 1 && !quote.lines[0]!.perClickMinor);
  // With no wallet to approve a charge from, the approval itself opens the payment form.
  const paysNow = resolved.kind === "PAY_PROVIDER" || (resolved.kind === "APPROVE" && payable && quote.status === "QUOTED" && quote.budget.status === "WALLET_UNAVAILABLE");
  if (paysNow) {
    if (quote.status !== "QUOTED" || !draft.subjectId || quote.lines.length !== 1) providerRefusal = null;
    else if (quote.lines[0]!.perClickMinor) providerRefusal = "حملة الدفع لكل نقرة تُحجز ميزانيتها من محفظة الإعلانات فقط. قل «وافقت» للدفع من المحفظة.";
    else if (!providerAvailability?.available) providerRefusal = `${providerAvailability?.reason ?? "الدفع عبر بوابة الدفع غير متاح الآن"}. تستطيع الدفع من محفظة الإعلانات بقول «وافقت».`;
    else if (review === null && !storeDraft) providerRefusal = "لم يُسجّل الإعلان للمراجعة بعد، فلم أفتح صفحة الدفع.";
    else {
      try {
        // The page opens one promotion campaign (the same record the wallet path keeps), so the
        // paid campaign is listed in «حملاتي», paused, resumed and stopped by number like any other.
        // Its single placement is priced by the campaign quote; a different server price than the
        // card showed is refused, never charged.
        const subject = storeDraft ? { kind: "STORE" as const, businessId: draft.subjectId } : { kind: "LISTING" as const, listingId: draft.subjectId };
        const items = [{ productId: quote.lines[0]!.productId, days: quote.lines[0]!.days ?? draft.days ?? undefined }];
        const campaignQuote = await quoteCampaign({ actorId: input.actorId, market: input.market, subject, items });
        if (campaignQuote.totalMinor !== quote.totalMinor) throw new Error("تغيّر سعر الموضع منذ عرض البطاقة؛ راجع السعر الجديد قبل الدفع.");
        const checkout = await startCampaignCheckout({
          actorId: input.actorId,
          market: input.market,
          subject,
          items,
          quoteKey: campaignQuote.quoteKey,
          // One page per draft: a repeated «ادفع بالبطاقة» returns the same pending campaign and page.
          idempotencyKey: `ads-card:${draft.draftId}`,
        });
        providerCheckout = {
          url: checkout.checkoutUrl,
          promotionId: checkout.campaignId,
          providerKey: providerAvailability?.available ? providerAvailability.providerKey : "",
          providerName: checkout.providerName,
          amountLabel: checkout.amountLabel,
          created: checkout.created,
        };
      } catch (error) {
        providerRefusal = error instanceof Error ? error.message : "تعذر فتح صفحة الدفع";
      }
    }
  }
  if (quote.status === "QUOTED") {
    lines.push(
      `حملة ${card.title}${draft.subjectTitle ? ` لـ«${draft.subjectTitle}»` : ""}: ${card.slot.label ?? "موضع غير محدد"} لمدة ${daysLabel(draft.days!)}.`,
      ...(card.offer ? [`يظهر في الإعلان الممول العرض المحفوظ على منتجك: ${card.offer.label}.${card.offer.kind === "DISCOUNT" ? " يختفي العرض من الإعلان عند انتهاء الخصم." : ""}`] : []),
      ...(quote.lines[0]?.perClickMinor
        ? [
            `تُدفع لكل نقرة مؤهلة ${moneyOf(quote.lines[0].perClickMinor, input.market)} من كتالوج السوق، وأحجز من محفظتك ميزانية ${moneyOf(quote.lines[0].unitPriceMinor, input.market)} لكل يوم، أي ${moneyOf(quote.totalMinor, input.market)} لـ${draft.days} يومًا.`,
            "لا يُخصم من المحجوز إلا النقرة المؤهلة: النقرات غير الصالحة ونقراتك أنت لا تُحسب، ولا يتجاوز الصرف ميزانية اليوم، والمتبقي يعود لرصيدك عند انتهاء المدة أو إيقاف الحملة.",
          ]
        : [
            `السعر من كتالوج السوق: ${(quote.totalMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${quote.currencyCode}.`,
            ...[await walletRefundTerm(quote.lines[0]?.productId)].filter((line): line is string => !!line),
          ]),
    );
    // Before the seller authorises: which season a seasonal run covers, and whether the category's
    // single sponsorship is free. The paying transaction checks both again under a lock.
    const placement = quote.lines[0]?.placement;
    if (placement === "SEASONAL") {
      const season = seasonForRun(input.market.id, new Date(), draft.days ?? 0);
      const next = season ? [] : upcomingSeasons(input.market.id, new Date(), 2);
      lines.push(
        season
          ? `هذه المدة تغطي موسم «${season.labelAr}».${season.approximate ? " موعد هذا الموسم تقريبي حتى يُعتمد." : ""}`
          : `لا يوجد موسم في هذه المدة، فلن تُباع الحملة الموسمية الآن.${next.length ? ` المواسم القادمة: ${next.map((item) => `${item.labelAr} (${item.startsOn})`).join("، ")}.` : ""}`,
      );
    }
    if (placement === "CATEGORY_SPONSORSHIP" && draft.subjectId) {
      const holder = await categorySponsorFor(input.market.id, draft.subjectId, draft.days ?? 0);
      if (holder) lines.push(`رعاية فئة هذا المنتج محجوزة حتى ${holder.toISOString().slice(0, 10)}، والرعاية لمعلن واحد في الوقت نفسه.`);
      else lines.push("فئة هذا المنتج متاحة للرعاية في هذه المدة، ولمعلن واحد فقط.");
    }
    lines.push(quote.budget.status === "WALLET_UNAVAILABLE" ? (payable ? "اضغط زر الدفع في البطاقة لتدفع بنموذج آمن داخلها. لا يُخصم شيء قبل ذلك." : NO_WALLET) : quote.budget.status === "SUFFICIENT" ? "رصيد المحفظة يكفي هذه الحملة." : `الرصيد لا يكفي: ينقص ${(quote.budget.shortfallMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${quote.currencyCode}.`);
  } else {
    lines.push(quote.message);
    if (quote.missing.length) lines.push(`ينقص: ${quote.missing.map((key) => ({ campaignType: "نوع الحملة", subjectId: "العنصر", slot: "الموضع", days: "المدة", productIds: "المنتجات" })[key] ?? key).join("، ")}.`);
  }
  if (payable) {
    card.allowedActions.push("PAY_PROVIDER");
    card.payment = { ...card.payment, message: "الدفع بنموذج آمن داخل البطاقة، وتبدأ الحملة بعد تأكيد الدفع." };
  }
  if (!payable) lines.push(
    card.state === "READY_FOR_OWNER_APPROVAL"
      ? `${card.payment.message} الحملة جاهزة لموافقتك، لكنها لن تبدأ: تفعيل الحملات يحتاج تأكيد دفع موقّع.`
      : card.state === "AWAITING_PAYMENT_INTEGRATION"
        ? "لم تُفعّل الحملة. الدفع والتفعيل غير مفعّلين في هذه النسخة."
        : "لم تُجهّز الحملة بعد. قل «جهّز الإعلان» بعد اكتمال الاختيارات.",
  );
  lines.push(
    "يمكنك تغيير الموضع أو المدة في أي وقت دون إعادة بقية الاختيارات.",
  );
  // The recorded review is told to the seller: a creative that passed the content rules still waits
  // for a reviewer, so nothing is shown to anyone until it is approved.
  if (review && !review.servable) lines.push("الإعلان اجتاز قواعد المحتوى، وسيُراجَع قبل أن يظهر لأي أحد.");
  if (walletPayment) {
    const amount = (minor: number) => `${(minor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${input.market.currencyCode}`;
    lines.length = note.length;
    if (walletPayment.status === "PAID") {
      card.payment = {
        ...card.payment,
        state: "WALLET_CHARGED",
        availableMinor: walletPayment.availableMinor,
        shortfallMinor: 0,
        message: walletCopy("دُفعت من رصيد المحفظة التجريبي بموافقتك. لا تنتقل أموال حقيقية في هذه النسخة."),
      };
      lines.push(
        walletPayment.created
          ? walletPayment.perClickMinor
            ? walletCopy(`بموافقتك حجزتُ ${amount(walletPayment.amountMinor)} من رصيدك التجريبي ميزانيةً للنقرات (لا تنتقل أموال حقيقية). يُخصم منها ${amount(walletPayment.perClickMinor)} لكل نقرة مؤهلة فقط. المتاح الآن ${amount(walletPayment.availableMinor)}.`)
            : walletCopy(`بموافقتك خصمتُ ${amount(walletPayment.amountMinor)} من رصيدك التجريبي (لا تنتقل أموال حقيقية). المتاح الآن ${amount(walletPayment.availableMinor)}.${walletPayment.season ? ` الحملة تغطي موسم «${walletPayment.season.labelAr}».` : ""}`)
          : "هذه الحملة مدفوعة من قبل بالموافقة نفسها؛ لم أخصم مرة ثانية.",
        `حملة «${draft.subjectTitle ?? (storeDraft ? "متجرك" : "منتجك")}» على ${card.slot.label ?? "الموضع المختار"} لمدة ${daysLabel(draft.days!)} مسجّلة على الخادم.`,
        (!walletPayment.created && replayStateNote(walletPayment.campaignStatus)) ||
          (review && !review.servable ? "تبدأ بالظهور بعد موافقة المراجع على الإعلان." : "تظهر بشارة «ممول» في موضعها فقط."),
      );
    } else lines.push(walletPayment.code === "PRICE_CHANGED" ? `${walletPayment.message} قل «موافق» إن أردت الحملة بالسعر الجديد.` : walletPayment.message);
  }

  if (providerCheckout) {
    lines.length = note.length;
    card.payment = {
      ...card.payment,
      provider: { key: providerCheckout.providerKey, displayName: providerCheckout.providerName, mode: card.payment.provider?.mode ?? "LIVE" },
      state: "AWAITING_PROVIDER",
      message: "بانتظار تأكيد مزود الدفع. لم تُفعّل الحملة بعد.",
      checkoutUrl: providerCheckout.url,
    };
    lines.push(
      `نموذج الدفع عبر ${providerCheckout.providerName} في البطاقة لحملة «${draft.subjectTitle ?? (storeDraft ? "متجرك" : "منتجك")}» على ${card.slot.label ?? "الموضع المختار"} لمدة ${daysLabel(draft.days!)}. المبلغ: ${providerCheckout.amountLabel}.`,
      "لم يُخصم شيء بعد. تبدأ الحملة فقط بعد أن يؤكد مزود الدفع الدفع، ولا تُجدّد تلقائيًا.",
      review && !review.servable ? "وتظهر بعد موافقة المراجع على الإعلان." : "تظهر بشارة «ممول» في موضعها فقط.",
    );
  } else if (paysNow && providerRefusal) {
    lines.push(`${providerRefusal} لم يُخصم أي مبلغ.`);
  } else if (
    resolved.kind === "APPROVE" &&
    !walletPayment &&
    quote.status === "QUOTED" &&
    quote.budget.status !== "SUFFICIENT" &&
    providerAvailability?.available &&
    !quote.lines[0]?.perClickMinor
  ) {
    lines.push(`رصيد المحفظة لا يكفي. تستطيع الدفع في صفحة ${providerAvailability.displayName} بقول «ادفع بالبطاقة».`);
  }

  // A draft this conversation already paid for is shown as what the server holds: paid, with its
  // live status and end date. A rebuilt card never asks again for an authorisation already given.
  if (!walletPayment && draft.draftId) {
    const paid = await paidCampaignForDraft(input.actorId, draft.draftId).catch(() => null);
    if (paid) {
      const live = paid.status === "ACTIVE" && paid.expiresAt.getTime() > Date.now();
      const byProvider = "byProvider" in paid;
      card.allowedActions = card.allowedActions.filter((name) => name !== "PAY_PROVIDER");
      card.payment = { ...card.payment, state: byProvider ? "VERIFIED" : "WALLET_CHARGED", shortfallMinor: 0, message: byProvider ? "تم الدفع. لا تحتاج إلى الدفع مرة ثانية." : walletCopy("دُفعت من رصيد المحفظة التجريبي بموافقتك. لا تنتقل أموال حقيقية في هذه النسخة.") };
      lines.length = note.length;
      lines.push(
        `حملة «${draft.subjectTitle ?? "منتجك"}» على ${card.slot.label ?? "الموضع المختار"} مدفوعة ومسجّلة على الخادم.`,
        live ? `حالتها الآن: قائمة حتى ${paid.expiresAt.toISOString().slice(0, 10)}.` : paid.status === "CANCELLED" ? "حالتها الآن: موقوفة." : "حالتها الآن: انتهت مدتها.",
        review && !review.servable ? "تبدأ بالظهور بعد موافقة المراجع على الإعلان." : "تظهر بشارة «ممول» في موضعها فقط.",
        live ? "لإيقافها قل «أوقف الحملة». مدتها ثابتة بعد بدئها، وعند انتهائها قل «جدّد الحملة»." : "لتجديدها بالمنتج والموضع نفسيهما قل «جدّد الحملة أسبوعًا».",
      );
    }
  }

  return {
    turn: surfaceTurn({
      resultSetId,
      resourceIds,
      prompt: lines.join("\n"),
      query: {
        kind: "ADS_CAMPAIGN",
        ownerId: input.actorId,
        view: "BUILDER",
        taskId: turn.taskId,
        stage: turn.stage,
        campaignState: turn.campaignState,
        card,
        ...(review ? { creativeReview: review } : {}),
        ...(walletPayment ? { walletPayment } : {}),
        ...(providerCheckout ? { providerCheckout } : {}),
        // The route stores this beside the assistant message; the next turn restores from it.
        taskSession: serializeTaskSession(turn.state),
      },
    }),
    taskSession: serializeTaskSession(turn.state),
    pendingStop: null,
    card,
    slotSuggested,
    refusal: null,
  };
}

/** The task id a card envelope may carry, read from the stored turn only. */
export function taskIdForCard(query: Record<string, unknown> | null | undefined): string | undefined {
  const taskId = query?.taskId;
  return typeof taskId === "string" && /^[A-Za-z0-9:_-]{4,80}$/.test(taskId) ? taskId : undefined;
}

/** Read-only: when the single sponsorship of this listing's category is held for the run, until when. */
async function categorySponsorFor(marketId: string, listingId: string, days: number): Promise<Date | null> {
  const [offer] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
  const categoryId = (offer?.data as { categoryId?: unknown } | undefined)?.categoryId;
  if (typeof categoryId !== "string" || !categoryId) return null;
  const now = new Date();
  return db.transaction(async (tx) => {
    const holder = await categorySponsorshipHolder(tx, { marketId, categoryId, startsAt: now, endsAt: new Date(now.getTime() + days * 86_400_000) });
    return holder?.expiresAt ?? null;
  });
}
