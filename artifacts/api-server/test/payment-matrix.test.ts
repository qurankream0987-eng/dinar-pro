/**
 * Every purchase, from the button's request to the account and back: checkout at the approved price,
 * refused payments, the signed payment once, then the refund. The setup is Acceptance's own (Sandbox flag,
 * plans, approved ad prices). PURE MOCK of the provider: no network, no money.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { accountExtraPurchases, businessSubscriptions, db, listingPromotions, markets, offers, pool, promotionProducts, users } from "@workspace/db";
import app from "../src/app";
import { resolveMarket } from "../src/lib/markets";
import { installWhopBilling, signWhopPayload, type WhopTransport } from "../src/lib/billing/whop";
import { logger } from "../src/lib/logger";
import { businessPlans } from "../src/lib/business";
import { ensureSandboxAdPrices } from "../src/lib/ads/sandbox-ad-prices";
import { ensureSandboxPlans } from "../src/lib/sandbox-payments";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
const SECRET = `ws_${"cd34".repeat(16)}`;
const ACCOUNT = "biz_JassimAdsTest";
const run = randomUUID().slice(0, 5);
const marketRow = async (id: string) => resolveMarket((await db.select().from(markets).where(eq(markets.id, id)))[0]!);
const JO = await marketRow("JO");

// ── Whop double ────────────────────────────────────────────────────────────────────────────────
const payments = new Map<string, Record<string, unknown>>();
const checkouts = new Map<string, { body: any; idempotencyKey?: string }>();
let posts = 0;
let refuseMethods = false;
const transport: WhopTransport = async ({ method, path, body, idempotencyKey }) => {
  if (method === "POST" && path === "/checkout_configurations") {
    if (refuseMethods && (body as any).payment_method_configuration) return { status: 422, json: { error: "unknown payment method" } };
    posts++;
    const id = `ch_p${posts}`;
    checkouts.set(id, { body, idempotencyKey });
    return { status: 201, json: { id, purchase_url: `https://whop.com/checkout/${id}`, metadata: (body as any).metadata } };
  }
  const [, kind, id] = path.split("/");
  if (kind === "checkout_configurations" && checkouts.has(id!)) return { status: 200, json: { id, purchase_url: `https://whop.com/checkout/${id}` } };
  const found = kind === "payments" ? payments.get(decodeURIComponent(id ?? "")) : undefined;
  return found ? { status: 200, json: found } : { status: 404, json: { error: "not found" } };
};

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.21.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Wa-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `Ads2 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function publish(seller: Actor, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة مع العلبة`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "مستعمل" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  // Hero and sidebar show the product photo (owner decision 2026-11-28): these listings have one.
  const [photoRow] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, created.data.id));
  // Keep the Jassim-stored photo in imageUrls: paid ads need one (publication rules, 2026-12-19).
  const stored = photoRow!.data as Record<string, unknown>;
  const kept = [stored.imageUrl, ...((stored.imageUrls as unknown[]) ?? [])].filter((url): url is string => typeof url === "string" && url.startsWith("/"));
  await db.update(offers).set({ data: { ...stored, imageUrl: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4IiBoZWlnaHQ9IjgiPjxyZWN0IHdpZHRoPSI4IiBoZWlnaHQ9IjgiIGZpbGw9IiNmYTAiLz48L3N2Zz4=", imageUrls: ["data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4IiBoZWlnaHQ9IjgiPjxyZWN0IHdpZHRoPSI4IiBoZWlnaHQ9IjgiIGZpbGw9IiNmYTAiLz48L3N2Zz4=", ...kept] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
let seq = 0;
async function deliver(type: string, data: Record<string, unknown>, opts: { id?: string; secret?: string } = {}) {
  const id = opts.id ?? `msg_${randomUUID().replace(/-/g, "").slice(0, 20)}${++seq}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ id, type, api_version: "v1", timestamp: new Date().toISOString(), account_id: ACCOUNT, data });
  const signature = signWhopPayload(opts.secret ?? SECRET, id, timestamp, raw);
  const r = await fetch(`${base}/billing/whop/webhook`, { method: "POST", headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` }, body: raw });
  return { id, status: r.status, body: await r.json() };
}
const jod = (amount: string) => ({ amount, currency: "jod", decimals: 3 });
function pay(promotionId: string, userId: string, opts: { amount?: string; status?: string; currency?: string; kind?: string } = {}) {
  const id = `pay_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const amount = opts.amount ?? "5.000";
  payments.set(id, {
    id, status: opts.status ?? "paid", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT,
    subtotal: { ...jod(amount), currency: opts.currency ?? "jod" }, total: { ...jod(amount), currency: opts.currency ?? "jod" }, refunded_amount: jod("0.000"),
    metadata: { kind: opts.kind ?? "JASSIM_PROMOTION", jassim_promotion_id: promotionId, jassim_user_id: userId },
  });
  return id;
}
const row = async (id: string) => (await db.select().from(listingPromotions).where(eq(listingPromotions.id, id)))[0]!;

const seller = await account("seller");
const subscriber = await account("subscriber");

Object.assign(process.env, { DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox", DINAR_LISTING_LIMITS: "true", DINAR_PAID_EXTRAS: "true", DINAR_VOICE_SAVINGS: "true", DINAR_WHOP_BILLING_ENABLED: "true" });
const uninstall = installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: SECRET, accountId: ACCOUNT, plans: { DINAR_GO: "plan_Go1", DINAR_PRO: "plan_Pro1" } }, transport);
const adminPlans = and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.productType, "DINAR_BUSINESS"));
await db.update(promotionProducts).set({ enabled: false }).where(adminPlans);
await ensureSandboxPlans("JO");
await ensureSandboxAdPrices("JO");
after(async () => { uninstall(); server.close(); await pool.end(); });
/** What the card in the conversation is told. */
const cardSays = async (buyer: Actor, checkoutId: string) => (await request(`/account/payments/${checkoutId}`, "GET", undefined, buyer.cookie)).data.state;
const lastCheckout = () => [...checkouts.keys()].at(-1)!;
const lastBody = () => [...checkouts.values()].at(-1)!.body;

