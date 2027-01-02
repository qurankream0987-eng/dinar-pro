/**
 * Central notification engine for Jassim (PR N-2, including 2026-12-22 amendments).
 *
 * Every outbound notification flows through `notify(event, recipientIds, data, deps)` which enforces:
 * 1. Flag gate (DINAR_PUSH=true + event requiredFlags).
 * 2. Owner-only guard for admin events (OWNER_IDS).
 * 3. Server-side mute check -> outcome "muted" (kept for C updates card).
 * 4. 10-minute deduplication by (event, entityId, recipientId) -> outcome "deduped".
 * 5. Collapse tag (e.g. per deal thread).
 * 6. Shared rate limit (Postgres auth_rate_limit_buckets via shouldThrottlePushPersistent) -> outcome "throttled".
 * 7. Quiet hours: OPTIONAL and OFF by default (suggested 23:00-08:00 market tz e.g. Asia/Amman).
 *    When enabled: "normal" -> "deferred", "urgent" -> sends immediately.
 * 8. Digest events -> "deferred" (no Push).
 * 9. Delivery to all registered device tokens, invalid token pruning, and 1 retry on transient failure.
 * 10. Privacy-safe audit log (never logs message text, phone numbers, amounts, or device tokens).
 *
 * Never throws.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, pushTokens } from "@workspace/db";
import { AUTH_RATE_LIMIT_SCOPE, consumeRateLimit } from "./auth-rate-limiter";
import { directOrdersEnabled } from "./commerce-mode";
import { logger, serializeSafeError } from "./logger";
import {
  NOTIFY_CATALOG,
  renderNotification,
  type NotifyCategory,
  type NotifyChannel,
  type NotifyEventData,
  type NotifyEventKey,
  type RenderedNotification,
} from "./notify-catalog";
import {
  getPushPreferences,
  pushEnabled,
  shouldThrottlePushPersistent,
  type PushMessage,
  type PushTransport,
} from "./push";
import {
  getQuietHoursDb,
  isCategoryMutedDb,
  recordNotificationLogDb,
} from "./notify-store";

export const DEDUPE_WINDOW_MS = 10 * 60_000;
export const DEFAULT_QUIET_HOURS_START = 23 * 60; // 23:00
export const DEFAULT_QUIET_HOURS_END = 8 * 60; // 08:00
export const DEFAULT_MARKET_TIMEZONE = "Asia/Amman";
const RETRY_DELAY_MS = 30_000;
const LOG_BUFFER_MAX = 200;

export type QuietHoursConfig = {
  /** OFF by default (2026-12-22 owner amendment): notifications arrive anytime until enabled. */
  enabled: boolean;
  /** Minutes since midnight (0..1439). Default 23:00 = 1380. */
  startMinutes: number;
  /** Minutes since midnight (0..1439). Default 08:00 = 480. */
  endMinutes: number;
  /** IANA timezone for the user's market (default Asia/Amman). */
  timezone: string;
};

export const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  enabled: false,
  startMinutes: DEFAULT_QUIET_HOURS_START,
  endMinutes: DEFAULT_QUIET_HOURS_END,
  timezone: DEFAULT_MARKET_TIMEZONE,
};

export type NotifyOutcomeStatus =
  | "sent"
  | "muted"
  | "deduped"
  | "throttled"
  | "deferred"
  | "disabled"
  | "forbidden"
  | "no_devices"
  | "not_configured"
  | "failed";

export type NotifyLogEntry = {
  event: NotifyEventKey;
  recipientId: string;
  channel: NotifyChannel;
  outcome: NotifyOutcomeStatus;
  entityId?: string;
  category: NotifyCategory;
  at: string;
};

export type RecipientNotifyResult = {
  recipientId: string;
  outcome: NotifyOutcomeStatus;
  sent: number;
  pruned: number;
};

