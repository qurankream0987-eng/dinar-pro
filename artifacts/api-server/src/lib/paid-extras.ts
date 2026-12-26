/**
 * What an account may buy on top of its plan, once, at the owner's prices (2026-12-24):
 *  - VOICE_TOPUP: $5, Go and Pro only: 15 call minutes, 50 voice messages, 10 readings, 25 web searches;
 *  - EXTRA_LISTINGS: 1 JOD for 3 more published listings;
 *  - SALES_STORE_WEEK / SALES_STORE_MONTH: «روح بِع لي» on a store's products (lib/sales-store-package.ts), 10
 *    or 30 JOD less the subscriber discount; it lasts its own days.
 * The first two last to the end of the next month (UTC) and are used after the plan's own allowance.
 *
 * DINAR_LISTING_LIMITS=true counts published listings (Free 10, Go 30, Pro 100 a month). Products of a
 * connected store and products imported from a PDF are never counted, however many.
 * DINAR_PAID_EXTRAS=true opens the sale. Both are off by default, and the top-up
 * also needs DINAR_VOICE_SAVINGS, whose allowances it raises. The provider collects the money; a purchase
 * gives something only after its signed event and the provider's own record agree with our price.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { accountExtraGrants, accountExtraPurchases, billingWebhookEvents, db, markets, users } from "@workspace/db";
import type { AiPlanTier } from "./ai-usage-policy";
import { aiPlanFor } from "./business";
import { getCommercialPolicy } from "./commercial-policy";
import { logger } from "./logger";
import { assertPremiumAdProductAllowed, discountedMinor, subscriberDiscountBps } from "./premium-ads-gate";
import { coverStoreProductsQuietly, currentPackage, demandProduct, endStorePackage, isStorePackage, STORE_PACKAGE_DAYS, STORE_PACKAGE_LIMIT, storePackageOpen, type StorePackage } from "./sales-store-package";
import { paymentsClosedBeforeLegal } from "./sandbox-payments";
import { resolveMarket } from "./markets";
import { READING_CHARS, mediaLeft, returnMedia, takeMedia, voiceSavingsEnabled, type CountedKind } from "./media-usage";
import { chargeNote, paysPrice, promotionBillingProvider, providerMoneyToMinor, type PromotionProviderEvent } from "./promotion-billing";
import { getSubscriptionBillingProvider } from "./subscription-billing";

type Env = NodeJS.ProcessEnv;
type Market = { id: string; currencyCode: string; operationMode?: string };
const on = (value: string | undefined) => value?.trim().toLowerCase() === "true";
export const listingLimitsEnabled = (env: Env = process.env) => on(env.DINAR_LISTING_LIMITS);
export const paidExtrasEnabled = (env: Env = process.env) => on(env.DINAR_PAID_EXTRAS);

const LISTINGS_PER_MONTH: Record<AiPlanTier, number> = { GUEST: 0, FREE: 10, BUSINESS_GO: 30, BUSINESS_PRO: 100 };
export type QuotaProduct = "VOICE_TOPUP" | "EXTRA_LISTINGS";
export type ExtraProduct = QuotaProduct | StorePackage;
const STORE_INCLUDES = `البائع والمسوّق على كل منتجاتك المنشورة، حتى ${STORE_PACKAGE_LIMIT} منتجًا`;
const PRODUCTS: Record<ExtraProduct, { title: string; priceMinor: number; currencyCode: string; scale: number; priceLabel: string; includes: string; tiers?: AiPlanTier[]; gives: Partial<Record<CountedKind, number>> }> = {
  VOICE_TOPUP: {
    title: "باقة الشحن", priceMinor: 500, currencyCode: "USD", scale: 2, priceLabel: "5 دولار", tiers: ["BUSINESS_GO", "BUSINESS_PRO"],
    includes: "15 دقيقة مكالمات، 50 رسالة صوتية، 10 قراءات صوتية، 25 بحث ويب",
    gives: { CALL_SECONDS: 15 * 60, VOICE_MESSAGES: 50, READ_ALOUD_CHARS: 10 * READING_CHARS, WEB_SEARCHES: 25 },
  },
  EXTRA_LISTINGS: { title: "3 إعلانات إضافية", priceMinor: 1000, currencyCode: "JOD", scale: 3, priceLabel: "1 دينار أردني", includes: "3 إعلانات منشورة فوق حد باقتك", gives: { LISTINGS: 3 } },
  SALES_STORE_WEEK: { title: "باقة المتجر — 7 أيام", priceMinor: 10_000, currencyCode: "JOD", scale: 3, priceLabel: "10 دنانير أردنية", includes: STORE_INCLUDES, gives: {} },
  SALES_STORE_MONTH: { title: "باقة المتجر — 30 يومًا", priceMinor: 30_000, currencyCode: "JOD", scale: 3, priceLabel: "30 دينارًا أردنيًا", includes: STORE_INCLUDES, gives: {} },
};
const QUOTA_PRODUCTS: QuotaProduct[] = ["VOICE_TOPUP", "EXTRA_LISTINGS"];
export const extraTitle = (product: string) => PRODUCTS[product as ExtraProduct]?.title ?? "إضافة إلى حسابك";
const VALIDITY = "صالحة حتى نهاية الشهر القادم";
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
/** The end of the month after `from`. */
export const extraValidUntil = (from: Date) => new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 2, 1));
const monthStart = (now: Date, back = 0) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));

