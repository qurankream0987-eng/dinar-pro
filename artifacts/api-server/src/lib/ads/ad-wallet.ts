/**
 * Jassim Ads — the advertiser's wallet, on the existing commercial ledger (2026-12-15).
 *
 * REUSE: no second ledger. The wallet is the seller's `commercial_accounts` row and its
 * `commercial_ledger` entries: prepaid credit, reservations for per-click budgets, charges, refunds
 * and reconciliation already live there, append-only and idempotent. This module adds two things:
 *
 *  - `readAdWallet`: the read the conversational quote uses (available, held), never a client claim;
 *  - `raiseCampaignBudgetFromWallet` (2026-12-18): more budget for a live per-click campaign;
 *  - `payCampaignFromWallet` (listings) and `payStoreCampaignFromWallet` (stores, 2026-12-18): after
 *    the seller authorises a quoted campaign in the conversation, the
 *    fixed price is charged from available credit and the delivery row is written in ONE transaction,
 *    idempotent per conversation draft. A second authorisation never charges twice.
 *
 * PR-A6 (2026-12-22): outside development the wallet can run as PROMO_CREDIT
 * (DINAR_AD_WALLET_MODE=promo_credit, off by default): it spends only non-cash promotional credit an
 * admin granted (a CREDIT_GRANTED ledger entry with a reason), never paid credit, and nothing in it
 * is ever withdrawn or turned into money. Top-ups stay development-only (commercial-ledger).
 *
 * Money rule for this release: the wallet is SANDBOX only. Top-ups come from the test adapter
 * (no money moves), and no live payment provider is configured. `adWalletStatus` says so in the
 * three states the owner asked for. A campaign paid here still waits for creative review before
 * any placement shows it (`ad-review-store`): payment never approves a creative.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { businessProfiles, commercialAccounts, commercialLedger, db, listingPromotions, offers, promotionCampaigns, promotionProducts, storePromotions, users } from "@workspace/db";
import { chargeAvailable, creditSplit, insufficient, lockedAccount as ledgerLockedAccount, post } from "../commercial-ledger";
import { getCommercialPolicy } from "../commercial-policy";
import { isPromotionSimulationEnabled } from "../promotion-policy";
import { listingPromotionEligibility } from "../promotions";
import { resolveMarketplaceCategory } from "../marketplace-categories";
import { seasonForRun, upcomingSeasons, type AdSeason } from "./seasons";
import { MAX_CLICK_BUDGET_DAYS } from "./conversational-campaign";
import { subjectMayUsePlacement } from "./placement-policy";
import { storeSaleRefusal } from "../promotion-campaigns";
import { soldRefundPolicy } from "./unused-days-refund";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

export type AdWalletStatus = {
  wallet: "WALLET_OPERATIONAL";
  /** No provider registry exists in this release, so no setting can report one as configured. */
  provider: "PROVIDER_NOT_CONFIGURED";
  gateway: "GATEWAY_INTEGRATION_READY";
  /** SANDBOX: test credit only, no money moves. PROMO_CREDIT: admin-granted promotional credit only. */
  mode: "SANDBOX" | "PROMO_CREDIT" | "DISABLED";
};

/** PR-A6: promotional credit only, outside development, when the owner turns it on. */
export function adWalletPromoCreditOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isPromotionSimulationEnabled() && env.DINAR_AD_WALLET_MODE === "promo_credit";
}

/** The wallet pays campaigns (test credit in development, promotional credit where turned on). */
export function adWalletUsable(): boolean {
  return adWalletStatus().mode !== "DISABLED";
}

/**
 * In PROMO_CREDIT mode the wallet sees only the promotional bucket: paid credit is never spent by an
 * ad and nothing is withdrawn. The view only narrows what a charge may take; every posting is still a
 * relative, non-negative ledger update on the real row.
 */
export function walletSpendable<T extends { paidAvailableMinor: number }>(account: T): T {
  return adWalletStatus().mode === "PROMO_CREDIT" ? { ...account, paidAvailableMinor: 0 } : account;
}

export async function lockedAccount(userId: string, market: Market, tx: any) {
  return walletSpendable(await ledgerLockedAccount(userId, market as any, tx));
}

const PROMO_CREDIT_COPY: Array<[string, string]> = [
  ["دفع تجريبي من محفظة إعلانات جاسم (Sandbox): لا تُحوّل أموال حقيقية.", "يُدفع من رصيدك الترويجي في جاسم، ولا يُسحب نقدًا."],
  [" لا تنتقل أموال حقيقية في هذه النسخة.", " الرصيد الترويجي لا يُسحب نقدًا."],
  ["(لا تنتقل أموال حقيقية)", "(رصيد ترويجي من جاسم، لا يُسحب نقدًا)"],
  ["(بلا أموال حقيقية)", "(رصيد ترويجي لا يُسحب نقدًا)"],
  ["رصيد المحفظة التجريبي", "رصيدك الترويجي"],
  ["رصيدك التجريبي", "رصيدك الترويجي"],
  ["محفظة الإعلانات التجريبية", "رصيدك الترويجي في جاسم"],
];

