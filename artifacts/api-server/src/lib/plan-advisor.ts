/**
 * Contextual Plan Advisor (PR-1, flag DINAR_PLAN_ADVISOR): one suitable plan, suggested inside the
 * conversation only when there is a real need. The server decides everything on the card: the plan,
 * the reason, the limits (approved numbers only) and the price; no model writes any of it.
 *
 * Rules kept here:
 * - the lowest higher plan that actually gives more of what ran out (Guest→Free, Free→Go,
 *   Go→Pro when Pro gives more; nothing above Pro);
 * - a paid plan is offered only when it exists, is active and is priced in the market; nothing
 *   unbuilt or disabled is presented as paid, and there is never a pay button (payment is closed);
 * - at most once per trigger per day, and not for 7 days after «ليس الآن»; the refusal message
 *   that explains why something stopped is always shown, with or without a card.
 */
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, planAdvisorDailyStats, planAdvisorState } from "@workspace/db";
import { aiUsagePolicyFor, allowanceForTier, ownerKeyOf, periodForTier, type AiUsageOwner, type AiUsageRefusal } from "./ai-usage";
import { AI_RESOURCE_LABELS, AI_TIER_LABELS, type AiPlanTier, type AiUsageResource } from "./ai-usage-policy";
import { BUSINESS_ENTITLEMENT_LABELS, businessPlans, planAiTier } from "./business";

export const PLAN_ADVISOR_TRIGGERS = ["QUOTA_NEAR", "QUOTA_EXHAUSTED", "PULSE_ADVANCED", "PREMIUM_ADS"] as const;
export type PlanAdvisorTrigger = (typeof PLAN_ADVISOR_TRIGGERS)[number];
export const PLAN_ADVISOR_DISMISS_DAYS = 7;
export const PLAN_ADVISOR_TARGETS = ["FREE", "BUSINESS_GO", "BUSINESS_PRO", "PLAN"] as const;
export const PLAN_ADVISOR_EVENTS = ["SHOWN", "DISMISSED", "ACTION"] as const;
export type PlanAdvisorEvent = (typeof PLAN_ADVISOR_EVENTS)[number];

export function planAdvisorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_PLAN_ADVISOR === "true";
}

export type PlanRecommendation = {
  trigger: PlanAdvisorTrigger;
  /** The AI tier the plan carries, or PLAN for a feature card on a plan without one. */
  targetTier: Exclude<AiPlanTier, "GUEST"> | "PLAN";
  title: string;
  reason: string;
  feature: string;
  /** Approved numbers only; empty while the owner has not approved the quotas. */
  limits: { label: string; value: string }[];
  limitsNote?: string;
  priceLabel: string;
  action: { kind: "REGISTER"; label: string; href: string } | { kind: "SEND"; label: string; message: string };
  dismiss: { label: string; trigger: PlanAdvisorTrigger };
  note: string;
};

/** Refusals that a bigger plan would actually solve; platform pauses and spend caps are not. */
const PLAN_SOLVABLE = new Set<AiUsageRefusal["reason"]>(["USER_ALLOWANCE_EXHAUSTED", "TOKEN_ALLOWANCE_EXHAUSTED", "NOT_INCLUDED"]);
const LADDER: Exclude<AiPlanTier, "GUEST">[] = ["FREE", "BUSINESS_GO", "BUSINESS_PRO"];
const RANK: Record<AiPlanTier, number> = { GUEST: 0, FREE: 1, BUSINESS_GO: 2, BUSINESS_PRO: 3 };

type MarketArg = Parameters<typeof businessPlans>[0];

