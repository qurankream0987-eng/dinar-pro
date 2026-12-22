/**
 * Jassim Ads — the conversation turn, on the one task session.
 *
 * REUSE: this is not a second campaign engine. It translates the seller's conversational choices
 * into the events the existing task session already understands (`ADS_CAMPAIGN` pipeline) and reads
 * the result back as one card view. The engine keeps the stage; the catalog keeps the price; the
 * wallet keeps the balance; this file keeps them together for one turn.
 *
 * Rules enforced here:
 *  - only the verified advertiser (server-checked `ownsListing`) can open or prepare a campaign;
 *  - a change of one choice does not reset the others: the draft facts are patched key by key;
 *  - a campaign never reaches ACTIVE: the highest stage here is CAMPAIGN_READY, which the card
 *    shows as READY_FOR_OWNER_APPROVAL, and the payment layer is not implemented in this release;
 *  - a rejected event leaves the state unchanged, and the card says what the server did not do.
 */

import type { PromotedOffer } from "../../lib/ads/promoted-offer.ts";
import {
  applyTaskEvent,
  emptyTaskSession,
  activeTask,
  taskCardContext,
  type TaskActor,
  type TaskEvent,
  type TaskEventOutcome,
  type TaskRecord,
  type TaskSessionState,
} from "./task-session.ts";
import {
  AD_SLOTS,
  CAMPAIGN_TYPES,
  CAMPAIGN_TYPE_LABELS,
  SLOT_LABELS,
  campaignPreparationAfterQuote,
  emptyCampaignDraft,
  type AdSlot,
  type CampaignDraft,
  type CampaignPreparationState,
  type CampaignQuote,
  type CampaignType,
} from "../../lib/ads/conversational-campaign.ts";
import { paymentCardFor, type PaymentCard } from "../../lib/ads/payment-contract.ts";
import { isShelfPlacement, type ShelfPlacement } from "../../lib/ads/shelf.ts";
import { storedTaskSessionFromMessages, type ConversationMessageRow } from "./task-session-store.ts";

export type AdsTurnResult = {
  state: TaskSessionState;
  taskId: string | null;
  stage: string | null;
  campaignState: CampaignPreparationState;
  outcomes: TaskEventOutcome[];
  /** Set when the server refused the turn; the state is then exactly what came in. */
  refusal?: { code: string; message: string };
};

const ADS_STAGE_ORDER = ["ADVERTISER_SETUP", "CREATIVE_DRAFT", "CREATIVE_REVIEW", "CAMPAIGN_READY"] as const;

const adsTask = (state: TaskSessionState): TaskRecord | null => {
  const task = activeTask(state);
  return task && task.kind === "ADS_CAMPAIGN" ? task : null;
};

/** The facts the session keeps for an ads campaign, so a later turn starts from them. */
export function campaignFacts(draft: CampaignDraft, quote: CampaignQuote): Record<string, string> {
  return {
    campaignType: draft.campaignType ?? "",
    subjectId: draft.subjectId ?? "",
    subjectTitle: draft.subjectTitle ?? "",
    slot: draft.slot ?? "",
    // The shared shelf's shape (seasonal, category, store boost, featured store) is the seller's own
    // choice: kept so a later turn («لمدة أسبوع») does not forget it.
    shelfPlacement: draft.shelfPlacement ?? "",
    placement: quote.status === "QUOTED" ? (quote.lines[0]?.placement ?? "") : "",
    days: draft.days === null ? "" : String(draft.days),
    productIds: draft.productIds.join(","),
    draftId: draft.draftId,
    quoteStatus: quote.status,
    ...(quote.status === "QUOTED"
      ? {
          totalMinor: String(quote.totalMinor),
          currencyCode: quote.currencyCode,
          budgetStatus: quote.budget.status,
          quoteReady: quote.ready ? "true" : "false",
        }
      : { quoteCode: quote.code }),
  };
}