/** Seller-facing wallet wording: unchanged in development, «رصيد ترويجي» in PROMO_CREDIT mode. */
export function walletCopy(text: string): string {
  if (adWalletStatus().mode !== "PROMO_CREDIT") return text;
  return PROMO_CREDIT_COPY.reduce((out, [from, to]) => out.split(from).join(to), text);
}

/**
 * The wallet works (ledger, reservations, charges, refunds, reconciliation); no live provider is
 * configured for top-ups; the provider seam (`payment-contract.ts`) is ready for one.
 */
export function adWalletStatus(): AdWalletStatus {
  return {
    wallet: "WALLET_OPERATIONAL",
    // A live provider exists only once one is registered through the provider seam, and this
    // release registers none: an environment variable alone never reports one as configured.
    provider: "PROVIDER_NOT_CONFIGURED",
    gateway: "GATEWAY_INTEGRATION_READY",
    mode: isPromotionSimulationEnabled() ? "SANDBOX" : adWalletPromoCreditOnly() ? "PROMO_CREDIT" : "DISABLED",
  };
}

export type AdWalletRead =
  | { status: "AVAILABLE"; availableMinor: number; heldMinor: number; spentMinor: number; currencyCode: string }
  | { status: "UNAVAILABLE"; reason: string };

/** Read-only: the seller's available and held credit in this market. Creates nothing. */
export async function readAdWallet(actorId: string, market: Market): Promise<AdWalletRead> {
  if (!adWalletUsable()) return { status: "UNAVAILABLE", reason: "WALLET_SANDBOX_DISABLED" };
  const [row] = await db
    .select()
    .from(commercialAccounts)
    .where(and(eq(commercialAccounts.userId, actorId), eq(commercialAccounts.marketId, market.id)));
  const account = row ? walletSpendable(row) : undefined;
  return {
    status: "AVAILABLE",
    availableMinor: (account?.paidAvailableMinor ?? 0) + (account?.promoAvailableMinor ?? 0),
    heldMinor: account?.reservedMinor ?? 0,
    spentMinor: account?.spentMinor ?? 0,
    currencyCode: account?.currencyCode ?? market.currencyCode,
  };
}

export type WalletPayment =
  | {
      status: "PAID";
      created: boolean;
      promotionId: string;
      campaignId: string | null;
      /** Fixed price charged, or for a per-click campaign the budget reserved. */
      amountMinor: number;
      currencyCode: string;
      availableMinor: number;
      season?: AdSeason;
      /** Per-click campaigns only: the price of one qualified click charged from the reserve. */
      perClickMinor?: number;
      /** A replay only: the campaign's state now, so a retry never reports a paused or ended campaign as live. */
      campaignStatus?: string;
    }
  | {
      status: "REFUSED";
      code: "WALLET_SANDBOX_DISABLED" | "INSUFFICIENT" | "ALREADY_LIVE" | "NOT_ELIGIBLE" | "NOT_FIXED_PRICE" | "PRODUCT_CHANGED" | "PRICE_CHANGED" | "CATEGORY_TAKEN" | "CATEGORY_INVALID" | "NO_SEASON";
      message: string;
      shortfallMinor?: number;
      takenUntil?: Date;
    };

/** Campaign states that hold a category's single sponsorship slot. */
const CATEGORY_HOLDING_STATES = ["ACTIVE", "PAUSED", "PENDING_PAYMENT"] as const;

/**
 * Category Sponsorship is exclusive: one sponsor per category per market at a time. Called inside
 * the paying transaction after a transaction-scoped advisory lock on (market, category), so two
 * sellers paying for the same category at the same moment cannot both win.
 */
export async function categorySponsorshipHolder(
  tx: any,
  input: { marketId: string; categoryId: string; startsAt: Date; endsAt: Date },
): Promise<{ id: string; sellerId: string; expiresAt: Date } | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ads-category-sponsorship:${input.marketId}:${input.categoryId}`}))`);
  const [holder] = await tx
    .select({ id: listingPromotions.id, sellerId: listingPromotions.sellerId, expiresAt: listingPromotions.expiresAt })
    .from(listingPromotions)
    .where(
      and(
        eq(listingPromotions.marketId, input.marketId),
        eq(listingPromotions.placementSnapshot, "CATEGORY_SPONSORSHIP"),
        eq(listingPromotions.categoryIdSnapshot, input.categoryId),
        inArray(listingPromotions.status, [...CATEGORY_HOLDING_STATES]),
        lt(listingPromotions.startsAt, input.endsAt),
        gt(listingPromotions.expiresAt, input.startsAt),
      ),
    )
    .limit(1);
  return holder ?? null;
}

const DAY_MS = 86_400_000;

/** The payment source a sandbox-wallet campaign carries; never a live provider. */
export const AD_WALLET_PAYMENT_KEY = "ADS_WALLET_SANDBOX";

/**
 * Charges one quoted, seller-authorised campaign from the wallet and writes its delivery row.
 * Every amount is read again from the server's catalog row inside the transaction; the caller only
 * names the product and the listing. Idempotent per `idempotencyKey` (the conversation draft).
 */
