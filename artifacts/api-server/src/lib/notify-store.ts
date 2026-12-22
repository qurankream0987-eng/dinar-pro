/**
 * Server-side storage for notification preferences, optional quiet hours,
 * privacy-safe notification log, and the in-chat "عندك N تحديثات" updates card (PR N-3).
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, notificationLog, notificationSettings } from "@workspace/db";
import {
  renderNotification,
  type NotifyCategory,
  type NotifyEventKey,
} from "./notify-catalog";
import {
  DEFAULT_MARKET_TIMEZONE,
  DEFAULT_QUIET_HOURS_END,
  DEFAULT_QUIET_HOURS_START,
  type NotifyLogEntry,
  type QuietHoursConfig,
} from "./notify";

export type NotificationSettingsView = {
  dealsEnabled: boolean;
  ordersEnabled: boolean;
  adsEnabled: boolean;
  billingEnabled: boolean;
  adminEnabled: boolean;
  adDailyStatsEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  timezone: string;
  isOwner: boolean;
};

export type NotificationSettingsPatch = Partial<
  Omit<NotificationSettingsView, "isOwner">
>;

export type UnreadUpdateItem = {
  id: string;
  event: NotifyEventKey;
  category: NotifyCategory;
  outcome: string;
  title: string;
  body: string;
  link: string;
  createdAt: string;
};

export function isOwnerId(userId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OWNER_IDS || "";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(userId);
}

export function defaultNotificationSettings(userId: string, env: NodeJS.ProcessEnv = process.env): NotificationSettingsView {
  return {
    dealsEnabled: true,
    ordersEnabled: true,
    adsEnabled: true,
    billingEnabled: true,
    adminEnabled: true,
    adDailyStatsEnabled: false,
    quietHoursEnabled: false, // OFF by default per 2026-12-22 amendment
    quietHoursStart: DEFAULT_QUIET_HOURS_START, // 23:00
    quietHoursEnd: DEFAULT_QUIET_HOURS_END, // 08:00
    timezone: DEFAULT_MARKET_TIMEZONE, // Asia/Amman
    isOwner: isOwnerId(userId, env),
  };
}

export async function getNotificationSettings(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NotificationSettingsView> {
  const defaults = defaultNotificationSettings(userId, env);
  const [row] = await db
    .select()
    .from(notificationSettings)
    .where(eq(notificationSettings.userId, userId))
    .limit(1);
  if (!row) return defaults;
  return {
    dealsEnabled: row.dealsEnabled,
    ordersEnabled: row.ordersEnabled,
    adsEnabled: row.adsEnabled,
    billingEnabled: row.billingEnabled,
    adminEnabled: defaults.isOwner ? row.adminEnabled : false,
    adDailyStatsEnabled: row.adDailyStatsEnabled,
    quietHoursEnabled: row.quietHoursEnabled,
    quietHoursStart: row.quietHoursStart,
    quietHoursEnd: row.quietHoursEnd,
    timezone: row.timezone || DEFAULT_MARKET_TIMEZONE,
    isOwner: defaults.isOwner,
  };
}

export async function updateNotificationSettings(
  userId: string,
  patch: NotificationSettingsPatch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NotificationSettingsView> {
  const current = await getNotificationSettings(userId, env);
  const next = {
    dealsEnabled: typeof patch.dealsEnabled === "boolean" ? patch.dealsEnabled : current.dealsEnabled,
    ordersEnabled: typeof patch.ordersEnabled === "boolean" ? patch.ordersEnabled : current.ordersEnabled,
    adsEnabled: typeof patch.adsEnabled === "boolean" ? patch.adsEnabled : current.adsEnabled,
    billingEnabled: typeof patch.billingEnabled === "boolean" ? patch.billingEnabled : current.billingEnabled,
    adminEnabled: current.isOwner
      ? (typeof patch.adminEnabled === "boolean" ? patch.adminEnabled : current.adminEnabled)
      : true,
    adDailyStatsEnabled:
      typeof patch.adDailyStatsEnabled === "boolean" ? patch.adDailyStatsEnabled : current.adDailyStatsEnabled,
    quietHoursEnabled:
      typeof patch.quietHoursEnabled === "boolean" ? patch.quietHoursEnabled : current.quietHoursEnabled,
    quietHoursStart:
      typeof patch.quietHoursStart === "number" && Number.isInteger(patch.quietHoursStart) && patch.quietHoursStart >= 0 && patch.quietHoursStart < 1440
        ? patch.quietHoursStart
        : current.quietHoursStart,
    quietHoursEnd:
      typeof patch.quietHoursEnd === "number" && Number.isInteger(patch.quietHoursEnd) && patch.quietHoursEnd >= 0 && patch.quietHoursEnd < 1440
        ? patch.quietHoursEnd
        : current.quietHoursEnd,
    timezone: typeof patch.timezone === "string" && patch.timezone.trim().length > 0 && patch.timezone.length <= 64
      ? patch.timezone.trim()
      : current.timezone,
  };

  await db
    .insert(notificationSettings)
    .values({ userId, ...next })
    .onConflictDoUpdate({
      target: notificationSettings.userId,
      set: { ...next, updatedAt: sql`now()` },
    });

  return { ...next, adminEnabled: current.isOwner ? next.adminEnabled : false, isOwner: current.isOwner };
}

export async function isCategoryMutedDb(
  userId: string,
  category: NotifyCategory,
  event: NotifyEventKey,
): Promise<boolean> {
  const s = await getNotificationSettings(userId);
  if (event === "ad.daily_stats" && !s.adDailyStatsEnabled) return true;
  switch (category) {
    case "deals":
      return !s.dealsEnabled;
    case "orders":
      return !s.ordersEnabled;
    case "ads":
      return !s.adsEnabled;
    case "billing":
      return !s.billingEnabled;
    case "admin":
      return !s.isOwner || !s.adminEnabled;
    default:
      return false;
  }
}

export async function getQuietHoursDb(userId: string): Promise<QuietHoursConfig> {
  const s = await getNotificationSettings(userId);
  return {
    enabled: s.quietHoursEnabled,
    startMinutes: s.quietHoursStart,
    endMinutes: s.quietHoursEnd,
    timezone: s.timezone || DEFAULT_MARKET_TIMEZONE,
  };
}

export async function recordNotificationLogDb(entry: NotifyLogEntry): Promise<void> {
  await db.insert(notificationLog).values({
    id: randomUUID(),
    userId: entry.recipientId,
    event: entry.event,
    category: entry.category,
    channel: entry.channel,
    outcome: entry.outcome,
    entityId: entry.entityId ?? null,
  });
}

const UPDATES_OUTCOMES = ["sent", "muted", "deferred", "throttled", "no_devices"] as const;

/** Reads unread updates for the single in-chat "عندك N تحديثات" card. Strictly owner-scoped. */
export async function getUnreadUpdates(
  userId: string,
  limit = 10,
): Promise<{ count: number; items: UnreadUpdateItem[] }> {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const whereClause = and(
    eq(notificationLog.userId, userId),
    isNull(notificationLog.readAt),
    inArray(notificationLog.outcome, [...UPDATES_OUTCOMES]),
  );

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notificationLog)
    .where(whereClause);

  const rows = await db
    .select()
    .from(notificationLog)
    .where(whereClause)
    .orderBy(desc(notificationLog.createdAt))
    .limit(safeLimit);

  const items: UnreadUpdateItem[] = [];
  for (const row of rows) {
    try {
      const eventKey = row.event as NotifyEventKey;
      const data =
        row.category === "deals" && row.entityId
          ? { inquiryId: row.entityId }
          : row.category === "orders" && row.entityId
            ? row.event.startsWith("connect.")
              ? { integrationId: row.entityId }
              : { orderId: row.entityId }
            : row.category === "ads" && row.entityId
              ? { adId: row.entityId }
              : {};
      const rendered = renderNotification(eventKey, data);
      items.push({
        id: row.id,
        event: eventKey,
        category: row.category as NotifyCategory,
        outcome: row.outcome,
        title: rendered.title,
        body: rendered.body,
        link: rendered.link,
        createdAt: row.createdAt.toISOString(),
      });
    } catch {
      /* skip unknown historical event keys */
    }
  }

  return { count: countRow?.count ?? 0, items };
}

