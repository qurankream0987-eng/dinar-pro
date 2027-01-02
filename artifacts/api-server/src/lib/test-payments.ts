/**
 * Temporary test payments on a live deployment (DINAR_TEST_PAYMENTS, off by default): only the accounts
 * listed by the owner pay through Whop's Sandbox, where no money moves. Everybody else keeps the real
 * provider and sees nothing of this.
 *
 *   DINAR_TEST_PAYMENTS=true
 *   DINAR_TEST_PAYMENTS_ACCOUNTS  account ids or phone numbers (+962…), separated by commas
 *   DINAR_TEST_PAYMENTS_UNTIL     when it closes by itself (at most 7 days ahead)
 *   DINAR_TEST_WHOP_API_KEY / _WEBHOOK_SECRET / _COMPANY_ID / _PLAN_MAP   the Sandbox's own keys
 *
 * The Sandbox is a second provider with its own key, webhook and adapter, so every record of a test purchase
 * names it. A listed account is refused by the real provider, and any other account by the Sandbox. A test
 * ad is recorded as paid and never shown; its rows are left out of the reports.
 *
 * Removal: unset DINAR_TEST_PAYMENTS. The next start deletes every test record (so does the closing time),
 * and the code can then be reverted.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  accountCardCharges, accountExtraPurchases, accountSavedCards, billingWebhookEvents, birdCampaigns, businessSubscriptions,
  db, listingPromotions, promotionCampaigns, storePromotions, users,
} from "@workspace/db";
import { logger } from "./logger";

type Env = Record<string, string | undefined>;
/** Marks every record of a test purchase. */
export const TEST_PROVIDER_KEY = "whop-test";
export const TEST_AD_NOTE = "دفع تجريبي: سُجّل الدفع، ولا يُعرض الإعلان للناس.";
const LONGEST_MS = 7 * 86_400_000;

/** The closing time while test payments are open; undefined when they are off, over, or the time is missing or too far. */
export function testPaymentsUntil(env: Env = process.env, now = Date.now()): Date | undefined {
  if (env.DINAR_TEST_PAYMENTS?.trim().toLowerCase() !== "true") return undefined;
  const until = new Date(env.DINAR_TEST_PAYMENTS_UNTIL?.trim() || Number.NaN);
  return until.getTime() > now && until.getTime() <= now + LONGEST_MS ? until : undefined;
}

const listed = (env: Env = process.env) => new Set((env.DINAR_TEST_PAYMENTS_ACCOUNTS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean));
export const isTestPayer = (account: { id: string; normalizedPhone: string } | undefined, env: Env = process.env) =>
  Boolean(account && testPaymentsUntil(env) && (listed(env).has(account.id) || listed(env).has(account.normalizedPhone)));

const payer = new AsyncLocalStorage<boolean>();
/** Runs one request of this account; a listed one sees the Sandbox as its payment provider. */
export const withTestPayer = <T>(account: { id: string; normalizedPhone: string } | undefined, work: () => T): T =>
  isTestPayer(account) ? payer.run(true, work) : work();
export const inTestPayment = () => payer.getStore() === true && Boolean(testPaymentsUntil());

/** The last check before a provider is asked for anything: a listed account only in the Sandbox, all others never there. */
export async function assertPayerBelongs(userId: string, providerKey: string) {
  const sandbox = providerKey === TEST_PROVIDER_KEY;
  if (!sandbox && !testPaymentsUntil()) return;
  const [account] = await db.select({ id: users.id, normalizedPhone: users.normalizedPhone }).from(users).where(eq(users.id, userId));
  if (isTestPayer(account) !== sandbox)
    throw Object.assign(new Error("هذا الحساب لا يدفع من هنا؛ لم يُخصم شيء."), { status: 409, code: "TEST_PAYMENT_ACCOUNT_MISMATCH", expose: true });
}

/** Deletes every record of a test purchase, and nothing else. */
export async function removeTestPayments() {
  const removed = await db.transaction(async (tx) => {
    const campaigns = (await tx.select({ id: promotionCampaigns.id }).from(promotionCampaigns).where(eq(promotionCampaigns.paymentProviderKey, TEST_PROVIDER_KEY))).map((row) => row.id);
    if (campaigns.length) {
      await tx.update(birdCampaigns).set({ campaignId: null }).where(and(inArray(birdCampaigns.campaignId, campaigns), eq(birdCampaigns.status, "DRAFT")));
      await tx.delete(storePromotions).where(inArray(storePromotions.campaignId, campaigns));
    }
    const ads = await tx.delete(listingPromotions)
      .where(or(eq(listingPromotions.paymentProviderKey, TEST_PROVIDER_KEY), campaigns.length ? inArray(listingPromotions.campaignId, campaigns) : undefined)).returning({ id: listingPromotions.id });
    if (campaigns.length) await tx.delete(promotionCampaigns).where(inArray(promotionCampaigns.id, campaigns));
    const extras = await tx.delete(accountExtraPurchases).where(eq(accountExtraPurchases.providerKey, TEST_PROVIDER_KEY)).returning({ id: accountExtraPurchases.id });
    await tx.delete(accountCardCharges).where(eq(accountCardCharges.providerKey, TEST_PROVIDER_KEY));
    await tx.delete(accountSavedCards).where(eq(accountSavedCards.providerKey, TEST_PROVIDER_KEY));
    const subscriptions = (await tx.select({ id: businessSubscriptions.id }).from(businessSubscriptions).where(eq(businessSubscriptions.providerKey, TEST_PROVIDER_KEY))).map((row) => row.id);
    await tx.delete(billingWebhookEvents)
      .where(or(eq(billingWebhookEvents.providerKey, TEST_PROVIDER_KEY), subscriptions.length ? inArray(billingWebhookEvents.subscriptionId, subscriptions) : undefined));
    if (subscriptions.length) await tx.delete(businessSubscriptions).where(inArray(businessSubscriptions.id, subscriptions));
    return { campaigns: campaigns.length, ads: ads.length, extras: extras.length, subscriptions: subscriptions.length };
  });
  if (Object.values(removed).some(Boolean)) logger.info({ event: "test_payments_removed", ...removed }, "Test payment records removed");
  return removed;
}

/** At start: clears what is left of a closed test, or waits for the closing time of an open one. */
export function startTestPaymentsCleanup() {
  const clear = () => void removeTestPayments().catch((err) => logger.error({ err }, "Test payment records were not removed; the next start tries again"));
  const until = testPaymentsUntil();
  if (!until) return clear();
  logger.warn({ event: "test_payments_open", until: until.toISOString(), accounts: listed().size }, "Test payments are open for the listed accounts");
  setTimeout(clear, until.getTime() - Date.now() + 1_000).unref();
}
