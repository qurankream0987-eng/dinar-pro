/** Temporary test payments on a live deployment (PURE MOCK of both providers: no network, no money). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { accountExtraPurchases, billingWebhookEvents, businessSubscriptions, db, listingPromotions, markets, offers, pool, promotionCampaigns, promotionProducts, users } from "@workspace/db";
import "./listing-photo-shim";
import app from "../src/app";
import { ensureSandboxAdPrices } from "../src/lib/ads/sandbox-ad-prices";
import { installWhopBilling, signWhopPayload, testWhopConfigFromEnv, type WhopTransport } from "../src/lib/billing/whop";
import { resolveMarket } from "../src/lib/markets";
import { quoteCampaign, startCampaignCheckout } from "../src/lib/promotion-campaigns";
import { promotionPaymentAvailability, startPromotionCheckout } from "../src/lib/promotion-payments";
import { ensureSandboxPlans } from "../src/lib/sandbox-payments";
import { currentPackage } from "../src/lib/sales-store-package";
import { inTestPayment, isTestPayer, removeTestPayments, TEST_PROVIDER_KEY, testPaymentsUntil, withTestPayer } from "../src/lib/test-payments";
import { resolveUploadedPhotos, UPLOADED_PHOTO } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, { BDINAR_PROMOTIONS_ENABLED: "true", DINAR_LISTING_LIMITS: "true", DINAR_PAID_EXTRAS: "true", DINAR_VOICE_SAVINGS: "true", DINAR_APPROVED_PRICES: "true" });
delete process.env.DINAR_SANDBOX_PAYMENTS;
const SECRET = { whop: `ws_${"ab12".repeat(16)}`, [TEST_PROVIDER_KEY]: `ws_${"cd34".repeat(16)}` } as Record<string, string>;
const ACCOUNT = { whop: "biz_RealJassim", [TEST_PROVIDER_KEY]: "biz_SandboxJassim" } as Record<string, string>;
const PLANS = { DINAR_GO: "plan_Go1", DINAR_PRO: "plan_Pro1" };
const objects = new Map<string, unknown>();
const opened: { at: string; id: string; body: any }[] = [];
const transport = (at: string): WhopTransport => async ({ method, path, body }) => {
  if (method === "POST" && path === "/checkout_configurations") {
    const id = `ch_${at === "whop" ? "real" : "test"}${opened.length}`;
    opened.push({ at, id, body });
    return { status: 201, json: { id, purchase_url: `https://${at === "whop" ? "" : "sandbox."}whop.com/checkout/${id}` } };
  }
  const found = objects.get(path);
  return found ? { status: 200, json: found } : { status: 404, json: {} };
};
const uninstallReal = installWhopBilling({ environment: "sandbox", apiKey: "real-double", webhookSecret: SECRET.whop!, accountId: ACCOUNT.whop!, plans: PLANS }, transport("whop"));
const uninstallTest = installWhopBilling({ environment: "sandbox", apiKey: "test-double", webhookSecret: SECRET[TEST_PROVIDER_KEY]!, accountId: ACCOUNT[TEST_PROVIDER_KEY]!, plans: PLANS }, transport(TEST_PROVIDER_KEY), TEST_PROVIDER_KEY);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ip = 1;
async function request(path: string, method = "GET", body?: unknown, cookie = ""): Promise<{ status: number; data: any; raw: string; cookie: string; csp: string }> {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.61.2.${ip++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "", csp: r.headers.get("content-security-policy") ?? "" };
}
let offset = 0;
async function account(label: string) {
  const phoneNumber = String(51_330_000 + ((Date.now() + process.pid) % 9_000) + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Tp-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `TP ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  const [row] = await db.select().from(users).where(eq(users.id, c.data.user.id));
  return { ...row!, cookie: c.cookie };
}
async function publish(cookie: string) {
  const made = await request("/listings", "POST", { title: `سماعة ${randomUUID().slice(0, 5)}`, description: "سماعة بحالة ممتازة مع العلبة", category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان", attributes: { condition: "مستعمل" }, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"] }, cookie);
  assert.equal(made.status, 201, made.raw);
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, made.data.id));
  const stored = row!.data as Record<string, any>;
  await db.update(offers).set({ data: { ...stored, imageUrls: [stored.imageUrl] } }).where(eq(offers.id, made.data.id));
  return made.data.id as string;
}
/** The provider's signed «paid» event for the checkout it opened last. */
async function pay(at: string, route = at, checkout = opened.at(-1)!) {
  const id = `pay_${randomUUID().replaceAll("-", "").slice(0, 16)}`, meta = checkout.body.metadata;
  const plan = checkout.body.plan, amount = plan ? { amount: plan.initial_price.toFixed(2), currency: plan.currency } : { amount: "10.00", currency: "usd" };
  const membership = plan ? null : `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  if (membership) objects.set(`/memberships/${membership}`, { id: membership, status: "active", cancel_at_period_end: false, current_period_start: new Date().toISOString(), current_period_end: new Date(Date.now() + 30 * 86_400_000).toISOString(), metadata: meta });
  objects.set(`/payments/${id}`, { id, status: "paid", billing_reason: plan ? "one_time" : "subscription_create", membership_id: membership, account_id: ACCOUNT[at], subtotal: amount, total: amount, metadata: meta });
  const event = `msg_${randomUUID()}`, timestamp = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ id: event, type: "payment.succeeded", account_id: ACCOUNT[at], data: { id } });
  const r = await fetch(`${base}/billing/${route}/webhook`, { method: "POST", headers: { "content-type": "application/json", "webhook-id": event, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signWhopPayload(SECRET[at]!, event, timestamp, raw)}` }, body: raw });
  return { status: r.status, ...(await r.json()) } as { status: number; outcome?: string; failureCode?: string };
}

