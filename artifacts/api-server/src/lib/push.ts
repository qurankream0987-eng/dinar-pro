/**
 * G-15 push notifications. OFF unless DINAR_PUSH=true; with it off nothing here reads the database
 * or loads a transport. firebase-admin is never imported at boot: the real transport is loaded on
 * first send, only when the flag is on and FIREBASE_SERVICE_ACCOUNT_JSON is set, and the server
 * keeps working when the package is absent (readiness reports push as informational only).
 *
 * The payload is minimal: a generic Arabic title/body per category and a deep link built here from
 * an allowlist — never free text, contact data, prices or the template's record values beyond the
 * one id the link needs. Tokens the transport reports invalid are deleted, never retried.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import {
  DEAL_INBOX_LINK,
  dealThreadLink,
  safeDeepLink,
} from "@workspace/global";
import { db, pushPreferences, pushTokens } from "@workspace/db";
import { AUTH_RATE_LIMIT_SCOPE, consumeRateLimit } from "./auth-rate-limiter";
import { logger, serializeSafeError } from "./logger";
import type { NotificationTemplateKey } from "./notifications";

export { DEAL_INBOX_LINK, dealThreadLink, safeDeepLink };

export const PUSH_DEVICE_CAP = 10;
export const PUSH_PLATFORMS = ["WEB", "ANDROID", "IOS"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];
export const PUSH_CATEGORIES = ["ACCOUNT", "TRUST", "SUPPORT", "BUYER_INTEREST", "LISTINGS", "BILLING", "DEALS"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

const TOKEN = /^[^\s]{20,4096}$/;

/** Category, generic text and in-app link per template. The link uses at most one validated id. */
const PUSH_TEMPLATES: Record<NotificationTemplateKey, { category: PushCategory; title: string; body: string; link: (data: Record<string, string>) => string }> = {
  PRIVACY_REQUEST_UPDATED: { category: "ACCOUNT", title: "جاسم", body: "تحديث على طلب الخصوصية", link: () => "/account" },
  TRUST_APPEAL_UPDATED: { category: "TRUST", title: "جاسم", body: "تحديث على اعتراضك", link: () => "/account" },
  REPORT_RESOLVED: { category: "TRUST", title: "جاسم", body: "تمت مراجعة بلاغك", link: () => "/account" },
  SUPPORT_CASE_UPDATED: { category: "SUPPORT", title: "جاسم", body: "تحديث على طلب الدعم", link: () => "/account" },
  BUYER_INTEREST: { category: "BUYER_INTEREST", title: "جاسم", body: "مشترٍ مهتم بعرضك", link: (d) => dealThreadLink(d.inquiryId) },
  SUBSCRIPTION_RENEWAL_REMINDER: { category: "BILLING", title: "جاسم", body: "تذكير بتجديد الاشتراك", link: () => "/account" },
  OFFER_PUBLISHED: { category: "LISTINGS", title: "جاسم", body: "نُشر عرضك", link: (d) => `/offers/${d.listingId}` },
  DEAL_MESSAGE: { category: "DEALS", title: "جاسم", body: "رسالة جديدة في محادثة صفقة", link: (d) => dealThreadLink(d.inquiryId) },
  DEAL_REMINDER: { category: "DEALS", title: "جاسم", body: "محادثة صفقة بانتظار ردك", link: (d) => dealThreadLink(d.inquiryId) },
  DEAL_AGREEMENT: { category: "DEALS", title: "جاسم", body: "اتفاق صفقة بانتظار تأكيدك", link: (d) => dealThreadLink(d.inquiryId) },
  DEAL_AGREED: { category: "DEALS", title: "جاسم", body: "تم تأكيد اتفاق الصفقة", link: (d) => dealThreadLink(d.inquiryId) },
  DEAL_EXPIRING: { category: "DEALS", title: "جاسم", body: "محادثة صفقة ستُغلق قريبًا لعدم وجود رسائل", link: (d) => dealThreadLink(d.inquiryId) },
};

export type PushMessage = { title: string; body: string; link: string; category: PushCategory; tag?: string };
export type PushTransport = {
  /** Returns the tokens the push service reported as permanently invalid (to be pruned). */
  send(tokens: string[], message: PushMessage): Promise<{ sent: number; invalidTokens: string[] }>;
};

export function pushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_PUSH === "true";
}

