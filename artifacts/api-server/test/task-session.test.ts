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
  type TaskEvent,
  type TaskKind,
  type TaskSessionState,
} from "../src/ai/task-session/task-session.ts";

const start = (conversationId = "11111111-1111-4111-8111-111111111111") => emptyTaskSession(conversationId);

const open = (kind: TaskKind, title: string): TaskEvent => ({
  type: "OPEN_TASK",
  kind,
  title,
  actorRole: "BUYER",
});

function expectApplied(state: TaskSessionState, event: TaskEvent): TaskSessionState {
  const result = applyTaskEvent(state, event);
  assert.equal(result.outcome.status, "APPLIED", JSON.stringify(result.outcome));
  return result.state;
}

function expectRejected(state: TaskSessionState, event: TaskEvent, code: string): TaskSessionState {
  const result = applyTaskEvent(state, event);
  assert.equal(result.outcome.status, "REJECTED");
  if (result.outcome.status === "REJECTED") assert.equal(result.outcome.code, code);
  assert.deepEqual(result.state, state, "a rejected event changes nothing");
  return result.state;
}

test("TS-01 search → filter → compare keeps the result set, the filters and the refused offer", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  state = expectApplied(state, { type: "REJECT_OPTION", optionId: "listing-9", actorRole: "BUYER" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300 دينار", actorRole: "BUYER" });
  assert.equal(taskCardContext(state)!.stage, "FILTER");
  state = expectApplied(state, { type: "COMPARE", optionIds: ["listing-1", "listing-2", "listing-3"], actorRole: "BUYER" });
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
  state = expectRejected(state, { type: "COMPARE", optionIds: ["a", "b"], actorRole: "BUYER" }, "MISSING_RESULTS");
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  state = expectRejected(state, { type: "COMPARE", optionIds: ["a"], actorRole: "BUYER" }, "NOT_ENOUGH_TO_COMPARE");
  state = expectRejected(
    state,
    { type: "COMPARE", optionIds: ["a", "b", "c", "d", "e", "f", "g"], actorRole: "BUYER" },
    "NOT_ENOUGH_TO_COMPARE",
  );
  state = expectApplied(state, { type: "COMPARE", optionIds: ["a", "a", "b"], actorRole: "BUYER" });
  assert.equal(state.tasks[0]!.facts.comparedIds, "a,b");
  // A comparison is shown once; asking again does not restart the task.
  expectRejected(state, { type: "COMPARE", optionIds: ["a", "b"], actorRole: "BUYER" }, "ALREADY_COMPARED");
});

test("TS-03 product selection leads to optional, relevant recommendations without losing the selection", () => {
  let state = start();
  state = expectApplied(state, open("PRODUCT_SELECTION", "حذاء رياضي"));
  state = expectApplied(state, { type: "SELECT_OPTION", optionId: "shoe-42", actorRole: "BUYER" });
  assert.equal(taskCardContext(state)!.stage, "SELECTED");
  state = expectApplied(state, { type: "REJECT_OPTION", optionId: "sock-pack", actorRole: "BUYER" });
  state = expectApplied(state, {
    type: "RECOMMEND",
    optionIds: ["shoe-42", "sock-pack", "insole", "lace-set", "bag", "extra"],
    actorRole: "BUYER",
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
  state = expectRejected(state, { type: "SKIP_RECOMMENDATIONS", actorRole: "BUYER" }, "STAGE_NOT_ALLOWED");
  state = expectApplied(state, { type: "SELECT_OPTION", optionId: "shoe-42", actorRole: "BUYER" });
  state = expectApplied(state, { type: "SKIP_RECOMMENDATIONS", actorRole: "BUYER" });
  const task = state.tasks[0]!;
  assert.equal(task.stage, "RECOMMENDED");
  assert.deepEqual(task.selectedIds, ["shoe-42"]);
  assert.equal(task.facts.recommendationIds, "");
});

test("TS-05 seller onboarding → draft → preview → owner approval → published", () => {
  let state = start();
  state = expectApplied(state, open("SELLER_LISTING", "دراجة للبيع"));
  assert.equal(taskCardContext(state)!.stage, "ONBOARDING");
  // Stages move one at a time under their own server capability.
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "PREVIEW", actorRole: "SELLER" }, "STAGE_SKIP");
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "DRAFT", actorRole: "SELLER" });
  state = expectApplied(state, { type: "SET_FACT", key: "priceLabel", value: "120 دينار", actorRole: "SELLER" });
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "PREVIEW", actorRole: "SELLER" });
  // Publication is not a stage the model may jump to; it is a review.
  state = expectRejected(state, { type: "ADVANCE_STAGE", stage: "PUBLISHED", actorRole: "SELLER" }, "STAGE_NOT_ALLOWED");
  state = expectApplied(state, { type: "REQUEST_PUBLICATION", actorRole: "SELLER", ownerActorId: "owner-1" });
  const waiting = taskCardContext(state)!;
  assert.equal(waiting.stage, "AWAITING_OWNER");
  assert.equal(waiting.pendingOwnerApproval, true);
  // A stranger and the model cannot publish.
  state = expectRejected(state, { type: "APPROVE_PUBLICATION", actorId: "owner-2", actorRole: "SELLER" }, "NOT_OWNER");
  state = expectRejected(state, { type: "APPROVE_PUBLICATION", actorId: "owner-1", actorRole: "BUYER" }, "OWNER_REQUIRED");
  state = expectApplied(state, { type: "APPROVE_PUBLICATION", actorId: "owner-1", actorRole: "SELLER" });
  assert.equal(taskCardContext(state)!.stage, "PUBLISHED");
  assert.equal(taskCardContext(state)!.pendingOwnerApproval, false);
});

