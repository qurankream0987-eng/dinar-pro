/**
 * Wholesale network, step 3 (DINAR_TRADER_PRICES, off by default): a seller's quantity prices are
 * shown, compared and charged only for an account that has a business profile. The profile alone is
 * enough (owner decision 2027-01-02): no verified registration is asked for. The seller always sees
 * their own. Who is looking is set once per request and once per conversation turn; where nobody set
 * it (a public page, a background job) the quantity prices stay hidden.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, notInArray } from "drizzle-orm";
import { businessProfiles, db } from "@workspace/db";
import type { ServerOfferSummary } from "./offer-metadata";

export const traderPricesOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_TRADER_PRICES?.trim().toLowerCase() === "true";

const viewer = new AsyncLocalStorage<{ id?: string; trader: boolean }>();

/** A business profile in any market, unless a reviewer rejected or suspended it. */
export async function isTrader(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: businessProfiles.id })
    .from(businessProfiles)
    .where(and(eq(businessProfiles.ownerUserId, userId), notInArray(businessProfiles.verificationStatus, ["REJECTED", "SUSPENDED"])))
    .limit(1);
  return Boolean(row);
}

export async function withPriceViewer<T>(id: string | undefined, work: () => T): Promise<Awaited<T>> {
  if (!traderPricesOn()) return await work();
  return await viewer.run({ id, trader: id ? await isTrader(id) : false }, work);
}

export function seesQuantityPrices(sellerId: string): boolean {
  if (!traderPricesOn()) return true;
  const now = viewer.getStore();
  return Boolean(now && (now.trader || now.id === sellerId));
}

/** The summary this viewer may read: quantity prices are replaced by the fact that there are some. */
export function summaryForViewer(summary: ServerOfferSummary, sellerId: string): ServerOfferSummary {
  if (!summary.wholesaleTiers.length || seesQuantityPrices(sellerId)) return summary;
  return { ...summary, wholesaleTiers: [], tradersOnly: true };
}