const listingLimits = (tier: AiPlanTier) => ({ month: LISTINGS_PER_MONTH[tier], day: LISTINGS_PER_MONTH[tier] });

/**
 * Publishes one listing inside the seller's monthly allowance. `publish` returns undefined when it published
 * nothing (a repeated request), and then nothing is counted. `executor` is the caller's transaction, if any.
 */
export async function withinListingLimit<T>(input: { sellerId: string; market: { id: string }; imported: boolean; executor?: any }, publish: () => Promise<T | undefined>): Promise<T | undefined> {
  if (!listingLimitsEnabled() || input.imported) return publish();
  const now = new Date();
  const tier = (await aiPlanFor(input.sellerId, input.market)).tier;
  const limits = listingLimits(tier);
  if (!(await takeMedia({ userId: input.sellerId, kind: "LISTINGS", want: 1, limits, now, executor: input.executor })))
    throw fail(409, `وصلت حد إعلاناتك هذا الشهر (${limits.month}). مسودتك محفوظة. اكتب «استهلاكي» لترى خيارات الزيادة، أو رقِّ باقتك، أو انشرها أول الشهر القادم.`, "LISTING_LIMIT_REACHED");
  const giveBack = () => returnMedia(input.sellerId, "LISTINGS", 1, now.toISOString().slice(0, 10), process.env, input.executor).catch(() => undefined);
  try {
    const published = await publish();
    if (published === undefined) await giveBack();
    return published;
  } catch (error) {
    await giveBack();
    throw error;
  }
}

function provider() {
  const subscriptions = getSubscriptionBillingProvider();
  const payments = promotionBillingProvider(subscriptions?.providerKey);
  return subscriptions && payments?.createExtraCheckout ? { subscriptions, payments, open: payments.createExtraCheckout } : undefined;
}
/** The price, and what is really charged when the provider cannot charge in its currency. */
const labelOf = (product: ExtraProduct) => { const { priceLabel, priceMinor, currencyCode, scale } = PRODUCTS[product]; return priceLabel + chargeNote(provider()?.payments.key, { minor: priceMinor, currencyCode, scale }); };
/** Each extra is sold only while the limit it raises is on: nobody pays for what is already unlimited. */
const offered = (product: QuotaProduct, tier: AiPlanTier, market: Market) =>
  paidExtrasEnabled() && !paymentsClosedBeforeLegal(market) && Boolean(provider()?.payments.currencies.has(PRODUCTS[product].currencyCode) || (product === "VOICE_TOPUP" && provider())) &&
  (product === "VOICE_TOPUP" ? voiceSavingsEnabled() && PRODUCTS.VOICE_TOPUP.tiers!.includes(tier) : listingLimitsEnabled() && market.currencyCode === PRODUCTS.EXTRA_LISTINGS.currencyCode);

