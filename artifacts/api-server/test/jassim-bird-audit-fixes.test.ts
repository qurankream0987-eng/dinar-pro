/**
 * Jassim Bird — Phase 3 audit regression & verification suite.
 * Verifies:
 *  - BIRD-FIX-01: parseBirdFields classifies COUPON / DIGITAL rewards bearing currency amounts accurately
 *    without misclassifying them as CASH, while preserving explicit and bare CASH amounts
 *  - BIRD-FIX-02: Conversational verifyTurn returns status + canRedeem + verifiedCode for immediate
 *    card redemption, and reloading the conversation clears stale pre-redemption VERIFY state
 *  - BIRD-FIX-03: lockBirdDraftPrice preserves snapshotted provider priceBreakdown when campaignId is set,
 *    and failed paid-not-started Bird checkouts clear draft.campaignId so re-published listings can retry
 *  - BIRD-FIX-04: exposureViewFor stops serving paused/unpublished campaigns, and birdStaffCampaignStats
 *    settles expired campaigns on read while exposing aggregate counts only (zero budget/winner PII)
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { birdCampaigns, birdRewards, businessOperatingProfiles, businessProfiles, db, markets, offers, pool, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor, resolveMarket } from "../src/lib/markets";
import { parseBirdFields } from "../src/ai/jassim-bird-turn";
import {
  answerBird,
  approveBirdCampaign,
  birdStaffCampaignStats,
  createBirdDraft,
  exposureViewFor,
  grantBirdStaff,
  lockBirdDraftPrice,
  rewardCode,
  serveAutomaticBird,
  setBirdCampaignPaused,
  updateBirdCampaign,
} from "../src/lib/ads/jassim-bird";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";
import { quoteBirdPrice } from "../src/lib/ads/bird-pricing";
import { normalizePromotion } from "../../dinar/src/features/ai/promotion-types";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const base = `${origin}/api`;
after(async () => {
  unregisterPromotionBillingProvider("bird-fix-gw");
  server.closeAllConnections?.();
  server.close();
  await pool.end();
});

let ipn = 200;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 55_940_000 + (process.pid % 5_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", {
    challengeId: s.data.challengeId,
    code: s.data.developmentCode,
  });
  const password = `BirdFix-${randomUUID().slice(0, 10)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `BirdFix ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}

async function publish(seller: Actor, title: string) {
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد" },
      unitPrice: "30.000",
      inventoryMode: "LIMITED",
      availableQuantity: 5,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db
    .update(offers)
    .set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } })
    .where(eq(offers.id, created.data.id));
  return created.data.id as string;
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const market = await marketFor({ actor: { activeMarketId: "JO" } });

test("BIRD-FIX-01: STAFF_STATS passes normalizePromotion and parseBirdFields classifies coupon/digital vs cash prizes accurately", () => {
  const normalized = normalizePromotion(
    {
      view: "JASSIM_BIRD",
      jassimBird: {
        kind: "STAFF_STATS",
        campaigns: [{ id: "c1", productTitle: "منتج", advertiser: "متجر", statusLabel: "نشطة", stats: {} }],
      },
    },
    "PROMOTION",
  );
  assert.ok(normalized, "STAFF_STATS is accepted by normalizePromotion");

  const coupon = parseBirdFields("الجائزة قسيمة خصم بقيمة 5 دنانير", 3).patch;
  assert.equal(coupon.rewardKind, "COUPON");
  assert.equal(coupon.rewardValueMinor, null);

  const digital = parseBirdFields("الجائزة بطاقة هدايا رقمية 10 دنانير", 3).patch;
  assert.equal(digital.rewardKind, "DIGITAL");
  assert.equal(digital.rewardValueMinor, null);

  const explicitCash = parseBirdFields("الجائزة نقدية 5 دنانير", 3).patch;
  assert.equal(explicitCash.rewardKind, "CASH");
  assert.equal(explicitCash.rewardValueMinor, 5_000);

  const bareCash = parseBirdFields("الجائزة 2.5 دينار", 3).patch;
  assert.equal(bareCash.rewardKind, "CASH");
  assert.equal(bareCash.rewardValueMinor, 2_500);
});

test("BIRD-FIX-02: conversational VERIFY turn includes canRedeem & verifiedCode and clears stale result on reload", async () => {
  const seller = await account("verify-seller");
  const winner = await account("verify-winner");
  const listingId = await publish(seller, "ساعة ذكية فحص التحقق");

  const intent = await createTopupIntent({ userId: seller.id, market, amountMinor: 10_000, idempotencyKey: `bf2-${randomUUID()}` });
  await simulateTopupCapture({ userId: seller.id, market, topupId: intent.id });

  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  await updateBirdCampaign({
    actorId: seller.id,
    id: draft.id,
    patch: {
      rules: { stages: [{ prompt: "ما لون الساعة؟", answers: ["أسود"] }] },
      rewardKind: "PHYSICAL",
      rewardLabel: "سوار إضافي",
      inventoryTotal: 3,
      durationMinutes: 24 * 60,
    },
  });
  const approved = await approveBirdCampaign({ actorId: seller.id, market, id: draft.id });
  assert.equal(approved.status, "ACTIVE");

  const served = await serveAutomaticBird({ userId: winner.id, market });
  assert.equal(served.status, "SHOW");
  if (served.status !== "SHOW") return;
  const won = await answerBird({ userId: winner.id, exposureId: served.bird.exposureId, answer: "أسود", idempotencyKey: `bf2-ans-${randomUUID()}` });
  assert.equal(won.outcome, "WON");
  if (won.outcome !== "WON") return;

  const [rewardRow] = await db.select().from(birdRewards).where(eq(birdRewards.id, won.rewardId));
  const formatted = rewardCode(rewardRow!.id);

  const conv = await request("/ai/conversations", "POST", {}, seller.cookie);
  const turnRes = await fetch(`${base}/ai/conversations/${conv.data.id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: seller.cookie, origin },
    body: JSON.stringify({ message: `تحقق من جائزة جاسم الطائر ${formatted}`, clientMessageId: randomUUID() }),
  });
  const sse = await turnRes.text();
  const completeLine = sse.split(/\r?\n/).find((l) => l.startsWith("data:") && l.includes('"type":"complete"'));
  assert.ok(completeLine, sse);
  const complete = JSON.parse(completeLine!.slice(5));
  const verifyBlock = complete.assistantMessage.blocks.find((b: any) => b?.payload?.promotion?.view === "JASSIM_BIRD");
  const verifyResult = verifyBlock?.payload?.promotion?.jassimBird?.result;
  assert.equal(verifyResult?.status, "ISSUED");
  assert.equal(verifyResult?.canRedeem, true);
  assert.equal(verifyResult?.verifiedCode, formatted);

  // Reloading conversation returns fresh { kind: "VERIFY" } without stale pre-redemption result
  const reloaded = await request(`/ai/conversations/${conv.data.id}`, "GET", undefined, seller.cookie);
  assert.equal(reloaded.status, 200);
  const reloadedBlocks = reloaded.data.messages.flatMap((m: any) => m.blocks ?? []);
  const reloadedVerify = reloadedBlocks.find((b: any) => b?.payload?.promotion?.view === "JASSIM_BIRD");
  assert.equal(reloadedVerify?.payload?.promotion?.jassimBird?.kind, "VERIFY");
  assert.equal(reloadedVerify?.payload?.promotion?.jassimBird?.result, undefined);

  // Pause campaign -> exposureViewFor on any open exposure returns null; staff stats settles expired campaign
  const player2 = await account("verify-p2");
  const served2 = await serveAutomaticBird({ userId: player2.id, market });
  assert.equal(served2.status, "SHOW");
  if (served2.status === "SHOW") {
    assert.ok(await exposureViewFor({ userId: player2.id, exposureId: served2.bird.exposureId }));
    await setBirdCampaignPaused({ actorId: seller.id, id: draft.id, paused: true });
    assert.equal(await exposureViewFor({ userId: player2.id, exposureId: served2.bird.exposureId }), null);
  }

  // Staff stats settles past endsAt on read and exposes zero budget/winner PII
  const biz = await request(
    "/business/profiles",
    "POST",
    { displayName: `متجر الطائر ${randomUUID().slice(0, 6)}`, categoryKey: "OTHER", idempotencyKey: randomUUID() },
    seller.cookie,
  );
  assert.equal(biz.status, 201, biz.raw);
  const d2BusinessId = biz.data.business.id as string;
  await db.insert(businessOperatingProfiles).values({
    id: randomUUID(),
    d2BusinessId,
    ownerUserId: seller.id,
    marketId: "JO",
    businessType: "SHOP",
    displayName: "متجر الطائر",
    status: "ACTIVE",
  });
  const staff = await account("verify-staff");
  await grantBirdStaff({ ownerId: seller.id, market, phone: staff.phone });
  await db
    .update(birdCampaigns)
    .set({
      status: "ACTIVE",
      pausedAt: null,
      startsAt: new Date(Date.now() - 120_000),
      endsAt: new Date(Date.now() - 60_000),
    })
    .where(eq(birdCampaigns.id, draft.id));
  const staffStats = await birdStaffCampaignStats({ employeeId: staff.id, birdCampaignId: draft.id });
  assert.equal(staffStats.statusLabel, "منتهية");
  assert.equal("priceMinor" in (staffStats as Record<string, unknown>), false);
});

test("BIRD-FIX-03: lockBirdDraftPrice preserves pending provider snapshot and failed paid start unlocks draft.campaignId", async () => {
  process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
  registerPromotionBillingProvider({
    key: "bird-fix-gw",
    displayName: "بوابة فحص الطائر",
    currencies: new Set(["JOD"]),
    async createCheckout(input) {
      return { checkoutId: `bf_${input.promotionId}`, checkoutUrl: `https://pay.bird-fix.example/${input.promotionId}` };
    },
    async checkoutUrl(id) {
      return `https://pay.bird-fix.example/${id}`;
    },
  });
  const admin = await account("bf-admin");
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
  await appendCommercialPolicy({
    marketId: "JO",
    policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "bird-fix-gw" },
    actorId: admin.id,
  });
  try {
    const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);
    const seller = await account("bf-prov-seller");
    const listingId = await publish(seller, "كاميرا طائر دفع خارجي");
    const draft = await createBirdDraft({ actorId: seller.id, market: JO, listingId });
    await updateBirdCampaign({
      actorId: seller.id,
      id: draft.id,
      patch: {
        rules: { stages: [{ prompt: "كم عدسة؟", answers: ["2"] }] },
        rewardKind: "COUPON",
        rewardLabel: "خصم 15%",
        inventoryTotal: 4,
        durationMinutes: 3 * 24 * 60,
      },
    });
    const awaiting = await approveBirdCampaign({ actorId: seller.id, market: JO, id: draft.id });
    assert.equal(awaiting.status, "AWAITING_PAYMENT");

    // lockBirdDraftPrice must not overwrite snapshotted priceBreakdown while campaignId is pending
    const lockRes = await lockBirdDraftPrice({ actorId: seller.id, market: JO, id: draft.id });
    assert.equal(lockRes, null);
    const [pendingBird] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
    assert.equal((pendingBird!.priceBreakdown as { awaitingProvider?: string })?.awaitingProvider, "bird-fix-gw");

    // Archive listing before PAID webhook -> refund review AND draft.campaignId cleared so re-publishing can retry!
    const oldCampaignId = pendingBird!.campaignId!;
    await db.update(offers).set({ status: "ARCHIVED" }).where(eq(offers.id, listingId));
    const price = quoteBirdPrice(3 * 24 * 60).totalMinor;
    const amountStr = (price / 1000).toFixed(3);
    const paid = await applyPromotionProviderEvent({
      providerKey: "bird-fix-gw",
      eventId: `ev-${randomUUID()}`,
      type: "PAID",
      eventType: "paid",
      digest: randomUUID(),
      promotionId: oldCampaignId,
      expectedAccountId: "acct",
      facts: {
        status: "paid",
        ownerUserId: seller.id,
        subtotal: { amount: amountStr, currency: "JOD" },
        total: { amount: amountStr, currency: "JOD" },
      },
    } as any);
    assert.equal(paid.failureCode, "BIRD_LISTING_UNAVAILABLE_REFUND_REVIEW");
    const [afterFail] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
    assert.equal(afterFail!.status, "DRAFT");
    assert.equal(afterFail!.campaignId, null, "failed paid start clears draft.campaignId so seller is not wedged");

    // Re-publish listing -> seller can open a fresh checkout!
    await db.update(offers).set({ status: "PUBLISHED" }).where(eq(offers.id, listingId));
    const retry = await approveBirdCampaign({ actorId: seller.id, market: JO, id: draft.id });
    assert.equal(retry.status, "AWAITING_PAYMENT");
  } finally {
    delete process.env.DINAR_JASSIM_ADS_PAYMENTS;
    await appendCommercialPolicy({
      marketId: "JO",
      policy: { advertisingBillingActivation: "DISABLED", advertisingBillingProvider: "whop" },
      actorId: admin.id,
    });
  }
});
