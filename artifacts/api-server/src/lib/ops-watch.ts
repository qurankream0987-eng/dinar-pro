/**
 * Watches the running server and tells the owner, without an outside vendor:
 *   - an alert when unexpected server errors, refused or failed webhooks, or database failures
 *     pile up in a short time (never one alert per error);
 *   - one health report a day.
 * Alerts go to the log as `dinar_ops_alert`, to the connected monitoring provider if there is one,
 * and to OWNER_IDS as an admin notification (which has its own switches). A server that is fully
 * down cannot report itself: that needs a check from outside.
 *
 * `DINAR_OPS_WATCH=on` turns it on. Counting is in memory and per server, so it costs nothing.
 */
import { pool } from "@workspace/db";
import { consumeRateLimit } from "./auth-rate-limiter";
import { logger, serializeSafeError } from "./logger";
import { notifyAdminEvent, type AdminNotifyEvent } from "./notify-n5";
import { collectOpsMetrics, type OpsMetrics } from "./ops-metrics";

export type OpsSignal = "SERVER_ERROR" | "WEBHOOK_REFUSED" | "DATABASE_DOWN";
const RULES: Record<OpsSignal, { limit: number; windowMs: number; event: AdminNotifyEvent }> = {
  SERVER_ERROR: { limit: 10, windowMs: 5 * 60_000, event: "admin.server_errors" },
  WEBHOOK_REFUSED: { limit: 10, windowMs: 10 * 60_000, event: "admin.webhook_errors" },
  DATABASE_DOWN: { limit: 3, windowMs: 5 * 60_000, event: "admin.server_errors" },
};
const QUIET_AFTER_ALERT_MS = 30 * 60_000;
const REPORT_HOUR_UTC = 5; // 08:00 in Jordan
const DAY = 86_400_000;

export const opsWatchEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_OPS_WATCH === "on";

const seen = new Map<OpsSignal, number[]>();
const quietUntil = new Map<OpsSignal, number>();
export function resetOpsWatchForTests() {
  seen.clear();
  quietUntil.clear();
  reportedDay = undefined;
}

type Send = (event: AdminNotifyEvent) => Promise<unknown>;

/** Counts one signal; returns true when this one raised an alert. */
export function noteOpsSignal(signal: OpsSignal, nowMs = Date.now(), send: Send = notifyAdminEvent): boolean {
  if (!opsWatchEnabled()) return false;
  const rule = RULES[signal];
  const recent = (seen.get(signal) ?? []).filter((at) => at > nowMs - rule.windowMs);
  recent.push(nowMs);
  seen.set(signal, recent.slice(-rule.limit));
  if (recent.length < rule.limit || (quietUntil.get(signal) ?? 0) > nowMs) return false;
  quietUntil.set(signal, nowMs + QUIET_AFTER_ALERT_MS);
  logger.error({ event: "dinar_ops_alert", signal, count: recent.length, windowMinutes: rule.windowMs / 60_000 }, "Server needs attention");
  void send(rule.event).catch((error) => logger.warn({ event: "dinar_ops_alert_not_sent", ...serializeSafeError(error) }, "Alert not sent"));
  return true;
}

const seconds = (ms: number) => (ms / 1_000).toFixed(1);
const money = (micros: number) => (micros / 1_000_000).toFixed(2);

/** The report as the owner reads it: what needs attention first, then the day's numbers. */
export function healthReportText(m: OpsMetrics): string {
  const problems = [
    m.turns.failed && `${m.turns.failed} رسالة فشل الرد عليها`,
    m.turns.stuck && `${m.turns.stuck} رسالة انقطعت دون رد`,
    m.turns.uncertain && `${m.turns.uncertain} عملية نتيجتها غير مؤكدة`,
    m.orders.disputed && `${m.orders.disputed} طلب عليه بلاغ`,
    m.connect.toolsFailed && `${m.connect.toolsFailed} عملية متجر فشلت`,
    m.connect.syncsFailed && `${m.connect.syncsFailed} مزامنة كتالوج فشلت`,
    m.notifications.failed && `${m.notifications.failed} إشعار لم يصل`,
    m.emailsFailed && `${m.emailsFailed} بريد لم يُرسل`,
    m.ai.failedCalls && `${m.ai.failedCalls} استدعاء ذكاء فشل`,
    m.ai.unpricedCalls && `${m.ai.unpricedCalls} استدعاء ذكاء بلا سعر معتمد`,
  ].filter(Boolean);
  const cost = m.ai.currency ? `${money(m.ai.costMicros)} ${m.ai.currency}` : "0";
  return [
    problems.length ? `يحتاج انتباهك في آخر 24 ساعة:\n${problems.map((line) => `- ${line}`).join("\n")}` : "لا أعطال مسجلة في آخر 24 ساعة.",
    `المحادثات: ${m.chats}، والرسائل: ${m.turns.total}.`,
    ...(m.replies.timed ? [`سرعة الرد: ${seconds(m.replies.totalP50Ms)} ثانية عادة، و${seconds(m.replies.totalP95Ms)} في أبطأ الحالات.`] : []),
    ...(m.search.runs ? [`البحث: ${m.search.runs} مرة، ${m.search.empty} منها بلا نتائج.`] : []),
    `الطلبات: ${m.orders.created} جديد، ${m.orders.completed} مكتمل، ${m.orders.cancelled} ملغى.`,
    `الذكاء: ${m.ai.calls} استدعاء بتكلفة ${cost}${m.chats && m.ai.costMicros ? `، أي ${money(m.ai.costMicros / m.chats)} لكل محادثة` : ""}.`,
  ].join("\n\n");
}

export const lastDayReport = async (now = new Date()) => healthReportText(await collectOpsMetrics(new Date(now.getTime() - DAY), now));

/** The day this server has finished with, so it reads the numbers once a day and not every 15 minutes. */
let reportedDay: string | undefined;

/** Once a day across every running server: the first one to claim the day logs it and tells the owner. */
export async function sendDailyHealthReport(now = new Date(), send: Send = notifyAdminEvent): Promise<boolean> {
  if (!opsWatchEnabled() || now.getUTCHours() < REPORT_HOUR_UTC) return false;
  const day = now.toISOString().slice(0, 10);
  if (reportedDay === day) return false;
  // Collected before the day is claimed: a failed read leaves the day free for the next run.
  const metrics = await collectOpsMetrics(new Date(now.getTime() - DAY), now);
  const taken = await consumeRateLimit([{ scope: "daily-health-report", value: day }], DAY / 1000, 1);
  reportedDay = day;
  if (taken) return false;
  logger.info({ event: "dinar_daily_health", ...metrics }, "Daily health report");
  await send("admin.daily_health");
  return true;
}

export function startOpsWatch(): () => void {
  if (!opsWatchEnabled()) return () => undefined;
  const probe = setInterval(() => {
    void pool.query("select 1").catch(() => noteOpsSignal("DATABASE_DOWN"));
  }, 60_000);
  const report = setInterval(() => {
    void sendDailyHealthReport().catch((error) => logger.warn({ event: "dinar_daily_health_failed", ...serializeSafeError(error) }, "Daily health report failed; the next run will retry"));
  }, 15 * 60_000);
  probe.unref();
  report.unref();
  return () => {
    clearInterval(probe);
    clearInterval(report);
  };
}