/** The «extras» part of the usage card; undefined when neither switch is on. */
export async function extrasView(userId: string, market: Market, now = new Date()) {
  if (!listingLimitsEnabled() && !paidExtrasEnabled()) return undefined;
  const { tier } = await aiPlanFor(userId, market);
  const grants = await db.select({ kind: accountExtraGrants.kind, left: sql<number>`sum(${accountExtraGrants.units} - ${accountExtraGrants.used})::int` }).from(accountExtraGrants)
    .where(and(eq(accountExtraGrants.userId, userId), sql`${accountExtraGrants.validUntil} > ${now}`)).groupBy(accountExtraGrants.kind);
  const left = Object.fromEntries(grants.map((row) => [row.kind, row.left])) as Partial<Record<CountedKind, number>>;
  const remaining = [
    [Math.floor((left.CALL_SECONDS ?? 0) / 60), "دقيقة مكالمات"], [left.VOICE_MESSAGES ?? 0, "رسالة صوتية"],
    [Math.floor((left.READ_ALOUD_CHARS ?? 0) / READING_CHARS), "قراءة صوتية"], [left.WEB_SEARCHES ?? 0, "بحث ويب"],
  ].filter(([units]) => Number(units) > 0).map(([units, label]) => `${units} ${label}`);
  return {
    ...(listingLimitsEnabled() ? { listings: { limit: LISTINGS_PER_MONTH[tier], left: await mediaLeft(userId, "LISTINGS", listingLimits(tier), now) } } : {}),
    ...(remaining.length ? { topupLeft: remaining.join("، ") } : {}),
    offers: QUOTA_PRODUCTS.filter((product) => offered(product, tier, market))
      .map((product) => ({ product, title: PRODUCTS[product].title, priceLabel: labelOf(product), includes: PRODUCTS[product].includes, validity: VALIDITY })),
    ...(tier === "BUSINESS_GO" && (await toppedUpTwoMonths(userId, now)) ? { suggestion: "شحنت شهرين متتاليين. باقة Pro قد تناسبك أكثر: حصتها أكبر كل شهر." } : {}),
  };
}

/** What an account whose allowance ended can buy now: the top-up for subscribers, and the plans above its own. */
export async function quotaOfferView(userId: string, market: Market) {
  const { tier } = await aiPlanFor(userId, market);
  const offers = ((await extrasView(userId, market))?.offers ?? []).filter((offer) => offer.product === "VOICE_TOPUP");
  const upgrades = [...(tier === "FREE" ? ["Go"] : []), ...(tier === "BUSINESS_PRO" ? [] : ["Pro"])];
  return offers.length || upgrades.length ? { offers, upgrades } : undefined;
}

/** The same for a seller who used this month's listings: more listings, and the plans above. Nothing while some are left. */
export async function listingQuotaOffer(userId: string, market: Market) {
  const view = await extrasView(userId, market);
  if (view?.listings?.left !== 0) return undefined;
  const upgrades = (await quotaOfferView(userId, market))?.upgrades ?? [];
  return { offers: view.offers.filter((offer) => offer.product === "EXTRA_LISTINGS"), upgrades };
}

async function toppedUpTwoMonths(userId: string, now: Date) {
  const rows = await db.select({ paidAt: accountExtraPurchases.paidAt }).from(accountExtraPurchases)
    .where(and(eq(accountExtraPurchases.userId, userId), eq(accountExtraPurchases.product, "VOICE_TOPUP"), eq(accountExtraPurchases.status, "PAID"), gte(accountExtraPurchases.paidAt, monthStart(now, 1))));
  return rows.some((row) => row.paidAt! >= monthStart(now)) && rows.some((row) => row.paidAt! < monthStart(now));
}

/** What this account pays for a store package: the owner's price less the subscriber discount (2026-12-26). */
async function storePrice(product: StorePackage, userId: string, market: Market) {
  const { priceMinor, currencyCode, scale } = PRODUCTS[product];
  const minor = discountedMinor(priceMinor, await subscriberDiscountBps(userId, market, (await getCommercialPolicy(market.id)).subscriberPromotionDiscountBps));
  return { minor, label: `${minor / 10 ** scale} دينار أردني${chargeNote(provider()?.payments.key, { minor, currencyCode, scale })}`, ...(minor < priceMinor ? { basePriceLabel: PRODUCTS[product].priceLabel } : {}) };
}

/** Why this account cannot buy a store package now, or nothing when it can. */
async function storeRefusal(product: StorePackage, userId: string, market: Market): Promise<Error | undefined> {
  if (!storePackageOpen() || market.currencyCode !== PRODUCTS[product].currencyCode || !provider()?.payments.currencies.has(PRODUCTS[product].currencyCode) || paymentsClosedBeforeLegal(market) || !(await demandProduct(market.id, STORE_PACKAGE_DAYS[product])))
    return fail(409, "باقة المتجر غير متاحة في سوقك الآن.", "EXTRA_NOT_OFFERED");
  const refused = await assertPremiumAdProductAllowed(userId, market, "DEMAND_CAPTURE").then(() => undefined, (error: Error) => error);
  if (refused) return refused;
  if (await currentPackage(userId, market.id)) return fail(409, "باقة المتجر تعمل لديك الآن؛ تستطيع شراءها ثانية بعد انتهائها.", "STORE_PACKAGE_ACTIVE");
  return undefined;
}