/**
 * The events for one turn: open the campaign task once, then patch only the facts that changed.
 * Nothing is derived from model text; the draft and the quote are both server-side records.
 */
export function campaignTaskEvents(state: TaskSessionState, draft: CampaignDraft, quote: CampaignQuote): TaskEvent[] {
  const facts = campaignFacts(draft, quote);
  const task = adsTask(state);
  if (!task) {
    return [
      { type: "OPEN_TASK", kind: "ADS_CAMPAIGN", title: draft.title ?? "حملة إعلانية", facts },
    ];
  }
  const changed = Object.entries(facts).filter(([key, value]) => (task.facts[key] ?? "") !== value);
  return changed.map(([key, value]) => ({ type: "SET_FACT" as const, key, value }));
}

/**
 * The stage the seller asked for. `prepare` and `approve` are explicit. Both are non-financial: a
 * campaign is never activated, and a missing or short wallet does not block them (D4). It only
 * keeps the campaign at AWAITING_PAYMENT_INTEGRATION, which cannot start.
 */
function targetStage(input: { prepare?: boolean; approve?: boolean; quote: CampaignQuote }): string | null {
  if (input.quote.status !== "QUOTED") return null;
  if (input.approve) return "CAMPAIGN_READY";
  if (input.prepare) return "CREATIVE_DRAFT";
  return null;
}

/** One advance event per step: the engine refuses skipping, so the bridge walks, never jumps. */
function advanceEvents(from: string, to: string): TaskEvent[] {
  const fromIndex = ADS_STAGE_ORDER.indexOf(from as (typeof ADS_STAGE_ORDER)[number]);
  const toIndex = ADS_STAGE_ORDER.indexOf(to as (typeof ADS_STAGE_ORDER)[number]);
  if (fromIndex < 0 || toIndex < 0 || toIndex <= fromIndex) return [];
  return ADS_STAGE_ORDER.slice(fromIndex + 1, toIndex + 1).map((stage) => ({ type: "ADVANCE_STAGE" as const, stage }));
}

/**
 * Applies one conversational Ads turn. The actor is the server's trusted advertiser identity: without
 * a verified ownership of the subject, nothing is opened and the seller is told why.
 */
export function applyAdsCampaignTurn(input: {
  conversationId: string;
  state?: TaskSessionState | null;
  actor: TaskActor;
  draft: CampaignDraft;
  quote: CampaignQuote;
  prepare?: boolean;
  approve?: boolean;
}): AdsTurnResult {
  const base = input.state ?? emptyTaskSession(input.conversationId);
  if (!(input.actor.role === "SELLER" && input.actor.ownsListing === true)) {
    return {
      state: base,
      taskId: null,
      stage: null,
      campaignState: "DRAFT",
      outcomes: [],
      refusal: { code: "NOT_ADVERTISER", message: "لا أستطيع تجهيز حملة لعنصر لا تملكه." },
    };
  }
  let state = base;
  const outcomes: TaskEventOutcome[] = [];
  for (const event of campaignTaskEvents(state, input.draft, input.quote)) {
    const result = applyTaskEvent(state, event, input.actor);
    outcomes.push(result.outcome);
    state = result.state;
    if (result.outcome.status === "REJECTED")
      return {
        state: base,
        taskId: null,
        stage: null,
        campaignState: "DRAFT",
        outcomes,
        refusal: { code: result.outcome.code, message: result.outcome.message },
      };
  }
  const task = adsTask(state);
  if (!task) {
    return {
      state: base,
      taskId: null,
      stage: null,
      campaignState: "DRAFT",
      outcomes,
      refusal: { code: "NO_ACTIVE_TASK", message: "لم تُفتح حملة في هذه الجلسة." },
    };
  }
  const target = targetStage({ prepare: input.prepare, approve: input.approve, quote: input.quote });
  if (target) {
    for (const event of advanceEvents(task.stage, target)) {
      const result = applyTaskEvent(state, event, input.actor);
      outcomes.push(result.outcome);
      state = result.state;
      if (result.outcome.status === "REJECTED")
        return {
          state,
          taskId: task.taskId,
          stage: result.state.tasks.find((candidate) => candidate.taskId === task.taskId)?.stage ?? task.stage,
          campaignState: "DRAFT",
          outcomes,
          refusal: { code: result.outcome.code, message: result.outcome.message },
        };
    }
  }
  const finalTask = state.tasks.find((candidate) => candidate.taskId === task.taskId) ?? task;
  const prepared = finalTask.stage !== "ADVERTISER_SETUP";
  return {
    state,
    taskId: finalTask.taskId,
    stage: finalTask.stage,
    campaignState: campaignPreparationAfterQuote(input.quote, prepared),
    outcomes,
  };
}

