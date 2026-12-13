/**
 * Jassim Ads — the turn bridge on the one task session. No database: the stored snapshot is built
 * and re-read with the same functions the route uses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adsSellerCard,
  applyAdsCampaignTurn,
  campaignFacts,
  draftFromTaskFacts,
  restoreAdsTurn,
} from "../src/ai/task-session/ads-campaign-turn.ts";
import { applyTaskEvent, parseTaskSession, type TaskActor, type TaskSessionState } from "../src/ai/task-session/task-session.ts";
import { withTaskSessionMetadata } from "../src/ai/task-session/task-session-store.ts";
import {
  applyDraftChoice,
  emptyCampaignDraft,
  quoteCampaignDraft,
  type CatalogRow,
  type CampaignDraft,
  type WalletSnapshot,
} from "../src/lib/ads/conversational-campaign.ts";

const SELLER: TaskActor = { actorId: "seller-1", role: "SELLER", ownsListing: true };
const OTHER_SELLER: TaskActor = { actorId: "seller-2", role: "SELLER", ownsListing: true };

const CATALOG: CatalogRow[] = [
  {
    productId: "prod-hero",
    placement: "HERO",
    subjectKinds: ["LISTING", "STORE"],
    pricingUnit: "PERIOD",
    priceMinor: 1500,
    durationDays: 7,
    currencyCode: "JOD",
    available: true,
  },
  {
    productId: "prod-sidebar",
    placement: "SIDEBAR",
    subjectKinds: ["STORE"],
    pricingUnit: "PERIOD",
    priceMinor: 600,
    durationDays: 7,
    currencyCode: "JOD",
    available: true,
  },
];
const WALLET: WalletSnapshot = { status: "AVAILABLE", availableMinor: 2000, heldMinor: 0, currencyCode: "JOD" };

function storeDraft(): CampaignDraft {
  let draft = emptyCampaignDraft("draft-ads-1");
  draft = applyDraftChoice(draft, { kind: "TYPE", campaignType: "STORE" }).draft;
  draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: "store-1", subjectTitle: "متجر النور" }).draft;
  draft = applyDraftChoice(draft, { kind: "SLOT", slot: "SIDEBAR" }).draft;
  draft = applyDraftChoice(draft, { kind: "DAYS", days: 7 }).draft;
  return draft;
}

const quoteOf = (draft: CampaignDraft, wallet: WalletSnapshot = WALLET) =>
  quoteCampaignDraft({ draft, catalog: CATALOG, wallet });

test("ADS-TASK-01: the first turn opens one Ads campaign task with the seller's choices", () => {
  const draft = storeDraft();
  const turn = applyAdsCampaignTurn({
    conversationId: "conv-1",
    actor: SELLER,
    draft,
    quote: quoteOf(draft),
  });
  assert.equal(turn.refusal, undefined);
  assert.ok(turn.taskId);
  assert.equal(turn.stage, "ADVERTISER_SETUP");
  assert.equal(turn.state.tasks.length, 1);
  assert.equal(turn.state.tasks[0]?.kind, "ADS_CAMPAIGN");
  assert.equal(turn.state.tasks[0]?.facts.slot, "SIDEBAR");
  assert.equal(turn.state.tasks[0]?.facts.totalMinor, "600");
  assert.equal(turn.campaignState, "DRAFT");
});

test("ADS-TASK-02: a later turn patches only what changed and keeps the same task", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft) });
  const moved = applyDraftChoice(draft, { kind: "SLOT", slot: "MAIN" }).draft;
  const second = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: first.state,
    actor: SELLER,
    draft: moved,
    quote: quoteOf(moved),
  });
  assert.equal(second.taskId, first.taskId);
  assert.equal(second.state.tasks.length, 1);
  const task = second.state.tasks[0]!;
  assert.equal(task.facts.slot, "MAIN");
  assert.equal(task.facts.days, "7", "the duration the seller chose stays");
  assert.equal(task.facts.totalMinor, "1500");
  assert.equal(task.facts.subjectId, "store-1");
});

test("ADS-TASK-03: preparing waits for the seller, and the card never says ACTIVE", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft) });
  const prepared = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: first.state,
    actor: SELLER,
    draft,
    quote: quoteOf(draft),
    prepare: true,
  });
  assert.equal(prepared.stage, "CREATIVE_DRAFT");
  assert.equal(prepared.campaignState, "READY_FOR_OWNER_APPROVAL");
  assert.notEqual(prepared.campaignState, "ACTIVE");
  const card = adsSellerCard({ draft, quote: quoteOf(draft), turn: prepared });
  assert.equal(card.disclosure, "SELLER_BUILDER");
  assert.equal(card.price?.source, "SERVER_CATALOG");
  assert.ok(card.allowedActions.includes("REVIEW"));
  assert.ok(!card.allowedActions.includes("ACTIVATE"));
  // D8: the payment seam is wired into the seller card; it never claims a charge happened.
  assert.equal(card.payment.state, "AWAITING_PAYMENT_INTEGRATION");
  assert.equal(card.payment.totalMinor, 600);
  assert.equal(card.payment.provider, null);
  assert.match(card.payment.message, /لم يُخصم/);
});

test("ADS-TASK-04: explicit approval walks to CAMPAIGN_READY, still not ACTIVE", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft), prepare: true });
  const approved = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: first.state,
    actor: SELLER,
    draft,
    quote: quoteOf(draft),
    approve: true,
  });
  assert.equal(approved.stage, "CAMPAIGN_READY");
  assert.equal(approved.campaignState, "READY_FOR_OWNER_APPROVAL");
  assert.equal(approved.state.tasks[0]?.stage, "CAMPAIGN_READY");
});

test("ADS-TASK-05: a campaign for a subject the seller does not own is refused whole", () => {
  const draft = storeDraft();
  const turn = applyAdsCampaignTurn({
    conversationId: "conv-1",
    actor: { actorId: "seller-9", role: "SELLER", ownsListing: false },
    draft,
    quote: quoteOf(draft),
  });
  assert.equal(turn.refusal?.code, "NOT_ADVERTISER");
  assert.equal(turn.taskId, null);
  assert.equal(turn.state.tasks.length, 0);
});

test("ADS-TASK-06: another seller cannot act on this campaign task", () => {
  const draft = storeDraft();
  const turn = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft) });
  const result = applyTaskEvent(turn.state, { type: "SET_FACT", key: "slot", value: "SIDEBAR" }, OTHER_SELLER);
  assert.equal(result.outcome.status, "REJECTED");
  if (result.outcome.status === "REJECTED") assert.equal(result.outcome.code, "NOT_PARTICIPANT");
  assert.deepEqual(result.state, turn.state);
});

test("ADS-TASK-07: a refreshed conversation restores the draft and continues", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft) });
  const metadata = withTaskSessionMetadata({ turnStatus: "completed" }, first.state);
  const restored = parseTaskSession(metadata.taskSession);
  assert.ok(restored);
  const next = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: restored,
    actor: SELLER,
    draft,
    quote: quoteOf(draft),
    prepare: true,
  });
  assert.equal(next.taskId, first.taskId);
  assert.equal(next.stage, "CREATIVE_DRAFT");
  assert.equal(next.state.tasks[0]?.facts.slot, "SIDEBAR");
});

test("ADS-TASK-08: preparing an uncovered campaign leaves it awaiting the payment layer", () => {
  const draft = storeDraft();
  const broke: WalletSnapshot = { status: "AVAILABLE", availableMinor: 100, heldMinor: 0, currencyCode: "JOD" };
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft, broke) });
  const prepared = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: first.state,
    actor: SELLER,
    draft,
    quote: quoteOf(draft, broke),
    prepare: true,
  });
  assert.equal(prepared.campaignState, "AWAITING_PAYMENT_INTEGRATION");
  const card = adsSellerCard({ draft, quote: quoteOf(draft, broke), turn: prepared });
  assert.equal(card.budget.status, "INSUFFICIENT");
  assert.equal(card.eligibility.status, "QUOTE_READY");
  assert.ok(!card.allowedActions.includes("APPROVE"));
});

test("ADS-TASK-09 (D4): without a wallet the draft, the review and the approval still work, and nothing starts", () => {
  const draft = storeDraft();
  const broke: WalletSnapshot = { status: "UNAVAILABLE", reason: "خدمة المحفظة غير متاحة" };
  const quote = quoteOf(draft, broke);
  assert.equal(quote.status, "QUOTED", "a missing wallet does not block pricing");
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote });
  assert.equal(first.refusal, undefined);
  assert.equal(first.state.tasks[0]?.facts.totalMinor, "600", "the priced total is kept without a wallet");
  const prepared = applyAdsCampaignTurn({ conversationId: "conv-1", state: first.state, actor: SELLER, draft, quote, prepare: true });
  assert.equal(prepared.stage, "CREATIVE_DRAFT");
  const approved = applyAdsCampaignTurn({ conversationId: "conv-1", state: prepared.state, actor: SELLER, draft, quote, approve: true });
  assert.equal(approved.stage, "CAMPAIGN_READY", "the non-financial review step is not blocked by the wallet");
  assert.equal(approved.campaignState, "AWAITING_PAYMENT_INTEGRATION");
  assert.notEqual(approved.campaignState, "ACTIVE");
  // D4: the non-financial steps stay offered without a wallet. No step activates or pays.
  const beforeReview = adsSellerCard({ draft, quote, turn: prepared });
  assert.ok(beforeReview.allowedActions.includes("REVIEW"));
  const card = adsSellerCard({ draft, quote, turn: approved });
  assert.ok(card.allowedActions.includes("PREPARE"));
  assert.ok(!card.allowedActions.includes("ACTIVATE"));
  assert.ok(!card.allowedActions.includes("PAY"));
  assert.equal(card.budget.status, "WALLET_UNAVAILABLE");
  assert.equal(card.payment.state, "AWAITING_PAYMENT_INTEGRATION");
  assert.equal(card.payment.availableMinor, null);
});

test("ADS-TASK-10: a second campaign keeps the first task and its facts", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-1", actor: SELLER, draft, quote: quoteOf(draft) });
  const productDraft = applyDraftChoice(
    applyDraftChoice(
      applyDraftChoice(applyDraftChoice(emptyCampaignDraft("draft-ads-2"), { kind: "TYPE", campaignType: "PRODUCT" }).draft, {
        kind: "SUBJECT",
        subjectId: "listing-1",
        subjectTitle: "هاتف",
      }).draft,
      { kind: "SLOT", slot: "MAIN" },
    ).draft,
    { kind: "DAYS", days: 7 },
  ).draft;
  // A new draft id starts a new task in the same conversation: the first stays in the background.
  const second = applyAdsCampaignTurn({
    conversationId: "conv-1",
    state: { ...first.state, activeTaskId: null },
    actor: SELLER,
    draft: productDraft,
    quote: quoteOf(productDraft),
  });
  assert.equal(second.state.tasks.length, 2);
  assert.equal(second.state.tasks[1]?.facts.campaignType, "PRODUCT");
  assert.equal(second.state.tasks[0]?.facts.campaignType, "STORE");
  assert.equal(second.state.tasks[0]?.status, "BACKGROUND");
});

test("ADS-TASK-12: the draft comes back from the stored snapshot after a reload", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-9", actor: SELLER, draft, quote: quoteOf(draft), prepare: true });
  const rows = [
    { id: "m1", actor: "USER", createdAt: new Date("2026-12-11T10:00:00Z"), metadata: null },
    {
      id: "m2",
      actor: "ASSISTANT",
      createdAt: new Date("2026-12-11T10:00:05Z"),
      metadata: withTaskSessionMetadata({}, first.state),
    },
  ];
  const restored = restoreAdsTurn({ conversationId: "conv-9", rows });
  assert.ok(restored);
  assert.equal(restored.taskId, first.taskId);
  assert.equal(restored.stage, "CREATIVE_DRAFT");
  assert.equal(restored.draft.campaignType, "STORE");
  assert.equal(restored.draft.subjectId, "store-1");
  assert.equal(restored.draft.slot, "SIDEBAR");
  assert.equal(restored.draft.days, 7);
  // The seller continues from there: no choice is asked for twice.
  const next = applyAdsCampaignTurn({
    conversationId: "conv-9",
    state: restored.state,
    actor: SELLER,
    draft: applyDraftChoice(restored.draft, { kind: "SLOT", slot: "MAIN" }).draft,
    quote: quoteOf(applyDraftChoice(restored.draft, { kind: "SLOT", slot: "MAIN" }).draft),
  });
  assert.equal(next.state.tasks.length, 1);
  assert.equal(next.state.tasks[0]?.facts.slot, "MAIN");
  assert.equal(next.state.tasks[0]?.facts.days, "7");
});

test("ADS-TASK-13: a snapshot from another conversation is never restored", () => {
  const draft = storeDraft();
  const first = applyAdsCampaignTurn({ conversationId: "conv-a", actor: SELLER, draft, quote: quoteOf(draft) });
  const rows = [
    { id: "m1", actor: "ASSISTANT", createdAt: new Date("2026-12-11T10:00:00Z"), metadata: withTaskSessionMetadata({}, first.state) },
  ];
  assert.equal(restoreAdsTurn({ conversationId: "conv-b", rows }), null);
  assert.equal(restoreAdsTurn({ conversationId: "conv-a", rows: [] }), null);
});

test("ADS-TASK-14: stored facts rebuild a draft and ignore unknown values", () => {
  const draft = draftFromTaskFacts({ campaignType: "STORE", slot: "ROOFTOP", days: "-2", subjectId: "store-1" }, "draft-x");
  assert.equal(draft.campaignType, "STORE");
  assert.equal(draft.slot, null);
  assert.equal(draft.days, null);
  assert.equal(draft.subjectId, "store-1");
});

test("ADS-TASK-11: campaign facts are strings only, so jsonb keeps them exact", () => {
  const draft = storeDraft();
  const facts = campaignFacts(draft, quoteOf(draft));
  for (const [key, value] of Object.entries(facts)) {
    assert.equal(typeof value, "string", key);
  }
  assert.equal(facts.quoteStatus, "QUOTED");
  assert.equal(facts.currencyCode, "JOD");
});
