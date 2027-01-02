/**
 * Jassim Go (10 USD) and Pro (20 USD) in every open Arab market, as in Jordan (owner, 2027-01-02: «سعر الجو ب$10
 * وسعر البرو $20», «افتحها في الـ 21»). Runs at start, only where the approved prices are written at all
 * (DINAR_APPROVED_PRICES, or the Sandbox) and subscription billing is connected.
 *
 * A market gets Jordan's plan policy with Go and Pro ACTIVE, then the two products. It is left out, and said so in
 * the log, when the payment provider refuses its country, when it has no spending guard for the model (nobody may
 * buy an allowance nothing bounds), or when an operator gave it other prices or retired a plan. Insert-only: a
 * product an operator switched off stays off, and a second run changes nothing.
 */
import { inArray } from "drizzle-orm";
import { db, markets } from "@workspace/db";
import { getCommercialPolicy } from "./commercial-policy";
import { appendCommercialPolicy } from "./commercial-policy-append";
import { logger } from "./logger";
import { ARAB_MARKET_IDS } from "./market-technical-readiness";
import { approvedPricesEnabled, ensureSandboxPlans } from "./sandbox-payments";
import { getSubscriptionBillingProvider, subscriptionBillingStatus } from "./subscription-billing";
import type { SubscriptionPlansPolicy } from "./subscription-plans";

const TEMPLATE_MARKET = "JO";
const PRICES = { DINAR_GO: 1_000, DINAR_PRO: 2_000 } as const;
const CODES = Object.keys(PRICES) as (keyof typeof PRICES)[];

const atOwnerPrices = (policy: SubscriptionPlansPolicy) =>
  CODES.every((code) => policy.plans[code].referencePrice.currencyCode === "USD" && policy.plans[code].referencePrice.amountMinor === PRICES[code]);

export type ArabPlansReport = { added: string[]; providerRefuses: string[]; noSpendGuard: string[]; operatorDecided: string[] };

export async function openPlansInArabMarkets(env: NodeJS.ProcessEnv = process.env): Promise<ArabPlansReport | undefined> {
  if (!approvedPricesEnabled(env) || !subscriptionBillingStatus().connected) return undefined;
  const provider = getSubscriptionBillingProvider()!;
  const report: ArabPlansReport = { added: [], providerRefuses: [], noSpendGuard: [], operatorDecided: [] };
  const template = (await getCommercialPolicy(TEMPLATE_MARKET)).subscriptionPlans;
  if (!atOwnerPrices(template)) return { ...report, operatorDecided: [TEMPLATE_MARKET] };
  const rows = await db.select().from(markets).where(inArray(markets.id, ARAB_MARKET_IDS.filter((id) => id !== TEMPLATE_MARKET)));
  for (const row of rows.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!row.isActive || row.status !== "ACTIVE") continue;
    if (!provider.supportsBuyerCountry(row.countryCode)) { report.providerRefuses.push(row.id); continue; }
    const policy = await getCommercialPolicy(row.id);
    if (!policy.aiUsage.spend.global.limitMicros) { report.noSpendGuard.push(row.id); continue; }
    const own = policy.subscriptionPlans;
    if (!atOwnerPrices(own) || CODES.some((code) => own.plans[code].status === "RETIRED" || !own.plans[code].availableInMarket)) { report.operatorDecided.push(row.id); continue; }
    if (CODES.some((code) => own.plans[code].status !== "ACTIVE")) {
      const plans = { ...own.plans };
      for (const code of CODES) plans[code] = { ...own.plans[code], status: "ACTIVE" };
      await appendCommercialPolicy({ marketId: row.id, policy: { subscriptionPlans: { ...own, approved: template.approved, billingActivation: template.billingActivation, plans } }, actorId: null });
    }
    if ((await ensureSandboxPlans(row.id, env)).length) report.added.push(row.id);
  }
  return report;
}

/** At start: one line with market codes only. */
export async function ensureArabPlans(): Promise<void> {
  try {
    const report = await openPlansInArabMarkets();
    if (report) logger.info({ event: "arab_plans", ...report }, "Go and Pro in the Arab markets");
  } catch (error) {
    logger.warn({ event: "arab_plans_failed", reason: error instanceof Error ? error.name : "unknown" }, "Go and Pro were not opened in the Arab markets");
  }
}
