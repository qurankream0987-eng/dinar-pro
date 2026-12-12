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

import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { businessProfiles, db, listingPromotions, messages, offers, promotionProducts, storePromotions } from "@workspace/db";
import {
  SLOT_CATALOG_PLACEMENT,
  applyDraftChoice,
  emptyCampaignDraft,
  quoteCampaignDraft,
  type AdSlot,
  type CampaignDraft,
  type CampaignQuote,
  type CatalogRow,
  type WalletSnapshot,
} from "../../lib/ads/conversational-campaign.ts";
import { campaignResults, type CampaignResult } from "../../lib/promotion-campaigns.ts";
import { changePromotion } from "../../lib/promotions.ts";
import type { marketFor } from "../../lib/markets.ts";
import { adsSellerCard, applyAdsCampaignTurn, restoreAdsTurn, type AdsSellerCard } from "./ads-campaign-turn.ts";
import { adsCampaignAction, type AdsConversationAction } from "./ads-conversation-intent.ts";
import { gateCampaignCreative } from "./ads-creative-gate.ts";
import { serializeTaskSession, type TaskActor, type TaskSessionState } from "./task-session.ts";
import type { ConversationMessageRow } from "./task-session-store.ts";

type Market = Awaited<ReturnType<typeof marketFor>>;

export const ADS_PENDING_STOP_KEY = "adsPendingStop";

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
  pendingStop: { campaignId: string; title: string; requestedAt: string } | null;
  card: AdsSellerCard | null;
  refusal: string | null;
};

/**
 * The wallet of Jassim Ads. No trusted service is connected in this release, so the answer is the
 * honest one: unavailable. This is read-only by construction; it never invents a balance.
 */
export async function adsWalletSnapshot(): Promise<WalletSnapshot> {
  return { status: "UNAVAILABLE", reason: "WALLET_UNAVAILABLE" };
}

/** The market's own enabled catalog, in the shape the quote reads. Prices come only from here. */
export async function adsCatalogRows(marketId: string, now = new Date()): Promise<CatalogRow[]> {
  const rows = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, marketId), eq(promotionProducts.enabled, true)));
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
  }));
}

type OwnSubject = { kind: "LISTING" | "STORE"; id: string; title: string } | null;

/** The subject this seller may promote: an owned published listing or an owned published store. */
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
    const chosen = input.subjectId ? published.find((row) => row.id === input.subjectId) : published[0];
    return { subject: chosen ? { kind: "STORE", ...chosen } : null, others: published };
  }
  const rows = await db
    .select({ id: offers.id, data: offers.data })
    .from(offers)
    .where(and(eq(offers.sellerId, input.actorId), eq(offers.marketId, input.marketId), eq(offers.status, "PUBLISHED")))
    .orderBy(desc(offers.createdAt))
    .limit(12);
  const published = rows.map((row) => ({
    id: row.id,
    title: typeof row.data?.title === "string" ? row.data.title : "إعلان",
  }));
  // Newest first: a seller who opens a campaign without naming a product gets the latest one,
  // and every later turn patches only the choice it names.
  const chosen = input.subjectId ? published.find((row) => row.id === input.subjectId) : published[0];
  return { subject: chosen ? { kind: "LISTING", ...chosen } : null, others: published };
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

