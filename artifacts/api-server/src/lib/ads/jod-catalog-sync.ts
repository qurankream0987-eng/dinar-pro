/**
 * Promotion prices in JOD for every market (owner decision 2026-12-21: «الأسعار بالدينار الأردني
 * في كل الأسواق مع التحويل التلقائي»).
 *
 * The owner prices promotion products once, in the JOD source market (JO). For any other market this
 * module writes real `promotion_products` rows in that market's own currency, converted with the
 * admin-set rate of that market's commercial policy (`birdExchangeRates`, the mechanism Jassim Bird
 * already uses). The purchase engine stays unchanged: it still reads the market's own rows, so every
 * price is persisted server state and every order keeps its snapshot.
 *
 * Rules:
 *   - Preview first (`apply: false` writes nothing); `apply: true` writes and audits, in one
 *     transaction per market, with the market row locked.
 *   - No rate for the market's currency: nothing is written (NO_RATE). A rate is never guessed and
 *     no external rate service is called.
 *   - A product the market prices itself (same type, placement, charging, unit, duration and
 *     category, not written here) wins: the JOD source is skipped for it (MARKET_OWN).
 *   - A price change is a new version, as the admin catalog already does it: the old generated row is
 *     disabled and a new row with pricingVersion + 1 is added. Existing campaigns and orders keep
 *     their snapshotted terms.
 *   - A generated row whose JOD source is no longer sold is disabled (RETIRE).
 *   - DINAR_BUSINESS plans are not converted (they are priced per plan, through the payment
 *     provider), nor the prepared-but-disabled products.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { db, marketAudit, markets, promotionProducts } from "@workspace/db";
import { currencyScale } from "@workspace/global";
import { getCommercialPolicy } from "../commercial-policy";
import { birdFxRateFor, convertJodMinor, formatMoneyLabel } from "./bird-fx";

export const JOD_PRICE_SOURCE_MARKET = "JO";
const SOURCE_CURRENCY = "JOD";
const NOT_CONVERTED = new Set(["DINAR_BUSINESS", "EXTRA_LISTING_QUOTA", "SPONSORED_SURFACE", "STANDARD_PROMOTION"]);
const MONEY_FIELDS = ["priceMinor", "maxBudgetMinor", "unitChargeMinor", "dailyBudgetMinor"] as const;

type ProductRow = typeof promotionProducts.$inferSelect;
type MarketRow = typeof markets.$inferSelect;
export type JodSyncAction = "CREATE" | "UNCHANGED" | "REPRICE" | "MARKET_OWN" | "RETIRE" | "TOO_SMALL";
export type JodSyncItem = {
  action: JodSyncAction;
  sourceProductId: string | null;
  productId: string | null;
  name: string;
  productType: string;
  jodPriceLabel: string | null;
  priceLabel: string | null;
  previousPriceLabel: string | null;
};
export type JodSyncResult = {
  marketId: string;
  currencyCode: string;
  status: "OK" | "NO_RATE";
  rate: { perJod: string; policyVersion: number } | null;
  applied: boolean;
  items: JodSyncItem[];
  counts: Record<JodSyncAction, number>;
};

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

/** `jod-<market>-<16 hex of the source id>-v<n>`: at most 80 characters, and found again by prefix. */
function generatedPrefix(marketId: string, sourceId: string) {
  return `jod-${marketId}-${createHash("sha256").update(sourceId).digest("hex").slice(0, 16)}-v`;
}
const versionOf = (id: string) => Number(id.slice(id.lastIndexOf("-v") + 2)) || 0;

function sameTerms(a: ProductRow, b: Pick<ProductRow, "productType" | "placement" | "chargingMode" | "pricingUnit" | "durationDays" | "categoryId">) {
  return a.productType === b.productType && a.placement === b.placement && a.chargingMode === b.chargingMode && a.pricingUnit === b.pricingUnit && a.durationDays === b.durationDays && (a.categoryId ?? null) === (b.categoryId ?? null);
}

/** The source row's money in the target currency; null when a converted amount would round to 0. */
function convertedMoney(source: ProductRow, currencyCode: string, perJod: string | null) {
  const out: Partial<Record<(typeof MONEY_FIELDS)[number], number | null>> = {};
  for (const field of MONEY_FIELDS) {
    const value = source[field];
    if (value === null || value === undefined) {
      out[field] = null;
      continue;
    }
    if (perJod === null) out[field] = value;
    else {
      try {
        out[field] = convertJodMinor(value, perJod, currencyCode);
      } catch {
        return null;
      }
    }
  }
  return out as Record<(typeof MONEY_FIELDS)[number], number | null>;
}

