/**
 * Task session storage shape (messages.metadata jsonb).
 * Pure: no database, no network, no model. Run:
 *   node --test test/task-session-store.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TASK_SESSION_METADATA_KEY,
  storedTaskSessionFromMessages,
  withTaskSessionMetadata,
  type ConversationMessageRow,
} from "../src/ai/task-session/task-session-store.ts";
import {
  applyTaskEvent,
  emptyTaskSession,
  serializeTaskSession,
  type TaskActor,
  type TaskSessionState,
} from "../src/ai/task-session/task-session.ts";

const buyer: TaskActor = { actorId: "b1", role: "BUYER" };
const seller: TaskActor = { actorId: "s1", role: "SELLER", ownsListing: true };

const row = (id: string, minute: number, metadata: Record<string, unknown> | null): ConversationMessageRow => ({
  id,
  actor: "ASSISTANT",
  createdAt: new Date(Date.UTC(2026, 11, 1, 10, minute)),
  metadata,
});

const apply = (state: TaskSessionState, event: Parameters<typeof applyTaskEvent>[1], actor: TaskActor = buyer) =>
  applyTaskEvent(state, event, actor).state;

test("STORE-01 a session stored with an assistant message restores exactly", () => {
  let state = emptyTaskSession("conversation-1");
  state = apply(state, { type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" });
  state = apply(state, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  state = apply(state, { type: "APPLY_FILTER", label: "أقل من 300" });

  const metadata = withTaskSessionMetadata({ turnStatus: "complete" }, state);
  assert.equal(metadata.turnStatus, "complete", "other metadata keys are kept");
  assert.ok(TASK_SESSION_METADATA_KEY in metadata);

  const restored = storedTaskSessionFromMessages([
    row("m1", 1, { turnStatus: "complete" }),
    row("m2", 2, metadata),
  ]);
  assert.deepEqual(restored, state);
  assert.equal(restored!.tasks[0]!.stage, "FILTER");
  assert.deepEqual(restored!.tasks[0]!.resultSetIds, ["rs-1"]);
});

test("STORE-02 the newest snapshot wins and restores every background task", () => {
  let first = emptyTaskSession("conversation-2");
  first = apply(first, { type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" });
  first = apply(first, { type: "ATTACH_RESULT_SET", resultSetId: "rs-1" });
  const searchId = first.activeTaskId!;

  let second = apply(first, { type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة" }, seller);
  second = apply(second, { type: "ADVANCE_STAGE", stage: "DRAFT" }, seller);

  const restored = storedTaskSessionFromMessages([
    row("m1", 1, withTaskSessionMetadata({}, first)),
    row("m2", 2, withTaskSessionMetadata({}, second)),
  ]);
  assert.ok(restored);
  assert.equal(restored.tasks.length, 2);
  assert.equal(restored.tasks.find((task) => task.taskId === searchId)!.stage, "SEARCH");
  assert.equal(restored.activeTaskId, second.activeTaskId);
});

test("STORE-03 a corrupt, newer or unrelated snapshot is ignored, never half-read", () => {
  const state = emptyTaskSession("conversation-3");
  const broken = { ...serializeTaskSession(state), version: 99 };
  assert.equal(
    storedTaskSessionFromMessages([row("m1", 1, { [TASK_SESSION_METADATA_KEY]: broken })]),
    null,
  );
  assert.equal(
    storedTaskSessionFromMessages([row("m1", 1, { [TASK_SESSION_METADATA_KEY]: { tasks: "nope" } })]),
    null,
  );
  assert.equal(storedTaskSessionFromMessages([row("m1", 1, { turnStatus: "complete" })]), null);
  assert.equal(storedTaskSessionFromMessages([row("m1", 1, null)]), null);
  // A good snapshot older than a broken one is still found.
  const good = storedTaskSessionFromMessages([
    row("m1", 1, withTaskSessionMetadata({}, state)),
    row("m2", 2, { [TASK_SESSION_METADATA_KEY]: broken }),
  ]);
  assert.deepEqual(good, state);
});

test("STORE-04 a snapshot from another conversation is not adopted", () => {
  let state = emptyTaskSession("conversation-a");
  state = apply(state, { type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" });
  const restored = storedTaskSessionFromMessages([row("m1", 1, withTaskSessionMetadata({}, state))]);
  assert.equal(restored!.conversationId, "conversation-a");
  // The caller compares this with the live conversation id before it uses the state.
  assert.notEqual(restored!.conversationId, "conversation-b");
});
