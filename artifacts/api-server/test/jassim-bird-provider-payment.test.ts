/**
 * PR-A4: Jassim Bird campaigns paid on the provider's page. Disposable local PostgreSQL only; a test
 * payment gateway registered in-process; signed events applied through the real provider path. No
 * money moves, no network, no model.
 *
 *  BP-01 «موافق» opens the provider page for the server price; the Bird stays a draft, nothing is
 *        charged from the wallet, nothing is shown to players; repeating returns the same page.
 *  BP-02 a forged owner, a different amount or currency starts nothing; the signed payment for the
 *        exact amount starts the Bird for its paid duration, once; a redelivery changes nothing; the
 *        Bird is shown to a player.
 *  BP-03 editing or cancelling a draft whose page is open lets that payment go: a payment that still
 *        arrives is a refund review, never a start; a new «موافق» opens a page at the new price.
 *  BP-04 a listing removed while the payment was pending: paid, never started, held for refund review.
 *  BP-05 a full provider refund ends a running Bird; a dispute pauses it.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import { birdCampaigns, commercialLedger, db, markets, offers, pool, promotionCampaigns, users } from "@workspace/db";
import { account, publish, request, server } from "./ads-harness";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";
import { resolveMarket } from "../src/lib/markets";
import { quoteBirdPrice } from "../src/lib/ads/bird-pricing";
import { approveBirdCampaign, birdMerchantCard, cancelBirdDraft, createBirdDraft, serveAutomaticBird, updateBirdCampaign } from "../src/lib/ads/jassim-bird";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
delete process.env.DINAR_PREMIUM_ADS_GATE;
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const opened: string[] = [];
registerPromotionBillingProvider({
  key: "test-gateway",
  displayName: "بوابة الاختبار",
  currencies: new Set(["JOD"]),
  async createCheckout(input) {
    opened.push(input.promotionId);
    return { checkoutId: `tg_${input.promotionId}`, checkoutUrl: `https://pay.test-gateway.example/tg_${input.promotionId}` };
  },
  async checkoutUrl(id) {
    return `https://pay.test-gateway.example/${id}`;
  },
});
after(async () => {
  unregisterPromotionBillingProvider("test-gateway");
  server.close();
  await pool.end();
});

const admin = await account("bp-admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "test-gateway" }, actorId: admin.id });
const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);
const DAY = 24 * 60;
const question = (prompt: string, answer: string) => ({ stages: [{ prompt, answers: [answer] }] });
const amount = (minor: number) => (minor / 1000).toFixed(3);
const event = (campaignId: string, ownerUserId: string, type: "PAID" | "REFUNDED" | "DISPUTED", money: { amount: string; currency?: string }, refunded?: string) =>
  applyPromotionProviderEvent({
    providerKey: "test-gateway",
    eventId: `ev-${randomUUID()}`,
    type,
    eventType: type.toLowerCase(),
    digest: randomUUID(),
    promotionId: campaignId,
    expectedAccountId: "acct",
    facts: {
      status: type === "PAID" ? "paid" : type === "REFUNDED" ? "refunded" : "disputed",
      ownerUserId,
      subtotal: { amount: money.amount, currency: money.currency ?? "JOD" },
      total: { amount: money.amount, currency: money.currency ?? "JOD" },
      ...(refunded ? { refunded: { amount: refunded, currency: "JOD" } } : {}),
    },
  } as any);

async function readyDraft(label: string, days = 3) {
  const seller = await account(`bp-${label}`);
  const listingId = await publish(seller, `منتج الطائر ${label} ${randomUUID().slice(0, 4)}`, "40.000");
  const draft = await createBirdDraft({ actorId: seller.id, market: JO, listingId });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rules: question("ما لون المنتج؟", "أزرق"), rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 5, durationMinutes: days * DAY } });
  return { seller, listingId, id: draft.id };
}
const bird = async (id: string) => (await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id)))[0]!;
const campaign = async (id: string) => (await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, id)))[0]!;

const first = await readyDraft("a");
let firstCampaignId = "";

test("BP-01 «موافق» opens the provider page for the server price; the Bird stays a draft and nothing is charged", async () => {
  const card = await birdMerchantCard(await bird(first.id), JO);
  assert.equal(card.payment.mode, "PROVIDER");
  assert.equal(card.canApprove, true, "no wallet balance is needed to open the page");
  const approved = await approveBirdCampaign({ actorId: first.seller.id, market: JO, id: first.id });
  assert.equal(approved.status, "AWAITING_PAYMENT", JSON.stringify(approved));
  if (approved.status !== "AWAITING_PAYMENT") return;
  const price = quoteBirdPrice(3 * DAY).totalMinor;
  assert.equal(approved.charge.chargeMinor, price);
  assert.match(approved.checkoutUrl, /^https:\/\/pay\.test-gateway\.example\//);
  const row = await bird(first.id);
  assert.equal(row.status, "DRAFT");
  assert.ok(row.campaignId);
  firstCampaignId = row.campaignId!;
  const pending = await campaign(firstCampaignId);
  assert.deepEqual([pending.status, pending.paymentStatus, pending.totalMinor, pending.currencyCode, pending.paymentProviderKey], ["PENDING_PAYMENT", "PROVIDER_PENDING", price, "JOD", "test-gateway"]);
  assert.equal((await db.select().from(commercialLedger).where(eq(commercialLedger.userId, first.seller.id))).length, 0, "the wallet is never charged");

  const again = await approveBirdCampaign({ actorId: first.seller.id, market: JO, id: first.id });
  assert.equal(again.status, "AWAITING_PAYMENT");
  if (again.status === "AWAITING_PAYMENT") assert.equal(again.created, false);
  assert.equal((await bird(first.id)).campaignId, firstCampaignId, "one page per draft");
  assert.equal(opened.filter((id) => id === firstCampaignId).length, 1);
  const waitingCard = await birdMerchantCard(await bird(first.id), JO);
  assert.equal(waitingCard.payment.pending, true);

  const player = await account("bp-player-a");
  assert.equal((await serveAutomaticBird({ userId: player.id, market: JO })).status, "NONE", "an unpaid Bird is never shown");
});

test("BP-01b the payment opened by «موافق» stays on the card when the conversation is read again, until the draft changes", async () => {
  const mine = await readyDraft("card");
  const conversationId = (await request("/ai/conversations", "POST", {}, mine.seller.cookie)).data.id as string;
  const cardOf = async () => {
    const read = await request(`/ai/conversations/${conversationId}`, "GET", undefined, mine.seller.cookie);
    const cards = JSON.stringify(read.data).match(/"checkoutUrl":("[^"]*"|null)/gu) ?? [];
    return cards.map((text) => JSON.parse(text.slice(14)) as string | null);
  };
  const say = (message: string) => request(`/ai/conversations/${conversationId}/turns`, "POST", { message, idempotencyKey: randomUUID() }, mine.seller.cookie);
  await say("أنشئ حملة جاسم الطائر لمنتجي");
  await say("السؤال: ما لون الكرسي؟ الجواب: أسود. الجائزة خصم 10% وعدد الفائزين 5 لمدة 3 أيام");
  await say("موافق");
  assert.match(String((await cardOf()).at(-1)), /^https:\/\/pay\.test-gateway\.example\//u, "the seller can pay from the card");
  // In the browser the card reads its campaign again by itself; the way to pay is still there after that.
  const [own] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.sellerId, mine.seller.id)).orderBy(desc(birdCampaigns.createdAt)).limit(1);
  const web = await startDinarBrowserTestWeb(origin);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/jassim-bird-pay-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, BP_WEB: web.baseUrl, BP_API: origin, BP_COOKIE: mine.seller.cookie, BP_USER: mine.seller.id, BP_CONVERSATION: conversationId, BP_BIRD: own!.id },
      timeout: 180_000,
    });
    const shown = JSON.parse(stdout.split("REPORT ")[1]!) as { link: string | null; approve: number; status: string };
    assert.match(String(shown.link), /^https:\/\/pay\.test-gateway\.example\//u, "the seller can still pay");
    assert.deepEqual([shown.approve, shown.status], [0, "DRAFT"], "one way to pay, and nothing started");
  } finally {
    await web.stop();
  }
  await say("عدد الفائزين 7");
  assert.deepEqual((await cardOf()).filter(Boolean), [], "new terms need a new page: the old one is offered nowhere");
});

test("BP-02 forged or different payments start nothing; the exact signed payment starts the Bird once", async () => {
  const price = quoteBirdPrice(3 * DAY).totalMinor;
  const stranger = await account("bp-stranger");
  assert.equal((await event(firstCampaignId, stranger.id, "PAID", { amount: amount(price) })).failureCode, "OWNER_MISMATCH");
  assert.equal((await event(firstCampaignId, first.seller.id, "PAID", { amount: amount(price - 1000) })).failureCode, "AMOUNT_MISMATCH_REVIEW");
  assert.equal((await event(firstCampaignId, first.seller.id, "PAID", { amount: amount(price), currency: "USD" })).failureCode, "AMOUNT_MISMATCH_REVIEW");
  assert.equal((await bird(first.id)).status, "DRAFT");

  const paid = await event(firstCampaignId, first.seller.id, "PAID", { amount: amount(price) });
  assert.deepEqual([paid.outcome, paid.failureCode], ["APPLIED", null]);
  const row = await bird(first.id);
  assert.equal(row.status, "ACTIVE");
  assert.equal(row.endsAt!.getTime() - row.startsAt!.getTime(), 3 * DAY * 60_000, "the paid duration, from the payment");
  assert.deepEqual([(await campaign(firstCampaignId)).status, (await campaign(firstCampaignId)).paymentStatus], ["ACTIVE", "PROVIDER_PAID"]);
  const second = await event(firstCampaignId, first.seller.id, "PAID", { amount: amount(price) });
  assert.equal(second.failureCode, "ALREADY_PAID_SECOND_PAYMENT_REVIEW");
  assert.equal((await bird(first.id)).startsAt!.getTime(), row.startsAt!.getTime());

  const player = await account("bp-player-b");
  const shown = await serveAutomaticBird({ userId: player.id, market: JO });
  assert.equal(shown.status, "SHOW", JSON.stringify(shown));
});

test("BP-03 an edited or cancelled draft lets its open payment go; a late payment is a refund review", async () => {
  const edited = await readyDraft("b");
  const a = await approveBirdCampaign({ actorId: edited.seller.id, market: JO, id: edited.id });
  assert.equal(a.status, "AWAITING_PAYMENT");
  const oldCampaign = (await bird(edited.id)).campaignId!;
  await updateBirdCampaign({ actorId: edited.seller.id, id: edited.id, patch: { durationMinutes: 5 * DAY } });
  assert.equal((await bird(edited.id)).campaignId, null);
  assert.equal((await campaign(oldCampaign)).status, "CANCELLED");
  const late = await event(oldCampaign, edited.seller.id, "PAID", { amount: amount(quoteBirdPrice(3 * DAY).totalMinor) });
  assert.equal(late.failureCode, "PAID_AFTER_CANCEL_REFUND_REVIEW");
  assert.equal((await bird(edited.id)).status, "DRAFT", "never started by an old page");
  const b = await approveBirdCampaign({ actorId: edited.seller.id, market: JO, id: edited.id });
  assert.equal(b.status, "AWAITING_PAYMENT");
  if (b.status === "AWAITING_PAYMENT") assert.equal(b.charge.chargeMinor, quoteBirdPrice(5 * DAY).totalMinor, "the new page is at the new price");

  const cancelled = await readyDraft("c");
  await approveBirdCampaign({ actorId: cancelled.seller.id, market: JO, id: cancelled.id });
  const pendingId = (await bird(cancelled.id)).campaignId!;
  await cancelBirdDraft(cancelled.seller.id, cancelled.id);
  assert.equal((await campaign(pendingId)).status, "CANCELLED");
  assert.equal((await event(pendingId, cancelled.seller.id, "PAID", { amount: amount(quoteBirdPrice(3 * DAY).totalMinor) })).failureCode, "PAID_AFTER_CANCEL_REFUND_REVIEW");
  assert.equal((await bird(cancelled.id)).status, "CANCELLED");
});

test("BP-04 a listing removed while the payment was pending: paid, never started, held for refund review", async () => {
  const gone = await readyDraft("d");
  await approveBirdCampaign({ actorId: gone.seller.id, market: JO, id: gone.id });
  const id = (await bird(gone.id)).campaignId!;
  await db.update(offers).set({ status: "ARCHIVED" }).where(eq(offers.id, gone.listingId));
  const price = quoteBirdPrice(3 * DAY).totalMinor;
  const paid = await event(id, gone.seller.id, "PAID", { amount: amount(price) });
  assert.equal(paid.failureCode, "BIRD_LISTING_UNAVAILABLE_REFUND_REVIEW");
  const row = await campaign(id);
  assert.deepEqual([row.status, row.paymentStatus, row.refundReviewMinor], ["CANCELLED", "PROVIDER_PAID", price]);
  assert.equal((await bird(gone.id)).status, "DRAFT");
});

test("BP-05 a full refund ends a running Bird; a dispute pauses one", async () => {
  const price = quoteBirdPrice(3 * DAY).totalMinor;
  const refundedBird = await readyDraft("e");
  await approveBirdCampaign({ actorId: refundedBird.seller.id, market: JO, id: refundedBird.id });
  const r = (await bird(refundedBird.id)).campaignId!;
  await event(r, refundedBird.seller.id, "PAID", { amount: amount(price) });
  assert.equal((await bird(refundedBird.id)).status, "ACTIVE");
  await event(r, refundedBird.seller.id, "REFUNDED", { amount: amount(price) }, amount(price));
  assert.equal((await bird(refundedBird.id)).status, "ENDED");
  assert.equal((await campaign(r)).paymentStatus, "PROVIDER_REFUNDED");

  const disputed = await readyDraft("f");
  await approveBirdCampaign({ actorId: disputed.seller.id, market: JO, id: disputed.id });
  const d = (await bird(disputed.id)).campaignId!;
  await event(d, disputed.seller.id, "PAID", { amount: amount(price) });
  await event(d, disputed.seller.id, "DISPUTED", { amount: amount(price) });
  assert.equal((await bird(disputed.id)).status, "PAUSED");
  assert.equal((await db.select().from(promotionCampaigns).where(and(eq(promotionCampaigns.id, d), eq(promotionCampaigns.paymentStatus, "PROVIDER_DISPUTED")))).length, 1);
});
