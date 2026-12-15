/**
 * Jassim Ads — the advertiser's wallet, on the existing commercial ledger (2026-12-15).
 *
 * REUSE: no second ledger. The wallet is the seller's `commercial_accounts` row and its
 * `commercial_ledger` entries: prepaid credit, reservations for per-click budgets, charges, refunds
 * and reconciliation already live there, append-only and idempotent. This module adds two things:
 *
 *  - `readAdWallet`: the read the conversational quote uses (available, held), never a client claim;
 *  - `payCampaignFromWallet`: after the seller authorises a quoted campaign in the conversation, the
 *    fixed price is charged from available credit and the delivery row is written in ONE transaction,
 *    idempotent per conversation draft. A second authorisation never charges twice.
 *
 * Money rule for this release: the wallet is SANDBOX only. Top-ups come from the test adapter
 * (no money moves), and no live payment provider is configured. `adWalletStatus` says so in the
 * three states the owner asked for. A campaign paid here still waits for creative review before
 * any placement shows it (`ad-review-store`): payment never approves a creative.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { commercialAccounts, commercialLedger, db, listingPromotions, offers, promotionCampaigns, promotionProducts, users } from "@workspace/db";
import { chargeAvailable, lockedAccount } from "../commercial-ledger";
import { getCommercialPolicy } from "../commercial-policy";
import { isPaidAdsPaymentsEnabled, isPromotionSimulationEnabled } from "../promotion-policy";
import { listingPromotionEligibility } from "../promotions";
import { resolveMarketplaceCategory } from "../marketplace-categories";
import { seasonForRun, upcomingSeasons, type AdSeason } from "./seasons";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

export type AdWalletStatus = {
  wallet: "WALLET_OPERATIONAL";
  provider: "PROVIDER_NOT_CONFIGURED" | "PROVIDER_CONFIGURED";
  gateway: "GATEWAY_INTEGRATION_READY";
  /** SANDBOX: test credit only, no money moves. */
  mode: "SANDBOX" | "DISABLED";
};

/**
 * The wallet works (ledger, reservations, charges, refunds, reconciliation); no live provider is
 * configured for top-ups; the provider seam (`payment-contract.ts`) is ready for one.
 */
export function adWalletStatus(): AdWalletStatus {
  return {
    wallet: "WALLET_OPERATIONAL",
    // A live provider exists only when the owner turns paid ads on and registers one; neither is
    // done in this release, and this module never registers one.
    provider: isPaidAdsPaymentsEnabled() && process.env.DINAR_ADS_WALLET_PROVIDER ? "PROVIDER_CONFIGURED" : "PROVIDER_NOT_CONFIGURED",
    gateway: "GATEWAY_INTEGRATION_READY",
    mode: isPromotionSimulationEnabled() ? "SANDBOX" : "DISABLED",
  };
}

export type AdWalletRead =
  | { status: "AVAILABLE"; availableMinor: number; heldMinor: number; spentMinor: number; currencyCode: string }
  | { status: "UNAVAILABLE"; reason: string };

/** Read-only: the seller's available and held credit in this market. Creates nothing. */
export async function readAdWallet(actorId: string, market: Market): Promise<AdWalletRead> {
  if (adWalletStatus().mode !== "SANDBOX") return { status: "UNAVAILABLE", reason: "WALLET_SANDBOX_DISABLED" };
  const [account] = await db
    .select()
    .from(commercialAccounts)
    .where(and(eq(commercialAccounts.userId, actorId), eq(commercialAccounts.marketId, market.id)));
  return {
    status: "AVAILABLE",
    availableMinor: (account?.paidAvailableMinor ?? 0) + (account?.promoAvailableMinor ?? 0),
    heldMinor: account?.reservedMinor ?? 0,
    spentMinor: account?.spentMinor ?? 0,
    currencyCode: account?.currencyCode ?? market.currencyCode,
  };
}

