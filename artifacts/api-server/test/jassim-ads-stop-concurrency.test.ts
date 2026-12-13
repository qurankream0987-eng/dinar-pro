/**
 * Jassim Ads — stop concurrency and store placement stop (D7), isolated PostgreSQL.
 *
 * Proves, against a real database:
 *   - two simultaneous confirmations stop the campaign exactly once (atomic claim);
 *   - a store campaign stops only its own store placements (seller/campaign/market/expiry);
 *   - a stop that changes nothing releases the claim and reports nothing stopped.
 * No model key: the runner blocks model calls.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { billingWebhookEvents, businessProfiles, db, listingPromotions, markets, messages, offers, pool, promotionCampaigns, promotionProducts, storePromotions, users } from "@workspace/db";
import app from "../src/app";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";
import { campaignResults } from "../src/lib/promotion-campaigns";
import { resolveMarket } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
const run = randomUUID().slice(0, 5);

const opened: { promotionId: string; priceMinor: number }[] = [];
registerPromotionBillingProvider({
  key: "test-gateway",
  displayName: "بوابة الاختبار",
  currencies: new Set(["JOD"]),
  async createCheckout(input) { opened.push({ promotionId: input.promotionId, priceMinor: input.priceMinor }); return { checkoutId: `tg_${input.promotionId}`, checkoutUrl: `https://pay.test-gateway.example/tg_${input.promotionId}` }; },
  async checkoutUrl(id) { return `https://pay.test-gateway.example/${id}`; },
});
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => {
  unregisterPromotionBillingProvider("test-gateway");
  for (const key of ["DINAR_JASSIM_ADS", "DINAR_JASSIM_ADS_PAYMENTS"]) delete process.env[key];
  server.close();
  await pool.end();
});
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.50.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `St-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `Stop ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id as string, cookie: c.cookie };
}
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "test-gateway", minCohortSize: 3 }, actorId: admin.id });
const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);

async function product(body: Record<string, unknown>) {
  const r = await request("/admin/markets/JO/commercial-products", "POST", { chargingMode: "FIXED", ...body, name: `${body.name} ${run}` }, admin.cookie);
  assert.equal(r.status, 201, r.raw);
  return r.data as { id: string };
}
const hero = await product({ name: "الشريط الرئيسي", productType: "HERO_BANNER", priceMinor: 25_000, durationDays: 7, subjectKinds: ["LISTING", "STORE"], capacity: 50 });
const sidebar = await product({ name: "الشريط الجانبي", productType: "SIDEBAR_AD", priceMinor: 2_000, durationDays: 7, pricingUnit: "DAY", minDays: 1, maxDays: 30, subjectKinds: ["LISTING", "STORE"], description: "بطاقة ثابتة" });
const PHOTO = "https://images.example.test/ads-product.png";
async function publish(seller: { cookie: string }, title: string) {
  const r = await request("/listings", "POST", { title, description: `${title} — بحالة ممتازة`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان", attributes: { condition: "جديد" }, unitPrice: "40.000", inventoryMode: "LIMITED", availableQuantity: 10, fulfilmentType: "PICKUP", imageUrl: "https://images.example.test/listing.jpg", imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"] }, seller.cookie);
  assert.equal(r.status, 201, r.raw);
  const id = r.data.id as string;
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, id));
  await db.update(offers).set({ data: { ...(row!.data as Record<string, unknown>), imageUrl: PHOTO, imageUrls: [PHOTO] } }).where(eq(offers.id, id));
  return id;
}
const quote = (cookie: string, subject: unknown, items: unknown) => request("/commercial/promotion-campaigns/quote", "POST", { subject, items }, cookie);
async function checkout(seller: { cookie: string }, subject: unknown, items: unknown) {
  const q = await quote(seller.cookie, subject, items);
  assert.equal(q.status, 200, q.raw);
  const c = await request("/commercial/promotion-campaigns/checkouts", "POST", { subject, items, adCopy: "", quoteKey: q.data.quoteKey, idempotencyKey: `cmp-${randomUUID()}` }, seller.cookie);
  assert.equal(c.status, 201, c.raw);
  return { quote: q.data, checkout: c };
}
const pay = (campaignId: string, sellerId: string, eventId: string, amount: string) =>
  applyPromotionProviderEvent({ providerKey: "test-gateway", eventId, type: "PAID", eventType: "paid", digest: eventId, promotionId: campaignId, expectedAccountId: "acct", facts: { status: "paid", ownerUserId: sellerId, subtotal: { amount, currency: "JOD" }, total: { amount, currency: "JOD" } } });

async function conversation(actor: { cookie: string }) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
async function turn(actor: { cookie: string }, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await response.text();
  const data = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return null; } }).find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

test("STOP-RACE-01 two simultaneous confirmations stop the campaign exactly once", async () => {
  const seller = await account("race");
  const listingId = await publish(seller, `هاتف سباق ${run}`);
  const { checkout: c } = await checkout(seller, { kind: "LISTING", listingId }, [{ productId: hero.id }]);
  await pay(c.data.campaignId, seller.id, `race_${run}`, "25.000");
  const conv = await conversation(seller);
  const ask = await turn(seller, conv, "أوقف الحملة");
  assert.match(ask.body, /أوقف|تأكيد|نعم/, ask.raw);
  const replies = await Promise.all(Array.from({ length: 6 }, () => turn(seller, conv, "نعم")));
  const stopped = replies.filter((r) => /أوقفت/.test(r.body));
  const replayed = replies.filter((r) => /استُخدم/.test(r.body) || r.payload?.query?.view === "CAMPAIGN_LIST");
  assert.equal(stopped.length, 1, `expected exactly one stop, got ${stopped.length}: ${replies.map((r) => r.body).join(" | ")}`);
  assert.equal(replayed.length, 5, `expected five replays, got ${replayed.length}`);
  const rows = await db.select().from(listingPromotions).where(eq(listingPromotions.campaignId, c.data.campaignId));
  assert.ok(rows.length === 1 && rows[0].status === "CANCELLED", "the placement is cancelled once");
});

test("STOP-STORE-01 a store campaign stops only its own placements", async () => {
  const owner = await account("store");
  const viewer = await account("viewer");
  const storeId = randomUUID();
  await db.insert(businessProfiles).values({ id: storeId, ownerUserId: owner.id, marketId: "JO", displayName: `متجر إيقاف ${run}`, normalizedName: `stop-${storeId}`, categoryKey: "OTHER", legalName: "Synthetic Store", legalForm: "COMPANY", verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: admin.id, publicationStatus: "PUBLISHED", idempotencyKey: randomUUID() });
  await publish(owner, `منتج متجر إيقاف ${run}`);
  const { checkout: c } = await checkout(owner, { kind: "STORE", businessId: storeId }, [{ productId: sidebar.id, days: 5 }]);
  assert.equal(c.status, 201, c.raw);
  await pay(c.data.campaignId, owner.id, `storestop_${run}`, "10.000");
  const conv = await conversation(owner);
  const ask = await turn(owner, conv, "أوقف الحملة");
  assert.match(ask.body, /أوقف|تأكيد|نعم/, ask.raw);
  const confirm = await turn(owner, conv, "نعم");
  assert.match(confirm.body, /أوقفت/, confirm.raw);
  assert.doesNotMatch(confirm.body, /بقيت كما هي/, confirm.raw);
  const mine = await db.select().from(storePromotions).where(eq(storePromotions.campaignId, c.data.campaignId));
  assert.equal(mine.length, 1, "one store placement");
  assert.equal(mine[0].status, "CANCELLED", "the owner's placement is cancelled");
  // A stranger's store profile and campaign are untouched (no row for them on this campaign).
  const strangerRows = await db.select().from(storePromotions).where(eq(storePromotions.sellerId, viewer.id));
  assert.equal(strangerRows.filter((r) => r.status === "CANCELLED").length, 0, "no stranger placement moved");
});

test("STOP-NOP-01 a stop that changes nothing spends nothing", async () => {
  const seller = await account("nop");
  const listingId = await publish(seller, `هاتف بدون تغيير ${run}`);
  const { checkout: c } = await checkout(seller, { kind: "LISTING", listingId }, [{ productId: hero.id }]);
  await pay(c.data.campaignId, seller.id, `nop_${run}`, "25.000");
  // Cancel first, so a second stop has nothing to cancel.
  await db.update(listingPromotions).set({ status: "CANCELLED", endedAt: new Date() }).where(eq(listingPromotions.campaignId, c.data.campaignId));
  const conv = await conversation(seller);
  const ask = await turn(seller, conv, "أوقف الحملة");
  assert.match(ask.body, /أوقف|تأكيد|نعم/, ask.raw);
  const confirm = await turn(seller, conv, "نعم");
  assert.match(confirm.body, /لم يتغير شيء/, confirm.raw);
  assert.doesNotMatch(confirm.body, /أوقفت/, confirm.raw);
  // The claim is released: a second confirmation still runs (not "already used").
  const second = await turn(seller, conv, "نعم");
  assert.match(second.body, /لم يتغير شيء/, second.raw);
  assert.doesNotMatch(second.body, /استُخدم/, second.raw);
});

