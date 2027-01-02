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
import { accountCardCharges, accountExtraPurchases, conversations, businessSubscriptions, db, listingPromotions, markets, offers, pool, promotionProducts, users } from "@workspace/db";
import app from "../src/app";
import { resolveMarket } from "../src/lib/markets";
import { installWhopBilling, signWhopPayload, type WhopTransport } from "../src/lib/billing/whop";
import { logger } from "../src/lib/logger";
import { savedCardWish } from "../src/ai/intent";
import { executeCommerceTurn } from "../src/ai/commerce-turn";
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
const setups: Record<string, unknown>[] = [], deletedCards: string[] = [], charges: { body: any; idempotencyKey?: string }[] = [];
const typedSetups: any[] = [];
let typedSaved = false, step: Record<string, unknown> = { status: "processing" };
let chargeAnswer: "PAID" | "DECLINED" | "DOWN" = "PAID";
const transport: WhopTransport = async ({ method, path, body, idempotencyKey }) => {
  if (method === "POST" && path === "/checkout_configurations") {
    if (refuseMethods && (body as any).payment_method_configuration) return { status: 422, json: { error: "unknown payment method" } };
    posts++;
    const id = `ch_p${posts}`;
    checkouts.set(id, { body, idempotencyKey });
    return { status: 201, json: { id, purchase_url: `https://whop.com/checkout/${id}`, metadata: (body as any).metadata } };
  }
  const [, kind, id] = path.split("/");
  if (kind === "checkout_configurations" && checkouts.has(id!)) {
    const { plan, metadata } = checkouts.get(id!)!.body;
    return { status: 200, json: { id, purchase_url: `https://whop.com/checkout/${id}`, metadata, variant: plan && { id: `plan_${id}`, initial_price: plan.initial_price, currency: plan.currency } } };
  }
  if (path === "/setup_intents") { typedSetups.push(body); return { status: 201, json: { id: "sint_typed", status: "requires_action", client_secret: "sint_secret" } }; }
  if (path === "/setup_intents/sint_typed") return { status: 200, json: { id, status: typedSaved ? "succeeded" : "processing", member_id: "mber_1", payment_method_id: "payt_typed", payment_method_type: "card", payment_instrument: { card: { brand: "visa", last4: "1111" } } } };
  if (kind === "payments" && path.endsWith("/status")) return { status: 200, json: step };
  if (path.startsWith("/setup_intents?")) return { status: 200, json: { data: setups } };
  if (method === "DELETE" && kind === "payment_methods") { deletedCards.push(path); return { status: 200, json: { id } }; }
  if (method === "POST" && path === "/payments") {
    charges.push({ body, idempotencyKey });
    if (chargeAnswer === "DOWN") throw new Error("network");
    const known = [...payments.values()].find((payment) => payment.key === idempotencyKey);
    if (known) return { status: 201, json: known };
    const made = { id: `pay_c${charges.length}${randomUUID().slice(0, 6)}`, key: idempotencyKey, client_secret: "pay_secret", status: chargeAnswer === "PAID" ? "paid" : "open", failure_message: chargeAnswer === "PAID" ? null : "declined", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT, subtotal: { amount: "5.00", currency: "usd" }, total: { amount: "5.00", currency: "usd" }, metadata: null };
    payments.set(made.id, made);
    return { status: 201, json: made };
  }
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
/** The provider takes no dinars: a dinar price is charged in dollars at 1.41, and only that amount pays. */
const usd = (amount: string) => ({ amount, currency: "usd", decimals: 2 });
function pay(promotionId: string, userId: string, opts: { amount?: string; status?: string; currency?: string; kind?: string } = {}) {
  const id = `pay_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const amount = opts.amount ?? "5.00";
  payments.set(id, {
    id, status: opts.status ?? "paid", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT,
    subtotal: { ...usd(amount), currency: opts.currency ?? "usd" }, total: { ...usd(amount), currency: opts.currency ?? "usd" }, refunded_amount: usd("0.00"),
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
  // The spots (HERO, SIDEBAR, store shelves) are bought through a campaign, tried in ads-ready-offer.test.ts.
  .filter((product) => !["HERO_BANNER", "SIDEBAR_AD", "STORE_BOOST", "FEATURED_STORE"].includes(product.productType))
  .filter((product) => !product.categoryId || product.categoryId === "electronics");

test("PM-1 every approved ad, for a free account and a Go one: price, refusals, payment once, refund", async () => {
  assert.deepEqual(ads.map((ad) => `${ad.productType}:${ad.durationDays}:${ad.priceMinor}`).sort(), ["DEMAND_CAPTURE:30:12000", "DEMAND_CAPTURE:7:4000", "FEATURED_LISTING:30:9000", "FEATURED_LISTING:3:1500", "FEATURED_LISTING:7:3000", "REFRESH_LISTING:1:1000", "VIP_LISTING:3:3000", "VIP_LISTING:7:6000"]);
  for (const buyer of [seller, subscriber]) {
    const listing = await publish(buyer, `سماعة ${run}`, "40.000");
    // Anything under one dollar is refused before a page opens (the old half-dinar refresh was).
    const cheap = ads.find((ad) => ad.productType === "REFRESH_LISTING")!;
    await db.update(promotionProducts).set({ priceMinor: 500 }).where(eq(promotionProducts.id, cheap.id));
    const below = await request("/commercial/promotion-payments/checkouts", "POST", { productId: cheap.id, listingId: listing, idempotencyKey: `k-${randomUUID()}` }, buyer.cookie);
    assert.deepEqual([below.status, below.data.code], [409, "BELOW_PROVIDER_MINIMUM"]);
    await db.update(promotionProducts).set({ priceMinor: cheap.priceMinor }).where(eq(promotionProducts.id, cheap.id));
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
      const price = (Math.round((minor * 1.41) / 10) / 100).toFixed(2);
      assert.deepEqual([lastBody().plan.initial_price, lastBody().plan.currency], [Number(price), "usd"], label);
      assert.ok(opened.data.amountLabel.endsWith(`(يُخصم ${price} دولار)`), opened.data.amountLabel);

      assert.equal((await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: price }) }, { secret: `ws_${"ef56".repeat(16)}` })).status, 401, `${label}: forged signature`);
      await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: "0.100" }) });
      await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: price, currency: "jod" }) });
      await deliver("payment.succeeded", { id: pay(id, buyer.id, { amount: (minor / 1_000).toFixed(2) }) });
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

      payments.set(paid, { ...payments.get(paid)!, refunded_amount: usd(price) });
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
  for (const [product, amount, currency] of [["EXTRA_LISTINGS", 1.41, "usd"], ["VOICE_TOPUP", 5, "usd"]] as const) {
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

const topup = async () => (await request("/account/extras/checkout", "POST", { product: "VOICE_TOPUP" }, subscriber.cookie)).data.checkoutUrl.match(/ch_\w+/)![0] as string;
const charge = (id: string, over: object = {}, cookie = subscriber.cookie) => request(`/account/payments/${id}/charge`, "POST", { priceMinor: 500, currencyCode: "USD", ...over }, cookie);
const saveCard = async (card: string) => {
  const opened = await request("/account/saved-card/setup", "POST", { consent: true }, subscriber.cookie);
  assert.equal(opened.status, 201, opened.raw);
  const setup = opened.data.checkoutUrl.match(/ch_\w+/)![0];
  assert.equal((await request("/account/saved-card/confirm", "POST", {}, subscriber.cookie)).status, 202, "nothing is saved before the provider lists it");
  setups.push({ checkout_configuration_id: setup, status: "succeeded", member_id: "mber_1", payment_method_id: card, payment_method_type: "card", payment_instrument: { card: { brand: "visa", last4: "4242" } } });
  return request("/account/saved-card/confirm", "POST", {}, subscriber.cookie);
};

test("PM-6 «جاسم ادفع»: closed by default; a card is saved with consent, pays only a price that was agreed to, once, and can be deleted", async () => {
  const open = await topup();
  assert.equal((await charge(open)).status, 404);
  assert.equal((await request("/account/saved-card/setup", "POST", { consent: true }, subscriber.cookie)).status, 404);
  process.env.DINAR_JASSIM_PAY = "true";
  assert.equal((await request("/account/saved-card/setup", "POST", {}, subscriber.cookie)).status, 400, "saving needs an explicit consent");
  assert.equal((await charge(open)).data.code, "NO_SAVED_CARD");
  setups.push({ checkout_configuration_id: "ch_other", status: "succeeded", member_id: "mber_9", payment_method_id: "payt_9", payment_method_type: "card" });
  assert.equal((await saveCard("payt_1")).data.label, "بطاقة Visa تنتهي بـ 4242");
  const setup = checkouts.get(`ch_p${posts}`)!.body;
  assert.deepEqual([setup.mode, setup.plan, setup.payment_method_configuration.enabled], ["setup", undefined, ["card"]]);

  const status = (await request(`/account/payments/${open}`, "GET", undefined, subscriber.cookie)).data;
  assert.deepEqual([status.price.minor, status.price.label, status.savedCard.label], [500, "5 دولار", "بطاقة Visa تنتهي بـ 4242"]);
  assert.equal((await charge(open, { priceMinor: 400 })).data.code, "PRICE_CHANGED");
  assert.equal((await charge(open, {}, seller.cookie)).status, 404, "another account's payment");
  assert.equal(charges.length, 0, "nothing was asked of the provider yet");

  const twice = await Promise.all([charge(open), charge(open)]);
  assert.deepEqual(twice.map((r) => r.data.state), ["PROCESSING", "PROCESSING"], "paid only after the signed event");
  assert.equal(charges.length, 1, "two taps are one charge");
  assert.deepEqual([charges[0]!.body.variant_id, charges[0]!.body.member_id, charges[0]!.body.payment_method_id, charges[0]!.body.metadata.jassim_user_id], [`plan_${open}`, "mber_1", "payt_1", subscriber.id]);
  assert.equal((await request(`/account/payments/${open}`, "GET", undefined, subscriber.cookie)).data.charge, "SENT");
  // The payment came back without our metadata: our own record still names the purchase.
  assert.equal((await deliver("payment.succeeded", { id: [...payments.keys()].at(-1)! })).body.outcome, "APPLIED");
  assert.equal((await request(`/account/payments/${open}`, "GET", undefined, subscriber.cookie)).data.state, "PAID");
  assert.equal((await charge(open)).data.state, "PAID");
  assert.equal(charges.length, 1);
});

test("PM-9 a dinar price: the card says both amounts, and the saved card pays the dollars", async () => {
  chargeAnswer = "PAID";
  const opened = await request("/account/extras/checkout", "POST", { product: "EXTRA_LISTINGS" }, subscriber.cookie);
  const id = opened.data.checkoutUrl.match(/ch_\w+/)![0] as string;
  assert.equal(opened.data.priceLabel, "1 دينار أردني (يُخصم 1.41 دولار)");
  const { price } = (await request(`/account/payments/${id}`, "GET", undefined, subscriber.cookie)).data;
  assert.deepEqual([price.minor, price.currencyCode, price.label], [1000, "JOD", "1 دينار أردني (يُخصم 1.41 دولار)"]);
  const before = charges.length;
  assert.equal((await charge(id, { priceMinor: 141, currencyCode: "USD" })).data.code, "PRICE_CHANGED");
  assert.equal((await charge(id, { priceMinor: 1000, currencyCode: "JOD" })).data.state, "PROCESSING");
  assert.equal(charges.length, before + 1);
});

test("PM-7 a refused card gives nothing and is not tried again; an unanswered charge is never sent as a second one; deleting forgets the card", async () => {
  chargeAnswer = "DECLINED";
  const refused = await topup();
  assert.equal((await charge(refused)).data.state, "DECLINED");
  const sent = charges.length;
  assert.equal((await charge(refused)).data.state, "DECLINED");
  assert.equal(charges.length, sent);
  const failed = await deliver("payment.failed", { id: [...payments.keys()].at(-1)! });
  assert.equal(failed.body.outcome, "IGNORED");
  assert.equal((await request(`/account/payments/${refused}`, "GET", undefined, subscriber.cookie)).data.state, "PENDING");

  const gone = await request("/account/saved-card", "DELETE", {}, subscriber.cookie);
  assert.equal(gone.data?.deletedAtProvider, true, `${gone.status} ${gone.raw}`);
  assert.match(deletedCards[0]!, /^\/payment_methods\/payt_1\?member_id=mber_1$/);
  assert.equal((await charge(refused)).data.code, "NO_SAVED_CARD");

  chargeAnswer = "DOWN";
  await saveCard("payt_2");
  assert.equal((await charge(refused)).data.state, "PROCESSING");
  assert.equal((await charge(refused)).data.state, "PROCESSING");
  assert.equal(charges.length, sent + 1, "within a minute nothing is sent again");
  await db.update(accountCardCharges).set({ updatedAt: new Date(Date.now() - 120_000) }).where(eq(accountCardCharges.checkoutId, refused));
  assert.ok(!("charge" in (await request(`/account/payments/${refused}`, "GET", undefined, subscriber.cookie)).data), "the card may ask again");
  chargeAnswer = "PAID";
  await charge(refused);
  assert.equal(charges.at(-1)!.idempotencyKey, charges.at(-2)!.idempotencyKey, "the same payment is asked for again");
  assert.notEqual(charges.at(-1)!.idempotencyKey, charges[sent - 1]!.idempotencyKey);
});

test("PM-8 the chat prepares and never charges: whole messages only", async () => {
  for (const text of ["جاسم ادفع", "يا جاسم ادفعها", "ادفع يا جاسم", "نعم جاسم ادفع", "ادفع من بطاقتي"]) assert.equal(savedCardWish(text), "PAY", text);
  for (const text of ["احذف بطاقتي", "جاسم امسح بطاقتي المحفوظة"]) assert.equal(savedCardWish(text), "FORGET", text);
  for (const text of ["ادفع", "نعم", "لا تدفع يا جاسم", "كيف ادفع ثمن الطلب", "احذف بطاقتي من الاعلان"]) assert.equal(savedCardWish(text), undefined, text);
  const before = charges.length;
  await db.update(accountCardCharges).set({ state: "DECLINED" });
  const conversationId = randomUUID();
  await db.insert(conversations).values({ id: conversationId, ownerUserId: subscriber.id, marketId: "JO", kind: "AI", title: "x" } as any);
  const says = async (message: string) => {
    const result = (await executeCommerceTurn({ message, conversationId, actorId: subscriber.id, market: JO } as any))!.result as any;
    return { usage: result.commerce.usage, body: String(result.prompt) };
  };
  const paying = await says("جاسم ادفع");
  assert.equal(paying.usage.extras.focus, "VOICE_TOPUP");
  assert.match(paying.body, /قل «نعم»/u);
  const more = await says("بدي دقائق زيادة");
  assert.equal(more.usage.extras.focus, "VOICE_TOPUP");
  assert.match(more.body, /راجع السعر وقل «نعم»/u);
  assert.match((await says("احذف بطاقتي")).body, /Visa تنتهي بـ 4242/u);
  assert.equal(charges.length, before);
  process.env.DINAR_JASSIM_PAY = "";
  const off = await says("بدي دقائق زيادة");
  assert.ok(!("card" in off.usage.extras) && !("focus" in off.usage.extras));
});

test("PM-10 a card typed in the secure fields: off by default, our email and price, one payment, a bank step resumed and a refusal retried", async () => {
  process.env.DINAR_JASSIM_PAY = "true";
  chargeAnswer = "PAID";
  await deliver("payment.succeeded", { id: [...payments.keys()].at(-1)! }); // the saved card's payment left open above
  const id = await topup();
  const token = (n: number) => `ctok_test${n}`;
  const confirm = (n: number, over: object = {}, cookie = subscriber.cookie) => request(`/account/payments/${id}/confirm`, "POST", { confirmationToken: token(n), priceMinor: 500, currencyCode: "USD", ...over }, cookie);
  const view = async () => (await request(`/account/payments/${id}`, "GET", undefined, subscriber.cookie)).data;
  const [before] = await db.select().from(users).where(eq(users.id, subscriber.id));
  const email = `pm10-${run}@example.test`;
  await db.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, subscriber.id));
  try {
    assert.equal((await view()).form, undefined);
    assert.equal((await confirm(1)).status, 404);
    process.env.DINAR_PAY_FORM = "true";
    // Without a confirmed email the card asks for it once, only where a code can be sent; before every way to pay.
    await db.update(users).set({ email: null, emailVerifiedAt: null }).where(eq(users.id, subscriber.id));
    const setup = (body: object) => request("/account/saved-card/setup", "POST", body, subscriber.cookie);
    assert.deepEqual([(await view()).form, (await view()).confirmEmail], [undefined, undefined]);
    const mail = { DINAR_DEPLOYMENT_ENV: "staging", RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "no-reply@example.test", DINAR_EMAIL_STAGING_ALLOWLIST: email };
    const was = Object.fromEntries(Object.keys(mail).map((key) => [key, process.env[key]]));
    Object.assign(process.env, mail);
    try {
      assert.deepEqual([(await view()).form, (await view()).confirmEmail], [undefined, true]);
      await request("/account/saved-card", "DELETE", {}, subscriber.cookie);
      assert.deepEqual((await setup({ consent: true })).data, { confirmEmail: true });
      assert.deepEqual((await setup({ consent: true, hosted: true })).data, { confirmEmail: true }, "the ready form is no way around it");
      await db.update(users).set({ email, emailVerifiedAt: new Date() }).where(eq(users.id, subscriber.id));
      assert.equal((await view()).confirmEmail, undefined);
    } finally {
      for (const [key, value] of Object.entries(was)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    assert.deepEqual((await view()).form, { accountId: ACCOUNT, environment: "sandbox", currency: "usd", amountMinor: 500 });
    const sent = charges.length;
    assert.equal((await confirm(1, { priceMinor: 400 })).data.code, "PRICE_CHANGED");
    assert.equal((await confirm(1, { confirmationToken: "4242424242424242" })).status, 400);
    assert.equal((await confirm(1, {}, seller.cookie)).status, 409, "no confirmed email");
    assert.equal(charges.length, sent);
    const twice = await Promise.all([confirm(1), confirm(2)]);
    assert.equal(charges.length, sent + 1, "two taps are one payment");
    assert.ok(twice.some((r) => r.data.clientSecret === "pay_secret"));
    const { confirmation_token, member_id, ...body } = charges.at(-1)!.body;
    assert.match(confirmation_token, /^ctok_test[12]$/);
    assert.deepEqual([body.email, body.variant_id, body.metadata.jassim_user_id, member_id], [email, `plan_${id}`, subscriber.id, undefined]);
    assert.equal((await view()).charge, undefined, "the form stays open for the bank step");
    assert.equal((await confirm(3)).data.state, "PROCESSING");
    step = { status: "requires_action" };
    assert.deepEqual((await confirm(4)).data, { state: "ACTION", clientSecret: "pay_secret" });
    assert.equal(charges.length, sent + 1, "a bank step is finished, not paid again");
    step = { status: "requires_confirmation", last_payment_error: { code: "card_declined" } };
    assert.equal((await confirm(5)).data.clientSecret, "pay_secret");
    assert.equal(charges.length, sent + 2);
    assert.notEqual(charges.at(-1)!.idempotencyKey, charges.at(-2)!.idempotencyKey);
    assert.equal((await deliver("payment.succeeded", { id: [...payments.keys()].at(-1)! })).body.outcome, "APPLIED");
    const paid = await view();
    assert.deepEqual([paid.state, paid.form], ["PAID", undefined]);

    await request("/account/saved-card", "DELETE", {}, subscriber.cookie);
    const opened = (await request("/account/saved-card/setup", "POST", { consent: true }, subscriber.cookie)).data;
    assert.deepEqual([opened.checkoutUrl, opened.form.accountId, opened.email], [undefined, ACCOUNT, email]);
    const save = (body: object) => request("/account/saved-card/confirm", "POST", body, subscriber.cookie);
    assert.equal((await save({})).status, 202);
    assert.deepEqual((await save({ confirmationToken: token(6) })).data, { pending: true, clientSecret: "sint_secret" });
    assert.deepEqual([typedSetups.at(-1).email, typedSetups.at(-1).confirmation_token], [email, token(6)]);
    assert.equal((await save({})).status, 202);
    typedSaved = true;
    assert.equal((await save({})).data.label, "بطاقة Visa تنتهي بـ 1111");
    assert.equal((await save({ confirmationToken: token(7) })).status, 404, "a saved card is not replaced");
    await request("/account/saved-card", "DELETE", {}, subscriber.cookie);
    assert.ok((await request("/account/saved-card/setup", "POST", { consent: true, hosted: true }, subscriber.cookie)).data.checkoutUrl, "the ready form stays possible");
  } finally {
    delete process.env.DINAR_PAY_FORM;
    await db.update(users).set({ email: before!.email, emailVerifiedAt: before!.emailVerifiedAt }).where(eq(users.id, subscriber.id));
  }
});
