/**
 * C2 step 2 — the one server gate for card events (contract: @workspace/api-zod/card-action).
 *
 * A card belongs to one piece of conversation state, read from where that state already lives
 * (no new table, no migration):
 *  - TASK  (taskId = the task's id): messages.metadata.taskSession; version = task.updatedAtSeq.
 *  - DRAFT (taskId = "draft:<conversationId>"): the seller's draft cards (SELL surface blocks);
 *    version = how many draft cards the conversation holds. Every chat or card edit appends one,
 *    so the number only grows.
 *
 * Every event: authenticated owner of the conversation → row lock on the conversation → retry of
 * the same idempotency key returns the first answer → version check (STALE returns the current
 * card, nothing applied) → the action, through the existing reducer or draft code only.
 * The chat writes the same state, so both always show the same version.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { aiUiBlocks, conversations, db, messages } from "@workspace/db";
import type { CardActionEvent, CardActionResult, CardEditableField } from "@workspace/api-zod/card-action";
import { buildCardEnvelope } from "./card-envelope";
import { runTaskEvents, type TaskEvent, type TaskRecord, type TaskSessionState } from "./task-session/task-session";
import { storedTaskSessionFromMessages, withTaskSessionMetadata } from "./task-session/task-session-store";

export const DRAFT_TASK_PREFIX = "draft:";
export const draftTaskId = (conversationId: string) => `${DRAFT_TASK_PREFIX}${conversationId}`;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Market = { id: string; currencyCode: string };
type BlockRow = typeof aiUiBlocks.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

/** Card actions that change task state only. Actions with real effects (publish, pay, accept)
 *  keep their own server-checked review routes until they are bridged here explicitly. */
const TASK_ACTIONS: Record<string, (task: TaskRecord) => TaskEvent[]> = {
  CANCEL_TASK: () => [{ type: "CLOSE_TASK", outcome: "CANCELLED" }],
  RESUME_TASK: (task) => [{ type: "SWITCH_TASK", taskId: task.taskId }],
  SKIP_RECOMMENDATIONS: () => [{ type: "SKIP_RECOMMENDATIONS" }],
};

/** The draft-card handler is registered by step 3 (in-card editing through the chat's draft code). */
export type DraftActionHandler = (input: {
  tx: Tx; conversationId: string; market: Market; actorId: string; event: CardActionEvent; latest: BlockRow;
  /** The version the new draft card will carry, and the metadata its reply message must hold. */
  nextSeq: number; stamp: Record<string, unknown>;
}) => Promise<{ status: "APPLIED"; message?: string } | { status: "REJECTED"; reason: Rejection; message: string; fields?: CardEditableField[] }>;
let draftHandler: DraftActionHandler | undefined;
export function registerDraftActionHandler(handler: DraftActionHandler) { draftHandler = handler; }

type Rejection = Extract<CardActionResult, { status: "REJECTED" }>["reason"];
const STALE_MESSAGE = "تغيّرت هذه البيانات منذ عرض البطاقة؛ هذه النسخة الحالية. راجعها ثم أعد المحاولة.";
const rejected = (reason: Rejection, message: string): CardActionResult => ({ status: "REJECTED", reason, message });

const isDraftBlock = (row: BlockRow) =>
  row.blockType === "SURFACE" && (row.payload as Record<string, unknown> | null)?.surface === "SELL";

function envelopeFor(row: BlockRow, conversationId: string, market: Market, taskId: string, taskSeq: number) {
  const payload = row.payload as Record<string, unknown>;
  return buildCardEnvelope({
    conversationId, marketId: market.id, currency: market.currencyCode,
    token: typeof payload.surface === "string" ? payload.surface : undefined,
    resultSetId: String(payload.resultSetId ?? row.id),
    taskId, taskSeq, payload, sourceTimestamp: row.createdAt,
  });
}

/** The newest card bound to a task: its stored envelope names the task. */
function latestTaskBlock(blocks: readonly BlockRow[], taskId: string): BlockRow | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const card = (blocks[i]!.payload as { card?: { taskId?: unknown } } | null)?.card;
    if (card?.taskId === taskId) return blocks[i];
  }
  return undefined;
}

/** The version a draft card shows: the number of draft cards up to and including it. */
export function draftSeqOf(blocks: readonly BlockRow[], blockId?: string): number {
  let count = 0;
  for (const row of blocks) {
    if (isDraftBlock(row)) count++;
    if (blockId && row.id === blockId) return count;
  }
  return count;
}

