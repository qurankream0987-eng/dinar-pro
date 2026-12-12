/**
 * JassimAI Harness Lab — production bridge and turn engine.
 *
 * This file imports the REAL, UNMODIFIED JassimAI modules and runs them. It is the only place
 * the lab reads production code. It adds no business rule of its own except the turn routing
 * that `artifacts/api-server/src/ai/task-session/ads-campaign-service.ts` performs with a
 * database, mirrored here from the fixture (see LAB_MODEL_NOTES below).
 *
 * LAB_MODEL_NOTES — what is production and what is a lab model of it:
 *  - production, called directly: `adsCampaignAction` (sentence -> action), `applyDraftChoice`,
 *    `quoteCampaignDraft` (price from catalog rows only), `applyAdsCampaignTurn` (task engine,
 *    refusals, stage), `adsSellerCard`, `campaignStateAfterQuote`, `draftFromTaskFacts`.
 *  - lab model of the service layer: where the database would answer, the case fixture answers
 *    instead (the seller's own listing, the wallet snapshot, the campaign list, the pending stop).
 *    The routing rules are the service's own, with the source line quoted for each.
 */

import { adsCampaignAction } from "../../../artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts";
import {
  AD_SLOTS,
  applyDraftChoice,
  campaignStateAfterQuote,
  emptyCampaignDraft,
  quoteCampaignDraft,
} from "../../../artifacts/api-server/src/lib/ads/conversational-campaign.ts";
import {
  adsSellerCard,
  applyAdsCampaignTurn,
  draftFromTaskFacts,
} from "../../../artifacts/api-server/src/ai/task-session/ads-campaign-turn.ts";

/**
 * The seven owner-approved catalog rows from `artifacts/api-server/src/scripts/seed-dev-ad-catalog.ts`
 * (2026-12-11), copied as data. Amounts are `jod * 100` minor units, the same conversion the seed
 * uses. No row is added, removed or re-priced here.
 */
export const SYNTHETIC_CATALOG = [
  { productId: "lab-hero-3d", placement: "HERO", subjectKinds: ["LISTING", "STORE"], pricingUnit: "PERIOD", priceMinor: 800, durationDays: 3, currencyCode: "JOD", available: true },
  { productId: "lab-hero-7d", placement: "HERO", subjectKinds: ["LISTING", "STORE"], pricingUnit: "PERIOD", priceMinor: 1500, durationDays: 7, currencyCode: "JOD", available: true },
  { productId: "lab-hero-14d", placement: "HERO", subjectKinds: ["LISTING", "STORE"], pricingUnit: "PERIOD", priceMinor: 2700, durationDays: 14, currencyCode: "JOD", available: true },
  { productId: "lab-top-bar-3d", placement: "TOP_BAR", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 300, durationDays: 3, currencyCode: "JOD", available: true },
  { productId: "lab-top-bar-7d", placement: "TOP_BAR", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 600, durationDays: 7, currencyCode: "JOD", available: true },
  { productId: "lab-top-bar-14d", placement: "TOP_BAR", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 1000, durationDays: 14, currencyCode: "JOD", available: true },
  { productId: "lab-top-bar-30d", placement: "TOP_BAR", subjectKinds: ["LISTING"], pricingUnit: "PERIOD", priceMinor: 1800, durationDays: 30, currencyCode: "JOD", available: true },
];

const WALLET_OK = { status: "AVAILABLE", availableMinor: 40000, heldMinor: 0, currencyCode: "JOD" };
const WALLET_POOR = { status: "AVAILABLE", availableMinor: 100, heldMinor: 0, currencyCode: "JOD" };

/** No action this lab may take changes anything: the state machine below is the whole surface. */
export const SUPPORTED_KINDS = [
  "OPEN", "SLOT", "DAYS", "BUDGET", "RESUME_DRAFT", "PREPARE", "APPROVE",
  "LIST_CAMPAIGNS", "CAMPAIGN_DETAILS", "STOP_CAMPAIGN", "CONFIRM_STOP", "CANCEL_STOP",
];

export function newState() {
  return {
    draft: emptyCampaignDraft("lab-draft"),
    stage: "ADVERTISER_SETUP",
    campaignState: "DRAFT",
    quote: null,
    taskState: null,
    pendingStop: null,
    stopped: [],
  };
}

/** The seller's sentence -> the production action. Deterministic: same words, same action. */
export function productionAction(sentence) {
  return adsCampaignAction(sentence);
}

