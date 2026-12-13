/**
 * Jassim Ads — one stop confirmation, bound, short-lived and single-use (D7).
 *
 * A stop request is an explicit, reversible question: "may I stop this campaign?". Its answer must
 * belong to the same conversation and to the same campaign, it must be recent, and it may be used
 * once. Four rules:
 *
 *  - the record carries the conversation id; a record from another conversation is never read;
 *  - the record carries the campaign id; a confirmation stops that campaign only, never whichever
 *    campaign happens to be newest now;
 *  - the record expires (default 10 minutes). An older confirmation is reported as EXPIRED and
 *    changes nothing, so an old message cannot stop a new campaign;
 *  - the record is consumed by the stop it authorizes. A consumed record is reported as CONSUMED,
 *    so a replay (a second "yes", a double tap, a reloaded message) stops nothing. A stop that
 *    changed no placement consumes nothing, so the seller can try again.
 *
 * A record without a conversation id (written before this rule) is treated as absent, not as valid:
 * the seller is asked once more. Pure and deterministic: the caller passes the clock.
 *
 * The lookup also returns the id of the message that holds the record. The caller uses it to claim
 * the record in one conditional database update, so two simultaneous confirmations cannot both win.
 */

export const ADS_PENDING_STOP_KEY = "adsPendingStop";

/** How long a stop confirmation stays answerable. */
export const ADS_PENDING_STOP_TTL_MINUTES = 10;

export type AdsPendingStop = {
  campaignId: string;
  title: string;
  /** ISO time of the request; the TTL is measured from here. */
  requestedAt: string;
  /** The conversation that asked. A confirmation in another conversation never matches. */
  conversationId: string;
  /** ISO time the stop ran. A consumed record can never answer a second time. */
  consumedAt?: string;
};

export type PendingStopLookup =
  | { status: "NONE" }
  | { status: "PENDING"; pending: AdsPendingStop; messageId: string }
  | { status: "CONSUMED"; pending: AdsPendingStop; messageId: string }
  | { status: "EXPIRED"; pending: AdsPendingStop; messageId: string };

/** The smallest message shape this module reads. */
export type PendingStopMessageRow = {
  id: string;
  createdAt: Date;
  metadata: Record<string, unknown> | null;
};

export function adsPendingStopFor(input: {
  conversationId: string;
  campaignId: string;
  title: string;
  now?: Date;
}): AdsPendingStop {
  return {
    campaignId: input.campaignId,
    title: input.title,
    requestedAt: (input.now ?? new Date()).toISOString(),
    conversationId: input.conversationId,
  };
}

/** Marks a confirmation as used. The campaign, the conversation and the time stay as they were. */
export function adsPendingStopConsumed(pending: AdsPendingStop, now = new Date()): AdsPendingStop {
  return { ...pending, consumedAt: now.toISOString() };
}

/**
 * What to store beside the stop answer. A stop that changed at least one placement consumes the
 * confirmation. A stop that changed nothing returns null: nothing is written, and the pending
 * request stays usable instead of being spent by a failure.
 */
export function adsPendingStopAfterStop(input: {
  pending: AdsPendingStop;
  stoppedCount: number;
  now?: Date;
}): AdsPendingStop | null {
  if (input.stoppedCount < 1) return null;
  return adsPendingStopConsumed(input.pending, input.now);
}

const readRecord = (value: unknown): AdsPendingStop | null => {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const { campaignId, title, requestedAt, conversationId, consumedAt } = record;
  if (typeof campaignId !== "string" || !campaignId) return null;
  if (typeof title !== "string") return null;
  if (typeof requestedAt !== "string" || Number.isNaN(Date.parse(requestedAt))) return null;
  if (typeof conversationId !== "string" || !conversationId) return null;
  if (consumedAt !== undefined && (typeof consumedAt !== "string" || Number.isNaN(Date.parse(consumedAt)))) return null;
  return {
    campaignId,
    title,
    requestedAt,
    conversationId,
    ...(typeof consumedAt === "string" ? { consumedAt } : {}),
  };
};

/**
 * The newest stop request in these rows, with its state. Rows are the conversation's own messages,
 * newest first or any order (the function sorts). A record for another conversation, an unreadable
 * record, a consumed record older than the TTL and a record older than the TTL are never returned
 * as PENDING.
 */
export function adsPendingStopFromMessages(
  rows: readonly PendingStopMessageRow[],
  options: { conversationId: string; now?: Date; ttlMinutes?: number },
): PendingStopLookup {
  const now = options.now ?? new Date();
  const ttlMs = (options.ttlMinutes ?? ADS_PENDING_STOP_TTL_MINUTES) * 60_000;
  const ordered = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const row of ordered) {
    const record = readRecord(row.metadata?.[ADS_PENDING_STOP_KEY]);
    if (!record) continue;
    if (record.conversationId !== options.conversationId) continue;
    // D7: the newest record governs. A consumed one is a replay, whatever its age.
    if (record.consumedAt) return { status: "CONSUMED", pending: record, messageId: row.id };
    const askedAt = Date.parse(record.requestedAt);
    if (now.getTime() - askedAt > ttlMs) return { status: "EXPIRED", pending: record, messageId: row.id };
    if (now.getTime() < askedAt) return { status: "EXPIRED", pending: record, messageId: row.id };
    return { status: "PENDING", pending: record, messageId: row.id };
  }
  return { status: "NONE" };
}
