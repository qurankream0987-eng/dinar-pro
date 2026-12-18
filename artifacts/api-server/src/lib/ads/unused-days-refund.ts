/**
 * Jassim Ads (2026-12-18, item 6, the owner's decision «إرجاع الأيام المتبقية»): a fixed-price
 * campaign stopped before its end returns the whole days it has left to the seller's ad wallet.
 *
 * The rule, in one place:
 *  - Which sales carry it: a fixed-price Jassim Ads campaign charged from the wallet (the commercial
 *    ledger's PROMOTION_PURCHASE). A per-click budget keeps RELEASE_UNUSED_BUDGET; a bundle unit,
 *    a legacy featured, VIP or refresh purchase, and a product an admin marked NO_REFUND keep their
 *    own terms. The term is recorded at sale on the campaign (listing rows) and on the charge
 *    (every row), so a campaign sold before this change keeps the terms it was sold with.
 *  - How much: the whole days left at the moment of the stop (part of a day is not a day), at the
 *    price actually charged per day, rounded down to the smallest unit; never more than the run
 *    and never more than was charged.
 *  - Where to: back into the wallet as one REFUND ledger entry that reverses the purchase, to paid
 *    and promotional credit in the shares that paid it. One refund per purchase: its idempotency
 *    key is the purchase, and a row is refunded only once it is CANCELLED.
 * Sandbox only: the ledger moves test credit, no provider is called and no money moves.
 */
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { commercialAccounts, commercialLedger, db, listingPromotions, storePromotions } from "@workspace/db";
import { post } from "../commercial-ledger";

export const UNUSED_DAYS_TO_CREDIT = "UNUSED_DAYS_TO_CREDIT";
export const UNUSED_DAYS_LABEL = "إن أوقفت الحملة قبل نهايتها تعود الأيام الكاملة المتبقية إلى رصيد محفظة الإعلانات";
const DAY_MS = 86_400_000;
/** Product types the commercial catalog charges under their own ledger entry and terms. */
const LEGACY_PURCHASE_TYPES = new Set(["FEATURED_LISTING", "VIP_LISTING", "REFRESH_LISTING", "PROMOTION_BUNDLE"]);

/** The refund term a sale carries: `WALLET` is a charge from credit, `BUNDLE_UNIT` a used bundle unit. */
export function soldRefundPolicy(
  product: { chargingMode: string; productType: string; refundPolicy: string },
  paidWith: "WALLET" | "BUNDLE_UNIT",
): string {
  if (paidWith !== "WALLET") return product.refundPolicy;
  if (product.refundPolicy === "NO_REFUND") return "NO_REFUND";
  if (product.chargingMode !== "FIXED" || LEGACY_PURCHASE_TYPES.has(product.productType)) return product.refundPolicy;
  return UNUSED_DAYS_TO_CREDIT;
}

/** Whole days of the run left at `now`: never negative, never more than the run. */
export function fullDaysLeft(expiresAt: Date, durationDays: number, now: Date): number {
  const left = Math.floor((expiresAt.getTime() - now.getTime()) / DAY_MS);
  return Math.max(0, Math.min(durationDays, left));
}

/** The charged price of `daysLeft` of `durationDays`, rounded down to the smallest unit. */
export function unusedDaysAmount(chargedMinor: number, durationDays: number, daysLeft: number): number {
  if (durationDays <= 0 || daysLeft <= 0 || chargedMinor <= 0) return 0;
  return Math.min(chargedMinor, Math.floor((chargedMinor * Math.min(daysLeft, durationDays)) / durationDays));
}

/** Splits a refund back to paid and promotional credit in the shares that paid the charge. */
export function refundShares(charged: { paidMinor: number; promoMinor: number }, amountMinor: number): { paid: number; promo: number } {
  const total = charged.paidMinor + charged.promoMinor;
  if (total <= 0 || amountMinor <= 0) return { paid: 0, promo: 0 };
  const promo = Math.min(charged.promoMinor, Math.floor((charged.promoMinor * amountMinor) / total));
  const paid = amountMinor - promo;
  // Rounding can only move one smallest unit; never return more of either share than it paid.
  if (paid > charged.paidMinor) return { paid: charged.paidMinor, promo: amountMinor - charged.paidMinor };
  return { paid, promo };
}

type Subject = { kind: "LISTING" | "STORE"; id: string };
type Run = { sellerId: string; status: string; expiresAt: Date; durationDays: number; policy: string | null };

async function runOf(tx: any, subject: Subject): Promise<Run | null> {
  if (subject.kind === "LISTING") {
    const [row] = await tx.select().from(listingPromotions).where(eq(listingPromotions.id, subject.id));
    return row ? { sellerId: row.sellerId, status: row.status, expiresAt: row.expiresAt, durationDays: row.durationDaysSnapshot, policy: row.refundPolicySnapshot } : null;
  }
  const [row] = await tx.select().from(storePromotions).where(eq(storePromotions.id, subject.id));
  // A store row has no term column: the term is the one its charge recorded.
  return row ? { sellerId: row.sellerId, status: row.status, expiresAt: row.expiresAt, durationDays: row.durationDaysSnapshot, policy: null } : null;
}