/** The plan to suggest when this refusal happened, or null when none would help or none is offered. */
export async function recommendPlanForRefusal(refusal: AiUsageRefusal, market: MarketArg): Promise<PlanRecommendation | null> {
  if (!PLAN_SOLVABLE.has(refusal.reason) || refusal.tier === "BUSINESS_PRO") return null;
  const policy = await aiUsagePolicyFor(market);
  const current = allowanceForTier(policy, refusal.tier);
  const tokens = refusal.reason === "TOKEN_ALLOWANCE_EXHAUSTED";
  const gives = (tier: AiPlanTier) => {
    const allowance = allowanceForTier(policy, tier);
    return tokens ? allowance.tokens > current.tokens : allowance.requests[refusal.resource] > current.requests[refusal.resource];
  };
  const plans = await businessPlans(market).catch((): Awaited<ReturnType<typeof businessPlans>> => []);
  // A paid plan counts only when it exists in this market, is active (not proposed or retired) and has a price.
  const offered = (tier: AiPlanTier) =>
    plans.find((plan) => planAiTier(plan.businessEntitlements) === tier && (plan.planStatus === undefined || plan.planStatus === "ACTIVE") && plan.priceMinor > 0);
  for (const target of LADDER) {
    if (RANK[target] <= RANK[refusal.tier] || !gives(target)) continue;
    if (target === "FREE") return card(refusal, target, policy, "مجانًا");
    const plan = offered(target);
    if (!plan) return null; // the next plan that would help is not offered: suggest nothing rather than skip to a dearer one
    return card(refusal, target, policy, `${plan.priceLabel} لكل ${plan.durationDays} يومًا`);
  }
  return null;
}

function card(
  refusal: AiUsageRefusal,
  target: Exclude<AiPlanTier, "GUEST">,
  policy: Awaited<ReturnType<typeof aiUsagePolicyFor>>,
  priceLabel: string,
): PlanRecommendation {
  const allowance = allowanceForTier(policy, target);
  const period = periodForTier(policy, target).kind === "CALENDAR_DAY" ? "يوميًا" : "شهريًا";
  const resources: AiUsageResource[] = refusal.resource === "TEXT_REQUEST" ? ["TEXT_REQUEST"] : ["TEXT_REQUEST", refusal.resource];
  const limits = policy.approved
    ? [
        ...resources.map((resource) => ({ label: AI_RESOURCE_LABELS[resource], value: `${allowance.requests[resource].toLocaleString("en-US")} ${period}` })),
        ...(refusal.reason === "TOKEN_ALLOWANCE_EXHAUSTED" ? [{ label: "معالجة الذكاء (الرموز)", value: `${allowance.tokens.toLocaleString("en-US")} ${period}` }] : []),
      ]
    : [];
  const what = refusal.reason === "TOKEN_ALLOWANCE_EXHAUSTED" ? "حد معالجة الذكاء" : `حصة «${AI_RESOURCE_LABELS[refusal.resource]}»`;
  const guest = refusal.tier === "GUEST";
  return {
    trigger: "QUOTA_EXHAUSTED",
    targetTier: target,
    title: target === "FREE" ? "الحساب المجاني" : AI_TIER_LABELS[target],
    reason: refusal.reason === "NOT_INCLUDED"
      ? `«${AI_RESOURCE_LABELS[refusal.resource]}» غير مشمولة في ${guest ? "استخدام الزائر" : `باقة ${AI_TIER_LABELS[refusal.tier]}`}.`
      : `انتهت ${what} في ${guest ? "استخدام الزائر" : `باقة ${AI_TIER_LABELS[refusal.tier]}`} لهذه الفترة.`,
    feature: target === "FREE"
      ? "حساب مجاني يعطيك ردودًا أكثر ويحفظ محادثاتك ومسوداتك."
      : `${AI_TIER_LABELS[target]} تعطي سعة أكبر لـ«${AI_RESOURCE_LABELS[refusal.resource]}» بقدرات جاسم نفسها.`,
    limits,
    ...(policy.approved ? {} : { limitsNote: "أرقام الحصص قيد الاعتماد؛ لا أعرض أرقامًا غير معتمدة." }),
    priceLabel,
    action: target === "FREE"
      ? { kind: "REGISTER", label: "سجّل مجانًا", href: "/register?next=%2Fai" }
      : { kind: "SEND", label: "قارن الباقات", message: "اعرض الباقات" },
    dismiss: { label: "ليس الآن", trigger: "QUOTA_EXHAUSTED" },
    note: target === "FREE" ? "التسجيل مجاني، ولا يُطلب أي دفع." : "اقتراح فقط: لا دفع من هنا، ولا يتغير اشتراكك إلا بطلبك.",
  };
}

/**
 * PR-3 context trigger: a built, plan-gated feature the user just asked for (today only the advanced
 * market pulse). The cheapest plan that grants it, is active, is priced in this market and is open to
 * any account; a plan that needs a verified business is never suggested from here. Null otherwise.
 */