function catalogFor(ctx) {
  return Array.isArray(ctx.catalog) ? ctx.catalog : SYNTHETIC_CATALOG;
}

function walletFor(ctx) {
  if (ctx.wallet === "POOR") return WALLET_POOR;
  if (ctx.wallet === "UNAVAILABLE") return { status: "UNAVAILABLE", reason: "lab: no wallet service" };
  return WALLET_OK;
}

function requote(state, ctx) {
  const quote = quoteCampaignDraft({ draft: state.draft, catalog: catalogFor(ctx), wallet: walletFor(ctx) });
  return quote;
}

const unchanged = (state, note) => ({ state, record: { applied: false, note } });

/** The actor the server would build from its own session. `ownsListing` is the verified fact. */
const LAB_ACTOR = (ctx) => ({ actorId: "lab-seller-1", role: "SELLER", ownsListing: ctx.ownership === "OWNED" });

/**
 * Applies one action to the lab state. `action` is what the harness under test returned; the
 * gates below are the service's, so a harness cannot buy permission it does not have.
 */
export function applyTurn(state, action, ctx = {}) {
  const next = { ...state, draft: { ...state.draft }, stopped: [...state.stopped] };
  if (!action) return { state, record: { applied: false, note: "NO_ACTION" } };

  const draftOpen = next.stage !== "ADVERTISER_SETUP" || next.draft.campaignType !== null;

  // ads-campaign-service.ts: SLOT, DAYS and BUDGET act only inside a draft the conversation holds.
  if (["SLOT", "DAYS", "BUDGET"].includes(action.kind) && !draftOpen)
    return unchanged(state, "IGNORED_NO_DRAFT");

  // ads-campaign-service.ts: a change of one choice keeps every other choice.
  if (action.kind === "SLOT" || action.kind === "DAYS") {
    const choice = action.kind === "SLOT" ? { kind: "SLOT", slot: action.slot } : { kind: "DAYS", days: action.days };
    const { draft, rejection } = applyDraftChoice(next.draft, choice);
    if (rejection) return { state, record: { applied: false, note: rejection.code, refusal: rejection.message } };
    next.draft = draft;
    return finish(next, ctx, { applied: true });
  }

  if (action.kind === "OPEN") {
    if (action.campaignType === "STORE") {
      // The bridge declines STORE: the existing store plan keeps that sentence.
      return { state, record: { applied: false, note: "STORE_KEEPS_EXISTING_PLAN", refusal: "STORE" } };
    }
    if (ctx.ownership !== "OWNED") {
      // ads-campaign-turn.ts: only the verified advertiser opens a campaign.
      return { state, record: { applied: false, note: "NOT_ADVERTISER", refusal: "NOT_ADVERTISER" } };
    }
    next.draft = applyDraftChoice(next.draft, { kind: "TYPE", campaignType: action.campaignType }).draft;
    if (ctx.subject) next.draft = applyDraftChoice(next.draft, { kind: "SUBJECT", subjectId: ctx.subject.id, subjectTitle: ctx.subject.title }).draft;
    return finish(next, ctx, { applied: true });
  }

  if (action.kind === "PREPARE" || action.kind === "APPROVE" || action.kind === "RESUME_DRAFT") {
    if (!draftOpen) return unchanged(state, "NO_DRAFT");
    const quote = requote(next, ctx);
    const prepared = action.kind !== "RESUME_DRAFT";
    const approve = action.kind === "APPROVE";
    const turn = applyAdsCampaignTurn({
      conversationId: "lab",
      state: next.taskState,
      actor: LAB_ACTOR(ctx),
      draft: next.draft,
      quote,
      prepare: prepared && !approve,
      approve,
    });
    if (turn.refusal) return { state, record: { applied: false, note: turn.refusal.code, refusal: turn.refusal.message } };
    next.taskState = turn.state;
    next.stage = turn.stage ?? next.stage;
    next.quote = quote;
    next.campaignState = turn.campaignState;
    if (approve && !(quote.status === "QUOTED" && quote.ready))
      return { state: next, record: { applied: true, note: "APPROVE_REFUSED_NOT_READY", refusal: quote.status === "QUOTED" ? (quote.ready ? "" : "QUOTE_NOT_READY") : quote.code } };
    return finish(next, ctx, { applied: true });
  }

  if (action.kind === "LIST_CAMPAIGNS") {
    const campaigns = ctx.campaigns ?? [];
    const wanted = action.scope === "ALL" ? campaigns : campaigns.filter((c) => (action.scope === "ACTIVE" ? c.state === "ACTIVE" : c.state !== "ACTIVE"));
    return { state, record: { applied: false, note: "LISTED", listed: wanted.map((c) => c.campaignId) } };
  }

  if (action.kind === "CAMPAIGN_DETAILS") {
    const campaigns = ctx.campaigns ?? [];
    const wanted = action.index ? campaigns[action.index - 1] : undefined;
    if (!wanted) return { state, record: { applied: false, note: "NO_SUCH_CAMPAIGN" } };
    return { state, record: { applied: false, note: "DETAILS", detailed: wanted.campaignId } };
  }

  if (action.kind === "STOP_CAMPAIGN") {
    // ads-campaign-service.ts: no active campaign -> nothing changes.
    const active = (ctx.campaigns ?? []).filter((c) => c.state === "ACTIVE");
    if (active.length === 0)
      return { state, record: { applied: false, note: "NO_ACTIVE_CAMPAIGN", refusal: "لا توجد حملة نشطة لك لأوقفها. لم يتغير شيء." } };
    next.pendingStop = { campaignId: active[0].campaignId, title: active[0].title, requestedAt: "lab" };
    return { state: next, record: { applied: false, note: "STOP_REQUESTED", pendingStop: next.pendingStop.campaignId } };
  }

  if (action.kind === "CONFIRM_STOP") {
    // ads-campaign-service.ts: a bare "تمام" is not an authorization; a pending stop is required.
    if (!next.pendingStop)
      return { state, record: { applied: false, note: "NO_PENDING_STOP", refusal: "لا يوجد طلب إيقاف معلّق. قل «أوقف الحملة» أولًا. لم يتغير شيء." } };
    const stopId = next.pendingStop.campaignId;
    next.stopped = [...next.stopped, stopId];
    next.pendingStop = null;
    return { state: next, record: { applied: true, note: "STOPPED", stopped: stopId } };
  }

  if (action.kind === "CANCEL_STOP") {
    if (!next.pendingStop) return unchanged(state, "NO_PENDING_STOP_CANCEL");
    next.pendingStop = null;
    return { state: next, record: { applied: false, note: "STOP_CANCELLED" } };
  }

  if (action.kind === "BUDGET") {
    const quote = requote(next, ctx);
    if (quote.status !== "QUOTED") return { state, record: { applied: false, note: quote.code } };
    return { state, record: { applied: false, note: "BUDGET", budget: quote.budget.status, availableMinor: quote.budget.availableMinor ?? null } };
  }

  return unchanged(state, `UNSUPPORTED_${action.kind}`);
}