export async function markUpdatesRead(userId: string, ids?: string[]): Promise<{ updated: number }> {
  const base = and(eq(notificationLog.userId, userId), isNull(notificationLog.readAt));
  const whereClause = ids?.length ? and(base, inArray(notificationLog.id, ids)) : base;
  const rows = await db
    .update(notificationLog)
    .set({ readAt: sql`now()` })
    .where(whereClause)
    .returning({ id: notificationLog.id });
  return { updated: rows.length };
}

/**
 * Pure Arabic command parser for chat-driven notification settings:
 * - «إعدادات الإشعارات» -> open card
 * - «وقّف إشعارات الإعلانات» -> { adsEnabled: false }
 * - «فعّل ساعات الهدوء» -> { quietHoursEnabled: true }
 */
export function parseNotificationCommand(
  raw: string,
): { openSettings: true; patch?: NotificationSettingsPatch } | null {
  const text = raw
    .trim()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/\u0651/g, "")
    .replace(/\s+/g, " ");
  if (!text) return null;

  if (/(?:اعدادات|تفضيلات|ضبط)\s+(?:ال)?(?:اشعارات|تنبيهات)/.test(text)) {
    return { openSettings: true };
  }

  const off = /(?:وقف|اوقف|ايقاف|كتم|عطل|تعطيل|الغ|الغي)/.test(text);
  const on = /(?:فعل|تفعيل|شغل|تشغيل|ارجع|اعاده)/.test(text);
  if (!off && !on) return null;
  const enabled = on && !off;

  if (/ساعات\s+الهدوء|الهدوء|وضع\s+الهدوء/.test(text)) {
    return { openSettings: true, patch: { quietHoursEnabled: enabled } };
  }
  if (/اعلانات|الاعلانات|الترويج|ترويج/.test(text)) {
    return { openSettings: true, patch: { adsEnabled: enabled } };
  }
  if (/صفقات|الصفقات|الرسائل|رسائل/.test(text)) {
    return { openSettings: true, patch: { dealsEnabled: enabled } };
  }
  if (/طلبات|الطلبات|التوصيل|توصيل/.test(text)) {
    return { openSettings: true, patch: { ordersEnabled: enabled } };
  }
  if (/اشتراك|الاشتراك|الفوترة|فوترة|الخطة/.test(text)) {
    return { openSettings: true, patch: { billingEnabled: enabled } };
  }
  return null;
}