export type WalletPayment =
  | { status: "PAID"; created: boolean; promotionId: string; campaignId: string | null; amountMinor: number; currencyCode: string; availableMinor: number; season?: AdSeason }
  | {
      status: "REFUSED";
      code: "WALLET_SANDBOX_DISABLED" | "INSUFFICIENT" | "ALREADY_LIVE" | "NOT_ELIGIBLE" | "NOT_FIXED_PRICE" | "PRODUCT_CHANGED" | "CATEGORY_TAKEN" | "CATEGORY_INVALID" | "NO_SEASON";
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
  now?: Date;
}): Promise<WalletPayment> {
  if (adWalletStatus().mode !== "SANDBOX")
    return { status: "REFUSED", code: "WALLET_SANDBOX_DISABLED", message: "محفظة الإعلانات التجريبية غير مفعلة في هذه البيئة، ولم يُخصم أي مبلغ." };
  const now = input.now ?? new Date();
  const ledgerKey = `ads-wallet:${input.idempotencyKey}`;
  return db.transaction(async (tx) => {
    const [product] = await tx.select().from(promotionProducts).where(and(eq(promotionProducts.id, input.productId), eq(promotionProducts.marketId, input.market.id)));
    if (!product || !product.enabled) return { status: "REFUSED", code: "PRODUCT_CHANGED", message: "سعر هذا الموضع لم يعد متاحًا. لم يُخصم أي مبلغ." } as const;
    if (product.chargingMode !== "FIXED" || product.pricingUnit !== "PERIOD")
      return { status: "REFUSED", code: "NOT_FIXED_PRICE", message: "هذا الموضع يُدفع لكل نقرة مؤهلة، ويُحجز له رصيد من مسار آخر. لم يُخصم أي مبلغ." } as const;
    // The listing: the seller's own, in this market, still eligible (row lock against a parallel edit).
    const [row] = await tx
      .select({ offer: offers, sellerStatus: users.status })
      .from(offers)
      .innerJoin(users, eq(users.id, offers.sellerId))
      .where(and(eq(offers.id, input.listingId), eq(offers.sellerId, input.actorId), eq(offers.marketId, input.market.id)))
      .for("update", { of: offers });
    if (!row) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذا المنتج ليس من منتجاتك. لم يُخصم أي مبلغ." } as const;
    const account = await lockedAccount(input.actorId, input.market, tx);
    // Idempotent replay: the same authorisation returns the campaign it already paid for.
    const [prior] = await tx.select().from(listingPromotions).where(and(eq(listingPromotions.sellerId, input.actorId), eq(listingPromotions.idempotencyKey, ledgerKey)));
    if (prior) return { status: "PAID", created: false, promotionId: prior.id, campaignId: prior.campaignId ?? null, amountMinor: prior.priceMinorSnapshot, currencyCode: prior.currencyCodeSnapshot, availableMinor: account.paidAvailableMinor + account.promoAvailableMinor } as const;
    const eligible = await listingPromotionEligibility(row.offer, row.sellerStatus, input.market as any, tx);
    if (!eligible.ok) return { status: "REFUSED", code: "NOT_ELIGIBLE", message: `${eligible.reason}. لم يُخصم أي مبلغ.` } as const;
    const [live] = await tx
      .select({ id: listingPromotions.id })
      .from(listingPromotions)
      .where(and(eq(listingPromotions.listingId, row.offer.id), eq(listingPromotions.placementSnapshot, product.placement), eq(listingPromotions.status, "ACTIVE")));
    if (live) return { status: "REFUSED", code: "ALREADY_LIVE", message: "لهذا المنتج حملة قائمة على الموضع نفسه، فلن أنشئ حملة مكررة. لم يُخصم أي مبلغ." } as const;
    const endsAt = new Date(now.getTime() + product.durationDays * DAY_MS);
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
    if (available < product.priceMinor)
      return { status: "REFUSED", code: "INSUFFICIENT", shortfallMinor: product.priceMinor - available, message: "الرصيد لا يكفي. لم يُخصم أي مبلغ." } as const;
    const policy = await getCommercialPolicy(input.market.id, tx);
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
      totalMinor: product.priceMinor,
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
      durationDaysSnapshot: product.durationDays,
      status: "ACTIVE",
      paymentMode: "DEVELOPMENT_SIMULATED",
      paymentStatus: "BALANCE_CHARGED",
      paymentSource: "COMMERCIAL_BALANCE",
      idempotencyKey: ledgerKey,
      productTypeSnapshot: product.productType,
      chargingModeSnapshot: product.chargingMode,
      pricingVersionSnapshot: product.pricingVersion,
      refundPolicySnapshot: product.refundPolicy,
      priorityWeightSnapshot: product.priorityWeight,
      taxPolicyVersion: product.taxPolicyVersion,
      startsAt: now,
      expiresAt: endsAt,
    } as typeof listingPromotions.$inferInsert);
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
    .select({ promotionId: listingPromotions.id, campaignId: listingPromotions.campaignId, status: listingPromotions.status, expiresAt: listingPromotions.expiresAt, priceMinor: listingPromotions.priceMinorSnapshot })
    .from(listingPromotions)
    .where(and(eq(listingPromotions.sellerId, actorId), eq(listingPromotions.idempotencyKey, `ads-wallet:${draftId}`)));
  return row ?? null;
}