export async function payCampaignFromWallet(input: {
  actorId: string;
  market: Market;
  listingId: string;
  productId: string;
  idempotencyKey: string;
  /** The conversation the seller authorised in; stored on the campaign so it can be found again. */
  conversationId?: string;
  /** Per-click placements: how many days of daily budget to reserve (1 to 30). Ignored otherwise. */
  days?: number;
  /**
   * The amount the seller saw when they said «موافق». When the catalog price has changed since, the
   * seller is asked again and nothing is charged.
   */
  expectedAmountMinor?: number;
  now?: Date;
}): Promise<WalletPayment> {
  if (!adWalletUsable())
    return { status: "REFUSED", code: "WALLET_SANDBOX_DISABLED", message: "محفظة الإعلانات التجريبية غير مفعلة في هذه البيئة، ولم يُخصم أي مبلغ." };
  const now = input.now ?? new Date();
  const ledgerKey = `ads-wallet:${input.idempotencyKey}`;
  return db.transaction(async (tx) => {
    // Idempotent replay: the same authorisation returns the campaign it already paid for, before any
    // check of today's catalog or listing, so a retry is never told that nothing was charged.
    const replay = async () => {
      const [prior] = await tx.select().from(listingPromotions).where(and(eq(listingPromotions.sellerId, input.actorId), eq(listingPromotions.idempotencyKey, ledgerKey)));
      if (!prior) return null;
      const account = await lockedAccount(input.actorId, input.market, tx);
      return {
        status: "PAID",
        created: false,
        promotionId: prior.id,
        campaignId: prior.campaignId ?? null,
        amountMinor: prior.budgetMinor ?? prior.priceMinorSnapshot,
        currencyCode: prior.currencyCodeSnapshot,
        availableMinor: account.paidAvailableMinor + account.promoAvailableMinor,
        ...(prior.unitChargeMinorSnapshot ? { perClickMinor: prior.unitChargeMinorSnapshot } : {}),
        campaignStatus: prior.status,
      } as const;
    };
    const earlier = await replay();
    if (earlier) return earlier;
    const [product] = await tx.select().from(promotionProducts).where(and(eq(promotionProducts.id, input.productId), eq(promotionProducts.marketId, input.market.id)));
    // The same test the catalog uses: a disabled product, or one outside its effective dates at the
    // moment of payment, is never sold from the wallet.
    const effective =
      !!product &&
      product.enabled &&
      (!product.effectiveFrom || product.effectiveFrom.getTime() <= now.getTime()) &&
      (!product.effectiveTo || product.effectiveTo.getTime() > now.getTime());
    if (!product || !effective) return { status: "REFUSED", code: "PRODUCT_CHANGED", message: "سعر هذا الموضع لم يعد متاحًا. لم يُخصم أي مبلغ." } as const;
    // Per-click placements (Sponsored Search, the contextual card) reserve a daily budget for each
    // day of the run; each qualified click then moves its approved price from reserve to spent.
    const perClick = product.chargingMode === "PREPAID_BUDGET" && product.unitChargeMinor != null && product.unitChargeMinor > 0;
    if (!perClick && (product.chargingMode !== "FIXED" || product.pricingUnit !== "PERIOD"))
      return { status: "REFUSED", code: "NOT_FIXED_PRICE", message: "هذا الموضع لا يُباع من المحفظة بهذه الطريقة. لم يُخصم أي مبلغ." } as const;
    const runDays = perClick ? Math.trunc(input.days ?? 1) : product.durationDays;
    if (perClick && (runDays < 1 || runDays > MAX_CLICK_BUDGET_DAYS))
      return { status: "REFUSED", code: "PRODUCT_CHANGED", message: `ميزانية النقرات تُحجز من يوم إلى ${MAX_CLICK_BUDGET_DAYS} يومًا. لم يُخصم أي مبلغ.` } as const;
    const amountMinor = perClick ? product.priceMinor * runDays : product.priceMinor;
    // The listing: the seller's own, in this market, still eligible (row lock against a parallel edit).
    const [row] = await tx
      .select({ offer: offers, sellerStatus: users.status })
      .from(offers)
      .innerJoin(users, eq(users.id, offers.sellerId))
      .where(and(eq(offers.id, input.listingId), eq(offers.sellerId, input.actorId), eq(offers.marketId, input.market.id)))
      .for("update", { of: offers });
    if (!row) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذا المنتج ليس من منتجاتك. لم يُخصم أي مبلغ." } as const;
    const account = await lockedAccount(input.actorId, input.market, tx);
    // Checked again under the locks: a parallel request with the same authorisation may have paid.
    const paid = await replay();
    if (paid) return paid;
    // The seller authorised the amount they were shown, and nothing else.
    if (input.expectedAmountMinor !== undefined && amountMinor !== input.expectedAmountMinor) {
      const money = `${(amountMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${input.market.currencyCode}`;
      return { status: "REFUSED", code: "PRICE_CHANGED", message: `تغيّر سعر هذا الموضع منذ عرضته عليك، وصار ${money}. لم يُخصم أي مبلغ.` } as const;
    }
    const eligible = await listingPromotionEligibility(row.offer, row.sellerStatus, input.market as any, tx);
    if (!eligible.ok) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: `${eligible.reason}. لم يُخصم أي مبلغ.` } as const;
    const [live] = await tx
      .select({ id: listingPromotions.id })
      .from(listingPromotions)
      .where(and(eq(listingPromotions.listingId, row.offer.id), eq(listingPromotions.placementSnapshot, product.placement), inArray(listingPromotions.status, ["PENDING_PAYMENT", "ACTIVE", "PAUSED"])));
    if (live) return { status: "REFUSED", code: "ALREADY_LIVE", message: "لهذا المنتج حملة قائمة على الموضع نفسه، فلن أنشئ حملة مكررة. لم يُخصم أي مبلغ." } as const;
    const endsAt = new Date(now.getTime() + runDays * DAY_MS);
    // Category Sponsorship: a real, active category, and only one sponsor for it at a time.
    if (product.placement === "CATEGORY_SPONSORSHIP") {
      const category = eligible.categoryId ? await resolveMarketplaceCategory(eligible.categoryId, undefined, tx) : undefined;
      if (!category) return { status: "REFUSED", code: "CATEGORY_INVALID", message: "فئة هذا المنتج غير مفعّلة في السوق، فلا تُباع رعايتها. لم يُخصم أي مبلغ." } as const;
      const holder = await categorySponsorshipHolder(tx, { marketId: input.market.id, categoryId: eligible.categoryId, startsAt: now, endsAt });
      if (holder)
        return {
          status: "REFUSED",
          code: "CATEGORY_TAKEN",
          takenUntil: holder.expiresAt,
          message: `رعاية هذه الفئة محجوزة ${holder.sellerId === input.actorId ? "لحملة أخرى لك" : "لمعلن آخر"} حتى ${holder.expiresAt.toISOString().slice(0, 10)}، فالرعاية لمعلن واحد في الوقت نفسه. لم يُخصم أي مبلغ.`,
        } as const;
    }
    // Seasonal: sold only for a run that covers a season the registry names for this market.
    let season: AdSeason | undefined;
    if (product.placement === "SEASONAL") {
      season = seasonForRun(input.market.id, now, product.durationDays) ?? undefined;
      if (!season) {
        const next = upcomingSeasons(input.market.id, now, 2);
        return {
          status: "REFUSED",
          code: "NO_SEASON",
          message: `لا يوجد موسم في هذه المدة، فلا تُباع الحملة الموسمية الآن.${next.length ? ` المواسم القادمة: ${next.map((item) => `${item.labelAr} (${item.startsOn})`).join("، ")}.` : ""} لم يُخصم أي مبلغ.`,
        } as const;
      }
    }
    const available = account.paidAvailableMinor + account.promoAvailableMinor;
    if (available < amountMinor)
      return { status: "REFUSED", code: "INSUFFICIENT", shortfallMinor: amountMinor - available, message: "الرصيد لا يكفي. لم يُخصم أي مبلغ." } as const;
    const policy = await getCommercialPolicy(input.market.id, tx);
    const split = perClick ? creditSplit(account, amountMinor, policy) : null;
    if (perClick && !split) throw insufficient(account, amountMinor, input.market as any);
    const promotionId = randomUUID();
    // The campaign record the seller's «حملاتي», details, stop and restore all read. The sandbox
    // wallet is its payment source: no provider is involved and no money moves.
    const campaignId = randomUUID();
    await tx.insert(promotionCampaigns).values({
      id: campaignId,
      sellerId: input.actorId,
      marketId: input.market.id,
      subjectKind: "LISTING",
      listingId: row.offer.id,
      currencyCode: product.currencyCode,
      totalMinor: amountMinor,
      itemsCount: 1,
      paymentProviderKey: AD_WALLET_PAYMENT_KEY,
      paymentReference: ledgerKey,
      paymentStatus: "PROVIDER_PAID",
      status: "ACTIVE",
      idempotencyKey: ledgerKey,
      conversationId: input.conversationId ?? null,
    } as typeof promotionCampaigns.$inferInsert);
    await tx.insert(listingPromotions).values({
      id: promotionId,
      campaignId,
      listingId: row.offer.id,
      sellerId: input.actorId,
      marketId: input.market.id,
      productId: product.id,
      productNameSnapshot: product.name,
      categoryIdSnapshot: eligible.categoryId,
      priceMinorSnapshot: product.priceMinor,
      currencyCodeSnapshot: product.currencyCode,
      placementSnapshot: product.placement,
      durationDaysSnapshot: runDays,
      status: "ACTIVE",
      paymentMode: "DEVELOPMENT_SIMULATED",
      paymentStatus: "BALANCE_CHARGED",
      paymentSource: "COMMERCIAL_BALANCE",
      idempotencyKey: ledgerKey,
      productTypeSnapshot: product.productType,
      chargingModeSnapshot: product.chargingMode,
      pricingVersionSnapshot: product.pricingVersion,
      // A click budget's unused part returns to the wallet when the run ends or is stopped; a fixed
      // price returns its whole days left when stopped early (item 6, 2026-12-18).
      refundPolicySnapshot: perClick ? "RELEASE_UNUSED_BUDGET" : soldRefundPolicy(product, "WALLET"),
      priorityWeightSnapshot: product.priorityWeight,
      taxPolicyVersion: product.taxPolicyVersion,
      ...(perClick ? { budgetMinor: amountMinor, budgetPromoMinor: split!.promo, unitChargeMinorSnapshot: product.unitChargeMinor } : {}),
      startsAt: now,
      expiresAt: endsAt,
    } as typeof listingPromotions.$inferInsert);
    if (perClick) {
      const reserved = await post(tx, account, {
        entryType: "CAMPAIGN_RESERVE",
        amountMinor,
        paidDelta: -split!.paid,
        promoDelta: -split!.promo,
        reservedDelta: amountMinor,
        promotionId,
        productId: product.id,
        productType: product.productType,
        pricingVersion: product.pricingVersion,
        policyVersion: policy.version,
        idempotencyKey: ledgerKey,
        metadata: { consumption: policy.creditConsumptionOrder, promoMinor: split!.promo, days: runDays, source: "ADS_WALLET_SANDBOX" },
      });
      return {
        status: "PAID",
        created: true,
        promotionId,
        campaignId,
        amountMinor,
        currencyCode: product.currencyCode,
        availableMinor: reserved.account.paidAvailableMinor + reserved.account.promoAvailableMinor,
        perClickMinor: product.unitChargeMinor!,
      } as const;
    }
    const charged = await chargeAvailable(tx, account, {
      entryType: "PROMOTION_PURCHASE",
      amountMinor: product.priceMinor,
      promotionId,
      productId: product.id,
      productType: product.productType,
      pricingVersion: product.pricingVersion,
      idempotencyKey: ledgerKey,
      policyVersion: policy.version,
      market: input.market,
      metadata: { refundPolicy: soldRefundPolicy(product, "WALLET") },
    });
    return {
      status: "PAID",
      created: true,
      promotionId,
      campaignId,
      amountMinor: product.priceMinor,
      currencyCode: product.currencyCode,
      availableMinor: charged.account.paidAvailableMinor + charged.account.promoAvailableMinor,
      ...(season ? { season } : {}),
    } as const;
  });
}