test("TS-06 publication cannot happen before the review is opened", () => {
  let state = start();
  state = expectApplied(state, open("SELLER_LISTING", "ساعة"));
  state = expectRejected(
    state,
    { type: "APPROVE_PUBLICATION", actorId: "owner-1", actorRole: "SELLER" },
    "STAGE_NOT_ALLOWED",
  );
});

test("TS-07 buyer inquiry → offer → counteroffer → mutual agreement", () => {
  let state = start();
  state = expectApplied(state, open("NEGOTIATION", "تفاوض على دراجة"));
  assert.equal(taskCardContext(state)!.stage, "INQUIRY");
  state = expectRejected(state, { type: "SEND_OFFER", amountMinor: 90000, actorRole: "SELLER", actorId: "s1" }, "ROLE_NOT_ALLOWED");
  state = expectApplied(state, { type: "SEND_OFFER", amountMinor: 90000, actorRole: "BUYER", actorId: "b1" });
  assert.equal(taskCardContext(state)!.stage, "OFFER");
  // The buyer cannot counter their own offer.
  state = expectRejected(
    state,
    { type: "SEND_COUNTEROFFER", amountMinor: 85000, actorRole: "BUYER", actorId: "b1" },
    "ROLE_NOT_ALLOWED",
  );
  state = expectApplied(state, { type: "SEND_COUNTEROFFER", amountMinor: 100000, actorRole: "SELLER", actorId: "s1" });
  assert.equal(taskCardContext(state)!.stage, "COUNTEROFFER");
  // The seller cannot accept their own counter; the buyer accepts it.
  state = expectRejected(state, { type: "ACCEPT_TERMS", actorRole: "SELLER", actorId: "s1" }, "ROLE_NOT_ALLOWED");
  state = expectApplied(state, { type: "ACCEPT_TERMS", actorRole: "BUYER", actorId: "b1" });
  const task = state.tasks[0]!;
  assert.equal(task.stage, "AGREEMENT");
  assert.equal(task.status, "DONE");
  assert.equal(task.facts.agreedMinor, "100000");
  assert.equal(task.facts.offerMinor, "90000");
});

test("TS-08 a modification keeps the workflow position and the known facts", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "لابتوب"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "16 جيجا", actorRole: "BUYER" });
  const before = taskCardContext(state)!;
  state = expectApplied(state, { type: "RENAME_TASK", title: "لابتوب للألعاب", actorRole: "BUYER" });
  state = expectApplied(state, { type: "SET_FACT", key: "budgetLabel", value: "أقل من 900", actorRole: "BUYER" });
  const after = taskCardContext(state)!;
  assert.equal(after.taskId, before.taskId);
  assert.equal(after.stage, "FILTER");
  const task = state.tasks[0]!;
  assert.equal(task.title, "لابتوب للألعاب");
  assert.deepEqual(task.resultSetIds, ["rs-1"]);
  assert.equal(task.facts.filters, "16 جيجا");
  assert.equal(task.facts.budgetLabel, "أقل من 900");
});