export type NotifyDeps = {
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
  transport?: PushTransport | null;
  retryDelayMs?: number;
  isMuted?: (recipientId: string, category: NotifyCategory, event: NotifyEventKey) => Promise<boolean>;
  isThrottled?: (recipientId: string, rendered: RenderedNotification) => Promise<boolean>;
  getQuietHours?: (recipientId: string) => Promise<QuietHoursConfig>;
  isOwner?: (recipientId: string) => boolean;
  getTokens?: (recipientId: string) => Promise<string[]>;
  deleteInvalidTokens?: (recipientId: string, invalidTokens: string[]) => Promise<void>;
  recordLog?: (entry: NotifyLogEntry) => Promise<void> | void;
  dedupeStore?: Map<string, number>;
};

const inMemoryDedupe = new Map<string, number>();
const inMemoryCollapse = new Map<string, { count: number; expiresAt: number }>();
const inMemoryLog: NotifyLogEntry[] = [];

/** Tests only: clears in-memory dedupe, collapse counts, and log buffers. */
export function resetNotifyStateForTests(): void {
  inMemoryDedupe.clear();
  inMemoryCollapse.clear();
  inMemoryLog.length = 0;
}

/** Tests only / read-only diagnostics. */
export function getRecentNotifyLogsForTests(): readonly NotifyLogEntry[] {
  return inMemoryLog;
}

function ownerIdsFromEnv(env: NodeJS.ProcessEnv): Set<string> {
  const raw = env.OWNER_IDS || "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function minutesInTimezone(nowMs: number, timezone: string): number {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(nowMs));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (hour % 24) * 60 + minute;
}

/**
 * Returns true only when quiet hours are explicitly enabled AND local time in `timezone`
 * falls within [startMinutes, endMinutes). Supports overnight windows (e.g. 23:00–08:00).
 */
