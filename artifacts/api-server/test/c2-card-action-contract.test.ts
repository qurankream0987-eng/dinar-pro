/**
 * C2 step 1 — the shared card event contract (pure, no database).
 * A card event names its task and the task seq it was built from; edits are typed; the result is
 * APPLIED, STALE (with the current card) or REJECTED. Unknown versions and loose shapes are refused.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CardActionEventSchema, CardActionResultSchema, parseCardActionEvent } from "@workspace/api-zod/card-action";
import { CardEnvelopeSchema } from "@workspace/api-zod/surface-composition";

const base = () => ({
  schemaVersion: 1 as const,
  conversationId: randomUUID(),
  surfaceId: "SELLER_DRAFT:task-1",
  taskId: "task-1",
  expectedTaskSeq: 3,
  actionId: "EDIT_FIELDS",
  edits: [{ field: "PRICE" as const, value: "25" }],
  idempotencyKey: randomUUID(),
});

const envelope = (taskSeq: number) => CardEnvelopeSchema.parse({
  schemaVersion: 1, surfaceType: "SELLER_DRAFT", surfaceId: "SELLER_DRAFT:task-1",
  resource: { kind: "LISTING" }, conversationId: randomUUID(), taskId: "task-1", taskSeq,
  context: { marketId: "JO", currency: "JOD" }, status: { lifecycle: "READY" },
  allowedActions: ["EDIT_FIELDS", "PUBLISH"], refresh: { strategy: "SSE" },
  sourceTimestamp: new Date().toISOString(), accessibility: { label: "مسودة إعلان" },
});

test("a well-formed edit event parses", () => {
  assert.ok(parseCardActionEvent(base()));
});

test("unknown version, extra keys and free text are refused", () => {
  assert.equal(parseCardActionEvent({ ...base(), schemaVersion: 2 }), null);
  assert.equal(parseCardActionEvent({ ...base(), text: "انشره" }), null);
  assert.equal(parseCardActionEvent({ ...base(), price: 1 }), null);
  assert.equal(parseCardActionEvent({ ...base(), edits: [{ field: "STATUS", value: "PUBLISHED" }] }), null);
});

test("edits belong to EDIT_FIELDS only, once per field", () => {
  assert.equal(parseCardActionEvent({ ...base(), edits: undefined }), null);
  assert.equal(parseCardActionEvent({ ...base(), actionId: "PUBLISH" }), null);
  assert.ok(parseCardActionEvent({ ...base(), actionId: "PUBLISH", edits: undefined }));
  assert.equal(parseCardActionEvent({ ...base(), edits: [{ field: "PRICE", value: "1" }, { field: "PRICE", value: "2" }] }), null);
});

test("expectedTaskSeq and idempotency key are required", () => {
  const { expectedTaskSeq: _s, ...noSeq } = base();
  const { idempotencyKey: _k, ...noKey } = base();
  assert.equal(CardActionEventSchema.safeParse(noSeq).success, false);
  assert.equal(CardActionEventSchema.safeParse(noKey).success, false);
  assert.equal(parseCardActionEvent({ ...base(), expectedTaskSeq: -1 }), null);
});

test("the envelope carries taskSeq; results are APPLIED, STALE or REJECTED", () => {
  assert.equal(envelope(4).taskSeq, 4);
  assert.ok(CardActionResultSchema.parse({ status: "APPLIED", taskSeq: 4, envelope: envelope(4) }));
  assert.ok(CardActionResultSchema.parse({ status: "STALE", taskSeq: 5, envelope: envelope(5), message: "تغيّرت البيانات؛ هذه النسخة الحالية." }));
  assert.ok(CardActionResultSchema.parse({ status: "REJECTED", reason: "PUBLICATION_REQUIREMENTS", message: "ينقص: صورة", fields: ["IMAGE"] }));
  assert.equal(CardActionResultSchema.safeParse({ status: "STALE", taskSeq: 5, envelope: envelope(5) }).success, false, "a stale result explains itself");
});