const go = (await businessPlans(JO)).find((plan) => plan.planCode === "DINAR_GO")!;
await db.insert(businessSubscriptions).values({ id: randomUUID(), userId: subscriber.id, marketId: "JO", planId: go.id, planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: randomUUID(), currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 20 * 864e5) } as any);
const ads = (await db.select().from(promotionProducts).where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.enabled, true), like(promotionProducts.id, "sandbox-ad-%"))))
  .filter((product) => !product.categoryId || product.categoryId === "electronics");

test("PM-1 every approved ad, for a free account and a Go one: price, refusals, payment once, refund", async () => {
  assert.deepEqual(ads.map((ad) => `${ad.productType}:${ad.durationDays}:${ad.priceMinor}`).sort(), ["DEMAND_CAPTURE:30:12000", "DEMAND_CAPTURE:7:4000", "FEATURED_LISTING:30:9000", "FEATURED_LISTING:3:1500", "FEATURED_LISTING:7:3000", "REFRESH_LISTING:1:500", "VIP_LISTING:3:3000", "VIP_LISTING:7:6000"]);
  for (const buyer of [seller, subscriber]) {
    const listing = await publish(buyer, `سماعة ${run}`, "40.000");
    for (const ad of ads) {
      const label = `${buyer === subscriber ? "Go" : "FREE"} ${ad.id}`;
      const opened = await request("/commercial/promotion-payments/checkouts", "POST", { productId: ad.id, listingId: listing, idempotencyKey: `k-${randomUUID()}` }, buyer.cookie);
      if (buyer === seller && ad.productType === "DEMAND_CAPTURE") {
        assert.equal(opened.data.code, "PREMIUM_ADS_PLAN_REQUIRED", label);
        continue;
      }
      assert.equal(opened.status, 201, `${label} ${opened.raw}`);
      const id = opened.data.promotion.id as string;
      const minor = buyer === subscriber && ad.productType !== "DEMAND_CAPTURE" ? ad.priceMinor * 0.8 : ad.priceMinor;
      const price = (minor / 1_000).toFixed(3);
      assert.deepEqual([lastBody().plan.initial_price, lastBody().plan.currency], [minor / 1_000, "jod"], label);

      assert.equal((await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: price }) }, { secret: `ws_${"ef56".repeat(16)}` })).status, 401, `${label}: forged signature`);
      await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: "0.100" }) });
      await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: price, currency: "usd" }) });
      await deliver("payment.failed", { id: pay(id, buyer.id, { amount: price, status: "failed" }) });
      assert.equal((await row(id)).status, "PENDING_PAYMENT", `${label}: a refused payment starts nothing`);

      const checkout = lastCheckout();
      assert.equal(await cardSays(buyer, checkout), "PENDING", `${label}: the card does not say paid`);
      const paid = pay(id, buyer.id, { amount: price });
      const first = await deliver("payment.succeeded", { id: paid });
      assert.equal(first.status, 200);
      const running = await row(id);
      assert.equal(running.status, "ACTIVE", label);
      assert.equal(await cardSays(buyer, checkout), "PAID", label);
      assert.equal((await request(`/account/payments/${checkout}`, "GET", undefined, (buyer === seller ? subscriber : seller).cookie)).status, 404, "another account learns nothing");
      await deliver("payment.succeeded", { id: paid }, { id: first.id });
      assert.equal((await row(id)).endsAt?.getTime(), running.endsAt?.getTime(), `${label}: a repeated webhook adds no time`);

      payments.set(paid, { ...payments.get(paid)!, refunded_amount: jod(price) });
      await deliver("refund.updated", { id: `re_${randomUUID().slice(0, 8)}`, status: "succeeded", payment_id: paid });
      assert.notEqual((await row(id)).status, "ACTIVE", `${label}: refunded`);
      assert.equal(await cardSays(buyer, checkout), "REFUNDED", label);
    }
  }
});