/** The newest explicit stop request in this conversation, if any. */
export function pendingStopFromMessages(rows: readonly ConversationMessageRow[]): { campaignId: string; title: string; requestedAt: string } | null {
  for (const row of [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    const pending = row.metadata?.[ADS_PENDING_STOP_KEY] as { campaignId?: unknown; title?: unknown; requestedAt?: unknown } | undefined;
    if (pending && typeof pending.campaignId === "string" && typeof pending.title === "string" && typeof pending.requestedAt === "string")
      return { campaignId: pending.campaignId, title: pending.title, requestedAt: pending.requestedAt };
  }
  return null;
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

/** Active means the campaign's placements are running now; past means none is running. */
function lifecycleOfCampaign(campaign: CampaignResult): "ACTIVE" | "PAST" {
  return campaign.placements.some((item) => item.status === "ACTIVE" || item.status === "PAUSED") ? "ACTIVE" : "PAST";
}

function campaignLine(campaign: CampaignResult, index: number): string {
  const live = lifecycleOfCampaign(campaign) === "ACTIVE";
  const remaining = campaign.placements.map((item) => item.remainingDays).filter((days): days is number => typeof days === "number");
  const days = remaining.length ? ` — متبقٍ ${Math.max(...remaining)} يومًا` : "";
  return `${index + 1}. «${campaign.subjectTitle}» — ${campaign.statusLabel}${days} — ${campaign.totalLabel} — ${campaign.placements.map((item) => item.where).join(" + ")}${live ? "" : " (منتهية)"}`;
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
    const prompt = wanted.length
      ? [
          action.scope === "ACTIVE" ? "هذه حملاتك النشطة الآن:" : action.scope === "PAST" ? "هذه حملاتك السابقة:" : "هذه حملاتك:",
          ...wanted.map((campaign, index) => campaignLine(campaign, index)),
          "",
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
    const campaign = campaigns[index];
    if (!campaign)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا توجد حملة بهذا الرقم في حسابك. قل «حملاتي» لعرض القائمة.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    const prompt = [
      `حملة «${campaign.subjectTitle}» — ${campaign.statusLabel} (${campaign.totalLabel}).`,
      campaign.paymentNote,
      ...campaign.placements.map((item) => `• ${item.where}: ${item.statusLabel}${item.remainingDays !== null ? ` — متبقٍ ${item.remainingDays} يومًا` : ""} — ظهور ${item.impressions}، تفاعل ${item.engagements}${item.orders === null ? "، الطلبات غير متاحة لهذا الموضع" : `، طلبات ${item.orders}`}`),
      "",
      "كل الأرقام من أحداث سجلها الخادم فقط.",
    ].join("\n");
    return {
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt, query: query({ view: "CAMPAIGN_DETAILS", campaignId: campaign.campaignId }) }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    };
  }

  const campaigns = await campaignResults(actorId, market).catch(() => [] as CampaignResult[]);

  if (action.kind === "STOP_CAMPAIGN") {
    const campaign = campaigns[0];
    if (!campaign)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا توجد حملة نشطة لك لأوقفها. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    const pending = { campaignId: campaign.campaignId, title: campaign.subjectTitle, requestedAt: new Date().toISOString() };
    return {
      turn: surfaceTurn({
        resultSetId,
        resourceIds: [],
        prompt: `سأوقف حملة «${campaign.subjectTitle}» (${campaign.statusLabel}). هذا يوقف ظهورها فورًا ولا يعيد أي مبلغ. قل «نعم أوقفها» للتأكيد، أو «لا» للإبقاء عليها.`,
        query: query({ view: "CAMPAIGN_STOP_CONFIRM", campaignId: campaign.campaignId }),
      }),
      taskSession: null,
      pendingStop: pending,
      card: null,
      refusal: null,
    };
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
    const pending = pendingStopFromMessages(input.rows);
    if (!pending)
      return {
        turn: surfaceTurn({ resultSetId, resourceIds: [], prompt: "لا يوجد طلب إيقاف معلّق. قل «أوقف الحملة» أولًا. لم يتغير شيء.", query: query({ view: "CAMPAIGN_LIST" }) }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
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
    const listings = await db
      .select({ id: listingPromotions.id, status: listingPromotions.status })
      .from(listingPromotions)
      .where(and(eq(listingPromotions.campaignId, owned.campaignId), eq(listingPromotions.sellerId, actorId)));
    const stores = await db
      .select({ id: storePromotions.id })
      .from(storePromotions)
      .where(and(eq(storePromotions.campaignId, owned.campaignId), eq(storePromotions.sellerId, actorId)));
    const stopped: string[] = [];
    const kept: string[] = [];
    for (const row of listings) {
      if (row.status !== "ACTIVE" && row.status !== "PAUSED") {
        kept.push(row.status === "CANCELLED" ? "أحد المواضع ملغى بالفعل" : "أحد المواضع انتهى");
        continue;
      }
      const outcome = await changePromotion({ actorId, market, promotionId: row.id, action: "CANCEL" });
      // Only the server's own answer counts as success.
      if (outcome.changed) stopped.push(row.id);
      else kept.push("لم يتغير أحد المواضع");
    }
    const recheck = await campaignResults(actorId, market, owned.campaignId).catch(() => [] as CampaignResult[]);
    const status = recheck[0]?.statusLabel ?? owned.statusLabel;
    const prompt = [
      stopped.length ? `أوقفت ${stopped.length} ${stopped.length === 1 ? "موضعًا" : "مواضع"} من حملة «${owned.subjectTitle}».` : "لم يتغير شيء.",
      ...(stores.length ? ["مواضع المتجر في هذه الحملة لا يمكن إيقافها من هذه الواجهة بعد؛ بقيت كما هي."] : []),
      ...kept,
      `حالة الحملة الآن كما يسجلها الخادم: ${status}.`,
      "الإيقاف لا يعيد أي مبلغ.",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      turn: surfaceTurn({ resultSetId, resourceIds: [], prompt, query: query({ view: "CAMPAIGN_STOPPED", campaignId: owned.campaignId, stoppedIds: stopped }) }),
      taskSession: null,
      pendingStop: null,
      card: null,
      refusal: null,
    };
  }

  return null;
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
  const action = input.forced ?? adsCampaignAction(input.message);
  const rows = await conversationRows(input.conversationId);
  const restored = restoreAdsTurn({ conversationId: input.conversationId, rows });
  // A slot, a duration or a budget question is an Ads turn only inside a campaign this
  // conversation already holds: outside it, the rest of the conversation keeps its routing.
  // An approval word («موافق», «اعتمد») is an Ads approval only inside a campaign this conversation
  // already holds; elsewhere it belongs to a negotiation, a deal or another review.
  if (!restored && action && ["SLOT", "DAYS", "BUDGET", "APPROVE"].includes(action.kind)) return null;
  // A bare yes/no («نعم», «تمام», «لا») answers a stop question only when one is pending in this
  // conversation; otherwise the other handlers (promotion payment review, negotiation…) get it.
  if (action && (action.kind === "CONFIRM_STOP" || action.kind === "CANCEL_STOP") && !pendingStopFromMessages(rows)) return null;
  const lifecycle = ["LIST_CAMPAIGNS", "CAMPAIGN_DETAILS", "STOP_CAMPAIGN", "CONFIRM_STOP", "CANCEL_STOP"].includes(action?.kind ?? "");
  if (lifecycle && action) {
    return lifecycleTurn({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, action, rows, state: restored?.state ?? null });
  }
  if (!action && !restored) return null;
  if (!action && restored) {
    // A sentence that names no change and no task: let the other handlers answer it; the draft stays.
    return null;
  }
  const resolved = action!;
  // A store is promoted through its own plan (HERO/SIDEBAR options and commerce analytics), so the
  // store sentence keeps the routing it already had. This builder serves listing subjects only.
  if (resolved.kind === "OPEN" && resolved.campaignType === "STORE") return null;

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

  if (resolved.kind === "RESUME_DRAFT") {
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
    note.push("هذه هي الحملة التي كنا نجهزها، باختياراتك المحفوظة.");
  }

  if (resolved.kind === "OPEN") {
    draft = applyDraftChoice(draft, { kind: "TYPE", campaignType: resolved.campaignType }).draft;
    const kind = resolved.campaignType === "STORE" ? "STORE" : "LISTING";
    const subjectId = input.subjectId ?? draft.subjectId;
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
      return {
        turn: surfaceTurn({
          resultSetId: randomUUID(),
          resourceIds: owned.others.map((item) => item.id),
          prompt: `أي ${kind === "STORE" ? "متجر" : "إعلان"} تريد ترويجه؟\n${owned.others.map((item, index) => `${index + 1}. «${item.title}»`).join("\n")}\nقل مثلًا «الأول».`,
          query: { kind: "ADS_CAMPAIGN", ownerId: input.actorId, view: "SUBJECT_PICK", subjectIds: owned.others.map((item) => item.id) },
        }),
        taskSession: null,
        pendingStop: null,
        card: null,
        refusal: null,
      };
    }
    draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: owned.subject.id, subjectTitle: owned.subject.title }).draft;
  }

  if (resolved.kind === "SLOT") {
    draft = applyDraftChoice(draft, { kind: "SLOT", slot: resolved.slot }).draft;
  }
  if (resolved.kind === "DAYS") {
    draft = applyDraftChoice(draft, { kind: "DAYS", days: resolved.days }).draft;
  }

  // A slot named before the type is still the seller's slot: keep it, and keep every other choice.
  if (!draft.subjectId) {
    const kind = draft.campaignType === "STORE" ? "STORE" : "LISTING";
    const owned = await ownSubject({ actorId: input.actorId, marketId: input.market.id, kind });
    if (owned.subject) draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: owned.subject.id, subjectTitle: owned.subject.title }).draft;
  }
  if (!draft.slot) {
    const preferred: AdSlot[] = ["MAIN", "SIDEBAR", "TOP_BAR"];
    const configured = preferred.find((slot) => {
      const placement = SLOT_CATALOG_PLACEMENT[slot];
      return placement !== null && catalog.some((row) => row.placement === placement && row.available);
    });
    if (configured) draft = applyDraftChoice(draft, { kind: "SLOT", slot: configured }).draft;
  }

  const quote: CampaignQuote = quoteCampaignDraft({ draft, catalog, wallet: await adsWalletSnapshot() });
  const actor: TaskActor = {
    actorId: input.actorId,
    role: "SELLER",
    ownsListing: Boolean(draft.subjectId) && (await ownSubject({ actorId: input.actorId, marketId: input.market.id, kind: draft.campaignType === "STORE" ? "STORE" : "LISTING", subjectId: draft.subjectId })).subject !== null,
  };
  // Creative rules and moderation (lib/ads): a campaign is prepared only for a creative that passes
  // the content rules, and a prepared campaign waits for a reviewer before it may serve.
  const preparing = resolved.kind === "PREPARE" || resolved.kind === "APPROVE";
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
    if (gate?.ok) review = { state: gate.review.state, servable: gate.servable };
  }
  const turn = applyAdsCampaignTurn({
    conversationId: input.conversationId,
    state: restored?.state ?? null,
    actor,
    draft,
    quote,
    prepare: preparing,
    approve: resolved.kind === "APPROVE",
  });
  const card = adsSellerCard({ draft, quote, turn });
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
  if (quote.status === "QUOTED") {
    lines.push(
      `حملة ${card.title}${draft.subjectTitle ? ` لـ«${draft.subjectTitle}»` : ""}: ${card.slot.label ?? "موضع غير محدد"} لمدة ${draft.days} يومًا.`,
      `السعر من كتالوج السوق: ${(quote.totalMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${quote.currencyCode}.`,
    );
    lines.push(quote.budget.status === "WALLET_UNAVAILABLE" ? NO_WALLET : quote.budget.status === "SUFFICIENT" ? "رصيد المحفظة يكفي هذه الحملة." : `الرصيد لا يكفي: ينقص ${(quote.budget.shortfallMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${quote.currencyCode}.`);
  } else {
    lines.push(quote.message);
    if (quote.missing.length) lines.push(`ينقص: ${quote.missing.map((key) => ({ campaignType: "نوع الحملة", subjectId: "العنصر", slot: "الموضع", days: "المدة", productIds: "المنتجات" })[key] ?? key).join("، ")}.`);
  }
  lines.push(
    card.state === "READY_FOR_OWNER_APPROVAL"
      ? "الحملة جاهزة لموافقتك، لكنها لن تبدأ: تفعيل الحملات يحتاج تأكيد دفع موقّع، وهذا غير مفعّل في هذه النسخة."
      : card.state === "AWAITING_PAYMENT_INTEGRATION"
        ? "لم تُفعّل الحملة. الدفع والتفعيل غير مفعّلين في هذه النسخة."
        : "لم تُجهّز الحملة بعد. قل «جهّز الإعلان» بعد اكتمال الاختيارات.",
    "يمكنك تغيير الموضع أو المدة في أي وقت دون إعادة بقية الاختيارات.",
  );
  if (review) lines.push("الإعلان اجتاز قواعد المحتوى، وسيُراجَع قبل أن يظهر لأي أحد.");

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
        // The route stores this beside the assistant message; the next turn restores from it.
        taskSession: serializeTaskSession(turn.state),
      },
    }),
    taskSession: serializeTaskSession(turn.state),
    pendingStop: null,
    card,
    refusal: null,
  };
}

/** The task id a card envelope may carry, read from the stored turn only. */
export function taskIdForCard(query: Record<string, unknown> | null | undefined): string | undefined {
  const taskId = query?.taskId;
  return typeof taskId === "string" && /^[A-Za-z0-9:_-]{4,80}$/.test(taskId) ? taskId : undefined;
}