/** The store packages this seller can buy now, for the «روح بِع لي» card. */
export async function storePackageOffers(userId: string, market: Market) {
  if (!paidExtrasEnabled() || !storePackageOpen()) return [];
  const offers = await Promise.all((Object.keys(STORE_PACKAGE_DAYS) as StorePackage[]).map(async (product) => {
    if (await storeRefusal(product, userId, market)) return undefined;
    const { label, basePriceLabel } = await storePrice(product, userId, market);
    return { product, title: PRODUCTS[product].title, priceLabel: label, basePriceLabel, includes: PRODUCTS[product].includes };
  }));
  return offers.filter((offer) => offer !== undefined);
}

/** The extra this account opened in the last day and did not pay. */
export async function lastUnpaidExtra(userId: string): Promise<QuotaProduct | undefined> {
  const [row] = await db.select({ product: accountExtraPurchases.product }).from(accountExtraPurchases)
    .where(and(eq(accountExtraPurchases.userId, userId), eq(accountExtraPurchases.status, "PENDING"), inArray(accountExtraPurchases.product, QUOTA_PRODUCTS), gte(accountExtraPurchases.createdAt, new Date(Date.now() - 86_400_000))))
    .orderBy(desc(accountExtraPurchases.createdAt)).limit(1);
  return row?.product as QuotaProduct | undefined;
}

/** Opens the provider's payment page at our price. Nothing is given until the provider's signed event. */
export async function startExtraCheckout(input: { userId: string; market: Market; product: ExtraProduct }) {
  const item = PRODUCTS[input.product];
  if (!paidExtrasEnabled()) throw fail(404, "هذه الإضافة غير متاحة الآن.", "EXTRAS_DISABLED");
  const billing = provider();
  if (!billing) throw fail(503, "الدفع غير موصول الآن؛ لم يُخصم شيء.", "BILLING_PROVIDER_NOT_CONNECTED");
  if (paymentsClosedBeforeLegal(input.market)) throw fail(409, "الدفع الإلكتروني غير متاح في هذا السوق قبل اكتمال الاعتماد القانوني", "LEGAL_APPROVAL_REQUIRED_FOR_PAYMENTS");
  const [buyer] = await db.select({ country: users.accountCountry }).from(users).where(eq(users.id, input.userId));
  if (buyer?.country && !billing.subscriptions.supportsBuyerCountry(buyer.country)) throw fail(403, "الدفع غير متاح في بلدك حاليًا.", "PAYMENT_PROVIDER_COUNTRY_UNSUPPORTED");
  const { tier } = await aiPlanFor(input.userId, input.market);
  if (item.tiers && !item.tiers.includes(tier)) throw fail(403, "باقة الشحن لمشتركي Go وPro.", "PLAN_REQUIRED");
  const store = isStorePackage(input.product) ? input.product : undefined;
  const refused = store && (await storeRefusal(store, input.userId, input.market));
  if (refused) throw refused;
  const price = store ? await storePrice(store, input.userId, input.market) : { minor: item.priceMinor, label: labelOf(input.product) };
  if (!store && !offered(input.product as QuotaProduct, tier, input.market)) throw fail(409, "هذه الإضافة غير متاحة في سوقك الآن.", "EXTRA_NOT_OFFERED");
  const answer = (checkoutUrl: string) => ({ checkoutUrl, priceLabel: price.label, providerName: billing.payments.displayName });
  return db.transaction(async (tx) => {
    // Two taps show one payment page, not two purchases.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`extra:${input.userId}:${input.product}`}, 0))`);
    const [open] = await tx.select().from(accountExtraPurchases)
      .where(and(eq(accountExtraPurchases.userId, input.userId), eq(accountExtraPurchases.product, input.product), eq(accountExtraPurchases.status, "PENDING"), eq(accountExtraPurchases.priceMinor, price.minor), eq(accountExtraPurchases.providerKey, billing.payments.key), gte(accountExtraPurchases.createdAt, new Date(Date.now() - 60 * 60_000))))
      .orderBy(desc(accountExtraPurchases.createdAt)).limit(1);
    if (open?.providerCheckoutId) return answer(await billing.payments.checkoutUrl(open.providerCheckoutId));
    const id = randomUUID();
    const checkout = await billing.open({ promotionId: id, userId: input.userId, currencyCode: item.currencyCode, priceMinor: price.minor, scale: item.scale, productRef: input.product.toLowerCase(), title: item.title });
    await tx.insert(accountExtraPurchases).values({ id, userId: input.userId, marketId: input.market.id, product: input.product, priceMinor: price.minor, currencyCode: item.currencyCode, minorUnitScale: item.scale, providerKey: billing.payments.key, providerCheckoutId: checkout.checkoutId });
    return answer(checkout.checkoutUrl);
  });
}