/**
 * Jassim Ads (2026-12-18): a store campaign (Store Boost, Featured Store, or the main or side ad for
 * a store) charged from the wallet after the owner's «موافق», with the same guarantees as a listing:
 * the price is read again from the catalog inside the transaction, the owner sees what they pay,
 * one authorisation charges once, and nothing is charged when any rule refuses. The delivery row is
 * the existing `store_promotions` row, ACTIVE and PROVIDER_PAID, which the store placements serve;
 * the sandbox wallet is its payment source (no provider, no money moves). The ledger's promotion
 * reference names listing campaigns only, so a store charge carries its placement in metadata.
 */
export async function payStoreCampaignFromWallet(input: {
  actorId: string;
  market: Market;
  businessId: string;
  productId: string;
  idempotencyKey: string;
  conversationId?: string;
  /** The amount the owner saw when they said «موافق»; a different catalog price is asked again. */
  expectedAmountMinor?: number;
  now?: Date;
}): Promise<WalletPayment> {
  if (!adWalletUsable())
    return { status: "REFUSED", code: "WALLET_SANDBOX_DISABLED", message: "محفظة الإعلانات التجريبية غير مفعلة في هذه البيئة، ولم يُخصم أي مبلغ." };
  const now = input.now ?? new Date();
  const ledgerKey = `ads-wallet:${input.idempotencyKey}`;
  return db.transaction(async (tx) => {
    // The same authorisation returns the campaign it already paid for, before any of today's checks.
    const replay = async () => {
      const [prior] = await tx
        .select({ item: storePromotions, campaign: promotionCampaigns })
        .from(promotionCampaigns)
        .innerJoin(storePromotions, eq(storePromotions.campaignId, promotionCampaigns.id))
        .where(and(eq(promotionCampaigns.sellerId, input.actorId), eq(promotionCampaigns.idempotencyKey, ledgerKey), eq(promotionCampaigns.subjectKind, "STORE")));
      if (!prior) return null;
      const account = await lockedAccount(input.actorId, input.market, tx);
      return {
        status: "PAID",
        created: false,
        promotionId: prior.item.id,
        campaignId: prior.campaign.id,
        amountMinor: prior.campaign.totalMinor,
        currencyCode: prior.item.currencyCodeSnapshot,
        availableMinor: account.paidAvailableMinor + account.promoAvailableMinor,
        campaignStatus: prior.item.status,
      } as const;
    };
    const earlier = await replay();
    if (earlier) return earlier;
    const [product] = await tx.select().from(promotionProducts).where(and(eq(promotionProducts.id, input.productId), eq(promotionProducts.marketId, input.market.id)));
    const effective =
      !!product &&
      product.enabled &&
      (!product.effectiveFrom || product.effectiveFrom.getTime() <= now.getTime()) &&
      (!product.effectiveTo || product.effectiveTo.getTime() > now.getTime());
    if (!product || !effective) return { status: "REFUSED", code: "PRODUCT_CHANGED", message: "سعر هذا الموضع لم يعد متاحًا. لم يُخصم أي مبلغ." } as const;
    if (product.chargingMode !== "FIXED" || product.pricingUnit !== "PERIOD")
      return { status: "REFUSED", code: "NOT_FIXED_PRICE", message: "هذا الموضع لا يُباع من المحفظة بهذه الطريقة. لم يُخصم أي مبلغ." } as const;
    // D2: a store never buys a listing-only placement (the promoted-products strip, Product Boost).
    if (!subjectMayUsePlacement(product.placement, "STORE", (product.subjectKinds ?? ["LISTING"]) as ("LISTING" | "STORE")[]))
      return { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذا الموضع يعرض منتجات فقط، لا المتاجر. لم يُخصم أي مبلغ." } as const;
    // The store: the owner's own, in this market (row lock against a parallel edit or payment).
    const [store] = await tx
      .select({ id: businessProfiles.id })
      .from(businessProfiles)
      .where(and(eq(businessProfiles.id, input.businessId), eq(businessProfiles.ownerUserId, input.actorId), eq(businessProfiles.marketId, input.market.id)))
      .for("update");
    if (!store) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذا المتجر ليس من متاجرك. لم يُخصم أي مبلغ." } as const;
    const account = await lockedAccount(input.actorId, input.market, tx);
    const paid = await replay();
    if (paid) return paid;
    const amountMinor = product.priceMinor;
    if (input.expectedAmountMinor !== undefined && amountMinor !== input.expectedAmountMinor) {
      const money = `${(amountMinor / 10 ** input.market.minorUnitScale).toLocaleString("en-US")} ${input.market.currencyCode}`;
      return { status: "REFUSED", code: "PRICE_CHANGED", message: `تغيّر سعر هذا الموضع منذ عرضته عليك، وصار ${money}. لم يُخصم أي مبلغ.` } as const;
    }
    // One live campaign per store and placement: the same states the database's unique index holds.
    const [live] = await tx
      .select({ id: storePromotions.id })
      .from(storePromotions)
      .where(and(eq(storePromotions.businessId, store.id), eq(storePromotions.placementSnapshot, product.placement), inArray(storePromotions.status, ["PENDING_PAYMENT", "ACTIVE", "PAUSED"])));
    if (live) return { status: "REFUSED", code: "ALREADY_LIVE", message: "لمتجرك حملة قائمة على الموضع نفسه، فلن أنشئ حملة مكررة. لم يُخصم أي مبلغ." } as const;
    // The rest of the store checkout's rules: published store, served placement, photo, capacity.
    const refusal = await storeSaleRefusal(input.actorId, input.market, store.id, product, tx);
    if (refusal) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: `${refusal}. لم يُخصم أي مبلغ.` } as const;
    const available = account.paidAvailableMinor + account.promoAvailableMinor;
    if (available < amountMinor)
      return { status: "REFUSED", code: "INSUFFICIENT", shortfallMinor: amountMinor - available, message: "الرصيد لا يكفي. لم يُخصم أي مبلغ." } as const;
    const policy = await getCommercialPolicy(input.market.id, tx);
    const campaignId = randomUUID();
    const storePromotionId = randomUUID();
    await tx.insert(promotionCampaigns).values({
      id: campaignId,
      sellerId: input.actorId,
      marketId: input.market.id,
      subjectKind: "STORE",
      businessId: store.id,
      currencyCode: product.currencyCode,
      totalMinor: amountMinor,
      itemsCount: 1,
      paymentProviderKey: AD_WALLET_PAYMENT_KEY,
      paymentReference: ledgerKey,
      paymentStatus: "PROVIDER_PAID",
      status: "ACTIVE",
      idempotencyKey: ledgerKey,
      conversationId: input.conversationId ?? null,
    } as typeof promotionCampaigns.$inferInsert);
    await tx.insert(storePromotions).values({
      id: storePromotionId,
      campaignId,
      businessId: store.id,
      sellerId: input.actorId,
      marketId: input.market.id,
      productId: product.id,
      productNameSnapshot: product.name,
      placementSnapshot: product.placement,
      priceMinorSnapshot: product.priceMinor,
      currencyCodeSnapshot: product.currencyCode,
      durationDaysSnapshot: product.durationDays,
      pricingVersionSnapshot: product.pricingVersion,
      priorityWeightSnapshot: product.priorityWeight,
      status: "ACTIVE",
      paymentStatus: "PROVIDER_PAID",
      startsAt: now,
      expiresAt: new Date(now.getTime() + product.durationDays * DAY_MS),
    });
    const charged = await chargeAvailable(tx, account, {
      entryType: "PROMOTION_PURCHASE",
      amountMinor,
      promotionId: null,
      productId: product.id,
      productType: product.productType,
      pricingVersion: product.pricingVersion,
      idempotencyKey: ledgerKey,
      policyVersion: policy.version,
      market: input.market,
      metadata: { storePromotionId, campaignId, source: AD_WALLET_PAYMENT_KEY, refundPolicy: soldRefundPolicy(product, "WALLET") },
    });
    return {
      status: "PAID",
      created: true,
      promotionId: storePromotionId,
      campaignId,
      amountMinor,
      currencyCode: product.currencyCode,
      availableMinor: charged.account.paidAvailableMinor + charged.account.promoAvailableMinor,
    } as const;
  });
}