async function purchaseOf(tx: any, subject: Subject, sellerId: string) {
  const [entry] = await tx
    .select()
    .from(commercialLedger)
    .where(
      and(
        eq(commercialLedger.userId, sellerId),
        eq(commercialLedger.entryType, "PROMOTION_PURCHASE"),
        gt(commercialLedger.spentDeltaMinor, 0),
        subject.kind === "LISTING" ? eq(commercialLedger.promotionId, subject.id) : sql`${commercialLedger.metadata}->>'storePromotionId' = ${subject.id}`,
      ),
    )
    .limit(1);
  return entry ?? null;
}

/** What a stop at `now` would return for one row, without posting anything. */
async function quoteFor(tx: any, subject: Subject, now: Date) {
  const run = await runOf(tx, subject);
  if (!run) return null;
  const purchase = await purchaseOf(tx, subject, run.sellerId);
  if (!purchase) return null;
  const term = subject.kind === "LISTING" ? run.policy : ((purchase.metadata as { refundPolicy?: unknown })?.refundPolicy ?? null);
  if (term !== UNUSED_DAYS_TO_CREDIT) return null;
  const [prior] = await tx
    .select({ total: sql<number>`coalesce(sum(${commercialLedger.amountMinor}), 0)::int` })
    .from(commercialLedger)
    .where(and(eq(commercialLedger.reversesEntryId, purchase.id), eq(commercialLedger.entryType, "REFUND")));
  const charged = purchase.spentDeltaMinor as number;
  const daysLeft = fullDaysLeft(run.expiresAt, run.durationDays, now);
  const amountMinor = Math.max(0, Math.min(unusedDaysAmount(charged, run.durationDays, daysLeft), charged - Number(prior?.total ?? 0)));
  return { run, purchase, daysLeft, amountMinor };
}

/**
 * Posts the refund of one stopped (CANCELLED) row's whole days left. Inside the caller's
 * transaction, after the row's own stop. Returns 0 when the row was not sold with this term, has
 * no whole day left, is not stopped, or was already refunded.
 */
export async function refundUnusedDays(tx: any, input: Subject & { now: Date }): Promise<{ refundedMinor: number; daysLeft: number }> {
  const quote = await quoteFor(tx, input, input.now);
  if (!quote || quote.run.status !== "CANCELLED" || quote.amountMinor <= 0) return { refundedMinor: 0, daysLeft: quote?.daysLeft ?? 0 };
  const [account] = await tx.select().from(commercialAccounts).where(eq(commercialAccounts.id, quote.purchase.accountId)).for("update");
  if (!account) return { refundedMinor: 0, daysLeft: quote.daysLeft };
  const shares = refundShares({ paidMinor: -quote.purchase.paidDeltaMinor, promoMinor: -quote.purchase.promoDeltaMinor }, quote.amountMinor);
  const result = await post(tx, account, {
    entryType: "REFUND",
    amountMinor: quote.amountMinor,
    paidDelta: shares.paid,
    promoDelta: shares.promo,
    spentDelta: -quote.amountMinor,
    reversesEntryId: quote.purchase.id,
    promotionId: quote.purchase.promotionId,
    productId: quote.purchase.productId,
    productType: quote.purchase.productType,
    pricingVersion: quote.purchase.pricingVersion,
    idempotencyKey: `unused-days:${quote.purchase.id}`,
    metadata: {
      reason: "STOPPED_EARLY",
      daysLeft: quote.daysLeft,
      durationDays: quote.run.durationDays,
      ...(input.kind === "STORE" ? { storePromotionId: input.id } : {}),
      paymentMode: "SIMULATION_ONLY",
    },
  });
  return { refundedMinor: result.replayed ? 0 : quote.amountMinor, daysLeft: quote.daysLeft };
}

/**
 * What stopping this seller's campaign now would return to the wallet: the whole days left of its
 * fixed-price rows sold with this term, and the unspent part of its per-click budgets. Read-only.
 */
export async function stopReturnPreview(actorId: string, campaignId: string, now = new Date()): Promise<number> {
  let total = 0;
  const listings = await db
    .select()
    .from(listingPromotions)
    .where(and(eq(listingPromotions.campaignId, campaignId), eq(listingPromotions.sellerId, actorId), inArray(listingPromotions.status, ["ACTIVE", "PAUSED"])));
  for (const row of listings) {
    if (row.expiresAt.getTime() <= now.getTime()) continue;
    if (row.budgetMinor != null) total += Math.max(0, row.budgetMinor - row.spentMinor - row.releasedMinor);
    else total += (await quoteFor(db, { kind: "LISTING", id: row.id }, now))?.amountMinor ?? 0;
  }
  const stores = await db
    .select({ id: storePromotions.id })
    .from(storePromotions)
    .where(and(eq(storePromotions.campaignId, campaignId), eq(storePromotions.sellerId, actorId), inArray(storePromotions.status, ["ACTIVE", "PAUSED"]), gt(storePromotions.expiresAt, now)));
  for (const row of stores) total += (await quoteFor(db, { kind: "STORE", id: row.id }, now))?.amountMinor ?? 0;
  return total;
}
