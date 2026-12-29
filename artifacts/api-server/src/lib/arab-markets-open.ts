/**
 * Opens every Arab market in one owner action (owner, 2026-12-29: «اجعل السقف موحد و اجعله غير محدود ولكن نلتزم بحدود
 * الخطط» and «أكمل هكذا»). For each of the 22 markets it:
 *   1. opens the market (ACTIVE), as the admin market page does, with an audit row per market;
 *   2. gives it the same AI usage policy as Jordan with a shared spending guard that has no practical ceiling,
 *      so only the plan allowances (Guest / Free / Go / Pro) limit each person;
 *   3. writes the approved ad price table converted from JOD into the market's currency, where the payment
 *      provider takes that currency and the country is not blocked.
 *
 * It records no legal review and no owner approval: platform electronic payment in every market, Jordan
 * included, still waits on the counsel review and owner approval recorded in the legal page (d16-readiness.ts).
 * Running it again changes nothing that is already in place.
 */
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { db, marketAudit, markets } from "@workspace/db";
import { DEFAULT_COMMERCIAL_POLICY, getCommercialPolicy } from "./commercial-policy";
import { appendCommercialPolicy } from "./commercial-policy-append";
import { ensureSandboxAdPrices } from "./ads/sandbox-ad-prices";
import { WHOP_PROMOTION_CURRENCIES } from "./billing/whop";
import { parseBlockedCountries } from "./whop/config";
import { ARAB_MARKET_IDS } from "./market-technical-readiness";
import { ownerOpenPlatformPayments, stopPlatformPayments } from "./d16-readiness";

/** A spending guard with no practical ceiling: one billion US dollars a period. `null` would mean «not configured» and close paid inference. */
export const NO_CEILING_SPEND_MICROS = 1_000_000_000_000_000;
/** The market whose approved AI usage policy every Arab market shares. */
const TEMPLATE_MARKET = "JO";

export type ArabOpenReport = {
  opened: string[];
  alreadyOpen: string[];
  notFound: string[];
  spendUnified: string[];
  adPrices: Record<string, number>;
  adPricesNoProviderCurrency: string[];
  adPricesNoRate: string[];
  electronicPaymentStillWaitsOnLegal: true;
};

/**
 * Fixed ad-price rates for the floating currencies the provider takes (owner, 2026-12-29 «ابدأ بالخمس»): units
 * per 1 JOD, from the 2026-12-29 rates per US dollar (EGP 53.89, DZD 140.05, MAD 10.31 of 12-25, TND 3.130,
 * ILS 3.331) at 1.410437 USD per JOD. Used only to write the ad price table once; a market policy's own rate wins.
 */
export const AD_PRICE_RATES_2026_12_29: readonly { currencyCode: string; perJod: string }[] = [
  { currencyCode: "EGP", perJod: "76.00845" },
  { currencyCode: "DZD", perJod: "197.531702" },
  { currencyCode: "MAD", perJod: "14.541605" },
  { currencyCode: "TND", perJod: "4.414668" },
  { currencyCode: "ILS", perJod: "4.698166" },
];