const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);
const preLegal = { ...JO, operationMode: "PRE_LEGAL" } as typeof JO;
const plansBefore = await db.select({ id: promotionProducts.id, enabled: promotionProducts.enabled }).from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS")));
await db.update(promotionProducts).set({ enabled: false }).where(inArray(promotionProducts.id, ["", ...plansBefore.map((row) => row.id)]));
await ensureSandboxPlans("JO");
await ensureSandboxAdPrices("JO");
const tester = await account("tester"), other = await account("other");
const open = (until = new Date(Date.now() + 3_600_000).toISOString()) => Object.assign(process.env, { DINAR_TEST_PAYMENTS: "true", DINAR_TEST_PAYMENTS_ACCOUNTS: ` ${tester.normalizedPhone} , someone-else`, DINAR_TEST_PAYMENTS_UNTIL: until });
const close = () => { for (const key of ["DINAR_TEST_PAYMENTS", "DINAR_TEST_PAYMENTS_ACCOUNTS", "DINAR_TEST_PAYMENTS_UNTIL"]) delete process.env[key]; };
const [goPlan] = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.planCode, "DINAR_GO"), eq(promotionProducts.enabled, true)));
const subscribe = (who: { cookie: string }) => request("/business/subscription-checkout", "POST", { planId: goPlan!.id, idempotencyKey: `tp-${randomUUID()}` }, who.cookie);
async function noPlans() {
  const mine = (await db.select({ id: businessSubscriptions.id }).from(businessSubscriptions).where(inArray(businessSubscriptions.userId, [tester.id, other.id]))).map((row) => row.id);
  await db.delete(billingWebhookEvents).where(inArray(billingWebhookEvents.subscriptionId, ["", ...mine]));
  await db.delete(businessSubscriptions).where(inArray(businessSubscriptions.id, ["", ...mine]));
}
after(async () => {
  close();
  uninstallReal(); uninstallTest();
  for (const plan of plansBefore) await db.update(promotionProducts).set({ enabled: plan.enabled }).where(eq(promotionProducts.id, plan.id));
  server.close();
  await pool.end();
});