export async function recommendPlanForFeature(
  trigger: FeatureTrigger,
  entitlement: string,
  market: MarketArg,
): Promise<PlanRecommendation | null> {
  return cheapestPlanCard(trigger, BUSINESS_ENTITLEMENT_LABELS[entitlement] ?? entitlement, market, (keys) => keys.includes(entitlement));
}

/**
 * PR-3b: Jassim Bird campaigns and the paid «روح بِع لي» are Go/Pro only (DINAR_PREMIUM_ADS_GATE):
 * the cheapest active, priced, any-account plan that carries the Go or Pro tier.
 */
export async function recommendPlanForPremiumAds(feature: string, market: MarketArg): Promise<PlanRecommendation | null> {
  return cheapestPlanCard("PREMIUM_ADS", feature, market, (keys) => {
    const tier = planAiTier(keys);
    return tier === "BUSINESS_GO" || tier === "BUSINESS_PRO";
  });
}

type FeatureTrigger = Extract<PlanAdvisorTrigger, "PULSE_ADVANCED" | "PREMIUM_ADS">;

async function cheapestPlanCard(
  trigger: FeatureTrigger,
  feature: string,
  market: MarketArg,
  grants: (entitlements: readonly string[]) => boolean,
): Promise<PlanRecommendation | null> {
  const plans = await businessPlans(market).catch((): Awaited<ReturnType<typeof businessPlans>> => []);
  const plan = plans
    .filter((item) =>
      grants(item.businessEntitlements) &&
      (item.planStatus === undefined || item.planStatus === "ACTIVE") &&
      item.priceMinor > 0 &&
      (item.eligibility === undefined || item.eligibility === "AUTHENTICATED_ACCOUNT"))
    .sort((a, b) => a.priceMinor - b.priceMinor)[0];
  if (!plan) return null;
  const name = plan.planName ?? plan.name;
  return {
    trigger,
    targetTier: ((tier) => (tier && tier !== "GUEST" ? tier : "PLAN"))(planAiTier(plan.businessEntitlements)),
    title: name,
    reason: `طلبت «${feature}»، وهي غير مشمولة في حسابك الحالي.`,
    feature: `${name} تشمل ${feature}.`,
    limits: [],
    priceLabel: `${plan.priceLabel} لكل ${plan.durationDays} يومًا`,
    action: { kind: "SEND", label: "قارن الباقات", message: "اعرض الباقات" },
    dismiss: { label: "ليس الآن", trigger },
    note: "اقتراح فقط: لا دفع من هنا، ولا يتغير اشتراكك إلا بطلبك.",
  };
}

/** The feature card to show now, or undefined (flag off, no plan offers it, or already shown today). */
export async function planCardForFeature(
  trigger: Extract<PlanAdvisorTrigger, "PULSE_ADVANCED">,
  entitlement: string,
  owner: AiUsageOwner,
): Promise<PlanRecommendation | undefined> {
  return claimed(owner, () => recommendPlanForFeature(trigger, entitlement, owner.market as MarketArg));
}

/** The Go/Pro card for a premium ad refusal, or undefined (advisor off, no plan, shown today). */
export async function planCardForPremiumAds(feature: string, owner: AiUsageOwner): Promise<PlanRecommendation | undefined> {
  return claimed(owner, () => recommendPlanForPremiumAds(feature, owner.market as MarketArg));
}

async function claimed(owner: AiUsageOwner, recommend: () => Promise<PlanRecommendation | null>): Promise<PlanRecommendation | undefined> {
  if (!planAdvisorEnabled()) return undefined;
  try {
    const recommendation = await recommend();
    if (!recommendation) return undefined;
    return (await claimPlanSuggestion(owner, recommendation.trigger)) ? shown(recommendation) : undefined;
  } catch {
    return undefined;
  }
}

function shown(recommendation: PlanRecommendation): PlanRecommendation {
  void countPlanAdvisorEvent(recommendation.trigger, recommendation.targetTier, "SHOWN");
  return recommendation;
}

/**
 * PR-4 analytics: one daily counter per trigger, suggested plan and event. Counts only: no owner,
 * guest, conversation or text is stored. Never throws; a lost count never fails a reply.
 */