export function isInQuietHours(nowMs: number, config: QuietHoursConfig = DEFAULT_QUIET_HOURS): boolean {
  if (!config.enabled) return false;
  let current: number;
  try {
    current = minutesInTimezone(nowMs, config.timezone || DEFAULT_MARKET_TIMEZONE);
  } catch {
    current = minutesInTimezone(nowMs, DEFAULT_MARKET_TIMEZONE);
  }
  const start = ((config.startMinutes % 1440) + 1440) % 1440;
  const end = ((config.endMinutes % 1440) + 1440) % 1440;
  if (start === end) return false;
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

function checkAndMarkDedupe(
  store: Map<string, number>,
  key: string,
  nowMs: number,
  windowMs = DEDUPE_WINDOW_MS,
): boolean {
  for (const [k, ts] of store) {
    if (nowMs - ts >= windowMs) store.delete(k);
  }
  const prev = store.get(key);
  if (prev !== undefined && nowMs - prev < windowMs) return true;
  store.set(key, nowMs);
  return false;
}

/**
 * Persistent 10-minute deduplication backed by Postgres auth_rate_limit_buckets,
 * so it works across replicas and survives restarts (matches shouldThrottlePushPersistent).
 */
export async function isDuplicatePersistent(
  key: string,
  nowMs = Date.now(),
  windowMs = DEDUPE_WINDOW_MS,
  fallbackStore: Map<string, number> = inMemoryDedupe,
): Promise<boolean> {
  const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  try {
    const blocked = await consumeRateLimit(
      [{ scope: AUTH_RATE_LIMIT_SCOPE.pushDedupe, value: key }],
      windowSeconds,
      1,
    );
    return blocked !== null;
  } catch (error) {
    logger.warn({ event: "dinar_notify_dedupe_fallback", ...serializeSafeError(error) }, "Persistent dedupe unavailable; using memory fallback");
    return checkAndMarkDedupe(fallbackStore, key, nowMs, windowMs);
  }
}

function nextCollapseCount(key: string, nowMs: number, explicitCount?: number): number {
  if (typeof explicitCount === "number" && explicitCount > 0) return explicitCount;
  const existing = inMemoryCollapse.get(key);
  const next = existing && existing.expiresAt > nowMs ? existing.count + 1 : 1;
  inMemoryCollapse.set(key, { count: next, expiresAt: nowMs + DEDUPE_WINDOW_MS });
  return next;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function primaryChannel(channels: readonly NotifyChannel[]): NotifyChannel {
  if (channels.includes("P")) return "P";
  if (channels.includes("B")) return "B";
  return "C";
}

function flagsEnabled(event: NotifyEventKey, env: NodeJS.ProcessEnv): boolean {
  if (!pushEnabled(env)) return false;
  const spec = NOTIFY_CATALOG[event];
  // Orders inside Jassim need their notifications: opening them opens this gate too.
  return spec.requiredFlags.every((flag) => env[flag] === "true" || (flag === "DINAR_PUSH_ORDERS" && directOrdersEnabled(env)));
}

async function emitLog(entry: NotifyLogEntry, deps: NotifyDeps): Promise<void> {
  inMemoryLog.push(entry);
  if (inMemoryLog.length > LOG_BUFFER_MAX) inMemoryLog.shift();
  try {
    if (deps.recordLog) {
      await deps.recordLog(entry);
    } else if (process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("unused")) {
      await recordNotificationLogDb(entry);
    }
  } catch (error) {
    logger.warn({ event: "dinar_notify_log_failed", ...serializeSafeError(error) }, "Notify log hook failed");
  }
  logger.info(
    {
      event: "dinar_notify",
      notifyEvent: entry.event,
      category: entry.category,
      channel: entry.channel,
      outcome: entry.outcome,
    },
    "DINAR notify",
  );
}

/**
 * Sends a notification through the single central policy pipeline.
 * Never throws; returns per-recipient outcomes.
 */
export async function notify(
  event: NotifyEventKey,
  recipientIds: readonly string[],
  data: NotifyEventData = {},
  deps: NotifyDeps = {},
): Promise<RecipientNotifyResult[]> {
  const env = deps.env ?? process.env;
  const nowMs = deps.nowMs ?? Date.now();
  const dedupeStore = deps.dedupeStore ?? inMemoryDedupe;
  const uniqueRecipients = [...new Set(recipientIds.filter((id) => typeof id === "string" && id.trim()))];
  if (!uniqueRecipients.length) return [];

  const spec = NOTIFY_CATALOG[event];
  if (!spec) {
    return uniqueRecipients.map((recipientId) => ({ recipientId, outcome: "disabled", sent: 0, pruned: 0 }));
  }

  // 1. Flag gate
  if (!flagsEnabled(event, env)) {
    return uniqueRecipients.map((recipientId) => ({ recipientId, outcome: "disabled", sent: 0, pruned: 0 }));
  }

  const rendered = renderNotification(event, data);
  const channel = primaryChannel(rendered.channels);
  const owners = spec.ownerOnly ? ownerIdsFromEnv(env) : null;
  const retryDelayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;
  const results: RecipientNotifyResult[] = [];

  for (const recipientId of uniqueRecipients) {
    const log = (outcome: NotifyOutcomeStatus) =>
      emitLog(
        {
          event,
          recipientId,
          channel,
          outcome,
          entityId: rendered.entityId,
          category: rendered.category,
          at: new Date(nowMs).toISOString(),
        },
        deps,
      );

    try {
      // 2. Owner-only guard for admin events
      if (spec.ownerOnly) {
        const allowed = deps.isOwner ? deps.isOwner(recipientId) : owners!.has(recipientId);
        if (!allowed) {
          await log("forbidden");
          results.push({ recipientId, outcome: "forbidden", sent: 0, pruned: 0 });
          continue;
        }
      }

      // 3. Server-side mute check
      let muted = false;
      if (deps.isMuted) {
        muted = await deps.isMuted(recipientId, rendered.category, event);
      } else {
        try {
          muted = await isCategoryMutedDb(recipientId, rendered.category, event);
        } catch {
          const prefs = await getPushPreferences(recipientId);
          muted = !prefs[rendered.legacyPushCategory];
        }
      }
      if (muted) {
        await log("muted");
        results.push({ recipientId, outcome: "muted", sent: 0, pruned: 0 });
        continue;
      }

      // 4. Deduplication (Postgres-backed 10 min window).
      //    Collapsible deal messages are NOT dropped: they update the existing notification via `tag`
      //    with the message count up to the existing per-category cap (default 8 / 10 min).
      let messageToRender = rendered;
      if (spec.collapseMessages) {
        const count = nextCollapseCount(`${event}:${rendered.entityId ?? ""}:${recipientId}`, nowMs, data.count);
        messageToRender = renderNotification(event, { ...data, count });
      } else {
        const dedupeKey = `${event}:${rendered.entityId ?? ""}:${recipientId}`;
        const dup = deps.dedupeStore
          ? checkAndMarkDedupe(deps.dedupeStore, dedupeKey, nowMs)
          : await isDuplicatePersistent(dedupeKey, nowMs, DEDUPE_WINDOW_MS, dedupeStore);
        if (dup) {
          await log("deduped");
          results.push({ recipientId, outcome: "deduped", sent: 0, pruned: 0 });
          continue;
        }
      }

      // 5. Digest events never push immediately (collected for C updates card)
      if (messageToRender.priority === "digest" || !messageToRender.channels.includes("P")) {
        await log("deferred");
        results.push({ recipientId, outcome: "deferred", sent: 0, pruned: 0 });
        continue;
      }

      // 6. Rate limit (shared Postgres bucket by default)
      const throttled = deps.isThrottled
        ? await deps.isThrottled(recipientId, messageToRender)
        : await shouldThrottlePushPersistent(recipientId, messageToRender.legacyPushCategory, env);
      if (throttled) {
        await log("throttled");
        results.push({ recipientId, outcome: "throttled", sent: 0, pruned: 0 });
        continue;
      }

      // 7. Quiet hours (OPTIONAL, OFF by default; urgent bypasses)
      if (messageToRender.priority !== "urgent") {
        let quiet = DEFAULT_QUIET_HOURS;
        if (deps.getQuietHours) {
          quiet = await deps.getQuietHours(recipientId);
        } else {
          try {
            quiet = await getQuietHoursDb(recipientId);
          } catch {
            quiet = DEFAULT_QUIET_HOURS;
          }
        }
        if (isInQuietHours(nowMs, quiet)) {
          await log("deferred");
          results.push({ recipientId, outcome: "deferred", sent: 0, pruned: 0 });
          continue;
        }
      }

      // 8. Fetch device tokens
      const tokens = deps.getTokens
        ? await deps.getTokens(recipientId)
        : (await db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.userId, recipientId))).map((r) => r.token);
      if (!tokens.length) {
        await log("no_devices");
        results.push({ recipientId, outcome: "no_devices", sent: 0, pruned: 0 });
        continue;
      }

      // 9. Send via transport (with 1 retry on transient error)
      const transport = deps.transport;
      if (!transport) {
        await log("not_configured");
        results.push({ recipientId, outcome: "not_configured", sent: 0, pruned: 0 });
        continue;
      }

      const message: PushMessage = {
        title: messageToRender.title,
        body: messageToRender.body,
        link: messageToRender.link,
        category: messageToRender.legacyPushCategory,
        ...(messageToRender.tag ? { tag: messageToRender.tag } : {}),
      };

      let sendResult: { sent: number; invalidTokens: string[] };
      try {
        sendResult = await transport.send(tokens, message);
      } catch {
        await sleep(retryDelayMs);
        sendResult = await transport.send(tokens, message);
      }

      const invalid = sendResult.invalidTokens.filter((t) => tokens.includes(t));
      if (invalid.length) {
        if (deps.deleteInvalidTokens) {
          await deps.deleteInvalidTokens(recipientId, invalid);
        } else {
          await db.delete(pushTokens).where(and(eq(pushTokens.userId, recipientId), inArray(pushTokens.token, invalid)));
        }
      }

      await log("sent");
      results.push({ recipientId, outcome: "sent", sent: sendResult.sent, pruned: invalid.length });
    } catch (error) {
      logger.warn({ event: "dinar_notify_failed", notifyEvent: event, ...serializeSafeError(error) }, "DINAR notify failed");
      await log("failed");
      results.push({ recipientId, outcome: "failed", sent: 0, pruned: 0 });
    }
  }

  return results;
}