const moneyEqual = (row: ProductRow, money: Record<(typeof MONEY_FIELDS)[number], number | null>) =>
  MONEY_FIELDS.every((field) => (row[field] ?? null) === money[field]);

/**
 * Plans (and with `apply`, writes) one market's JOD-derived catalog. `actorId` is recorded in the
 * rows and the audit entry.
 */
export async function syncJodPromotionCatalog(input: { marketId: string; apply: boolean; actorId: string }): Promise<JodSyncResult> {
  if (input.marketId === JOD_PRICE_SOURCE_MARKET) throw fail(400, "سوق الأردن هو مصدر الأسعار بالدينار ولا يُحوَّل إليه", "SOURCE_MARKET");
  const run = async (tx: any): Promise<JodSyncResult> => {
    let query = tx.select().from(markets).where(eq(markets.id, input.marketId));
    if (input.apply) query = query.for("update");
    const [target] = (await query) as MarketRow[];
    if (!target) throw fail(404, "السوق غير موجود", "MARKET_NOT_FOUND");
    const [source] = (await tx.select().from(markets).where(eq(markets.id, JOD_PRICE_SOURCE_MARKET))) as MarketRow[];
    if (!source || source.currencyCode !== SOURCE_CURRENCY) throw fail(409, "سوق المصدر غير مسعّر بالدينار الأردني", "SOURCE_NOT_JOD");
    const currencyCode = target.currencyCode;
    if (currencyScale(currencyCode) !== target.minorUnitScale)
      throw fail(409, `دقة عملة السوق (${target.minorUnitScale}) لا تطابق دقة ${currencyCode}`, "CURRENCY_SCALE_MISMATCH");
    const counts: Record<JodSyncAction, number> = { CREATE: 0, UNCHANGED: 0, REPRICE: 0, MARKET_OWN: 0, RETIRE: 0, TOO_SMALL: 0 };
    const policy = await getCommercialPolicy(target.id, tx);
    const fx = currencyCode === SOURCE_CURRENCY ? null : birdFxRateFor(policy, currencyCode);
    if (currencyCode !== SOURCE_CURRENCY && !fx)
      return { marketId: target.id, currencyCode, status: "NO_RATE", rate: null, applied: false, items: [], counts };

    const sources = ((await tx.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, JOD_PRICE_SOURCE_MARKET), eq(promotionProducts.enabled, true)))) as ProductRow[])
      .filter((row) => row.currencyCode === SOURCE_CURRENCY && !NOT_CONVERTED.has(row.productType));
    const existing = (await tx.select().from(promotionProducts).where(eq(promotionProducts.marketId, target.id))) as ProductRow[];
    const generated = existing.filter((row) => row.id.startsWith(`jod-${target.id}-`));
    const own = existing.filter((row) => row.enabled && !row.id.startsWith(`jod-${target.id}-`));
    const label = (minor: number | null | undefined, currency: string) => (minor === null || minor === undefined ? null : formatMoneyLabel(minor, currency));

    const items: JodSyncItem[] = [];
    const writes: (() => Promise<void>)[] = [];
    const kept = new Set<string>();
    for (const src of sources) {
      const base = { sourceProductId: src.id, name: src.name, productType: src.productType, jodPriceLabel: label(src.priceMinor, SOURCE_CURRENCY) };
      if (own.some((row) => sameTerms(row, src))) {
        items.push({ ...base, action: "MARKET_OWN", productId: null, priceLabel: null, previousPriceLabel: null });
        continue;
      }
      const money = convertedMoney(src, currencyCode, fx?.perJod ?? null);
      const prefix = generatedPrefix(target.id, src.id);
      const versions = generated.filter((row) => row.id.startsWith(prefix)).sort((a, b) => versionOf(b.id) - versionOf(a.id));
      const current = versions.find((row) => row.enabled);
      if (!money) {
        items.push({ ...base, action: "TOO_SMALL", productId: current?.id ?? null, priceLabel: null, previousPriceLabel: label(current?.priceMinor, currencyCode) });
        if (current) kept.add(current.id);
        continue;
      }
      if (current && moneyEqual(current, money) && sameTerms(current, src)) {
        kept.add(current.id);
        items.push({ ...base, action: "UNCHANGED", productId: current.id, priceLabel: label(money.priceMinor, currencyCode), previousPriceLabel: null });
        continue;
      }
      const nextVersion = (versions[0] ? versionOf(versions[0].id) : 0) + 1;
      const id = `${prefix}${nextVersion}`;
      kept.add(id);
      items.push({ ...base, action: current ? "REPRICE" : "CREATE", productId: id, priceLabel: label(money.priceMinor, currencyCode), previousPriceLabel: label(current?.priceMinor, currencyCode) });
      writes.push(async () => {
        if (current) await tx.update(promotionProducts).set({ enabled: false, updatedBy: input.actorId, updatedAt: new Date() }).where(and(eq(promotionProducts.id, current.id), eq(promotionProducts.marketId, target.id)));
        await tx.insert(promotionProducts).values({
          id,
          marketId: target.id,
          categoryId: src.categoryId,
          name: src.name,
          placement: src.placement,
          productType: src.productType,
          chargingMode: src.chargingMode,
          pricingVersion: versions[0] ? Math.max(src.pricingVersion, versions[0].pricingVersion + 1) : src.pricingVersion,
          effectiveFrom: src.effectiveFrom,
          effectiveTo: src.effectiveTo,
          maxBudgetMinor: money.maxBudgetMinor,
          unitChargeMinor: money.unitChargeMinor,
          dailyBudgetMinor: money.dailyBudgetMinor,
          priorityWeight: src.priorityWeight,
          refundPolicy: src.refundPolicy,
          bundleItems: src.bundleItems,
          entitlementExpiryDays: src.entitlementExpiryDays,
          businessEntitlements: [],
          planCode: null,
          taxPolicyVersion: src.taxPolicyVersion,
          priceMinor: money.priceMinor!,
          currencyCode,
          durationDays: src.durationDays,
          pricingUnit: src.pricingUnit,
          minDays: src.minDays,
          maxDays: src.maxDays,
          subjectKinds: src.subjectKinds,
          capacity: src.capacity,
          description: src.description,
          enabled: true,
          createdBy: input.actorId,
          updatedBy: input.actorId,
        });
      });
    }
    for (const row of generated) {
      if (!row.enabled || kept.has(row.id)) continue;
      items.push({ action: "RETIRE", sourceProductId: null, productId: row.id, name: row.name, productType: row.productType, jodPriceLabel: null, priceLabel: null, previousPriceLabel: label(row.priceMinor, currencyCode) });
      writes.push(async () => {
        await tx.update(promotionProducts).set({ enabled: false, updatedBy: input.actorId, updatedAt: new Date() }).where(and(eq(promotionProducts.id, row.id), eq(promotionProducts.marketId, target.id), like(promotionProducts.id, `jod-${target.id}-%`)));
      });
    }
    for (const item of items) counts[item.action] += 1;
    const rate = fx ? { perJod: fx.perJod, policyVersion: fx.policyVersion } : null;
    if (input.apply && writes.length) {
      for (const write of writes) await write();
      await tx.insert(marketAudit).values({
        id: randomUUID(),
        marketId: target.id,
        actorId: input.actorId,
        action: "COMMERCIAL_PRODUCTS_JOD_SYNC",
        data: { sourceMarketId: JOD_PRICE_SOURCE_MARKET, currencyCode, rate, counts, changes: items.filter((item) => item.action === "CREATE" || item.action === "REPRICE" || item.action === "RETIRE").map(({ action, sourceProductId, productId, priceLabel, previousPriceLabel }) => ({ action, sourceProductId, productId, priceLabel, previousPriceLabel })) },
      });
    }
    return { marketId: target.id, currencyCode, status: "OK", rate, applied: input.apply && writes.length > 0, items, counts };
  };
  return input.apply ? db.transaction(run) : run(db);
}

/** Every open market except the source, one transaction each; a NO_RATE market changes nothing. */
export async function syncJodPromotionCatalogAll(input: { apply: boolean; actorId: string; openMarketIds: string[] }) {
  const results: JodSyncResult[] = [];
  for (const marketId of input.openMarketIds.filter((id) => id !== JOD_PRICE_SOURCE_MARKET).sort())
    results.push(await syncJodPromotionCatalog({ marketId, apply: input.apply, actorId: input.actorId }));
  return results;
}