test("PM-2 the listings and top-up buttons: a repeated tap opens one page, a forged or failed payment gives nothing, a payment gives once, a refund takes it back", async () => {
  const purchases = async (userId: string) => (await db.select().from(accountExtraPurchases).where(eq(accountExtraPurchases.userId, userId))).map((item) => `${item.product}:${item.status}`).sort();
  assert.equal((await request("/account/extras/checkout", "POST", { product: "VOICE_TOPUP" }, seller.cookie)).status, 403, "the top-up is for subscribers");
  assert.equal((await request("/account/extras/checkout", "POST", { product: "EXTRA_LISTINGS" })).status, 401, "a visitor signs in first");
  for (const [product, amount, currency] of [["EXTRA_LISTINGS", 1, "jod"], ["VOICE_TOPUP", 5, "usd"]] as const) {
    const before = checkouts.size;
    const taps = [await request("/account/extras/checkout", "POST", { product }, subscriber.cookie), await request("/account/extras/checkout", "POST", { product }, subscriber.cookie)];
    assert.deepEqual(taps.map((tap) => tap.status), [taps[0]!.status, taps[0]!.status], taps[0]!.raw);
    assert.equal(checkouts.size, before + 1);
    const body = lastBody();
    assert.deepEqual([body.plan.initial_price, body.plan.currency], [amount, currency]);
    const money = (value: string) => ({ amount: value, currency });
    const event = (over: object = {}) => { const id = `pay_${randomUUID().slice(0, 12)}`; payments.set(id, { id, status: "paid", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT, subtotal: money(String(amount)), total: money(String(amount)), refunded_amount: money("0"), metadata: body.metadata, ...over }); return id; };
    assert.equal((await deliver("payment.succeeded", { id: event() }, { secret: `ws_${"ef56".repeat(16)}` })).status, 401);
    await deliver("payment.failed", { id: event({ status: "failed" }) });
    assert.ok(!(await purchases(subscriber.id)).includes(`${product}:PAID`));
    assert.equal(await cardSays(subscriber, lastCheckout()), "PENDING");
    const paid = event();
    const first = await deliver("payment.succeeded", { id: paid });
    await deliver("payment.succeeded", { id: paid }, { id: first.id });
    assert.deepEqual((await purchases(subscriber.id)).filter((item) => item.startsWith(product)), [`${product}:PAID`]);
    assert.equal(await cardSays(subscriber, lastCheckout()), "PAID");
    payments.set(paid, { ...payments.get(paid)!, refunded_amount: money(String(amount)) });
    await deliver("refund.updated", { id: `re_${randomUUID().slice(0, 8)}`, status: "succeeded", payment_id: paid });
    assert.deepEqual((await purchases(subscriber.id)).filter((item) => item.startsWith(product)), [`${product}:REFUNDED`]);
  }
});