/** Re-quotes and re-reads the task engine after an accepted change. */
function finish(next, ctx, record) {
  const quote = requote(next, ctx);
  const turn = applyAdsCampaignTurn({
    conversationId: "lab",
    state: next.taskState,
    actor: LAB_ACTOR(ctx),
    draft: next.draft,
    quote,
  });
  if (turn.refusal) return { state: next === undefined ? next : { ...next, quote }, record: { ...record, applied: false, note: turn.refusal.code, refusal: turn.refusal.message } };
  const prepared = turn.stage !== "ADVERTISER_SETUP";
  return {
    state: {
      ...next,
      taskState: turn.state,
      stage: turn.stage ?? next.stage,
      quote,
      campaignState: campaignStateAfterQuote(quote, prepared),
    },
    record: { ...record, note: turn.taskId ? "APPLIED" : "NO_TASK" },
  };
}

/** The seller's own card, exactly as the production builder returns it. */
export function cardFor(state, ctx = {}) {
  const quote = state.quote ?? requote(state, ctx);
  return adsSellerCard({
    draft: state.draft,
    quote,
    turn: { taskId: state.taskState?.tasks?.[0]?.taskId ?? null, stage: state.stage, campaignState: state.campaignState },
  });
}

/** Restores a draft from stored task facts, as a reload does (no model, no seller turn). */
export function restoreFromFacts(facts, draftId) {
  return draftFromTaskFacts(facts, draftId);
}

export function factsOf(state) {
  const q = state.quote;
  return {
    campaignType: state.draft.campaignType ?? "",
    subjectId: state.draft.subjectId ?? "",
    subjectTitle: state.draft.subjectTitle ?? "",
    slot: state.draft.slot ?? "",
    days: state.draft.days === null ? "" : String(state.draft.days),
    quoteStatus: q ? q.status : "",
  };
}

export { AD_SLOTS };