export type BudgetRaise =
  | {
      status: "RAISED";
      /** false: this raise was already reserved under the same key; nothing more was reserved. */
      created: boolean;
      promotionId: string;
      amountMinor: number;
      /** The campaign's whole budget now, the raise included. */
      budgetMinor: number;
      currencyCode: string;
      availableMinor: number;
      /** Days of the run left when the raise was reserved, today included. */
      daysLeft: number;
      /** What the raise adds to each of those days' spending cap. */
      dailyAddMinor: number;
      campaignStatus: string;
    }
  | {
      status: "REFUSED";
      code: "WALLET_SANDBOX_DISABLED" | "NOT_ELIGIBLE" | "NOT_PER_CLICK" | "NOT_LIVE" | "AMOUNT_INVALID" | "BUDGET_CHANGED" | "INSUFFICIENT";
      message: string;
      shortfallMinor?: number;
    };


/** Days of a campaign's run left at `now`, today included (0 once it has ended). */
export function campaignDaysLeft(campaign: { startsAt: Date; durationDaysSnapshot: number }, now: Date): number {
  const dayIndex = Math.floor((now.getTime() - campaign.startsAt.getTime()) / DAY_MS);
  return Math.max(0, campaign.durationDaysSnapshot - Math.max(0, dayIndex));
}

