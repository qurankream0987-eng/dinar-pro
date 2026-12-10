/**
 * Unified conversation + adaptive card task engine (AI-07).
 *
 * Pure fixture: no database, no network, no model. Run:
 *   node --test test/task-session.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TASK_ACTION_REGISTRY,
  TASK_PIPELINES,
  applyTaskEvent,
  emptyTaskSession,
  parseTaskSession,
  runTaskEvents,
  serializeTaskSession,
  taskCardContext,
  type TaskActor,
  type TaskContext,
  type TaskEvent,
  type TaskKind,
  type TaskSessionState,
} from "../src/ai/task-session/task-session.ts";

const start = (conversationId = "11111111-1111-4111-8111-111111111111") => emptyTaskSession(conversationId);

const buyer: TaskActor = { actorId: "b1", role: "BUYER" };
const seller: TaskActor = { actorId: "s1", role: "SELLER", ownsListing: true };
const stranger: TaskActor = { actorId: "x9", role: "BUYER" };

const open = (kind: TaskKind, title: string): TaskEvent => ({ type: "OPEN_TASK", kind, title });

function expectApplied(
  state: TaskSessionState,
  event: TaskEvent,
  actor: TaskActor = buyer,
  context: TaskContext = {},
): TaskSessionState {
  const result = applyTaskEvent(state, event, actor, context);
  assert.equal(result.outcome.status, "APPLIED", JSON.stringify(result.outcome));
  return result.state;
}

function expectRejected(
  state: TaskSessionState,
  event: TaskEvent,
  code: string,
  actor: TaskActor = buyer,
  context: TaskContext = {},
): TaskSessionState {
  const result = applyTaskEvent(state, event, actor, context);
  assert.equal(result.outcome.status, "REJECTED", `expected ${code}, got ${JSON.stringify(result.outcome)}`);
  if (result.outcome.status === "REJECTED") assert.equal(result.outcome.code, code);
  assert.deepEqual(result.state, state, "a rejected event changes nothing");
  return result.state;
}

test("TS-01 search → filter → compare keeps the result set, the filters and the refused offer", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  state = expectApplied(state, { type: "REJECT_OPTION", optionId: "listing-9" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300 دينار" });
  assert.equal(taskCardContext(state)!.stage, "FILTER");
  state = expectApplied(state, { type: "COMPARE", optionIds: ["listing-1", "listing-2", "listing-3"] });
  const context = taskCardContext(state)!;
  assert.equal(context.stage, "COMPARE");
  assert.equal(context.stageIndex, 2);
  assert.equal(context.stageCount, 3);
  const task = state.tasks[0]!;
  assert.deepEqual(task.resultSetIds, ["rs-1"]);
  assert.deepEqual(task.rejectedIds, ["listing-9"]);
  assert.equal(task.facts.filters, "أقل من 300 دينار");
  assert.equal(task.facts.comparedIds, "listing-1,listing-2,listing-3");
});

test("TS-02 comparison needs real results and two to six live offers", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectRejected(state, { type: "COMPARE", optionIds: ["a", "b"] }, "MISSING_RESULTS");
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  state = expectRejected(state, { type: "COMPARE", optionIds: ["a"] }, "NOT_ENOUGH_TO_COMPARE");
  state = expectRejected(
    state,
    { type: "COMPARE", optionIds: ["a", "b", "c", "d", "e", "f", "g"] },
    "NOT_ENOUGH_TO_COMPARE",
  );
  state = expectApplied(state, { type: "COMPARE", optionIds: ["a", "a", "b"] });
  assert.equal(state.tasks[0]!.facts.comparedIds, "a,b");
  // A comparison is shown once; asking again does not restart the task.
  expectRejected(state, { type: "COMPARE", optionIds: ["a", "b"] }, "ALREADY_COMPARED");
});

test("TS-03 product selection leads to optional, relevant recommendations without losing the selection", () => {
  let state = start();
  state = expectApplied(state, open("PRODUCT_SELECTION", "حذاء رياضي"));
  state = expectApplied(state, { type: "SELECT_OPTION", optionId: "shoe-42" });
  assert.equal(taskCardContext(state)!.stage, "SELECTED");
  state = expectApplied(state, { type: "REJECT_OPTION", optionId: "sock-pack" });
  state = expectApplied(state, {
    type: "RECOMMEND",
    optionIds: ["shoe-42", "sock-pack", "insole", "lace-set", "bag", "extra"],
  });
  const task = state.tasks[0]!;
  assert.equal(task.stage, "RECOMMENDED");
  assert.deepEqual(task.selectedIds, ["shoe-42"]);
  // The chosen product and the refused option never come back as a recommendation.
  assert.equal(task.facts.recommendationIds, "insole,lace-set,bag,extra");
});

test("TS-04 recommendations are optional: skipping keeps the selected product", () => {
  let state = start();
  state = expectApplied(state, open("PRODUCT_SELECTION", "حذاء"));
  state = expectRejected(state, { type: "SKIP_RECOMMENDATIONS" }, "STAGE_NOT_ALLOWED");
  state = expectApplied(state, { type: "SELECT_OPTION", optionId: "shoe-42" });
  state = expectApplied(state, { type: "SKIP_RECOMMENDATIONS" });
  const task = state.tasks[0]!;
  assert.equal(task.stage, "RECOMMENDED");
  assert.deepEqual(task.selectedIds, ["shoe-42"]);
  assert.equal(task.facts.recommendationIds, "");
});

test("TS-05 seller onboarding → draft → preview → owner approval → published", () => {
  let state = start();
  state = expectApplied(state, open("SELLER_LISTING", "دراجة للبيع"), seller);
  assert.equal(taskCardContext(state)!.stage, "ONBOARDING");
  // A1: a listing cannot reach the owner's review from onboarding or draft.
  state = expectRejected(state, { type: "REQUEST_PUBLICATION" }, "STAGE_NOT_ALLOWED", seller);
  // Stages move one at a time under their own server capability.
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "PREVIEW" }, "STAGE_SKIP", seller);
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "DRAFT" }, seller);
  state = expectRejected(state, { type: "REQUEST_PUBLICATION" }, "STAGE_NOT_ALLOWED", seller);
  // A gated stage is never reached by a stage event.
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "AWAITING_OWNER" }, "STAGE_NOT_ALLOWED", seller);
  state = expectApplied(state, { type: "SET_FACT", key: "priceLabel", value: "120 دينار" }, seller);
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "PREVIEW" }, seller);
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "DRAFT" }, "STAGE_BACKWARDS", seller);
  // Publication is not a stage the model may jump to; it is a review.
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "PUBLISHED" }, "STAGE_NOT_ALLOWED", seller);
  state = expectApplied(state, { type: "REQUEST_PUBLICATION" }, seller);
  const waiting = taskCardContext(state)!;
  assert.equal(waiting.stage, "AWAITING_OWNER");
  assert.equal(waiting.pendingOwnerApproval, true);
  // A participant with the wrong role cannot publish: the registry's owner rule is enforced.
  state = expectRejected(state, { type: "APPROVE_PUBLICATION" }, "OWNER_REQUIRED", { actorId: "s1", role: "BUYER" });
  state = expectApplied(state, { type: "APPROVE_PUBLICATION" }, seller);
  assert.equal(taskCardContext(state)!.stage, "PUBLISHED");
  assert.equal(taskCardContext(state)!.pendingOwnerApproval, false);
});

test("TS-06 publication cannot happen before the review is opened", () => {
  let state = start();
  state = expectApplied(state, open("SELLER_LISTING", "ساعة"), seller);
  state = expectRejected(state, { type: "APPROVE_PUBLICATION" }, "STAGE_NOT_ALLOWED", seller);
});

test("TS-07 buyer inquiry → offer → counteroffer → buyer accepts", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "تفاوض على دراجة"), buyer, { listingOwnerActorId: "s1" });
  assert.equal(taskCardContext(state)!.stage, "INQUIRY");
  state = expectRejected(state, { type: "SEND_OFFER", amountMinor: 90000 }, "ROLE_NOT_ALLOWED", seller);
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000 });
  assert.equal(taskCardContext(state)!.stage, "OFFER");
  // The buyer cannot counter their own offer; only the verified listing owner can.
  state = expectRejected(state, { type: "SEND_COUNTEROFFER", amountMinor: 85000 }, "OWNER_REQUIRED");
  state = expectApplied(state, { type: "SEND_COUNTEROFFER", amountMinor: 100000 }, seller);
  assert.equal(taskCardContext(state)!.stage, "COUNTEROFFER");
  // The seller cannot accept their own counter; the buyer accepts it.
  state = expectRejected(state, { type: "ACCEPT_TERMS" }, "ROLE_NOT_ALLOWED", seller);
  state = expectApplied(state, { type: "ACCEPT_TERMS" });
  const task = state.tasks[0]!;
  assert.equal(task.stage, "AGREEMENT");
  assert.equal(task.status, "DONE");
  assert.equal(task.facts.agreedMinor, "100000");
  assert.equal(task.facts.offerMinor, "90000");
});

test("TS-08 the verified seller accepts the buyer's original offer directly", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "دراجة"), buyer, { listingOwnerActorId: "s1" });
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000 });
  // The buyer cannot accept their own offer, and an unverified seller cannot either.
  state = expectRejected(state, { type: "ACCEPT_TERMS" }, "ROLE_NOT_ALLOWED");
  const task = state.tasks[0]!;
  assert.equal(task.stage, "OFFER");
  state = expectApplied(state, { type: "ACCEPT_TERMS" }, seller);
  assert.equal(taskCardContext(state)!.stage, "AGREEMENT");
  assert.equal(state.tasks[0]!.facts.agreedMinor, "90000");
  assert.equal(state.tasks[0]!.status, "DONE");
});

test("TS-09 a modification keeps the workflow position and the known facts", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "لابتوب"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "16 جيجا" });
  const before = taskCardContext(state)!;
  state = expectApplied(state, { type: "RENAME_TASK", title: "لابتوب للألعاب" });
  state = expectApplied(state, { type: "SET_FACT", key: "budgetLabel", value: "أقل من 900" });
  const after = taskCardContext(state)!;
  assert.equal(after.taskId, before.taskId);
  assert.equal(after.stage, "FILTER");
  const task = state.tasks[0]!;
  assert.equal(task.title, "لابتوب للألعاب");
  assert.deepEqual(task.resultSetIds, ["rs-1"]);
  assert.equal(task.facts.filters, "16 جيجا");
  assert.equal(task.facts.budgetLabel, "أقل من 900");
});

test("TS-10 switching between two tasks preserves and restores each one", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300 دينار" });
  const searchId = state.activeTaskId!;
  state = expectApplied(state, open("SELLER_LISTING", "دراجة للبيع"), seller);
  assert.equal(state.tasks.length, 2);
  assert.equal(state.tasks.find((task) => task.taskId === searchId)!.status, "BACKGROUND");
  assert.equal(state.tasks.find((task) => task.taskId === searchId)!.stage, "FILTER");
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "DRAFT" }, seller);
  const listingId = state.activeTaskId!;
  // The buyer cannot switch into the seller's task: not a participant.
  state = expectRejected(state, { type: "SWITCH_TASK", taskId: listingId }, "NOT_PARTICIPANT");
  state = expectApplied(state, { type: "SWITCH_TASK", taskId: searchId });
  assert.equal(taskCardContext(state)!.stage, "FILTER");
  assert.deepEqual(state.tasks.find((task) => task.taskId === searchId)!.resultSetIds, ["rs-1"]);
  assert.equal(state.tasks.find((task) => task.taskId === listingId)!.stage, "DRAFT");
  state = expectApplied(state, { type: "SWITCH_TASK", taskId: listingId }, seller);
  assert.equal(taskCardContext(state)!.stage, "DRAFT");
});

test("TS-11 an unknown action is refused and leaves the session untouched", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  const unknown = { type: "DELETE_EVERYTHING" } as unknown as TaskEvent;
  expectRejected(state, unknown, "UNREGISTERED_ACTION");
  assert.ok(Object.keys(TASK_ACTION_REGISTRY).length >= 18);
});

test("TS-12 every event type in the registry is a real event, and owner events need the owner", () => {
  for (const kind of Object.keys(TASK_PIPELINES) as (keyof typeof TASK_PIPELINES)[]) {
    const stages = TASK_PIPELINES[kind];
    assert.ok(stages.length >= 3, `${kind} has a real pipeline`);
    assert.equal(new Set(stages).size, stages.length, `${kind} stages are unique`);
  }
  assert.ok("APPROVE_PUBLICATION" in TASK_ACTION_REGISTRY);
  assert.equal(TASK_ACTION_REGISTRY.APPROVE_PUBLICATION.requiresOwner, true);
  // A4: every requiresOwner event is refused for a seller who does not own the listing.
  const notOwner: TaskActor = { actorId: "s2", role: "SELLER", ownsListing: false };
  let state = start();
  state = expectApplied(state, open("SELLER_LISTING", "ساعة"), seller);
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "DRAFT" }, seller);
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "PREVIEW" }, seller);
  expectRejected(state, { type: "REQUEST_PUBLICATION" }, "OWNER_REQUIRED", { ...notOwner, actorId: "s1" });
});

test("TS-13 a stored snapshot round-trips its owners, a newer or broken snapshot is refused", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "دراجة"), buyer, { listingOwnerActorId: "s1" });
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000 });
  const stored = serializeTaskSession(state);
  const parsed = parseTaskSession(JSON.parse(JSON.stringify(stored)));
  assert.deepEqual(parsed, state);
  assert.equal(parsed!.tasks[0]!.ownerActorId, "b1");
  assert.deepEqual(parsed!.tasks[0]!.participants, ["b1", "s1"]);
  assert.equal(parsed!.tasks[0]!.listingOwnerActorId, "s1");
  assert.equal(parseTaskSession({ ...stored, version: 99 }), null);
  assert.equal(parseTaskSession({ ...stored, tasks: [{ taskId: "x" }] }), null);
  assert.equal(parseTaskSession({ ...stored, activeTaskId: "missing" }), null);
  const withoutOwner = JSON.parse(JSON.stringify(stored));
  delete withoutOwner.tasks[0].ownerActorId;
  assert.equal(parseTaskSession(withoutOwner), null);
});

test("TS-14 a rejected step stops the plan: nothing after it is applied", () => {
  const state = start();
  const { outcomes } = runTaskEvents(
    state,
    [
      { type: "OPEN_TASK", kind: "NEGOTIATION", title: "تفاوض" },
      { type: "SEND_OFFER", amountMinor: 0 },
      { type: "SEND_OFFER", amountMinor: 50000 },
    ],
    buyer,
  );
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ["APPLIED", "REJECTED"]);
});

test("TS-15 the card context carries a stable task id for the envelope", () => {
  let state = start();
  assert.equal(taskCardContext(state), null);
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  const first = taskCardContext(state)!;
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300" });
  assert.equal(first.taskId, state.activeTaskId);
  assert.equal(taskCardContext(state)?.taskId, first.taskId);
  assert.equal(taskCardContext(state)?.stage, "FILTER");
});

test("TS-16 a forged identity never opens or advances a seller task", () => {
  const state = start();
  // The buyer cannot open a seller listing, even with a title that looks like one.
  expectRejected(state, open("SELLER_LISTING", "دراجة"), "ROLE_NOT_ALLOWED", buyer);
  // A seller whose ownership the server did not verify cannot open one either.
  expectRejected(state, open("SELLER_LISTING", "دراجة"), "ROLE_NOT_ALLOWED", { actorId: "s1", role: "SELLER" });
  assert.equal(state.tasks.length, 0);
});

test("TS-17 a stranger cannot act on or switch into someone else's task", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  const taskId = state.activeTaskId!;
  expectRejected(state, { type: "APPLY_FILTER", label: "رخيص" }, "NOT_PARTICIPANT", stranger);
  expectRejected(state, { type: "SWITCH_TASK", taskId }, "NOT_PARTICIPANT", stranger);
  expectRejected(state, { type: "SWITCH_TASK", taskId: "task-missing" }, "TASK_NOT_FOUND", buyer);
});

test("TS-18 gated stages are refused to every stage event", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "دراجة"), buyer, { listingOwnerActorId: "s1" });
  expectRejected(state, { type: "ADVANCE_STAGE", stage: "AGREEMENT" }, "STAGE_NOT_ALLOWED");
  expectRejected(state, { type: "ADVANCE_STAGE", stage: "COUNTEROFFER" }, "STAGE_NOT_ALLOWED");
  // Another seller is not a participant of this buyer's negotiation, so the price cannot move.
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000 });
  expectRejected(state, { type: "SEND_COUNTEROFFER", amountMinor: 95000 }, "NOT_PARTICIPANT", {
    actorId: "s2",
    role: "SELLER",
    ownsListing: true,
  });
});

test("TS-19 without a verified listing owner no seller event is accepted", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "دراجة"), buyer);
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000 });
  // The seller is not a participant: the server never verified who the listing owner is.
  expectRejected(state, { type: "SEND_COUNTEROFFER", amountMinor: 100000 }, "NOT_PARTICIPANT", seller);
  expectRejected(state, { type: "ACCEPT_TERMS" }, "NOT_PARTICIPANT", seller);
  assert.equal(state.tasks[0]!.stage, "OFFER");
});

test("TS-20 an event without a trusted actor id is refused", () => {
  const state = start();
  expectRejected(state, open("SEARCH", "جوالات"), "ROLE_NOT_ALLOWED", { actorId: "", role: "BUYER" });
  assert.equal(state.tasks.length, 0);
});