/** Informational readiness: never makes the server unready. */
export function pushStatus(env: NodeJS.ProcessEnv = process.env): "disabled" | "not_configured" | "configured" {
  if (!pushEnabled(env)) return "disabled";
  return env.FIREBASE_SERVICE_ACCOUNT_JSON ? "configured" : "not_configured";
}

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

function requireEnabled() {
  if (!pushEnabled()) throw fail(404, "الإشعارات غير مفعّلة", "PUSH_DISABLED");
}

export async function registerPushToken(input: { userId: string; token: string; platform: PushPlatform }) {
  requireEnabled();
  if (!TOKEN.test(input.token)) throw fail(400, "رمز الجهاز غير صالح", "INVALID_TOKEN");
  return db.transaction(async (tx) => {
    // A token names one device; registering it under this account moves it here.
    const [row] = await tx
      .insert(pushTokens)
      .values({ id: randomUUID(), userId: input.userId, token: input.token, platform: input.platform })
      .onConflictDoUpdate({ target: pushTokens.token, set: { userId: input.userId, platform: input.platform, lastSeenAt: sql`now()` } })
      .returning({ id: pushTokens.id });
    const keep = await tx
      .select({ id: pushTokens.id })
      .from(pushTokens)
      .where(eq(pushTokens.userId, input.userId))
      .orderBy(sql`${pushTokens.lastSeenAt} DESC`, asc(pushTokens.id))
      .limit(PUSH_DEVICE_CAP);
    await tx.delete(pushTokens).where(and(eq(pushTokens.userId, input.userId), notInArray(pushTokens.id, keep.map((k) => k.id))));
    return { registered: true, deviceCount: keep.length, id: row!.id };
  });
}

/** Deletes the token only if it belongs to this account; another account's token is untouched. */
export async function deletePushToken(input: { userId: string; token: string }) {
  if (!TOKEN.test(input.token)) return { deleted: false };
  const rows = await db.delete(pushTokens).where(and(eq(pushTokens.userId, input.userId), eq(pushTokens.token, input.token))).returning({ id: pushTokens.id });
  return { deleted: rows.length > 0 };
}

/** Lists registered devices for Settings UI without ever exposing raw FCM tokens. */
export async function listPushTokens(userId: string) {
  const rows = await db
    .select({
      id: pushTokens.id,
      platform: pushTokens.platform,
      token: pushTokens.token,
      createdAt: pushTokens.createdAt,
      lastSeenAt: pushTokens.lastSeenAt,
    })
    .from(pushTokens)
    .where(eq(pushTokens.userId, userId))
    .orderBy(sql`${pushTokens.lastSeenAt} DESC`, asc(pushTokens.id));
  return rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    tokenSuffix: r.token.slice(-6),
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
  }));
}

export async function deletePushTokenById(input: { userId: string; id: string }) {
  const rows = await db
    .delete(pushTokens)
    .where(and(eq(pushTokens.userId, input.userId), eq(pushTokens.id, input.id)))
    .returning({ id: pushTokens.id });
  return { deleted: rows.length > 0 };
}

export function getPushClientConfig(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.VITE_FIREBASE_API_KEY?.trim() || "";
  const authDomain = env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || "";
  const projectId = env.VITE_FIREBASE_PROJECT_ID?.trim() || "";
  const messagingSenderId = env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || "";
  const appId = env.VITE_FIREBASE_APP_ID?.trim() || "";
  const vapidKey = env.VITE_FIREBASE_VAPID_KEY?.trim() || "";
  const clientConfigured = Boolean(apiKey && projectId && messagingSenderId && appId && vapidKey);
  return {
    enabled: pushEnabled(env),
    status: pushStatus(env),
    clientConfigured,
    vapidKey: clientConfigured ? vapidKey : null,
    firebaseConfig: clientConfigured
      ? { apiKey, authDomain, projectId, messagingSenderId, appId }
      : null,
  };
}

export async function getPushPreferences(userId: string): Promise<Record<PushCategory, boolean>> {
  const rows = await db.select().from(pushPreferences).where(eq(pushPreferences.userId, userId));
  const result = Object.fromEntries(PUSH_CATEGORIES.map((c) => [c, true])) as Record<PushCategory, boolean>;
  for (const row of rows) if ((PUSH_CATEGORIES as readonly string[]).includes(row.category)) result[row.category as PushCategory] = row.enabled;
  return result;
}