/** The seller's own card. It is not the card a viewer sees: this one is the builder. */
export type AdsSellerCard = {
  taskId: string | null;
  title: string;
  campaignType: string | null;
  subject: { id: string | null; title: string | null };
  slot: { key: string | null; label: string | null };
  days: number | null;
  price: { totalMinor: number | null; currencyCode: string | null; source: "SERVER_CATALOG" } | null;
  budget:
    | { status: "SUFFICIENT"; availableMinor: number; remainingMinor: number }
    | { status: "INSUFFICIENT"; availableMinor: number; shortfallMinor: number }
    | { status: "WALLET_UNAVAILABLE"; reason: string };
  eligibility: { status: "QUOTE_READY" | "INCOMPLETE" | "NOT_ELIGIBLE"; reason?: string };
  missing: string[];
  /** The task stage the engine actually reached; the card never shows a stage above CAMPAIGN_READY. */
  stage: string | null;
  state: CampaignPreparationState;
  /**
   * D8: the payment seam, read from `payment-contract.ts`. In this release no provider is
   * configured, so the card always says the payment layer is not enabled and that no money moved.
   */
  payment: PaymentCard;
  allowedActions: string[];
  disclosure: "SELLER_BUILDER";
  /** PR-A7: the listing's own offer (wholesale or a running discount) the sponsored card carries. */
  offer?: PromotedOffer | null;
};

/** Reads the quote and the stage into one card the conversation can render. */
export function adsSellerCard(input: {
  draft: CampaignDraft;
  quote: CampaignQuote;
  turn: Pick<AdsTurnResult, "taskId" | "stage" | "campaignState">;
}): AdsSellerCard {
  const { draft, quote } = input;
  const quoted = quote.status === "QUOTED";
  const allowedActions: string[] = ["EDIT_TYPE", "EDIT_SUBJECT", "EDIT_SLOT", "EDIT_DAYS", "CHECK_BUDGET"];
  // D4: pricing and the non-financial review steps stay usable without a wallet or a balance.
  if (quoted) allowedActions.push("PREPARE");
  if (input.turn.stage === "CREATIVE_DRAFT" && quoted) allowedActions.push("REVIEW");
  if (input.turn.stage === "CREATIVE_REVIEW" && quoted) allowedActions.push("APPROVE");
  return {
    taskId: input.turn.taskId,
    title: draft.title ?? (draft.campaignType ? CAMPAIGN_TYPE_LABELS[draft.campaignType] : "حملة إعلانية"),
    campaignType: draft.campaignType,
    subject: { id: draft.subjectId, title: draft.subjectTitle },
    slot: { key: draft.slot, label: draft.slot ? SLOT_LABELS[draft.slot] : null },
    days: draft.days,
    price: quoted ? { totalMinor: quote.totalMinor, currencyCode: quote.currencyCode, source: "SERVER_CATALOG" } : null,
    budget: quoted
      ? quote.budget.status === "SUFFICIENT"
        ? { status: "SUFFICIENT", availableMinor: quote.budget.availableMinor, remainingMinor: quote.budget.remainingMinor }
        : quote.budget.status === "INSUFFICIENT"
          ? { status: "INSUFFICIENT", availableMinor: quote.budget.availableMinor, shortfallMinor: quote.budget.shortfallMinor }
          : { status: "WALLET_UNAVAILABLE", reason: quote.budget.reason }
      : { status: "WALLET_UNAVAILABLE", reason: "لم يُطلب فحص الرصيد بعد." },
    eligibility: quoted
      ? { status: "QUOTE_READY" }
      : { status: quote.code === "CAMPAIGN_INCOMPLETE" ? "INCOMPLETE" : "NOT_ELIGIBLE", reason: quote.message },
    missing: quote.missing,
    stage: input.turn.stage,
    state: input.turn.campaignState,
    payment: paymentCardFor({
      campaignId: draft.draftId,
      totalMinor: quoted ? quote.totalMinor : 0,
      currencyCode: quoted ? quote.currencyCode : "",
      availableMinor:
        quoted && quote.budget.status === "SUFFICIENT"
          ? quote.budget.availableMinor
          : quoted && quote.budget.status === "INSUFFICIENT"
            ? quote.budget.availableMinor
            : null,
      provider: null,
    }),
    allowedActions,
    disclosure: "SELLER_BUILDER",
  };
}