test("TP-1 open only with the switch, a closing time within a week and a listed account", () => {
  const now = Date.now(), at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const env = { DINAR_TEST_PAYMENTS: "true", DINAR_TEST_PAYMENTS_ACCOUNTS: tester.id, DINAR_TEST_PAYMENTS_UNTIL: at(2) };
  assert.ok(testPaymentsUntil(env, now));
  for (const wrong of [{ DINAR_TEST_PAYMENTS: undefined }, { DINAR_TEST_PAYMENTS_UNTIL: undefined }, { DINAR_TEST_PAYMENTS_UNTIL: "soon" }, { DINAR_TEST_PAYMENTS_UNTIL: at(-1) }, { DINAR_TEST_PAYMENTS_UNTIL: at(24 * 8) }])
    assert.equal(testPaymentsUntil({ ...env, ...wrong }, now), undefined, JSON.stringify(wrong));
  assert.equal(isTestPayer(tester, env), true);
  assert.equal(isTestPayer(other, env), false);
  assert.equal(isTestPayer(tester, { ...env, DINAR_TEST_PAYMENTS_ACCOUNTS: "" }), false);
  // The Sandbox takes only its own keys: the real ones are never read for it.
  const keys = { DINAR_TEST_WHOP_API_KEY: "k", DINAR_TEST_WHOP_WEBHOOK_SECRET: SECRET.whop, DINAR_TEST_WHOP_COMPANY_ID: "biz_Box" };
  assert.equal(testWhopConfigFromEnv({ ...env, ...keys, DINAR_WHOP_ENVIRONMENT: "production" } as any)?.environment, "sandbox");
  assert.equal(testWhopConfigFromEnv({ ...env, WHOP_API_KEY: "real", WHOP_BILLING_WEBHOOK_SECRET: SECRET.whop, WHOP_COMPANY_ID: "biz_Real" } as any), undefined);
  assert.equal(testWhopConfigFromEnv(keys as any), undefined);
});

test("TP-2 switched off: everybody has the real provider and the Sandbox's webhook is closed", async () => {
  close();
  const r = await subscribe(tester);
  assert.equal(r.status, 201, r.raw);
  assert.equal(opened.at(-1)!.at, "whop");
  assert.equal((await pay(TEST_PROVIDER_KEY)).status, 503);
  assert.doesNotMatch(r.raw, /تجريبي/u);
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, tester.id));
});

test("TP-3 open: the listed account pays in the Sandbox, marked as a test; another account sees and uses only the real one", async () => {
  open();
  const mine = await subscribe(tester);
  assert.equal(mine.status, 201, mine.raw);
  assert.equal(opened.at(-1)!.at, TEST_PROVIDER_KEY);
  assert.match(mine.raw, /sandbox\.whop\.com/u);
  const checkout = opened.at(-1)!;
  assert.equal((await pay("whop", "whop", checkout)).outcome, "REJECTED", "the real account's event cannot settle it");
  assert.equal((await pay(TEST_PROVIDER_KEY, TEST_PROVIDER_KEY, checkout)).outcome, "APPLIED");
  const status = await request(`/account/payments/${checkout.id}`, "GET", undefined, tester.cookie);
  assert.equal(status.data.state, "PAID");
  assert.match(status.data.title, /^تجريبي/u);

  const theirs = await subscribe(other);
  assert.equal(theirs.status, 201, theirs.raw);
  assert.equal(opened.at(-1)!.at, "whop");
  assert.equal((await pay(TEST_PROVIDER_KEY)).outcome, "REJECTED", "a Sandbox event never settles a real purchase");
  assert.doesNotMatch(theirs.raw + (await request(`/account/payments/${opened.at(-1)!.id}`, "GET", undefined, other.cookie)).raw, /تجريبي|sandbox\.whop/u);
  const extra = await request("/account/extras/checkout", "POST", { product: "VOICE_TOPUP" }, tester.cookie);
  assert.equal(extra.status, 201, extra.raw);
  assert.match(extra.data.providerName, /تجريبي/u);
  assert.equal((await pay(TEST_PROVIDER_KEY)).outcome, "APPLIED");
});