export async function setPushPreferences(userId: string, changes: Partial<Record<PushCategory, boolean>>) {
  requireEnabled();
  const entries = Object.entries(changes).filter(([c, v]) => (PUSH_CATEGORIES as readonly string[]).includes(c) && typeof v === "boolean");
  for (const [category, enabled] of entries) {
    await db.insert(pushPreferences).values({ userId, category, enabled: enabled! })
      .onConflictDoUpdate({ target: [pushPreferences.userId, pushPreferences.category], set: { enabled: enabled!, updatedAt: sql`now()` } });
  }
  return getPushPreferences(userId);
}

let cachedTransport: PushTransport | null | undefined;
/** Loads firebase-admin lazily. Absent package or credentials → no transport (nothing is sent). */
export async function getDefaultPushTransport(): Promise<PushTransport | null> {
  return firebaseTransport();
}

async function firebaseTransport(): Promise<PushTransport | null> {
  if (cachedTransport !== undefined) return cachedTransport;
  const credentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!credentials) return (cachedTransport = null);
  try {
    // Modular firebase-admin entry points (a runtime dependency, externalized by build.mjs).
    const { initializeApp, getApps, cert } = await import("firebase-admin/app");
    const { getMessaging } = await import("firebase-admin/messaging");
    const existing = getApps().find((candidate) => candidate.name === "dinar-push");
    const app = existing ?? initializeApp({ credential: cert(JSON.parse(credentials)) }, "dinar-push");
    const messaging = getMessaging(app);
    cachedTransport = {
      async send(tokens, message) {
        const response = await messaging.sendEachForMulticast({
          tokens,
          notification: { title: message.title, body: message.body },
          data: {
            link: message.link,
            category: message.category,
            ...(message.tag ? { tag: message.tag } : {}),
          },
          webpush: {
            fcmOptions: { link: message.link },
            ...(message.tag ? { notification: { tag: message.tag } } : {}),
          },
        });
        const invalidTokens = tokens.filter((_, i) => {
          const code = response.responses[i]?.error?.code;
          return code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token";
        });
        return { sent: response.successCount, invalidTokens };
      },
    };
  } catch (error) {
    logger.warn({ event: "dinar_push_transport_unavailable", ...serializeSafeError(error) }, "Push transport unavailable");
    cachedTransport = null;
  }
  return cachedTransport;
}

const PUSH_RATE_LIMIT_DEFAULT_MAX = 8;
const PUSH_RATE_LIMIT_DEFAULT_WINDOW_MS = 10 * 60_000;
const PUSH_RATE_LIMIT_GLOBAL_HOUR_DEFAULT_MAX = 20;
const PUSH_RATE_LIMIT_GLOBAL_HOUR_SECONDS = 60 * 60;
const recentPushSends = new Map<string, number[]>();

/** Tests only: clears the in-memory per-recipient push throttle window. */
export function resetPushThrottleForTests(): void {
  recentPushSends.clear();
}

export function shouldThrottlePush(
  recipientId: string,
  category: PushCategory,
  nowMs = Date.now(),
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const max = Math.max(1, Number(env.PUSH_RATE_LIMIT_MAX || PUSH_RATE_LIMIT_DEFAULT_MAX) || PUSH_RATE_LIMIT_DEFAULT_MAX);
  const windowMs = Math.max(1_000, Number(env.PUSH_RATE_LIMIT_WINDOW_MS || PUSH_RATE_LIMIT_DEFAULT_WINDOW_MS) || PUSH_RATE_LIMIT_DEFAULT_WINDOW_MS);
  const key = `${recipientId}:${category}`;
  const cutoff = nowMs - windowMs;
  const kept = (recentPushSends.get(key) ?? []).filter((ts) => ts > cutoff);
  if (kept.length >= max) {
    recentPushSends.set(key, kept);
    return true;
  }
  kept.push(nowMs);
  recentPushSends.set(key, kept);
  return false;
}

/**
 * Shared Postgres-backed push throttle (survives restarts and works across replicas).
 * Uses the existing auth_rate_limit_buckets table:
 * - per (recipientId, category) cap: PUSH_RATE_LIMIT_MAX (default 8) per window (default 10m)
 * - global per-recipient hourly cap: PUSH_RATE_LIMIT_GLOBAL_HOUR_MAX (default 20) per hour
 */