/**
 * The draft a stored task holds, rebuilt from its own facts. This is what makes «أكمل الإعلان الذي
 * كنا نجهزه» work after a reload: the choices come back from the saved snapshot, not from the model
 * and not from the seller again.
 */
export function draftFromTaskFacts(facts: Record<string, string>, draftId: string): CampaignDraft {
  const type = CAMPAIGN_TYPES.includes(facts.campaignType as CampaignType) ? (facts.campaignType as CampaignType) : null;
  const slot = AD_SLOTS.includes(facts.slot as AdSlot) ? (facts.slot as AdSlot) : null;
  const days = Number(facts.days);
  return {
    ...emptyCampaignDraft(facts.draftId || draftId),
    campaignType: type,
    subjectId: facts.subjectId || null,
    subjectTitle: facts.subjectTitle || null,
    slot,
    days: Number.isInteger(days) && days > 0 ? days : null,
    productIds: facts.productIds ? facts.productIds.split(",").filter(Boolean) : [],
    title: facts.title || null,
    shelfPlacement: isShelfPlacement(facts.shelfPlacement ?? "") ? (facts.shelfPlacement as ShelfPlacement) : null,
  };
}

export type RestoredAdsTurn = {
  state: TaskSessionState;
  draft: CampaignDraft;
  taskId: string;
  stage: string;
  /** The total the last card showed the seller, or null when no price was shown. */
  shownTotalMinor: number | null;
};

/**
 * Restores the campaign the conversation was preparing, from the newest stored snapshot only. A row
 * that holds no ads campaign, or one that belongs to another conversation, yields null: the seller
 * is never shown another person's draft.
 */
export function restoreAdsTurn(input: {
  conversationId: string;
  rows: readonly ConversationMessageRow[];
}): RestoredAdsTurn | null {
  const state = storedTaskSessionFromMessages(input.rows);
  if (!state || state.conversationId !== input.conversationId) return null;
  const task = adsTask(state);
  if (!task) return null;
  return {
    state,
    draft: draftFromTaskFacts(task.facts, task.taskId),
    taskId: task.taskId,
    stage: task.stage,
    shownTotalMinor: task.facts.quoteStatus === "QUOTED" && /^\d+$/.test(String(task.facts.totalMinor ?? "")) ? Number(task.facts.totalMinor) : null,
  };
}

/** The task context a card envelope needs, or null when this turn opened no campaign. */
export function campaignCardContext(state: TaskSessionState) {
  const context = taskCardContext(state);
  return context && context.taskKind === "ADS_CAMPAIGN" ? context : null;
}
