/**
 * Ads, billing (provider-agnostic), and admin notification helpers (PR N-5).
 *
 * - All events flow through the central `notify()` engine.
 * - Flags default to false: DINAR_PUSH_ADS, DINAR_PUSH_BILLING, DINAR_PUSH_ADMIN.
 * - Admin events are strictly restricted to OWNER_IDS (never sent to regular users).
 * - Never mentions Whop or any billing provider name in user-facing copy.
 * - promo.budget_low and bird.prize_delivery are intentionally omitted (deferred).
 * - Never throws.
 */
import { notify, type NotifyDeps, type RecipientNotifyResult } from "./notify";
import { getDefaultPushTransport } from "./push";

export type AdNotifyEvent =
  | "ad.published"
  | "ad.rejected"
  | "ad.expiring_soon"
  | "ad.expired"
  | "ad.paused"
  | "promo.started"
  | "promo.ended"
  | "ad.daily_stats"
  | "bird.won";

export type BillingNotifyEvent =
  | "billing.activated"
  | "billing.renewal_soon"
  | "billing.payment_failed"
  | "billing.expired"
  | "quota.near_limit";

export type AdminNotifyEvent =
  | "ai.spend_80"
  | "ai.spend_100"
  | "ai.provider_limit"
  | "admin.webhook_errors"
  | "admin.server_errors"
  | "admin.daily_health"
  | "admin.report_new"
  | "admin.waiting";

function ownerIds(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.OWNER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function resolveDeps(deps?: NotifyDeps): Promise<NotifyDeps> {
  if (deps?.transport !== undefined) return deps;
  const transport = await getDefaultPushTransport();
  return { ...deps, transport };
}

/** Triggers an ads/bird notification behind DINAR_PUSH + DINAR_PUSH_ADS. Never throws. */
export async function notifyAdEvent(
  event: AdNotifyEvent,
  recipientId: string,
  adId?: string,
  deps?: NotifyDeps,
): Promise<RecipientNotifyResult[]> {
  if (!recipientId) return [];
  const resolved = await resolveDeps(deps);
  return notify(event, [recipientId], adId ? { adId } : {}, resolved);
}

/** Triggers a provider-agnostic billing notification behind DINAR_PUSH + DINAR_PUSH_BILLING. Never throws. */
export async function notifyBillingEvent(
  event: BillingNotifyEvent,
  userId: string,
  deps?: NotifyDeps,
): Promise<RecipientNotifyResult[]> {
  if (!userId) return [];
  const resolved = await resolveDeps(deps);
  return notify(event, [userId], {}, resolved);
}

/** Triggers an owner-only admin notification behind DINAR_PUSH + DINAR_PUSH_ADMIN. Never throws. */
export async function notifyAdminEvent(
  event: AdminNotifyEvent,
  deps?: NotifyDeps,
  explicitRecipients?: readonly string[],
): Promise<RecipientNotifyResult[]> {
  const env = deps?.env ?? process.env;
  const recipients = explicitRecipients ?? ownerIds(env);
  if (!recipients.length) return [];
  const resolved = await resolveDeps(deps);
  return notify(event, recipients, {}, resolved);
}

/**
 * Fires owner-only AI spend threshold alerts from the existing `dinar_ai_spend_threshold` event.
 * Regular users never receive Push for spend caps (they see the in-chat message as today).
 */
export async function notifyAiSpendThreshold(
  thresholdPercent: number,
  deps?: NotifyDeps,
): Promise<RecipientNotifyResult[]> {
  if (thresholdPercent >= 100) return notifyAdminEvent("ai.spend_100", deps);
  if (thresholdPercent >= 80) return notifyAdminEvent("ai.spend_80", deps);
  return [];
}