export async function shouldThrottlePushPersistent(
  recipientId: string,
  category: PushCategory,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const max = Math.max(1, Number(env.PUSH_RATE_LIMIT_MAX || PUSH_RATE_LIMIT_DEFAULT_MAX) || PUSH_RATE_LIMIT_DEFAULT_MAX);
  const windowMs = Math.max(1_000, Number(env.PUSH_RATE_LIMIT_WINDOW_MS || PUSH_RATE_LIMIT_DEFAULT_WINDOW_MS) || PUSH_RATE_LIMIT_DEFAULT_WINDOW_MS);
  const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  const globalMax = Math.max(1, Number(env.PUSH_RATE_LIMIT_GLOBAL_HOUR_MAX || PUSH_RATE_LIMIT_GLOBAL_HOUR_DEFAULT_MAX) || PUSH_RATE_LIMIT_GLOBAL_HOUR_DEFAULT_MAX);

  try {
    const categoryBlocked = await consumeRateLimit(
      [{ scope: AUTH_RATE_LIMIT_SCOPE.pushSendCategory, value: `${recipientId}:${category}` }],
      windowSeconds,
      max,
    );
    if (categoryBlocked) return true;
    const globalBlocked = await consumeRateLimit(
      [{ scope: AUTH_RATE_LIMIT_SCOPE.pushSendGlobalHour, value: recipientId }],
      PUSH_RATE_LIMIT_GLOBAL_HOUR_SECONDS,
      globalMax,
    );
    return globalBlocked !== null;
  } catch (error) {
    // Only fall back to in-memory throttle if signing key/DB is unavailable in an isolated context.
    logger.warn({ event: "dinar_push_throttle_fallback", ...serializeSafeError(error) }, "Push persistent throttle unavailable; using memory fallback");
    return shouldThrottlePush(recipientId, category, Date.now(), env);
  }
}

export type PushOutcome =
  | { status: "DISABLED" | "OPTED_OUT" | "NO_DEVICES" | "NOT_CONFIGURED" | "INVALID" | "RATE_LIMITED" }
  | { status: "SENT"; sent: number; pruned: number }
  | { status: "FAILED" };

/** Called from notifyUser after the template data is validated. Never throws. */
export async function sendPushForNotification(
  input: { recipientId: string; templateKey: NotificationTemplateKey; data: Record<string, string> },
  deps: { transport?: PushTransport; env?: NodeJS.ProcessEnv; nowMs?: number } = {},
): Promise<PushOutcome> {
  if (!pushEnabled(deps.env)) return { status: "DISABLED" };
  try {
    const template = PUSH_TEMPLATES[input.templateKey];
    if (!template) return { status: "INVALID" };
    const prefs = await getPushPreferences(input.recipientId);
    if (!prefs[template.category]) return { status: "OPTED_OUT" };
    const throttled = deps.nowMs !== undefined
      ? shouldThrottlePush(input.recipientId, template.category, deps.nowMs, deps.env)
      : await shouldThrottlePushPersistent(input.recipientId, template.category, deps.env);
    if (throttled) {
      logger.info({ event: "dinar_push_rate_limited", template: input.templateKey, category: template.category }, "DINAR push rate limited");
      return { status: "RATE_LIMITED" };
    }
    const rows = await db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.userId, input.recipientId));
    if (!rows.length) return { status: "NO_DEVICES" };
    const transport = deps.transport ?? (await firebaseTransport());
    if (!transport) return { status: "NOT_CONFIGURED" };
    const message: PushMessage = { title: template.title, body: template.body, link: safeDeepLink(template.link(input.data)), category: template.category };
    const result = await transport.send(rows.map((r) => r.token), message);
    const invalid = result.invalidTokens.filter((t) => rows.some((r) => r.token === t));
    if (invalid.length) await db.delete(pushTokens).where(and(eq(pushTokens.userId, input.recipientId), inArray(pushTokens.token, invalid)));
    logger.info({ event: "dinar_push", template: input.templateKey, sent: result.sent, pruned: invalid.length }, "DINAR push");
    return { status: "SENT", sent: result.sent, pruned: invalid.length };
  } catch (error) {
    logger.warn({ event: "dinar_push_failed", ...serializeSafeError(error) }, "DINAR push failed");
    return { status: "FAILED" };
  }
}