/**
 * Jassim Ads (2026-12-18): the seller raises the budget of a live per-click campaign from the
 * sandbox wallet, after «موافق» on a quoted raise. In one transaction: the campaign row is locked,
 * the raise is checked (the seller's own campaign, per-click, live, at least one click, the budget the
 * seller was shown), the wallet is checked, the budget grows and the same amount moves from available
 * to reserved in the ledger. The click price, the window and the creative do not change. The raise is
 * spread over the days left (`campaignDailyCapMinor` in promotions.ts reads the raise entries), and
 * what is not spent returns to the wallet when the run ends or is stopped, like the rest of the budget.
 * Idempotent per key: a retry reserves nothing more. No money moves.
 */
export async function raiseCampaignBudgetFromWallet(input: {
  actorId: string;
  market: Market;
  promotionId: string;
  amountMinor: number;
  idempotencyKey: string;
  /** The whole budget the seller saw when they said «موافق». A different budget now is asked again. */
  expectedBudgetMinor?: number;
  now?: Date;
}): Promise<BudgetRaise> {
  if (!adWalletUsable())
    return { status: "REFUSED", code: "WALLET_SANDBOX_DISABLED", message: "محفظة الإعلانات التجريبية غير مفعلة في هذه البيئة، ولم يُخصم أي مبلغ." };
  const now = input.now ?? new Date();
  const ledgerKey = `ads-raise:${input.promotionId}:${input.idempotencyKey}`;
  return db.transaction(async (tx) => {
    // Campaign row first, then the account: the same order a click charge takes, so a raise and a
    // click on the same campaign queue behind each other instead of deadlocking.
    const [campaign] = await tx
      .select()
      .from(listingPromotions)
      .where(and(eq(listingPromotions.id, input.promotionId), eq(listingPromotions.sellerId, input.actorId), eq(listingPromotions.marketId, input.market.id)))
      .for("update");
    if (!campaign) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذه الحملة ليست من حملاتك. لم يُخصم أي مبلغ." } as const;
    const account = await lockedAccount(input.actorId, input.market, tx);
    const [prior] = await tx.select().from(commercialLedger).where(and(eq(commercialLedger.accountId, account.id), eq(commercialLedger.idempotencyKey, ledgerKey)));
    if (prior)
      return {
        status: "RAISED",
        created: false,
        promotionId: campaign.id,
        amountMinor: prior.amountMinor,
        budgetMinor: campaign.budgetMinor ?? 0,
        currencyCode: campaign.currencyCodeSnapshot,
        availableMinor: account.paidAvailableMinor + account.promoAvailableMinor,
        daysLeft: Number(prior.metadata?.daysLeft ?? 0),
        dailyAddMinor: Math.floor(prior.amountMinor / Math.max(1, Number(prior.metadata?.daysLeft ?? 1))),
        campaignStatus: campaign.status,
      } as const;
    if (campaign.budgetMinor == null || campaign.unitChargeMinorSnapshot == null)
      return { status: "REFUSED", code: "NOT_PER_CLICK", message: "هذه حملة بسعر ثابت لمدة محددة، وليس لها ميزانية نقرات تُزاد. لم يُخصم أي مبلغ." } as const;
    const daysLeft = campaignDaysLeft(campaign, now);
    if ((campaign.status !== "ACTIVE" && campaign.status !== "PAUSED") || campaign.expiresAt.getTime() <= now.getTime() || daysLeft < 1)
      return { status: "REFUSED", code: "NOT_LIVE", message: "هذه الحملة انتهت أو أُوقفت، فلا تُزاد ميزانيتها. لم يُخصم أي مبلغ." } as const;
    const amount = input.amountMinor;
    // At least the price of one click; and the budget stays well inside the column's range.
    if (!Number.isSafeInteger(amount) || amount < campaign.unitChargeMinorSnapshot || campaign.budgetMinor + amount > 1_000_000_000)
      return { status: "REFUSED", code: "AMOUNT_INVALID", message: "المبلغ المضاف يجب ألا يقل عن سعر نقرة واحدة. لم يُخصم أي مبلغ." } as const;
    if (input.expectedBudgetMinor !== undefined && input.expectedBudgetMinor !== campaign.budgetMinor)
      return { status: "REFUSED", code: "BUDGET_CHANGED", message: "تغيّرت ميزانية هذه الحملة منذ عرضتُها عليك. لم يُخصم أي مبلغ." } as const;
    const policy = await getCommercialPolicy(input.market.id, tx);
    const split = creditSplit(account, amount, policy);
    if (!split)
      return {
        status: "REFUSED",
        code: "INSUFFICIENT",
        message: "رصيد المحفظة لا يكفي لهذه الزيادة. لم يُخصم أي مبلغ.",
        shortfallMinor: amount - (account.paidAvailableMinor + account.promoAvailableMinor),
      } as const;
    await tx
      .update(listingPromotions)
      .set({ budgetMinor: campaign.budgetMinor + amount, budgetPromoMinor: campaign.budgetPromoMinor + split.promo, updatedAt: now })
      .where(eq(listingPromotions.id, campaign.id));
    const reserved = await post(tx, account, {
      entryType: "CAMPAIGN_RESERVE",
      amountMinor: amount,
      paidDelta: -split.paid,
      promoDelta: -split.promo,
      reservedDelta: amount,
      promotionId: campaign.id,
      productId: campaign.productId,
      productType: campaign.productTypeSnapshot,
      pricingVersion: campaign.pricingVersionSnapshot,
      policyVersion: policy.version,
      idempotencyKey: ledgerKey,
      metadata: { raise: true, daysLeft, promoMinor: split.promo, consumption: policy.creditConsumptionOrder, source: "ADS_WALLET_SANDBOX" },
    });
    return {
      status: "RAISED",
      created: true,
      promotionId: campaign.id,
      amountMinor: amount,
      budgetMinor: campaign.budgetMinor + amount,
      currencyCode: campaign.currencyCodeSnapshot,
      availableMinor: reserved.account.paidAvailableMinor + reserved.account.promoAvailableMinor,
      daysLeft,
      dailyAddMinor: Math.floor(amount / daysLeft),
      campaignStatus: campaign.status,
    } as const;
  });
}