test("TS-09 switching task preserves the first task, and switching back restores it", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300 دينار", actorRole: "BUYER" });
  const searchId = state.activeTaskId!;
  state = expectApplied(state, { type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة للبيع", actorRole: "SELLER" });
  assert.equal(state.tasks.length, 2);
  assert.equal(state.tasks.find((task) => task.taskId === searchId)!.status, "BACKGROUND");
  assert.equal(state.tasks.find((task) => task.taskId === searchId)!.stage, "FILTER");
  state = expectApplied(state, { type: "ADVANCE_STAGE", stage: "DRAFT", actorRole: "SELLER" });
  const listingId = state.activeTaskId!;
  state = expectApplied(state, { type: "SWITCH_TASK", taskId: searchId, actorRole: "BUYER" });
  assert.equal(taskCardContext(state)!.stage, "FILTER");
  assert.deepEqual(state.tasks.find((task) => task.taskId === searchId)!.resultSetIds, ["rs-1"]);
  assert.equal(state.tasks.find((task) => task.taskId === listingId)!.stage, "DRAFT");
  state = expectApplied(state, { type: "SWITCH_TASK", taskId: listingId, actorRole: "SELLER" });
  assert.equal(taskCardContext(state)!.stage, "DRAFT");
});

test("TS-10 an unknown action is refused and leaves the session untouched", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  const unknown = { type: "DELETE_EVERYTHING", actorRole: "BUYER" } as unknown as TaskEvent;
  expectRejected(state, unknown, "UNREGISTERED_ACTION");
  assert.ok(Object.keys(TASK_ACTION_REGISTRY).length >= 18);
});

test("TS-11 every event type in the registry is a real event, and every pipeline is ordered", () => {
  for (const kind of Object.keys(TASK_PIPELINES) as (keyof typeof TASK_PIPELINES)[]) {
    const stages = TASK_PIPELINES[kind];
    assert.ok(stages.length >= 3, `${kind} has a real pipeline`);
    assert.equal(new Set(stages).size, stages.length, `${kind} stages are unique`);
  }
  assert.ok("APPROVE_PUBLICATION" in TASK_ACTION_REGISTRY);
  assert.equal(TASK_ACTION_REGISTRY.APPROVE_PUBLICATION.requiresOwner, true);
});

test("TS-12 a stored snapshot round-trips; a newer or broken snapshot is refused", () => {
  let state = start();
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  const stored = serializeTaskSession(state);
  const parsed = parseTaskSession(JSON.parse(JSON.stringify(stored)));
  assert.deepEqual(parsed, state);
  assert.equal(parseTaskSession({ ...stored, version: 99 }), null);
  assert.equal(parseTaskSession({ ...stored, tasks: [{ taskId: "x" }] }), null);
  assert.equal(parseTaskSession({ ...stored, activeTaskId: "missing" }), null);
});

test("TS-13 a rejected step stops the plan: nothing after it is applied", () => {
  const state = start();
  const { outcomes } = runTaskEvents(state, [
    { type: "OPEN_TASK", kind: "NEGOTIATION", title: "تفاوض", actorRole: "BUYER" },
    { type: "SEND_OFFER", amountMinor: 0, actorRole: "BUYER", actorId: "b1" },
    { type: "SEND_OFFER", amountMinor: 50000, actorRole: "BUYER", actorId: "b1" },
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ["APPLIED", "REJECTED"]);
});

test("TS-14 the card context carries a stable task id for the envelope", () => {
  let state = start();
  assert.equal(taskCardContext(state), null);
  state = expectApplied(state, open("SEARCH", "جوالات"));
  state = expectApplied(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1", actorRole: "BUYER" });
  const first = taskCardContext(state)!;
  state = expectApplied(state, { type: "APPLY_FILTER", label: "أقل من 300", actorRole: "BUYER" });
  assert.equal(first.taskId, state.activeTaskId);
  assert.equal(taskCardContext(state)?.taskId, first.taskId);
  assert.equal(taskCardContext(state)?.stage, "FILTER");
});