/** The market's own rate (its currency per 1 JOD), else the fixed-peg reference rate, else the fixed ad-price rate. */
function rateFor(currencyCode: string, policyRates: { currencyCode: string; perJod: string }[]): number | undefined {
  const row = policyRates.find((r) => r.currencyCode === currencyCode) ?? DEFAULT_COMMERCIAL_POLICY.birdExchangeRates.find((r) => r.currencyCode === currencyCode) ?? AD_PRICE_RATES_2026_12_29.find((r) => r.currencyCode === currencyCode);
  const rate = row ? Number(row.perJod) : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

export async function openArabMarkets(actorId: string, env: NodeJS.ProcessEnv = process.env): Promise<ArabOpenReport> {
  const report: ArabOpenReport = { opened: [], alreadyOpen: [], notFound: [], spendUnified: [], adPrices: {}, adPricesNoProviderCurrency: [], adPricesNoRate: [], electronicPaymentStillWaitsOnLegal: true };
  const rows = await db.select().from(markets).where(inArray(markets.id, [...ARAB_MARKET_IDS]));
  const byId = new Map(rows.map((row) => [row.id, row]));
  report.notFound = ARAB_MARKET_IDS.filter((id) => !byId.has(id));

  // 1. Open.
  for (const row of rows) {
    if (row.isActive && ["ACTIVE", "LIMITED"].includes(row.status)) { report.alreadyOpen.push(row.id); continue; }
    await db.transaction(async (tx) => {
      const [updated] = await tx.update(markets).set({ status: "ACTIVE", isActive: true, updatedAt: new Date() }).where(inArray(markets.id, [row.id])).returning();
      await tx.insert(marketAudit).values({ id: randomUUID(), marketId: row.id, actorId, action: "CONFIGURATION", data: { before: row, after: updated, source: "OPEN_ARAB_MARKETS" } });
    });
    report.opened.push(row.id);
  }

  // 2. One AI usage policy, the guard with no practical ceiling.
  const template = (await getCommercialPolicy(TEMPLATE_MARKET)).aiUsage;
  const aiUsage = { ...template, spend: { ...template.spend, global: { ...template.spend.global, limitMicros: NO_CEILING_SPEND_MICROS } } };
  for (const row of rows) {
    const current = (await getCommercialPolicy(row.id)).aiUsage;
    if (JSON.stringify(current) === JSON.stringify(aiUsage)) continue;
    await appendCommercialPolicy({ marketId: row.id, policy: { aiUsage }, actorId });
    report.spendUnified.push(row.id);
  }

  // 3. Ad prices.
  const blocked = parseBlockedCountries(env.WHOP_BLOCKED_COUNTRIES);
  for (const row of rows) {
    const currency = row.currencyCode;
    if (!currency || !WHOP_PROMOTION_CURRENCIES.has(currency) || blocked.includes(row.countryCode)) { report.adPricesNoProviderCurrency.push(row.id); continue; }
    const rate = currency === "JOD" ? 1 : rateFor(currency, (await getCommercialPolicy(row.id)).birdExchangeRates);
    if (!rate) { report.adPricesNoRate.push(row.id); continue; }
    report.adPrices[row.id] = await ensureSandboxAdPrices(row.id, env, rate);
  }
  return report;
}

/**
 * Owner action (2026-12-29, «اصلحه»): opens paid ads (and Jassim Bird campaigns) in the named markets, or in
 * every Arab market. It records the owner's approval of electronic payment with the lawyer's review reference
 * (d16-readiness.ts) and sets the market's ads billing to PROVIDER_DIRECT. Buyer-to-seller payments stay closed.
 */
export async function ownerOpenAdPayments(input: { actorId: string; marketIds?: string[]; reference: string; env?: NodeJS.ProcessEnv }) {
  const env = input.env ?? process.env;
  const ids = input.marketIds?.length ? input.marketIds : [...ARAB_MARKET_IDS];
  const rows = await db.select({ id: markets.id }).from(markets).where(inArray(markets.id, ids));
  const present = rows.map((row) => row.id);
  const approval = await ownerOpenPlatformPayments({ actorId: input.actorId, marketIds: present, reference: input.reference, env });
  const billing = await setAdsBilling(input.actorId, present, "PROVIDER_DIRECT");
  return { ...approval, billingOn: billing, notFound: ids.filter((id) => !present.includes(id)) };
}

/** Stops paid ads in the named markets: records the stop and sets ads billing off. */
export async function stopAdPayments(actorId: string, marketIds: string[]) {
  const stopped = await stopPlatformPayments(actorId, marketIds);
  const billingOff = await setAdsBilling(actorId, marketIds, "DISABLED");
  return { stopped, billingOff };
}

/** Sets the ads billing of each market; a market already set is left as it is. */
export async function setAdsBilling(actorId: string, marketIds: string[], activation: "PROVIDER_DIRECT" | "DISABLED") {
  const changed: string[] = [];
  for (const id of marketIds) {
    if ((await getCommercialPolicy(id)).advertisingBillingActivation === activation) continue;
    await appendCommercialPolicy({ marketId: id, policy: { advertisingBillingActivation: activation }, actorId });
    changed.push(id);
  }
  return changed;
}