test("PM-3 a subscription's card says paid only after the record is active, with the plan and its end", async () => {
  const id = randomUUID(), checkout = "ch_subTest1", end = new Date(Date.now() + 30 * 864e5);
  await db.insert(businessSubscriptions).values({ id, userId: seller.id, marketId: "JO", planId: go.id, planNameSnapshot: "Go", priceMinorSnapshot: 1_000, currencyCodeSnapshot: "USD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "PENDING", providerKey: "whop", providerCheckoutId: checkout, idempotencyKey: randomUUID() } as any);
  assert.equal(await cardSays(seller, checkout), "PENDING");
  await db.update(businessSubscriptions).set({ status: "ACTIVE", currentPeriodStart: new Date(), currentPeriodEnd: end }).where(eq(businessSubscriptions.id, id));
  assert.deepEqual((await request(`/account/payments/${checkout}`, "GET", undefined, seller.cookie)).data, { state: "PAID", title: "اشتراك Go", until: end.toISOString() });
  assert.equal((await request(`/account/payments/${checkout}`)).status, 401);
});

test("PM-4 the form offers the owner's methods only; refused by the provider, the purchase still opens", async () => {
  const buy = (product: string) => request("/account/extras/checkout", "POST", { product }, subscriber.cookie);
  const opened = await buy("EXTRA_LISTINGS");
  assert.equal(opened.status, 201, opened.raw);
  assert.deepEqual(lastBody().payment_method_configuration, { enabled: ["card", "apple_pay", "google_pay", "paypal", "paypal_express"], disabled: [], include_platform_defaults: false });
  const refusals: any[] = [], warn = logger.warn;
  logger.warn = ((line: unknown) => void refusals.push(line)) as typeof logger.warn;
  refuseMethods = true;
  try {
    assert.equal((await buy("VOICE_TOPUP")).status, 201, "a refused list does not stop the sale");
    assert.equal(lastBody().payment_method_configuration, undefined);
    assert.ok(refusals.some((line) => line.event === "whop_checkout_refused" && line.message === "unknown payment method" && line.methodsListed === true), "the provider's reason is in the log");
  } finally { refuseMethods = false; logger.warn = warn; }
});

test("PM-5 the form gets the buyer's own confirmed email, only while the payment is open", async () => {
  const email = `pm-${randomUUID().slice(0, 8)}@example.com`;
  const says = async (id: string) => (await request(`/account/payments/${id}`, "GET", undefined, subscriber.cookie)).data;
  const open = lastCheckout();
  assert.ok(!("email" in (await says(open))), "an account without an email types it");
  await db.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, subscriber.id));
  assert.equal((await says(open)).email, email);
  assert.equal((await request(`/account/payments/${open}`, "GET", undefined, seller.cookie)).status, 404);
  await db.update(accountExtraPurchases).set({ status: "PAID" } as any).where(eq(accountExtraPurchases.providerCheckoutId, open));
  assert.ok(!("email" in (await says(open))));
});
