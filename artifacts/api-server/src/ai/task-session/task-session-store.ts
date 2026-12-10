/**
 * Storage shape for the task session, beside the assistant message that produced the card.
 *
 * The existing conversation store already keeps `messages.metadata` as jsonb, so no new table and
 * no migration are needed (see D-18 in the build notes). This module owns the read and the write
 * of that one key; the route passes the rows in, so nothing here touches the database directly and
 * the behaviour can be tested without one.
 *
 * A stored session is read only from a row whose metadata holds a valid snapshot. A corrupt or
 * newer snapshot is ignored, never half-read, and the conversation starts a fresh task session.
 */

import {
  parseTaskSession,
  serializeTaskSession,
  type StoredTaskSession,
  type TaskSessionState,
} from "./task-session.ts";

export const TASK_SESSION_METADATA_KEY = "taskSession";

export type ConversationMessageRow = {
  id: string;
  actor: string;
  createdAt: Date;
  metadata: Record<string, unknown> | null;
};

function snapshotOf(metadata: Record<string, unknown> | null): unknown {
  if (!metadata) return undefined;
  return metadata[TASK_SESSION_METADATA_KEY];
}

/**
 * Newest stored snapshot in the conversation wins: a later assistant message repeats the whole
 * session, so one row is enough to restore every background task.
 */
export function storedTaskSessionFromMessages(rows: readonly ConversationMessageRow[]): TaskSessionState | null {
  const ordered = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const row of ordered) {
    const parsed = parseTaskSession(snapshotOf(row.metadata));
    if (parsed) return parsed;
  }
  return null;
}

/** The metadata patch for one assistant message. Other keys are kept by the caller. */
export function withTaskSessionMetadata(
  metadata: Record<string, unknown>,
  state: TaskSessionState,
): Record<string, unknown> {
  const stored: StoredTaskSession = serializeTaskSession(state);
  return { ...metadata, [TASK_SESSION_METADATA_KEY]: stored };
}

/** The snapshot as it goes into jsonb, without the message metadata wrapper. */
export function taskSessionSnapshot(state: TaskSessionState): StoredTaskSession {
  return serializeTaskSession(state);
}
