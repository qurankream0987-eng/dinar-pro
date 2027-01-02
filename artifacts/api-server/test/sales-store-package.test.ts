/**
 * «روح بِع لي» for a whole store (DINAR_SALES_STORE_PACKAGE): one signed payment, up to 20 products, no
 * more than was paid for. The provider is a mock: signed events, no network, no money.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { accountExtraPurchases, businessSubscriptions, db, listingPromotions, markets, offers, pool, promotionProducts } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_SALES_AGENT = "true";
process.env.DINAR_SALES_STORE_PACKAGE = "true";
process.env.DINAR_PAID_EXTRAS = "true";
const { default: app } = await import("../src/app");
const { activeWhopAdapter, installWhopBilling, signWhopPayload } = await import("../src/lib/billing/whop");
const { packageWindows } = await import("../src/lib/sales-store-package");
const { salesAgentIntent } = await import("../src/ai/sales-agent-turn");
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.49.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_000 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Direct-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, stranger] = await Promise.all(["بائع المتجر", "غريب"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, extra: object = {}) {
  const made = await request("/listings", "POST", { title, description: "ماكينة منزلية بحالة ممتازة. تأتي مع غطاء زجاجي", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 9, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const DAY = 86_400_000;
await db.insert(promotionProducts).values({ id: "sa-demand-7d", marketId: "JO", name: "روح بِع لي", priceMinor: 4_000, currencyCode: "JOD", durationDays: 7, placement: "DEMAND", productType: "DEMAND_CAPTURE", subjectKinds: ["LISTING"] } as any).onConflictDoNothing();
await db.insert(promotionProducts).values({ id: "sa-demand-30d", marketId: "JO", name: "روح بِع لي", priceMinor: 12_000, currencyCode: "JOD", durationDays: 30, placement: "DEMAND", productType: "DEMAND_CAPTURE", subjectKinds: ["LISTING"] } as any).onConflictDoNothing();
const SECRET = `ws_${"ab12".repeat(16)}`, ACCOUNT = "biz_JassimTest";
const checkouts: any[] = [];
const payments = new Map<string, any>();
installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: SECRET, accountId: ACCOUNT, plans: {} }, async ({ method, path, body }: any) => {
  if (method === "POST") { checkouts.push(body); return { status: 201, json: { id: `ch_${checkouts.length}`, purchase_url: `https://whop.com/checkout/ch_${checkouts.length}` } }; }
  if (path.startsWith("/checkout_configurations/")) return { status: 200, json: { purchase_url: `https://whop.com/checkout/${path.split("/").at(-1)}` } };
  const found = payments.get(path.split("/").at(-1)!);
  return found ? { status: 200, json: found } : { status: 404, json: null };
});
async function deliver(type: string, body: any, over: Record<string, unknown> = {}, id = `pay_${randomUUID().slice(0, 8)}`) {
  const money = (amount: string) => ({ amount, currency: body.plan.currency });
  const price = String(body.plan.initial_price);
  payments.set(id, { id, status: "paid", billing_reason: "one_time", membership_id: null, account_id: ACCOUNT, subtotal: money(price), total: money(price), refunded_amount: money("0"), metadata: body.metadata, ...over });
  const event = `msg_${randomUUID().slice(0, 12)}`, at = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ id: event, type, account_id: ACCOUNT, data: type.startsWith("refund") ? { id: "re_1", status: "succeeded", payment_id: id } : { id } });
  const send = () => activeWhopAdapter()!.receive(Buffer.from(raw), { "webhook-id": event, "webhook-timestamp": at, "webhook-signature": `v1,${signWhopPayload(SECRET, event, at, raw)}` });
  return { id, price, result: await send(), send };
}
const live = () => db.select().from(listingPromotions).where(and(eq(listingPromotions.sellerId, seller!.id), eq(listingPromotions.status, "ACTIVE")));
const desk = async () => (await request("/sales-agent", "GET", undefined, seller!.cookie)).data;
const buy = (product: string, cookie = seller!.cookie) => request("/account/extras/checkout", "POST", { product }, cookie);

await test("SP-00 pure: a package paid early starts when the first ends; the words open the card", () => {
  const at = (n: number) => new Date(Date.UTC(2027, 0, n));
  const windows = packageWindows([{ product: "SALES_STORE_MONTH", paidAt: at(3) }, { product: "SALES_STORE_WEEK", paidAt: at(1) }, { product: "EXTRA_LISTINGS", paidAt: at(1) }]);
  assert.deepEqual(windows.map((row) => [row.startsAt, row.endsAt]), [[at(1), at(8)], [at(8), at(38)]]);
  for (const said of ["باقة المتجر", "اشتري باقة المتجر كاملا", "روح بيع لي لكل منتجاتي", "روح بِع لي لمتجري"]) assert.equal(salesAgentIntent(said), true, said);
  for (const said of ["باقات المتجر الإلكتروني", "روح بيع لي", "روح بيع لي هذا المنتج"]) assert.equal(salesAgentIntent(said), false, said);
});

let paid: Awaited<ReturnType<typeof deliver>>, body: any;
const ids: string[] = [];
await test("SP-01 the server's price; nothing runs before the signed payment", async () => {
  for (let i = 0; i < 3; i++) ids.push(await publish(`كرسي ${TOKEN} ${i}`));
  const view = await desk();
  assert.deepEqual(view.store.offers.map((offer: any) => offer.product), ["SALES_STORE_WEEK", "SALES_STORE_MONTH"]);
  assert.match(view.store.offers[0].priceLabel, /^10 دنانير أردنية/u);
  assert.equal((await buy("SALES_STORE_MONTH", "")).status, 401);
  const started = await buy("SALES_STORE_MONTH");
  assert.equal(started.status, 201, started.raw);
  body = checkouts.at(-1);
  await buy("SALES_STORE_MONTH");
  assert.equal(checkouts.length, 1, "two taps open one payment");
  assert.equal((await live()).length, 0);
  const wrong = await deliver("payment.succeeded", body, { subtotal: { amount: "1", currency: body.plan.currency } });
  assert.equal(wrong.result.outcome, "REJECTED");
  assert.equal((await live()).length, 0);
});

await test("SP-02 one payment covers every published product until its end, once", async () => {
  paid = await deliver("payment.succeeded", body);
  assert.equal(paid.result.outcome, "APPLIED", JSON.stringify(paid.result));
  const rows = await live();
  assert.deepEqual(rows.map((row) => row.listingId).sort(), [...ids].sort());
  assert.ok(rows.every((row) => row.placementSnapshot === "DEMAND" && row.priceMinorSnapshot === 1_500 && Math.abs(row.expiresAt.getTime() - Date.now() - 30 * DAY) < 60_000));
  await paid.send();
  assert.equal((await live()).length, 3, "a repeated event changes nothing");
  assert.deepEqual([(await desk()).store.covered, (await buy("SALES_STORE_WEEK")).data.code], [3, "STORE_PACKAGE_ACTIVE"]);
  assert.equal((await request("/sales-agent", "GET", undefined, stranger!.cookie)).data.items.length, 0);
});

await test("SP-03 a new product joins; a removed one frees its place; one the seller stopped stays stopped", async () => {
  const added = await publish(`طاولة ${TOKEN}`);
  assert.ok((await live()).some((row) => row.listingId === added), "covered on publish");
  const stopped = (await live()).find((row) => row.listingId === ids[0])!;
  await db.update(listingPromotions).set({ status: "CANCELLED", endedAt: new Date() }).where(eq(listingPromotions.id, stopped.id));
  await db.update(offers).set({ status: "ARCHIVED" }).where(eq(offers.id, ids[1]!));
  assert.equal((await desk()).store.covered, 2);
  await db.update(offers).set({ status: "PUBLISHED" }).where(eq(offers.id, ids[1]!));
  assert.equal((await desk()).store.covered, 3);
  assert.ok(!(await live()).some((row) => row.listingId === ids[0]));
});

await test("SP-04 never more than twenty at a time", async () => {
  const [model] = await db.select().from(offers).where(eq(offers.id, ids[2]!));
  await db.insert(offers).values(Array.from({ length: 25 }, () => ({ ...model!, id: randomUUID(), createdAt: new Date() })));
  const [first] = await Promise.all([desk(), desk(), desk()]);
  assert.equal(first.store.covered, 20);
  assert.equal((await live()).length, 20);
});

await test("SP-05 the words open the card, and a refund stops everything the package runs", async () => {
  const conversation = await request("/ai/conversations", "POST", {}, seller!.cookie);
  for (const message of ["باقة المتجر", "روح بيع لي لكل منتجاتي"]) {
    const turn = await request(`/ai/conversations/${conversation.data.id}/turns`, "POST", { message }, seller!.cookie);
    assert.match(turn.raw, /"salesAgent":true/u, message);
  }
  const total = { amount: paid.price, currency: body.plan.currency };
  assert.equal((await deliver("refund.created", body, { refunded_amount: total }, paid.id)).result.outcome, "APPLIED");
  assert.equal((await live()).length, 0);
  assert.equal((await db.select().from(accountExtraPurchases).where(eq(accountExtraPurchases.userId, seller!.id)))[0]!.status, "REFUNDED");
  assert.equal((await desk()).store.offers.length, 2);
});

await test("SP-06 Go and Pro only when the gate is on, and closed with its switch", async () => {
  process.env.DINAR_PREMIUM_ADS_GATE = "true";
  try {
    assert.equal((await buy("SALES_STORE_WEEK")).data.code, "PREMIUM_ADS_PLAN_REQUIRED");
    assert.equal((await desk()).store, undefined);
    const conversation = await request("/ai/conversations", "POST", {}, seller!.cookie);
    for (const [message, says] of [["باقة المتجر", /10 دنانير.*30 دينار.*لمشتركي جاسم جو/u], ["جاسم روح بيع لي", /لمشتركي جاسم جو وجاسم برو/u]] as const) {
      const turn = await request(`/ai/conversations/${conversation.data.id}/turns`, "POST", { message }, seller!.cookie);
      assert.match(turn.raw, says, message);
      assert.match(turn.raw, /"aiPlans"/u, `${message}: the plans, with their buttons`);
    }
    // A Go subscriber pays the approved price: the general subscriber discount is not taken off it.
    const plan = { id: randomUUID(), pricingVersion: 1 };
    await db.insert(promotionProducts).values({ ...plan, marketId: "JO", name: `Go ${plan.id.slice(0, 8)}`, productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION", priceMinor: 7_000, currencyCode: "JOD", durationDays: 30, businessEntitlements: ["AI_USAGE_BUSINESS_GO"], enabled: false } as any);
    await db.insert(businessSubscriptions).values({ id: randomUUID(), userId: seller!.id, marketId: "JO", planId: plan.id, planNameSnapshot: "t", priceMinorSnapshot: 1, currencyCodeSnapshot: "JOD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: randomUUID(), currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 20 * DAY) } as any);
    const started = await buy("SALES_STORE_WEEK");
    assert.equal(started.status, 201, started.raw);
    const open = (await db.select().from(accountExtraPurchases).where(eq(accountExtraPurchases.userId, seller!.id))).filter((row) => row.status === "PENDING");
    assert.deepEqual(open.map((row) => row.priceMinor), [10_000]);
  } finally { delete process.env.DINAR_PREMIUM_ADS_GATE; }
  process.env.DINAR_SALES_STORE_PACKAGE = "false";
  assert.equal((await buy("SALES_STORE_WEEK")).data.code, "EXTRA_NOT_OFFERED");
});

server.close();
await pool.end();
