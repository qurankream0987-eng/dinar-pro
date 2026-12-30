/**
 * Approved chat allowances (owner, 2026-12-30: «نعم اعتمد الارقام عدا الزائر سيبقى كما هو»).
 * Messages a day in the general chat: registered free 50, Go 120, Pro 300; the guest keeps its allowance.
 * Tokens rise with them (about 50k tokens a message, most of them cached), so the token ceiling no longer stops
 * a person after a few replies.
 *
 * DINAR_APPROVED_CHAT_ALLOWANCES=true (off by default) writes these numbers into every Arab market's AI usage
 * policy at start, as a new policy version. It only raises: an allowance already higher is kept, the guest and
 * every other resource are left as they are, and running it again changes nothing. A tier that counts per month
 * gets 30 days of messages. Without the flag it only logs the allowances in force (counts only).
 */
import { getCommercialPolicy } from "./commercial-policy";
import { appendCommercialPolicy } from "./commercial-policy-append";
import { ARAB_MARKET_IDS } from "./market-technical-readiness";
import { logger } from "./logger";
import type { AiPlanTier, AiUsagePolicy } from "./ai-usage-policy";

type Env = NodeJS.ProcessEnv;

/** Messages a day the owner approved, per tier. The guest is not listed: it stays as it is. */
export const APPROVED_DAILY_MESSAGES: Partial<Record<AiPlanTier, number>> = { FREE: 50, BUSINESS_GO: 120, BUSINESS_PRO: 300 };
/** Token allowance per approved message: one reply reads about 40k tokens (Dec 29 production logs). */
export const TOKENS_PER_MESSAGE = 50_000;
const DAYS_IN_MONTH = 30;

export const approvedChatAllowancesEnabled = (env: Env = process.env) => env.DINAR_APPROVED_CHAT_ALLOWANCES?.trim().toLowerCase() === "true";

const periodOf = (policy: AiUsagePolicy, tier: AiPlanTier) => (policy.tierPeriods?.[tier] ?? policy.period).kind;

/** The policy with the approved allowances, or the same object when nothing would rise. */
export function withApprovedChatAllowances(policy: AiUsagePolicy): AiUsagePolicy {
  let changed = false;
  const tiers = { ...policy.tiers };
  for (const [tier, perDay] of Object.entries(APPROVED_DAILY_MESSAGES) as [AiPlanTier, number][]) {
    const days = periodOf(policy, tier) === "CALENDAR_MONTH" ? DAYS_IN_MONTH : 1;
    const messages = perDay * days;
    const current = tiers[tier];
    const requests = Math.max(current.requests.TEXT_REQUEST, messages);
    const tokens = Math.max(current.tokens, messages * TOKENS_PER_MESSAGE);
    if (requests === current.requests.TEXT_REQUEST && tokens === current.tokens) continue;
    tiers[tier] = { ...current, requests: { ...current.requests, TEXT_REQUEST: requests }, tokens };
    changed = true;
  }
  return changed ? { ...policy, tiers } : policy;
}

const summary = (policy: AiUsagePolicy) =>
  Object.fromEntries((Object.keys(policy.tiers) as AiPlanTier[]).map((tier) => [tier, { messages: policy.tiers[tier].requests.TEXT_REQUEST, tokens: policy.tiers[tier].tokens, per: periodOf(policy, tier) === "CALENDAR_DAY" ? "day" : "month" }]));

export async function applyApprovedChatAllowances(env: Env = process.env): Promise<string[]> {
  const updated: string[] = [];
  try {
    const before = (await getCommercialPolicy("JO")).aiUsage;
    logger.info({ event: "chat_allowances", enabled: approvedChatAllowancesEnabled(env), jo: summary(before), guard: { enabled: before.globalGuard.enabled, requests: before.globalGuard.requests, tokens: before.globalGuard.tokens } }, "Chat allowances");
    if (!approvedChatAllowancesEnabled(env)) return updated;
    for (const marketId of ARAB_MARKET_IDS) {
      const current = (await getCommercialPolicy(marketId)).aiUsage;
      const next = withApprovedChatAllowances(current);
      if (next === current) continue;
      await appendCommercialPolicy({ marketId, policy: { aiUsage: next }, actorId: null });
      updated.push(marketId);
    }
    logger.info({ event: "chat_allowances_applied", markets: updated.length, jo: summary((await getCommercialPolicy("JO")).aiUsage) }, "Approved chat allowances applied");
  } catch (error) {
    logger.warn({ event: "chat_allowances_failed", reason: error instanceof Error ? error.name : "unknown" }, "Approved chat allowances were not applied");
  }
  return updated;
}
