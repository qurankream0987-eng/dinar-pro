/** Listing limits and one-time extras (PURE MOCK of the provider: signed events, no network, no money). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { accountExtraGrants, accountExtraPurchases, accountMediaUsageDaily, businessSubscriptions, db, markets, pool, promotionProducts, users } from "@workspace/db";
import { EXTRAS_QUESTION, normalizeUsageText } from "../src/ai/usage-intent";
import { usageCardPrompt, usageCardView } from "../src/ai/usage-turn";
import { activeWhopAdapter, installWhopBilling, signWhopPayload, type WhopTransport } from "../src/lib/billing/whop";
import { aiPlanFor } from "../src/lib/business";
import { mediaLeft, returnMedia, takeMedia } from "../src/lib/media-usage";
import { extraValidUntil, extrasView, listingQuotaOffer, startExtraCheckout, withinListingLimit } from "../src/lib/paid-extras";
import { normalizeCommercial } from "../../dinar/src/features/ai/commercial-types";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const SECRET = `ws_${"ab12".repeat(16)}`;
const ACCOUNT = "biz_JassimTest";
const [jordan] = await db.select().from(markets).where(eq(markets.id, "JO"));
const market = { ...jordan!, operationMode: "FULL" } as any;
const [seller] = await db.select({ id: users.id }).from(users).limit(1);
const userId = seller!.id;
const checkouts: any[] = [];
const payments = new Map<string, any>();
const transport: WhopTransport = async ({ method, path, body }) => {
  if (method === "POST") { checkouts.push(body); return { status: 201, json: { id: `ch_${checkouts.length}`, purchase_url: `https://whop.com/checkout/ch_${checkouts.length}` } }; }
  if (path.startsWith("/checkout_configurations/")) return { status: 200, json: { purchase_url: `https://whop.com/checkout/${path.split("/").at(-1)}` } };
  const found = payments.get(path.split("/").at(-1)!);
  return found ? { status: 200, json: found } : { status: 404, json: null };
};
const uninstall = installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: SECRET, accountId: ACCOUNT, plans: {} }, transport);
const clear = async () => {
  await db.delete(accountMediaUsageDaily).where(eq(accountMediaUsageDaily.userId, userId));
  await db.delete(accountExtraPurchases).where(eq(accountExtraPurchases.userId, userId));
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, userId));
};
await clear();
process.env.DINAR_LISTING_LIMITS = "true";
process.env.DINAR_PAID_EXTRAS = "true";
after(async () => { await clear(); uninstall(); await pool.end(); });

async function plan(entitlement: string) {
  await db.delete(businessSubscriptions).where(eq(businessSubscriptions.userId, userId));
  const product = { id: randomUUID(), pricingVersion: 1 };
  await db.insert(promotionProducts).values({ id: product.id, marketId: "JO", name: `Extras ${product.id.slice(0, 8)}`, productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION", priceMinor: 7_000, currencyCode: "JOD", durationDays: 30, businessEntitlements: [entitlement], enabled: false });
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId, marketId: "JO", planId: product.id, planNameSnapshot: "t", priceMinorSnapshot: 1, currencyCodeSnapshot: "JOD", periodDaysSnapshot: 30, pricingVersionSnapshot: product.pricingVersion,
    entitlementsSnapshot: [entitlement], status: "ACTIVE", idempotencyKey: randomUUID(), currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000 * 20),
  } as any);
}
async function deliver(type: string, body: any, over: Record<string, unknown> = {}, id = `pay_${randomUUID().slice(0, 8)}`) {
  const money = (amount: string) => ({ amount, currency: body.plan.currency });
  const price = String(body.plan.initial_price);
  payments.set(id, { id, status: "paid", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT, subtotal: money(price), total: money(price), refunded_amount: money("0"), metadata: body.metadata, ...over });
  const event = `msg_${randomUUID().slice(0, 12)}`, at = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ id: event, type, account_id: ACCOUNT, data: type.startsWith("refund") ? { id: "re_1", status: "succeeded", payment_id: id } : { id } });
  const headers = { "webhook-id": event, "webhook-timestamp": at, "webhook-signature": `v1,${signWhopPayload(SECRET, event, at, raw)}` };
  return { id, result: await activeWhopAdapter()!.receive(Buffer.from(raw), headers), again: () => activeWhopAdapter()!.receive(Buffer.from(raw), headers) };
}
const publish = (imported = false, result: string | null = "x") => withinListingLimit({ sellerId: userId, market, imported }, async () => result ?? undefined);

test("PE-1 ten listings a month; imports, repeats and failures are not counted; parallel publishing cannot pass", async () => {
  assert.equal((await aiPlanFor(userId, market)).tier, "FREE");
  const results = await Promise.allSettled(Array.from({ length: 13 }, () => publish()));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 10);
  await assert.rejects(publish(), { code: "LISTING_LIMIT_REACHED", status: 409 });
  assert.deepEqual((await listingQuotaOffer(userId, market))!.offers.map((offer) => offer.product), ["EXTRA_LISTINGS"], "the refusal offers more listings");
  assert.equal(await publish(true), "x", "a PDF product passes a full limit");
  await returnMedia(userId, "LISTINGS", 1);
  assert.equal(await publish(false, null), undefined);
  await assert.rejects(withinListingLimit({ sellerId: userId, market, imported: false }, async () => { throw new Error("photo"); }), /photo/);
  assert.equal((await extrasView(userId, market))!.listings!.left, 1);
  assert.equal(await listingQuotaOffer(userId, market), undefined, "nothing to sell while a listing is left");
  await assert.rejects(db.transaction(async (tx) => { await withinListingLimit({ sellerId: userId, market, imported: false, executor: tx }, async () => "x"); throw new Error("later"); }), /later/);
  assert.equal((await extrasView(userId, market))!.listings!.left, 1, "undone with its transaction");
  assert.equal(await publish(), "x");
  delete process.env.DINAR_LISTING_LIMITS;
  assert.equal(await publish(), "x", "off: no limit");
  process.env.DINAR_LISTING_LIMITS = "true";
});

test("PE-2 one dinar buys three listings, once, and only when the provider's own record agrees", async () => {
  const [first, second] = [await startExtraCheckout({ userId, market, product: "EXTRA_LISTINGS" }), await startExtraCheckout({ userId, market, product: "EXTRA_LISTINGS" })];
  assert.equal(first.checkoutUrl, second.checkoutUrl);
  assert.equal(checkouts.length, 1);
  const body = checkouts[0];
  assert.deepEqual([body.plan.initial_price, body.plan.currency, body.plan.plan_type, body.metadata.kind], [1.41, "usd", "one_time", "JASSIM_EXTRA"]);
  await assert.rejects(publish(), { code: "LISTING_LIMIT_REACHED" });
  assert.equal((await deliver("payment.succeeded", body, { subtotal: { amount: "1", currency: "usd" } })).result.failureCode, "AMOUNT_MISMATCH_REVIEW");
  assert.equal((await deliver("payment.succeeded", body, { metadata: { ...body.metadata, jassim_user_id: "other" } })).result.failureCode, "OWNER_MISMATCH");
  assert.equal((await deliver("payment.succeeded", body, { status: "open" })).result.failureCode, "PROVIDER_STATE_NOT_PAID");
  await assert.rejects(publish(), { code: "LISTING_LIMIT_REACHED" });
  const paid = await deliver("payment.succeeded", body);
  assert.equal(paid.result.outcome, "APPLIED");
  assert.equal((await paid.again()).duplicate, true);
  assert.equal((await deliver("payment.succeeded", body)).result.failureCode, "ALREADY_PAID_SECOND_PAYMENT_REVIEW");
  assert.equal((await extrasView(userId, market))!.listings!.left, 3);
  for (let i = 0; i < 2; i++) assert.equal(await publish(), "x");
  const back = await deliver("refund.updated", body, { refunded_amount: { amount: "1.41", currency: "usd" } }, paid.id);
  assert.equal(back.result.outcome, "APPLIED");
  await assert.rejects(publish(), { code: "LISTING_LIMIT_REACHED" }, "the unused one is taken back");
});

test("PE-3 the $5 top-up: Go and Pro only, used after the plan, returned exactly, gone after the next month", async () => {
  await assert.rejects(startExtraCheckout({ userId, market, product: "VOICE_TOPUP" }), { code: "PLAN_REQUIRED" });
  await plan("AI_USAGE_BUSINESS_GO");
  await assert.rejects(startExtraCheckout({ userId, market, product: "VOICE_TOPUP" }), { code: "EXTRA_NOT_OFFERED" }, "not sold while the voice allowances are off");
  process.env.DINAR_VOICE_SAVINGS = "true";
  await startExtraCheckout({ userId, market, product: "VOICE_TOPUP" });
  const body = checkouts.at(-1);
  assert.deepEqual([body.plan.initial_price, body.plan.currency], [5, "usd"]);
  assert.equal((await deliver("payment.succeeded", body)).result.outcome, "APPLIED");
  const limits = { month: 100, day: 60 };
  const take = (want: number, min?: number) => takeMedia({ userId, kind: "CALL_SECONDS", want, min, limits });
  assert.equal(await mediaLeft(userId, "CALL_SECONDS", limits), 60 + 900);
  assert.equal(await take(100), 100);
  assert.equal(await mediaLeft(userId, "CALL_SECONDS", limits), 860, "60 of the plan, 40 bought");
  await returnMedia(userId, "CALL_SECONDS", 50);
  assert.equal(await mediaLeft(userId, "CALL_SECONDS", limits), 910, "40 bought came back first");
  assert.equal(await take(5_000, 30), 910);
  assert.equal(await take(1), 0);
  assert.equal(extraValidUntil(new Date("2026-12-24T10:00:00Z")).toISOString(), "2027-02-01T00:00:00.000Z");
  assert.equal(await mediaLeft(userId, "WEB_SEARCHES", { month: 0, day: 0 }), 25);
  assert.equal(await mediaLeft(userId, "WEB_SEARCHES", { month: 0, day: 0 }, extraValidUntil(new Date())), 0);
});

test("PE-4 the card shows what is left and for sale, and suggests Pro after two months in a row", async () => {
  const view = await usageCardView(userId, market);
  assert.deepEqual(view.extras!.offers.map((offer) => offer.product).sort(), ["EXTRA_LISTINGS", "VOICE_TOPUP"]);
  assert.match(usageCardPrompt(view, "SUMMARY"), /حد باقتك 30/);
  assert.equal(view.extras!.suggestion, undefined);
  const shown = normalizeCommercial({ view: "AI_USAGE", paymentMode: "SIMULATION_ONLY", usage: view });
  assert.deepEqual(shown?.usage?.extras, view.extras, "the app accepts exactly what the server sends");
  const now = new Date();
  await db.insert(accountExtraPurchases).values({ id: randomUUID(), userId, marketId: "JO", product: "VOICE_TOPUP", priceMinor: 500, currencyCode: "USD", minorUnitScale: 2, status: "PAID", providerKey: "whop", paidAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 20)) });
  assert.match((await extrasView(userId, market))!.suggestion!, /Pro/);
  delete process.env.DINAR_PAID_EXTRAS;
  assert.deepEqual((await extrasView(userId, market))!.offers, []);
  await assert.rejects(startExtraCheckout({ userId, market, product: "VOICE_TOPUP" }), { code: "EXTRAS_DISABLED" });
  delete process.env.DINAR_LISTING_LIMITS;
  assert.equal((await usageCardView(userId, market)).extras, undefined);
  assert.equal((await db.select().from(accountExtraGrants).where(eq(accountExtraGrants.userId, userId))).length, 5);
});

test("PE-5 «شحن» alone is delivery, never a purchase", () => {
  for (const text of ["بدي باقة الشحن", "اشحن رصيدي", "زيادة إعلانات", "إعلانات إضافية", "كم إعلان باقي لي"]) assert.ok(EXTRAS_QUESTION.test(normalizeUsageText(text)), text);
  for (const text of ["كم الشحن لعمان", "شحن مجاني", "شركة شحن", "اعرض إعلاناتي", "شاحن ايفون"]) assert.ok(!EXTRAS_QUESTION.test(normalizeUsageText(text)), text);
});