/** One verified provider event for one purchase (`promotionId` carries the purchase id). */
export async function applyExtraProviderEvent(event: PromotionProviderEvent) {
  const paidStores: { userId: string; marketId: string }[] = [];
  const result = await db.transaction(async (tx) => {
    const done = async (status: "APPLIED" | "IGNORED" | "REJECTED", failureCode: string | null, apply?: () => Promise<unknown>) => {
      const [inserted] = await tx.insert(billingWebhookEvents)
        .values({ id: randomUUID(), providerKey: event.providerKey, providerEventId: event.eventId, eventType: event.eventType.slice(0, 80), payloadDigest: event.digest, status, failureCode, processedAt: new Date() })
        .onConflictDoNothing().returning();
      if (inserted && apply) await apply();
      if (inserted && status !== "APPLIED") logger.warn({ event: "extra_payment_event", provider: event.providerKey, type: event.type, failureCode }, "extra payment event recorded for review");
      return { status: 200, outcome: status, failureCode, duplicate: !inserted };
    };
    const [row] = await tx.select().from(accountExtraPurchases).where(eq(accountExtraPurchases.id, event.promotionId)).for("update");
    const facts = event.facts;
    if (!row) return done("REJECTED", "UNKNOWN_EXTRA");
    if (row.providerKey !== event.providerKey) return done("REJECTED", "PROVIDER_MISMATCH");
    if (facts.accountId && facts.accountId !== event.expectedAccountId) return done("REJECTED", "ACCOUNT_MISMATCH");
    if (facts.ownerUserId !== row.userId) return done("REJECTED", "OWNER_MISMATCH");
    const minor = (money: typeof facts.total) => (money ? providerMoneyToMinor(money, row.minorUnitScale) : undefined);
    const now = new Date();
    if (event.type === "PAID") {
      if (facts.status !== "paid") return done("IGNORED", "PROVIDER_STATE_NOT_PAID");
      if (!paysPrice(event.providerKey, facts.subtotal, { minor: row.priceMinor, currencyCode: row.currencyCode, scale: row.minorUnitScale })) return done("REJECTED", "AMOUNT_MISMATCH_REVIEW");
      if (row.status !== "PENDING") return done("IGNORED", row.status === "PAID" ? "ALREADY_PAID_SECOND_PAYMENT_REVIEW" : "ALREADY_SETTLED_PAYMENT_REVIEW");
      return done("APPLIED", null, async () => {
        await tx.update(accountExtraPurchases).set({ status: "PAID", paidAt: now, updatedAt: now }).where(eq(accountExtraPurchases.id, row.id));
        if (isStorePackage(row.product)) { paidStores.push(row); return; }
        await tx.insert(accountExtraGrants).values(Object.entries(PRODUCTS[row.product as ExtraProduct].gives).map(([kind, units]) => ({ purchaseId: row.id, kind, userId: row.userId, units: units!, validUntil: extraValidUntil(now) })));
      });
    }
    if (event.type === "FAILED") return done("IGNORED", "ATTEMPT_FAILED_RETRY_ALLOWED");
    if (event.type === "REFUNDED") {
      const refunded = minor(facts.refunded), total = minor(facts.total);
      if (!refunded || !total) return done("REJECTED", "AMOUNT_MISMATCH_REVIEW");
      if (refunded < total) return done("IGNORED", "PARTIAL_REFUND_FOR_REVIEW");
    }
    const ended = event.type === "REFUNDED" ? "REFUNDED" : "DISPUTED";
    if (row.status === ended) return done("IGNORED", "ALREADY_SETTLED");
    // What was not used yet is taken back; what was used stays counted.
    return done("APPLIED", null, async () => {
      await tx.update(accountExtraPurchases).set({ status: ended, updatedAt: now }).where(eq(accountExtraPurchases.id, row.id));
      await tx.update(accountExtraGrants).set({ validUntil: now }).where(and(eq(accountExtraGrants.purchaseId, row.id), sql`${accountExtraGrants.validUntil} > ${now}`));
      if (isStorePackage(row.product)) await endStorePackage(tx, row, ended === "REFUNDED" ? "PROVIDER_REFUNDED" : "PROVIDER_DISPUTED", now);
    });
  });
  for (const { userId, marketId } of paidStores) {
    const [market] = await db.select().from(markets).where(eq(markets.id, marketId));
    if (market) await coverStoreProductsQuietly(userId, await resolveMarket(market));
  }
  return result;
}

/** For the extras of an account that is being deleted; paid ones stay as records of money. */
export const deleteUnpaidExtras = (tx: any, userId: string) => tx.delete(accountExtraPurchases).where(and(eq(accountExtraPurchases.userId, userId), inArray(accountExtraPurchases.status, ["PENDING"])));