export async function handleCardAction(input: {
  actorId: string; conversationId: string; market: Market; event: CardActionEvent;
}): Promise<CardActionResult> {
  const { actorId, conversationId, market, event } = input;
  if (event.conversationId !== conversationId) return rejected("NOT_FOUND", "البطاقة لا تتبع هذه المحادثة.");
  return db.transaction(async (tx) => {
    // One event at a time per conversation; a concurrent chat turn or card event waits.
    const [conversation] = await tx.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.ownerUserId, actorId), eq(conversations.kind, "AI")))
      .for("update");
    if (!conversation) return rejected("NOT_FOUND", "المحادثة غير موجودة.");
    const rows: MessageRow[] = await tx.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.createdAt));
    const blocks: BlockRow[] = await tx.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(asc(aiUiBlocks.createdAt));

    // A retry of the same event is answered from what the first one recorded.
    const replay = rows.find((row) => (row.metadata as Record<string, unknown> | null)?.cardActionKey === event.idempotencyKey);
    if (replay) {
      const seq = Number((replay.metadata as Record<string, unknown>).cardActionSeq);
      const block = event.taskId.startsWith(DRAFT_TASK_PREFIX) ? [...blocks].reverse().find(isDraftBlock) : latestTaskBlock(blocks, event.taskId);
      const envelope = block && envelopeFor(block, conversationId, market, event.taskId, seq);
      return envelope ? { status: "APPLIED", taskSeq: seq, envelope } : rejected("NOT_FOUND", "تعذّر العثور على البطاقة.");
    }

    if (event.taskId.startsWith(DRAFT_TASK_PREFIX)) {
      if (event.taskId !== draftTaskId(conversationId)) return rejected("NOT_FOUND", "البطاقة لا تتبع هذه المحادثة.");
      const latest = [...blocks].reverse().find(isDraftBlock);
      if (!latest) return rejected("NOT_FOUND", "لا توجد مسودة في هذه المحادثة.");
      const current = draftSeqOf(blocks);
      const envelope = envelopeFor(latest, conversationId, market, event.taskId, current);
      if (!envelope) return rejected("UNAVAILABLE", "تعذّر عرض البطاقة الحالية.");
      if (event.expectedTaskSeq !== current) return { status: "STALE", taskSeq: current, envelope, message: STALE_MESSAGE };
      if (!draftHandler || event.actionId !== "EDIT_FIELDS") return rejected("ACTION_NOT_ALLOWED", "هذا الإجراء غير متاح لهذه البطاقة.");
      const outcome = await draftHandler({ tx, conversationId, market, actorId, event, latest, nextSeq: current + 1, stamp: stampOf(event, current + 1) });
      if (outcome.status === "REJECTED") return { status: "REJECTED", reason: outcome.reason, message: outcome.message, ...(outcome.fields ? { fields: outcome.fields } : {}) };
      const after: BlockRow[] = await tx.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(asc(aiUiBlocks.createdAt));
      const next = [...after].reverse().find(isDraftBlock)!;
      const seq = draftSeqOf(after);
      const nextEnvelope = envelopeFor(next, conversationId, market, event.taskId, seq);
      return nextEnvelope ? { status: "APPLIED", taskSeq: seq, envelope: nextEnvelope, ...(outcome.message ? { message: outcome.message } : {}) } : rejected("UNAVAILABLE", "تعذّر عرض البطاقة الحالية.");
    }

    const state: TaskSessionState | null = storedTaskSessionFromMessages(rows.map((row) => ({ id: row.id, actor: row.actor, createdAt: row.createdAt, metadata: row.metadata as Record<string, unknown> | null })));
    const task = state?.tasks.find((candidate) => candidate.taskId === event.taskId);
    if (!state || !task) return rejected("NOT_FOUND", "لم أجد هذه المهمة في المحادثة.");
    if (!task.participants.includes(actorId)) return rejected("FORBIDDEN", "هذه المهمة ليست لك.");
    const block = latestTaskBlock(blocks, task.taskId);
    const envelope = block && envelopeFor(block, conversationId, market, task.taskId, task.updatedAtSeq);
    if (!envelope) return rejected("NOT_FOUND", "لا توجد بطاقة لهذه المهمة.");
    if (event.expectedTaskSeq !== task.updatedAtSeq) return { status: "STALE", taskSeq: task.updatedAtSeq, envelope, message: STALE_MESSAGE };
    const plan = TASK_ACTIONS[event.actionId];
    if (!plan) return rejected("ACTION_NOT_ALLOWED", "هذا الإجراء غير متاح لهذه البطاقة.");
    // Who acts is the server's actor; a seller task is acted on as its seller.
    const role = task.kind === "ADS_CAMPAIGN" || task.kind === "SELLER_LISTING" ? "SELLER" : "BUYER";
    const run = runTaskEvents(state, plan(task), { actorId, role });
    const refusal = run.outcomes.find((outcome) => outcome.status === "REJECTED");
    if (refusal && refusal.status === "REJECTED")
      return rejected(refusal.code === "NOT_OWNER" || refusal.code === "NOT_PARTICIPANT" || refusal.code === "OWNER_REQUIRED" ? "FORBIDDEN" : "ACTION_NOT_ALLOWED", refusal.message);
    const updated = run.state.tasks.find((candidate) => candidate.taskId === task.taskId)!;
    await recordAction(tx, conversationId, event, updated.updatedAtSeq, "حدّثت المهمة من البطاقة.", withTaskSessionMetadata({}, run.state));
    const nextEnvelope = envelopeFor(block!, conversationId, market, task.taskId, updated.updatedAtSeq);
    return nextEnvelope ? { status: "APPLIED", taskSeq: updated.updatedAtSeq, envelope: nextEnvelope } : rejected("UNAVAILABLE", "تعذّر عرض البطاقة الحالية.");
  });
}

const stampOf = (event: CardActionEvent, seq: number) => ({ cardActionKey: event.idempotencyKey, cardActionSeq: seq, cardAction: { taskId: event.taskId, actionId: event.actionId, surfaceId: event.surfaceId } });

/** The applied event, in the chat itself: the next turn restores from it like from any reply. */
async function recordAction(tx: Tx, conversationId: string, event: CardActionEvent, seq: number, body: string, metadata: Record<string, unknown>) {
  await tx.insert(messages).values({
    id: randomUUID(), conversationId, actor: "ASSISTANT", body, contentType: "TEXT",
    metadata: { ...metadata, ...stampOf(event, seq) },
  });
}