test("TP-4 each provider refuses the other's accounts even when the request lost its context", async () => {
  open();
  const input = (who: typeof tester) => ({ actorId: who.id, market: JO, planId: goPlan!.id, idempotencyKey: `tp-${randomUUID()}` });
  const { startSubscriptionCheckout } = await import("../src/lib/subscription-checkout");
  await noPlans();
  const before = opened.length;
  assert.equal(inTestPayment(), false);
  await assert.rejects(startSubscriptionCheckout(input(tester)), { code: "TEST_PAYMENT_ACCOUNT_MISMATCH" });
  await assert.rejects(withTestPayer(tester, () => startSubscriptionCheckout(input(other))), { code: "TEST_PAYMENT_ACCOUNT_MISMATCH" });
  assert.equal(opened.length, before, "no page was opened");
  await noPlans();
});

test("TP-5 a test ad is paid and never shown, in a market whose real payment is still closed", async () => {
  open();
  assert.equal((await promotionPaymentAvailability(preLegal)).available, false);
  assert.equal((await withTestPayer(tester, () => promotionPaymentAvailability(preLegal))).available, true);
  const sub = await subscribe(tester); // ads are for subscribers
  assert.equal(sub.status, 201, sub.raw);
  await pay(TEST_PROVIDER_KEY);
  const listingId = await publish(tester.cookie);
  const ads = await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.enabled, true), eq(promotionProducts.chargingMode, "FIXED")));
  const boost = ads.find((row) => row.placement === "FEATURED")!, side = ads.find((row) => row.productType === "SIDEBAR_AD")!;
  const one = await withTestPayer(tester, () => startPromotionCheckout({ actorId: tester.id, market: preLegal, productId: boost.id, listingId, idempotencyKey: `tp-${randomUUID()}` }));
  assert.equal((await pay(TEST_PROVIDER_KEY)).failureCode, "TEST_PAYMENT_NOT_SERVED");
  const items = [{ productId: side.id }] as any, subject = { kind: "LISTING" as const, listingId };
  await withTestPayer(tester, async () => {
    const quote = await quoteCampaign({ actorId: tester.id, market: preLegal, subject, items });
    return startCampaignCheckout({ actorId: tester.id, market: preLegal, subject, items, quoteKey: quote.quoteKey, idempotencyKey: `tp-${randomUUID()}` } as any);
  });
  const campaignId = opened.at(-1)!.body.metadata.jassim_promotion_id;
  assert.equal((await pay(TEST_PROVIDER_KEY)).failureCode, "TEST_PAYMENT_NOT_SERVED");
  const rows = await db.select().from(listingPromotions).where(eq(listingPromotions.sellerId, tester.id));
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual([row.status, row.paymentStatus], ["CANCELLED", "PROVIDER_PAID"]);
  assert.ok(rows.some((row) => row.id === one.promotion.id) && rows.some((row) => row.campaignId === campaignId));
  await db.insert(accountExtraPurchases).values({ id: randomUUID(), userId: tester.id, marketId: "JO", product: "SALES_STORE_WEEK", priceMinor: 10_000, currencyCode: "JOD", minorUnitScale: 3, status: "PAID", paidAt: new Date(), providerKey: TEST_PROVIDER_KEY });
  assert.equal(await currentPackage(tester.id, "JO"), undefined);
});

test("TP-6 the cleanup deletes every test record and no real one", async () => {
  close();
  const real = await subscribe(other);
  assert.equal(real.status, 201, real.raw);
  await pay("whop");
  const removed = await removeTestPayments();
  assert.ok(removed.subscriptions >= 1 && removed.ads >= 2 && removed.campaigns >= 1 && removed.extras >= 1, JSON.stringify(removed));
  for (const [table, column] of [[businessSubscriptions, businessSubscriptions.providerKey], [accountExtraPurchases, accountExtraPurchases.providerKey], [billingWebhookEvents, billingWebhookEvents.providerKey], [listingPromotions, listingPromotions.paymentProviderKey], [promotionCampaigns, promotionCampaigns.paymentProviderKey]] as const)
    assert.equal((await db.select().from(table as any).where(eq(column as any, TEST_PROVIDER_KEY))).length, 0);
  assert.equal((await db.select().from(businessSubscriptions).where(eq(businessSubscriptions.userId, other.id))).length, 1);
  assert.deepEqual(Object.values(await removeTestPayments()), [0, 0, 0, 0]);
});