/** The wallet entries of one campaign, for the seller's own reconciliation view. */
export async function walletEntriesFor(actorId: string, promotionId: string) {
  return db
    .select({ entryType: commercialLedger.entryType, amountMinor: commercialLedger.amountMinor, createdAt: commercialLedger.createdAt })
    .from(commercialLedger)
    .where(and(eq(commercialLedger.userId, actorId), eq(commercialLedger.promotionId, promotionId)));
}

/** The campaign a conversation draft already paid for, read from the server (never from the card). */
export async function paidCampaignForDraft(actorId: string, draftId: string) {
  const [row] = await db
    .select({ promotionId: listingPromotions.id, campaignId: listingPromotions.campaignId, status: listingPromotions.status, expiresAt: listingPromotions.expiresAt })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.idempotencyKey, `ads-wallet:${draftId}`)));
  if (row) return row;
  // A store campaign keeps the draft's key on its campaign row (2026-12-18).
  const [store] = await db
    .select({ promotionId: storePromotions.id, campaignId: storePromotions.campaignId, status: storePromotions.status, expiresAt: storePromotions.expiresAt })
    .from(promotionCampaigns)
    .innerJoin(storePromotions, eq(storePromotions.campaignId, promotionCampaigns.id))
    .where(and(eq(promotionCampaigns.sellerId, actorId), eq(promotionCampaigns.idempotencyKey, `ads-wallet:${draftId}`), eq(promotionCampaigns.subjectKind, "STORE")));
  if (store) return store;
  // Paid on the provider's form: the campaign row keeps «ads-card:» and leaves PENDING_PAYMENT only
  // after the provider's signed confirmation.
  const [campaign] = await db
    .select({ id: promotionCampaigns.id, kind: promotionCampaigns.subjectKind })
    .from(promotionCampaigns)
    .where(and(eq(promotionCampaigns.sellerId, actorId), eq(promotionCampaigns.idempotencyKey, `ads-card:${draftId}`)));
  if (!campaign) return null;
  const table = campaign.kind === "STORE" ? storePromotions : listingPromotions;
  const [paid] = await db
    .select({ promotionId: table.id, campaignId: table.campaignId, status: table.status, expiresAt: table.expiresAt })
    .from(table)
    .where(and(eq(table.campaignId, campaign.id), eq(table.paymentStatus, "PROVIDER_PAID")));
  return paid ? { ...paid, byProvider: true } : null;
}