export async function countPlanAdvisorEvent(trigger: PlanAdvisorTrigger, target: PlanRecommendation["targetTier"], event: PlanAdvisorEvent, now = new Date()): Promise<void> {
  try {
    await db
      .insert(planAdvisorDailyStats)
      .values({ day: now.toISOString().slice(0, 10), trigger, target, event, count: 1 })
      .onConflictDoUpdate({
        target: [planAdvisorDailyStats.day, planAdvisorDailyStats.trigger, planAdvisorDailyStats.target, planAdvisorDailyStats.event],
        set: { count: sql`${planAdvisorDailyStats.count} + 1` },
      });
  } catch {
    // analytics only
  }
}

/** The last `days` days of counts, newest first (admin view). */
export async function planAdvisorStats(days = 30, now = new Date()) {
  const since = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return db
    .select()
    .from(planAdvisorDailyStats)
    .where(sql`${planAdvisorDailyStats.day} >= ${since}`)
    .orderBy(sql`${planAdvisorDailyStats.day} DESC`, planAdvisorDailyStats.trigger, planAdvisorDailyStats.target, planAdvisorDailyStats.event);
}

const today = (now: Date) => now.toISOString().slice(0, 10);

/**
 * Takes the once-a-day slot for this owner and trigger. True only for the first call of the UTC day,
 * and never while a «ليس الآن» is in force. Atomic: two parallel turns cannot both show the card.
 */
export async function claimPlanSuggestion(owner: AiUsageOwner, trigger: PlanAdvisorTrigger, now = new Date()): Promise<boolean> {
  const day = today(now);
  const rows = await db
    .insert(planAdvisorState)
    .values({ subjectKey: ownerKeyOf(owner), trigger, lastShownOn: day, updatedAt: now })
    .onConflictDoUpdate({
      target: [planAdvisorState.subjectKey, planAdvisorState.trigger],
      set: { lastShownOn: day, updatedAt: now },
      setWhere: and(
        or(isNull(planAdvisorState.lastShownOn), lt(planAdvisorState.lastShownOn, day)),
        or(isNull(planAdvisorState.dismissedUntil), sql`${planAdvisorState.dismissedUntil} <= ${now.toISOString()}::timestamptz`),
      ),
    })
    .returning({ subjectKey: planAdvisorState.subjectKey });
  return rows.length > 0;
}

/** «ليس الآن»: no suggestion for this trigger for 7 days. */
export async function dismissPlanSuggestion(owner: AiUsageOwner, trigger: PlanAdvisorTrigger, now = new Date()): Promise<Date> {
  const until = new Date(now.getTime() + PLAN_ADVISOR_DISMISS_DAYS * 86_400_000);
  await db
    .insert(planAdvisorState)
    .values({ subjectKey: ownerKeyOf(owner), trigger, dismissedUntil: until, updatedAt: now })
    .onConflictDoUpdate({ target: [planAdvisorState.subjectKey, planAdvisorState.trigger], set: { dismissedUntil: until, updatedAt: now } });
  return until;
}

/** The card to attach to this refusal now, or undefined (flag off, nothing helps, or already shown today). */
export async function planCardForRefusal(refusal: AiUsageRefusal, owner: AiUsageOwner): Promise<PlanRecommendation | undefined> {
  if (!planAdvisorEnabled()) return undefined;
  try {
    const recommendation = await recommendPlanForRefusal(refusal, owner.market as MarketArg);
    if (!recommendation) return undefined;
    return (await claimPlanSuggestion(owner, recommendation.trigger)) ? shown(recommendation) : undefined;
  } catch {
    return undefined; // a suggestion is never worth failing the reply
  }
}

/** Account closure: the account's suggestion history goes with it. */
export async function deletePlanAdvisorStateForUser(executor: Pick<typeof db, "delete">, userId: string) {
  await executor.delete(planAdvisorState).where(eq(planAdvisorState.subjectKey, `user:${userId}`));
}

/** Rows untouched for 30 days whose dismissal has ended are of no further use. */
export async function sweepPlanAdvisorState(now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * 86_400_000);
  await db.delete(planAdvisorState).where(
    and(lt(planAdvisorState.updatedAt, cutoff), or(isNull(planAdvisorState.dismissedUntil), lt(planAdvisorState.dismissedUntil, now))),
  );
}
