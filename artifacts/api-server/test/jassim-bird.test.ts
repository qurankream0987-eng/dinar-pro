/**
 * Jassim Bird («جاسم الطائر», 2026-12-16): a Jassim Ads campaign format.
 *
 * Disposable local PostgreSQL only. The fee moves in the existing SANDBOX ad wallet (commercial
 * ledger, test-only top-up): no provider is configured and no money moves. Prizes are handed over
 * by the merchant at redemption; nothing funds them.
 *
 *  JB-01 a draft priced 3 days + 1.5 hours shows 7 JOD before approval; an empty wallet refuses and
 *        charges nothing; after a sandbox top-up «موافق» charges once, even when approved twice at once.
 *  JB-02 the paid campaign is one canonical promotion_campaigns row, never listed as a placement campaign.
 *  JB-03 the automatic bird: visitors get 401; a signed-in user gets the bird with the sponsored label,
 *        the advertiser and a message built from the campaign; the accepted answer is never sent.
 *  JB-04 a wrong answer gets the fixed message, ends the bird and starts the 3-hour cooldown,
 *        which holds across a new request (refresh, another device); after 3 hours a bird may fly again.
 *  JB-05 an ignored bird expires after 60 seconds and the cooldown counts from that moment.
 *  JB-05b the tap opens the round with its own 60 seconds, once.
 *  JB-06 the manual exception: listing campaigns starts nothing; playing one neither bypasses nor resets
 *        the cooldown; an ad-free subscriber also gets the automatic bird (owner decision, Bird only).
 *  JB-07 a win is told only after the reward is committed; the Reward Pass carries a QR token and a
 *        short code; the stored row holds only their hashes.
 *  JB-08 concurrency: two correct answers for the last reward: exactly one WON, one SOLD_OUT, never 2 issued.
 *  JB-09 redemption: another merchant gets a generic not-found; the owner redeems once; a parallel and a
 *        later repeat get «already redeemed»; failures are throttled.
 *  JB-10 retried answer with the same idempotency key consumes nothing twice.
 *  JB-11 multi-question continues in one appearance; multi-stage ends it after each stage.
 *  JB-12 lifecycle edits: duration fixed after payment; winners never below issued; pause hides the bird;
 *        a question change bumps the rules version.
 *  JB-13 analytics: impression, wrong, win and redeem events are recorded once each; stats read them.
 *  JB-14 cash prize: merchant redemption marks it paid, the winner confirms; no provider state is reachable.
 *  JB-21 the database refuses an attempt whose result contradicts it: a wrong answer recorded as a win, a
 *        win without its reward, or a reward that does not exist.
 *  JB-22 the database refuses a cash confirmation time that contradicts the cash state.
 *  JB-23 the database refuses a reward or a shared contact whose merchant, campaign or winner is not the
 *        campaign's and the reward's own.
 *  JB-25 switching a prize to cash needs the amount in the same edit; an amount given for another
 *        prize kind is not kept, so it can never become the cash value later.
 *  JB-26 a round already on screen whose campaign's paid window has ended is not shown again: it ends
 *        as the merchant's (no cooldown) and another playable campaign is served in its place.
 *  JB-24 a stored policy version that sets no exchange rates has none: the sandbox reference rates apply
 *        only when no version is stored, so a locked charge never names a version that lacks its rate.
 *  JB-27 a stored policy version that fails validation never brings back the sandbox reference rates:
 *        a foreign wallet is refused until a valid version sets its rate.
 *  JB-28 a hint made only of spaces is left out, as an unused answer slot is; it is not an empty hint.
 *  JB-29 more winners on a sold-out campaign whose paid window has ended do not make it active again.
 *  JB-30 approving an already-paid campaign again reports its real state (paused stays paused) and
 *        charges nothing.
 *  JB-31 the database refuses an attempt that names another player's or another campaign's reward.
 *  JB-32 a special-price prize («المنتج بدينار بدل دينارين») is kept below the product's price and gives
 *        the winner alone one agreed price for one item of the campaign's product.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { adCreativeReviews, birdAttempts, birdCampaigns, birdEvents, birdExposures, birdRewardContacts, birdRewards, businessSubscriptions, commercialLedger, db, negotiations, offers, pool, promotionCampaigns, promotionProducts } from "@workspace/db";
import { orderableListing } from "../src/lib/direct-orders";
import { hasPaidPlan } from "../src/lib/business";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { getCommercialPolicy } from "../src/lib/commercial-policy";
import { birdFxRateFor } from "../src/lib/ads/bird-fx";
import { campaignResults } from "../src/lib/promotion-campaigns";
import {
  BIRD_ALREADY_REDEEMED,
  BIRD_COOLDOWN_MS,
  BIRD_WRONG_MESSAGE,
  approveBirdCampaign,
  birdCampaignStats,
  createBirdDraft,
  rewardCode,
  rewardToken,
  openBird,
  serveAutomaticBird,
  setBirdCampaignPaused,
  updateBirdCampaign,
  validateRules,
} from "../src/lib/ads/jassim-bird";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 55_570_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Jb-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `Bird ${label}`,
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
  return { id: c.data.user.id, cookie: c.cookie };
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
      unitPrice: "25",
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
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
async function topUp(actor: Actor, amountMinor: number) {
  const intent = await createTopupIntent({ userId: actor.id, market, amountMinor, idempotencyKey: `jb-${randomUUID()}` });
  const captured = await simulateTopupCapture({ userId: actor.id, market, topupId: intent.id });
  assert.equal(captured.credited, true);
}
const market = await marketFor({ actor: { activeMarketId: "JO" } });

/** A paid, active Bird campaign of `seller`, and every other Bird campaign paused, so serving is deterministic. */
async function liveCampaign(seller: Actor, patch: Parameters<typeof updateBirdCampaign>[0]["patch"], title = `منتج الطائر ${randomUUID().slice(0, 4)}`) {
  const listingId = await publish(seller, title);
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch });
  await topUp(seller, 20_000);
  const approved = await approveBirdCampaign({ actorId: seller.id, market, id: draft.id });
  assert.equal(approved.status, "ACTIVE", JSON.stringify(approved));
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(ne(birdCampaigns.id, draft.id), eq(birdCampaigns.status, "ACTIVE")));
  return draft.id;
}
const question = (prompt: string, answer: string) => ({ stages: [{ prompt, answers: [answer] }] });
/** Moves a user's cooldown clock back, as if the last bird ended long ago. */
async function clearCooldown(userId: string) {
  await db.execute(sql`update bird_exposures set shown_at = shown_at - interval '4 hours', expires_at = expires_at - interval '4 hours', ended_at = ended_at - interval '4 hours' where user_id = ${userId}`);
}

after(async () => {
  server.close();
  await pool.end();
});

const seller = await account("seller");
const playerA = await account("a");
const playerB = await account("b");

test("JB-01 price preview, empty wallet refusal, single charge under parallel approval", async () => {
  const listingId = await publish(seller, "سماعة جاسم الطائر");
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  const edited = await updateBirdCampaign({
    actorId: seller.id,
    id: draft.id,
    patch: { rules: question("ما لون السماعة في الصورة؟", "أسود"), rewardKind: "COUPON", rewardLabel: "خصم 20% على السماعة", inventoryTotal: 3, durationMinutes: 3 * 24 * 60 + 90 },
  });
  assert.equal(edited.priceMinor, null, "a draft stores no price; the card and approval compute it");
  const { birdMerchantCard } = await import("../src/lib/ads/jassim-bird");
  const card = await birdMerchantCard(edited, market);
  assert.equal(card.price.totalMinor, 7000);
  assert.equal(card.price.totalLabel, "7.000 د.أ");
  assert.equal(card.price.roundedUp, true);
  assert.equal(card.canApprove, false, "the empty wallet cannot pay yet");
  const ledgerBefore = await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, `bird-wallet:${draft.id}`));
  const refused = await approveBirdCampaign({ actorId: seller.id, market, id: draft.id });
  assert.equal(refused.status, "REFUSED");
  assert.equal((refused as any).code, "INSUFFICIENT");
  assert.equal(ledgerBefore.length, 0);
  assert.equal((await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.idempotencyKey, `bird-wallet:${draft.id}`))).length, 0);
  await topUp(seller, 10_000);
  const [first, second] = await Promise.all([
    approveBirdCampaign({ actorId: seller.id, market, id: draft.id }),
    approveBirdCampaign({ actorId: seller.id, market, id: draft.id }),
  ]);
  assert.equal(first.status, "ACTIVE");
  assert.equal(second.status, "ACTIVE");
  assert.equal([first, second].filter((r: any) => r.created).length, 1, "charged once");
  const entries = await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, `bird-wallet:${draft.id}`));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.amountMinor, 7000);
  assert.equal(entries[0]!.entryType, "PROMOTION_PURCHASE");
  const [account] = await db.execute(sql`select id from commercial_accounts where user_id = ${seller.id} and market_id = 'JO'`).then((r: any) => r.rows);
  const reconciled = await reconcileAccount(account.id);
  assert.equal(reconciled.matches, true, JSON.stringify(reconciled));
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(row!.status, "ACTIVE");
  assert.equal(row!.priceMinor, 7000);
  assert.equal(row!.endsAt!.getTime() - row!.startsAt!.getTime(), (3 * 24 * 60 + 90) * 60_000);
});

test("JB-02 the paid campaign is one canonical campaign row, not a placement campaign", async () => {
  const id = await liveCampaign(seller, { rules: question("كم عدد الألوان؟", "3"), rewardKind: "COUPON", rewardLabel: "كوبون 5 دنانير", inventoryTotal: 2 });
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, row!.campaignId!));
  assert.equal(campaign!.paymentProviderKey, "ADS_WALLET_SANDBOX");
  assert.equal(campaign!.status, "ACTIVE");
  const listed = await campaignResults(seller.id, market);
  assert.equal(listed.some((entry: any) => entry.id === campaign!.id || entry.campaignId === campaign!.id), false);
});

test("JB-03 the automatic bird: signed-in only, labelled, built from campaign data, no answer leaked", async () => {
  await liveCampaign(seller, { rules: question("ما اسم المتجر؟", "جاسم"), rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 5 });
  assert.equal((await request("/jassim-bird/current")).status, 401);
  const served = await request("/jassim-bird/current", "GET", undefined, playerA.cookie);
  assert.equal(served.status, 200, served.raw);
  assert.equal(served.data.status, "SHOW", served.raw);
  const bird = served.data.bird;
  assert.equal(bird.sponsoredLabel, "مُموَّل");
  assert.equal(bird.campaign.advertiser, "Bird seller");
  assert.match(bird.message, /بقي 5 من 5/);
  assert.match(bird.message, /لأول من يجيب/);
  assert.doesNotMatch(bird.message, /كل مشارك/);
  assert.equal(bird.question.prompt, "ما اسم المتجر؟");
  assert.equal(served.raw.includes("جاسم\"]"), false);
  assert.equal(JSON.stringify(bird).includes("answers"), false, "accepted answers never reach the player");
  const again = await request("/jassim-bird/current", "GET", undefined, playerA.cookie);
  assert.equal(again.data.bird.exposureId, bird.exposureId, "a refresh gets the same open bird, not a second one");
  const own = await request("/jassim-bird/current", "GET", undefined, seller.cookie);
  assert.notEqual(own.data.status === "SHOW" && own.data.bird.campaign.id, served.data.bird.campaign.id, "a merchant is never shown their own bird");
  await request(`/jassim-bird/exposures/${bird.exposureId}/dismiss`, "POST", {}, playerA.cookie);
});

test("JB-04 wrong answer: fixed message, bird ends, cooldown holds across requests, lifts after 3 hours", async () => {
  await clearCooldown(playerB.id);
  await liveCampaign(seller, { rules: question("ما لون الشعار؟", "أزرق"), rewardKind: "COUPON", rewardLabel: "خصم 15%", inventoryTotal: 4, maxAttempts: 2 });
  const served = await request("/jassim-bird/current", "GET", undefined, playerB.cookie);
  assert.equal(served.data.status, "SHOW", served.raw);
  const wrong = await request(`/jassim-bird/exposures/${served.data.bird.exposureId}/answer`, "POST", { answer: "أحمر", idempotencyKey: `k-${randomUUID()}` }, playerB.cookie);
  assert.equal(wrong.status, 200, wrong.raw);
  assert.equal(wrong.data.outcome, "WRONG");
  assert.equal(wrong.data.message, BIRD_WRONG_MESSAGE);
  assert.equal(wrong.data.attemptsLeft, 1);
  assert.ok(wrong.data.cooldownUntil);
  const until = new Date(wrong.data.cooldownUntil).getTime();
  assert.ok(Math.abs(until - (Date.now() + BIRD_COOLDOWN_MS)) < 60_000);
  const [exposure] = await db.select().from(birdExposures).where(eq(birdExposures.id, served.data.bird.exposureId));
  assert.equal(exposure!.endReason, "WRONG_ANSWER");
  const late = await request(`/jassim-bird/exposures/${served.data.bird.exposureId}/answer`, "POST", { answer: "أزرق", idempotencyKey: `k-${randomUUID()}` }, playerB.cookie);
  assert.equal(late.status, 409, "the ended bird takes no second answer");
  const refreshed = await request("/jassim-bird/current", "GET", undefined, playerB.cookie);
  assert.equal(refreshed.data.status, "NONE");
  assert.equal(refreshed.data.reason, "COOLDOWN");
  const parallel = await Promise.all([1, 2, 3].map(() => serveAutomaticBird({ userId: playerB.id, market })));
  assert.ok(parallel.every((r) => r.status === "NONE"), "no device skips the cooldown");
  await clearCooldown(playerB.id);
  const later = await request("/jassim-bird/current", "GET", undefined, playerB.cookie);
  assert.equal(later.data.status, "SHOW", later.raw);
  await request(`/jassim-bird/exposures/${later.data.bird.exposureId}/dismiss`, "POST", {}, playerB.cookie);
});

test("JB-05 an ignored bird expires after 60 seconds; the cooldown counts from the expiry", async () => {
  const player = await account("expiry");
  await liveCampaign(seller, { rules: question("سؤال؟", "نعم"), rewardKind: "DIGITAL", rewardLabel: "بطاقة رقمية", inventoryTotal: 3 });
  const t0 = new Date();
  const shown = await serveAutomaticBird({ userId: player.id, market, now: t0 });
  assert.equal(shown.status, "SHOW");
  const expiresAt = new Date((shown as any).bird.expiresAt).getTime();
  assert.equal(expiresAt - t0.getTime(), 60_000);
  // The time left is counted by the server's clock, so a page on a clock that differs counts from it.
  assert.equal((shown as any).bird.msLeft, 60_000);
  const before = await serveAutomaticBird({ userId: player.id, market, now: new Date(t0.getTime() + 30_000) });
  assert.equal(before.status, "SHOW", "still the same bird within 60 seconds");
  assert.equal((before as any).bird.msLeft, 30_000);
  const afterExpiry = await serveAutomaticBird({ userId: player.id, market, now: new Date(t0.getTime() + 61_000) });
  assert.equal(afterExpiry.status, "NONE");
  assert.equal((afterExpiry as any).reason, "COOLDOWN");
  assert.equal(new Date((afterExpiry as any).cooldownUntil).getTime(), expiresAt + BIRD_COOLDOWN_MS);
  assert.equal((afterExpiry as any).cooldownMsLeft, expiresAt + BIRD_COOLDOWN_MS - (t0.getTime() + 61_000));
  const [row] = await db.select().from(birdExposures).where(eq(birdExposures.id, (shown as any).bird.exposureId));
  assert.equal(row!.endReason, "EXPIRED");
  const nearlyThere = await serveAutomaticBird({ userId: player.id, market, now: new Date(expiresAt + BIRD_COOLDOWN_MS - 1000) });
  assert.equal(nearlyThere.status, "NONE");
  const freed = await serveAutomaticBird({ userId: player.id, market, now: new Date(expiresAt + BIRD_COOLDOWN_MS + 1000) });
  assert.equal(freed.status, "SHOW");
});

test("JB-05b the tap opens the flying bird with a full 60 seconds, once; a late or foreign tap opens nothing", async () => {
  const player = await account("tap");
  const other = await account("tap-other");
  await liveCampaign(seller, { rules: question("سؤال؟", "نعم"), rewardKind: "DIGITAL", rewardLabel: "بطاقة رقمية", inventoryTotal: 3 });
  const t0 = new Date();
  const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
  const { bird } = (await serveAutomaticBird({ userId: player.id, market, now: t0 })) as any;
  assert.equal(bird.opened, false);
  assert.equal(bird.invite, `${bird.campaign.advertiser} يحضّر لك مفاجأة!`);
  await assert.rejects(openBird({ userId: other.id, exposureId: bird.exposureId, now: at(10) }), (error: any) => error.status === 404);
  const opened = await openBird({ userId: player.id, exposureId: bird.exposureId, now: at(50) });
  assert.equal(opened!.opened, true);
  assert.equal(opened!.msLeft, 60_000);
  const again = await openBird({ userId: player.id, exposureId: bird.exposureId, now: at(80) });
  assert.equal(again!.msLeft, 30_000, "a second tap adds no time");
  const reloaded = (await serveAutomaticBird({ userId: player.id, market, now: at(100) })) as any;
  assert.equal(reloaded.bird.opened, true, "a reload shows the open round");
  assert.equal(await openBird({ userId: player.id, exposureId: bird.exposureId, now: at(111) }), null);
  const after = (await serveAutomaticBird({ userId: player.id, market, now: at(112) })) as any;
  assert.equal(new Date(after.cooldownUntil).getTime(), at(110).getTime() + BIRD_COOLDOWN_MS);
  // A tap in the very moment the bird appears still opens it.
  const quick = (await serveAutomaticBird({ userId: other.id, market, now: t0 })) as any;
  assert.equal((await openBird({ userId: other.id, exposureId: quick.bird.exposureId, now: t0 }))!.opened, true);
});

test("JB-06 manual discovery lists, starts nothing, keeps the cooldown; subscribers get the bird too", async () => {
  const player = await account("manual");
  const id = await liveCampaign(seller, { rules: question("ما المدينة؟", "عمان"), rewardKind: "PHYSICAL", rewardLabel: "كوب هدية", inventoryTotal: 2 });
  const listed = await request("/jassim-bird/campaigns", "GET", undefined, player.cookie);
  assert.equal(listed.status, 200, listed.raw);
  assert.ok(listed.data.campaigns.some((c: any) => c.id === id));
  assert.equal((await db.select().from(birdExposures).where(eq(birdExposures.userId, player.id))).length, 0, "listing starts nothing");
  const auto = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.equal(auto.data.status, "SHOW");
  await request(`/jassim-bird/exposures/${auto.data.bird.exposureId}/dismiss`, "POST", {}, player.cookie);
  const cooldownBefore = (await request("/jassim-bird/cooldown", "GET", undefined, player.cookie)).data.cooldownUntil;
  assert.ok(cooldownBefore);
  const played = await request(`/jassim-bird/campaigns/${id}/play`, "POST", {}, player.cookie);
  assert.equal(played.status, 200, played.raw);
  assert.equal(played.data.bird.mode, "MANUAL");
  const wrong = await request(`/jassim-bird/exposures/${played.data.bird.exposureId}/answer`, "POST", { answer: "إربد", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(wrong.data.outcome, "WRONG");
  assert.equal(wrong.data.cooldownUntil, null, "a manual round does not start or reset the cooldown");
  assert.equal((await request("/jassim-bird/cooldown", "GET", undefined, player.cookie)).data.cooldownUntil, cooldownBefore);
  assert.equal((await request("/jassim-bird/current", "GET", undefined, player.cookie)).data.reason, "COOLDOWN", "manual play does not bypass it");
  // Ad-free subscriber.
  const subscriber = await account("subscriber");
  const planId = `jb-pro-${randomUUID().slice(0, 6)}`;
  await db.insert(promotionProducts).values({
    id: planId, marketId: "JO", name: `JB Pro ${planId}`, placement: "NONE", productType: "DINAR_BUSINESS", planCode: "DINAR_PRO", priceMinor: 9_000,
    currencyCode: "JOD", durationDays: 30, chargingMode: "SUBSCRIPTION", businessEntitlements: ["AI_USAGE_BUSINESS_PRO"], enabled: false,
  } as any);
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId: subscriber.id, marketId: "JO", planId, planNameSnapshot: "Pro", priceMinorSnapshot: 9_000, currencyCodeSnapshot: "JOD",
    periodDaysSnapshot: 30, pricingVersionSnapshot: 1, entitlementsSnapshot: ["AI_USAGE_BUSINESS_PRO"], planCodeSnapshot: "DINAR_PRO",
    status: "ACTIVE", idempotencyKey: `jb-${randomUUID()}`, currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
  } as any);
  const subAuto = await request("/jassim-bird/current", "GET", undefined, subscriber.cookie);
  assert.equal(await hasPaidPlan(subscriber.id, "JO"), true, "the fixture is a real ad-free subscriber");
  assert.equal(subAuto.data.status, "SHOW", "owner decision: the automatic bird shows to subscribers too");
  const subList = await request("/jassim-bird/campaigns", "GET", undefined, subscriber.cookie);
  assert.ok(subList.data.campaigns.some((c: any) => c.id === id), "a subscriber who asks still gets the campaigns");
});

test("JB-07 a committed win gives a Reward Pass; only hashes are stored", async () => {
  const player = await account("winner");
  const id = await liveCampaign(seller, { rules: question("ما اسم المنتج؟", "سماعة"), rewardKind: "COUPON", rewardLabel: "خصم 25%", inventoryTotal: 2 });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.equal(shown.data.bird.campaign.id, id);
  assert.equal((await request("/jassim-bird/rewards", "GET", undefined, player.cookie)).data.rewards.length, 0, "no QR before a win");
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "  السماعة ", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.id, won.data.rewardId));
  assert.equal(reward!.status, "ISSUED", "the reward row exists when the win is announced");
  const pass = (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, player.cookie)).data.reward;
  assert.equal(pass.qrPayload, `JASSIM-BIRD:${rewardToken(reward!.id)}`);
  assert.match(pass.code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.notEqual(reward!.tokenHash, rewardToken(reward!.id));
  assert.equal(JSON.stringify(reward).includes(rewardToken(reward!.id)), false);
  assert.equal(JSON.stringify(reward).includes(rewardCode(reward!.id).replace("-", "")), false);
  assert.equal((await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, playerA.cookie)).status, 404, "another user cannot open the pass");
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.equal(campaign!.issuedCount, 1);
});

test("JB-08 the last reward goes to exactly one of two simultaneous correct answers", async () => {
  const one = await account("race-1");
  const two = await account("race-2");
  const id = await liveCampaign(seller, { rules: question("كم ثمنها؟", "25"), rewardKind: "PHYSICAL", rewardLabel: "حقيبة", inventoryTotal: 1 });
  const [a, b] = await Promise.all([request("/jassim-bird/current", "GET", undefined, one.cookie), request("/jassim-bird/current", "GET", undefined, two.cookie)]);
  assert.equal(a.data.bird.campaign.id, id);
  assert.equal(b.data.bird.campaign.id, id);
  const [ra, rb] = await Promise.all([
    request(`/jassim-bird/exposures/${a.data.bird.exposureId}/answer`, "POST", { answer: "٢٥", idempotencyKey: `k-${randomUUID()}` }, one.cookie),
    request(`/jassim-bird/exposures/${b.data.bird.exposureId}/answer`, "POST", { answer: "25", idempotencyKey: `k-${randomUUID()}` }, two.cookie),
  ]);
  const outcomes = [ra.data.outcome, rb.data.outcome].sort();
  assert.deepEqual(outcomes, ["SOLD_OUT", "WON"], `${ra.raw} ${rb.raw}`);
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.equal(campaign!.issuedCount, 1);
  assert.equal(campaign!.status, "EXHAUSTED");
  assert.equal((await db.select().from(birdRewards).where(eq(birdRewards.birdCampaignId, id))).length, 1);
  const lister = await account("race-3");
  const list = await request("/jassim-bird/campaigns", "GET", undefined, lister.cookie);
  assert.equal(list.data.campaigns.some((c: any) => c.id === id), false, "a sold-out campaign is not offered");
});

test("JB-09 redemption: owner only, once, parallel repeats refused, failures throttled", async () => {
  const player = await account("redeem");
  const otherMerchant = await account("other-merchant");
  await liveCampaign(seller, { rules: question("ما الجائزة؟", "كوب"), rewardKind: "COUPON", rewardLabel: "كوبون شاي", inventoryTotal: 3 });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "كوب", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON");
  const pass = (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, player.cookie)).data.reward;
  const foreign = await request("/jassim-bird/merchant/redeem", "POST", { token: pass.qrPayload }, otherMerchant.cookie);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.data.code, "UNKNOWN_REWARD");
  const verified = await request("/jassim-bird/merchant/verify", "POST", { code: pass.code.toLowerCase() }, seller.cookie);
  assert.equal(verified.status, 200, verified.raw);
  assert.equal(verified.data.check.canRedeem, true);
  const [x, y] = await Promise.all([
    request("/jassim-bird/merchant/redeem", "POST", { token: pass.qrPayload }, seller.cookie),
    request("/jassim-bird/merchant/redeem", "POST", { code: pass.code }, seller.cookie),
  ]);
  assert.deepEqual([x.data.result.redeemed, y.data.result.redeemed].sort(), [false, true]);
  const repeat = [x, y].find((r) => !r.data.result.redeemed)!;
  assert.equal(repeat.data.result.message, BIRD_ALREADY_REDEEMED);
  const later = await request("/jassim-bird/merchant/redeem", "POST", { code: pass.code }, seller.cookie);
  assert.equal(later.data.result.redeemed, false);
  assert.equal(later.data.result.message, BIRD_ALREADY_REDEEMED);
  const [row] = await db.select().from(birdRewards).where(eq(birdRewards.id, won.data.rewardId));
  assert.equal(row!.status, "REDEEMED");
  assert.equal(row!.redeemedBy, seller.id);
  const after = (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, player.cookie)).data.reward;
  assert.equal(after.qrPayload, null, "a redeemed pass no longer shows its QR");
  let last = 0;
  for (let i = 0; i < 11; i += 1) last = (await request("/jassim-bird/merchant/verify", "POST", { code: "ZZZZZ-ZZZZZ" }, otherMerchant.cookie)).status;
  assert.equal(last, 429);
});

test("JB-10 a retried answer with the same key consumes nothing twice", async () => {
  const player = await account("retry");
  const id = await liveCampaign(seller, { rules: question("ما الرقم؟", "7"), rewardKind: "COUPON", rewardLabel: "كوبون", inventoryTotal: 5, maxAttempts: 3 });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const key = `k-${randomUUID()}`;
  const [one, two] = await Promise.all([
    request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "8", idempotencyKey: key }, player.cookie),
    request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "8", idempotencyKey: key }, player.cookie),
  ]);
  const ok = [one, two].filter((r) => r.status === 200);
  assert.ok(ok.length >= 1);
  for (const r of ok) assert.equal(r.data.outcome, "WRONG");
  const [participation] = await db.execute(sql`select attempts_used from bird_participations where bird_campaign_id = ${id} and user_id = ${player.id}`).then((r: any) => r.rows);
  assert.equal(Number(participation.attempts_used), 1);
});

test("JB-11 multi-question continues in one appearance; multi-stage ends it per stage", async () => {
  const player = await account("multi");
  await liveCampaign(seller, {
    mechanic: "MULTI_QUESTION",
    rules: { stages: [{ prompt: "السؤال الأول؟", answers: ["واحد"] }, { prompt: "السؤال الثاني؟", answers: ["اثنان"] }] },
    rewardKind: "COUPON",
    rewardLabel: "خصم",
    inventoryTotal: 3,
  });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const next = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "واحد", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(next.data.outcome, "NEXT_QUESTION", next.raw);
  assert.equal(next.data.bird.question.prompt, "السؤال الثاني؟");
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "اثنان", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  const stagePlayer = await account("stage");
  await liveCampaign(seller, {
    mechanic: "MULTI_STAGE",
    rules: { stages: [{ prompt: "المرحلة الأولى؟", answers: ["أ"], hint: "حرف" }, { prompt: "المرحلة الثانية؟", answers: ["ب"] }] },
    rewardKind: "COUPON",
    rewardLabel: "خصم مراحل",
    inventoryTotal: 3,
  });
  const s1 = await request("/jassim-bird/current", "GET", undefined, stagePlayer.cookie);
  assert.equal(s1.data.bird.question.hint, "حرف");
  const done1 = await request(`/jassim-bird/exposures/${s1.data.bird.exposureId}/answer`, "POST", { answer: "أ", idempotencyKey: `k-${randomUUID()}` }, stagePlayer.cookie);
  assert.equal(done1.data.outcome, "STAGE_COMPLETE");
  assert.ok(done1.data.cooldownUntil, "a stage ends the appearance and the cooldown applies");
  await clearCooldown(stagePlayer.id);
  const s2 = await request("/jassim-bird/current", "GET", undefined, stagePlayer.cookie);
  assert.equal(s2.data.bird.question.prompt, "المرحلة الثانية؟");
});

test("JB-12 lifecycle edits keep the paid window, never drop below issued, pause hides, rules version bumps", async () => {
  const player = await account("edit");
  const id = await liveCampaign(seller, { rules: question("قديم؟", "نعم"), rewardKind: "COUPON", rewardLabel: "قديم", inventoryTotal: 2 });
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id, patch: { durationMinutes: 5 * 24 * 60 } }), /ثابتة/);
  await assert.rejects(updateBirdCampaign({ actorId: playerA.id, id, patch: { rewardLabel: "سرقة" } }), /غير موجودة/);
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "نعم", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id, patch: { inventoryTotal: 0 } }), /1 إلى 100000/);
  const edited = await updateBirdCampaign({ actorId: seller.id, id, patch: { rules: question("جديد؟", "لا"), inventoryTotal: 4 } });
  assert.equal(edited.rulesVersion, 2);
  await setBirdCampaignPaused({ actorId: seller.id, id, paused: true });
  const viewer = await account("paused-viewer");
  const none = await request("/jassim-bird/current", "GET", undefined, viewer.cookie);
  assert.equal(none.data.status, "NONE");
  assert.equal(none.data.reason, "NO_CAMPAIGN");
  await setBirdCampaignPaused({ actorId: seller.id, id, paused: false });
  const back = await request("/jassim-bird/current", "GET", undefined, viewer.cookie);
  assert.equal(back.data.bird.question.prompt, "جديد؟");
});

test("JB-13 analytics are recorded once per event and read back as stats", async () => {
  const p1 = await account("stats-1");
  const p2 = await account("stats-2");
  const id = await liveCampaign(seller, { rules: question("ما الاسم؟", "دينار"), rewardKind: "COUPON", rewardLabel: "خصم", inventoryTotal: 5 });
  const s1 = await request("/jassim-bird/current", "GET", undefined, p1.cookie);
  await request("/jassim-bird/current", "GET", undefined, p1.cookie);
  await request(`/jassim-bird/exposures/${s1.data.bird.exposureId}/answer`, "POST", { answer: "خطأ", idempotencyKey: `k-${randomUUID()}` }, p1.cookie);
  const s2 = await request("/jassim-bird/current", "GET", undefined, p2.cookie);
  const won = await request(`/jassim-bird/exposures/${s2.data.bird.exposureId}/answer`, "POST", { answer: "دينار", idempotencyKey: `k-${randomUUID()}` }, p2.cookie);
  const pass = (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, p2.cookie)).data.reward;
  await request("/jassim-bird/merchant/redeem", "POST", { code: pass.code }, seller.cookie);
  const stats = await birdCampaignStats(seller.id, id);
  assert.equal(stats.impressions, 2, "a refresh is not a second impression");
  assert.equal(stats.uniqueViewers, 2);
  assert.equal(stats.wrongAnswers, 1);
  assert.equal(stats.correctAnswers, 1);
  assert.equal(stats.winners, 1);
  assert.equal(stats.redeemed, 1);
  assert.equal(stats.remaining, 4);
  const traffic = await db.select({ t: birdEvents.trafficClass }).from(birdEvents).where(eq(birdEvents.birdCampaignId, id));
  assert.ok(traffic.length > 0);
  const live = await request(`/jassim-bird/merchant/campaigns/${id}`, "GET", undefined, seller.cookie);
  assert.equal(live.data.stats.redeemed, 1);
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}`, "GET", undefined, p1.cookie)).status, 404);
});

test("JB-14 cash prize: merchant marks paid at redemption, the winner confirms; no provider state", async () => {
  const player = await account("cash");
  await liveCampaign(seller, { rules: question("نقدي؟", "نعم"), rewardKind: "CASH", rewardLabel: "جائزة نقدية", rewardValueMinor: 5000, inventoryTotal: 1 });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.match(shown.data.bird.rewardLabel, /5\.000 د\.أ نقدًا من المتجر/);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "نعم", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  const ledgerBefore = (await db.select().from(commercialLedger)).length;
  const early = await request(`/jassim-bird/rewards/${won.data.rewardId}/confirm-cash`, "POST", {}, player.cookie);
  assert.equal(early.status, 409);
  const pass = (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, player.cookie)).data.reward;
  const redeemed = await request("/jassim-bird/merchant/redeem", "POST", { code: pass.code }, seller.cookie);
  assert.equal(redeemed.data.result.redeemed, true);
  const confirmed = await request(`/jassim-bird/rewards/${won.data.rewardId}/confirm-cash`, "POST", {}, player.cookie);
  assert.equal(confirmed.status, 200, confirmed.raw);
  assert.equal(confirmed.data.reward.cashState, "USER_CONFIRMED");
  const providerVerified = await db.select().from(birdRewards).where(eq(birdRewards.cashState, "PROVIDER_VERIFIED"));
  assert.equal(providerVerified.length, 0);
  assert.equal((await db.select().from(commercialLedger)).length, ledgerBefore, "no wallet or ledger moved for the prize");
});

test("JB-15 a round already on screen awards nothing once its listing is unpublished or stopped by review", async () => {
  for (const stop of ["UNPUBLISHED", "REVIEW_REJECTED"] as const) {
    const player = await account(`stop-${stop.toLowerCase()}`);
    const id = await liveCampaign(seller, { rules: question("ما لون الغطاء؟", "فضي"), rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 3 });
    const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
    const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
    assert.equal(shown.data.bird?.campaign?.id, id, shown.raw);
    if (stop === "UNPUBLISHED") await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, campaign!.listingId));
    else
      await db
        .insert(adCreativeReviews)
        .values({ listingId: campaign!.listingId, state: "REJECTED" })
        .onConflictDoUpdate({ target: adCreativeReviews.listingId, set: { state: "REJECTED" } });
    const answered = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "فضي", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
    assert.equal(answered.status, 409, answered.raw);
    assert.equal(answered.data?.code ?? answered.data?.error?.code, "LISTING_UNAVAILABLE", answered.raw);
    assert.equal((await db.select().from(birdRewards).where(eq(birdRewards.birdCampaignId, id))).length, 0, `${stop}: no reward row`);
    const [after] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
    assert.equal(after!.issuedCount, 0, `${stop}: nothing counted as issued`);
    const [round] = await db.select().from(birdExposures).where(eq(birdExposures.id, shown.data.bird.exposureId));
    assert.equal(round!.endReason, "CAMPAIGN_ENDED", `${stop}: the round ends as the merchant's`);
  }
});

test("JB-16 clearing a cash prize's amount is refused cleanly and the stored amount stays", async () => {
  const listingId = await publish(seller, `منتج نقدي ${randomUUID().slice(0, 4)}`);
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rules: question("سؤال؟", "نعم"), rewardKind: "CASH", rewardLabel: "5 دنانير نقدًا", rewardValueMinor: 5_000, inventoryTotal: 2 } });
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardValueMinor: null } }), (error: any) => error?.code === "CASH_VALUE");
  const [cash] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(cash!.rewardValueMinor, 5_000, "the stored amount is untouched");
});

test("JB-17 «الكل يربح» refuses extra questions instead of dropping them, on new rules and on a mechanic switch", async () => {
  const multi = await createBirdDraft({ actorId: seller.id, market, listingId: await publish(seller, `منتج الأسئلة ${randomUUID().slice(0, 4)}`) });
  const three = { stages: [1, 2, 3].map((n) => ({ prompt: `سؤال ${n}؟`, answers: [`جواب${n}`] })) };
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: multi.id, patch: { mechanic: "EVERYONE_WINS", rules: three } }), (error: any) => error?.code === "TOO_MANY_QUESTIONS");
  await updateBirdCampaign({ actorId: seller.id, id: multi.id, patch: { mechanic: "MULTI_QUESTION", rules: three } });
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: multi.id, patch: { mechanic: "EVERYONE_WINS" } }), (error: any) => error?.code === "TOO_MANY_QUESTIONS");
  const [kept] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, multi.id));
  assert.equal(kept!.mechanic, "MULTI_QUESTION");
  assert.equal((kept!.rules as { stages: unknown[] }).stages.length, 3, "no question is dropped");
  const one = await updateBirdCampaign({ actorId: seller.id, id: multi.id, patch: { mechanic: "EVERYONE_WINS", rules: question("سؤال واحد؟", "نعم") } });
  assert.equal(one.mechanic, "EVERYONE_WINS", "a single optional question is still accepted");
});

test("JB-18 clearing the winners count of a live limited campaign is refused cleanly; a draft may leave it for later", async () => {
  const liveId = await liveCampaign(seller, { rules: question("سؤال؟", "نعم"), rewardKind: "DIGITAL", rewardLabel: "بطاقة رقمية", inventoryTotal: 3 });
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: liveId, patch: { inventoryTotal: null } }), (error: any) => error?.code === "WINNERS_INVALID");
  const [live] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, liveId));
  assert.equal(live!.inventoryTotal, 3);
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId: await publish(seller, `منتج المسودة ${randomUUID().slice(0, 4)}`) });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { inventoryTotal: 4 } });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { inventoryTotal: null } });
  const [kept] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(kept!.inventoryTotal, null);
});

test("JB-19 the database refuses a cash reward without a positive amount and a currency, as it does a cash campaign", async () => {
  const id = await liveCampaign(seller, { rules: question("نقد؟", "نعم"), rewardKind: "CASH", rewardLabel: "جائزة نقدية", rewardValueMinor: 3_000, inventoryTotal: 2 });
  const player = await account("cash-row");
  const base = { birdCampaignId: id, userId: player.id, sellerId: seller.id, kind: "CASH", label: "جائزة نقدية", status: "ISSUED", expiresAt: new Date(Date.now() + 86_400_000) };
  const fresh = () => ({ id: randomUUID(), tokenHash: randomUUID(), codeHash: randomUUID() });
  const refusedByCheck = (error: any) => [error?.constraint, error?.cause?.constraint].includes("bird_rewards_cash_value_valid");
  for (const bad of [{ valueMinor: null, currency: "JOD" }, { valueMinor: 3_000, currency: null }, { valueMinor: 0, currency: "JOD" }])
    await assert.rejects(db.insert(birdRewards).values({ ...base, ...bad, ...fresh() }), refusedByCheck, JSON.stringify(bad));
  await db.insert(birdRewards).values({ ...base, valueMinor: 3_000, currency: "JOD", ...fresh() });
  const [row] = await db.select().from(birdRewards).where(and(eq(birdRewards.birdCampaignId, id), eq(birdRewards.userId, player.id)));
  assert.equal(row!.valueMinor, 3_000);
});

test("JB-20 the database refuses unlimited prizes without a prize kind, as it does with the wrong kind", async () => {
  const listingId = await publish(seller, `منتج غير محدود ${randomUUID().slice(0, 4)}`);
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  const refusedByCheck = (error: any) => [error?.constraint, error?.cause?.constraint].includes("bird_campaigns_unlimited_valid");
  const unlimited = { mechanic: "EVERYONE_WINS", unlimited: true, inventoryTotal: null };
  await assert.rejects(db.update(birdCampaigns).set({ ...unlimited, rewardKind: null } as any).where(eq(birdCampaigns.id, draft.id)), refusedByCheck, "no prize kind");
  await assert.rejects(db.update(birdCampaigns).set({ ...unlimited, rewardKind: "PHYSICAL" } as any).where(eq(birdCampaigns.id, draft.id)), refusedByCheck, "a physical prize");
  await db.update(birdCampaigns).set({ ...unlimited, rewardKind: "COUPON" } as any).where(eq(birdCampaigns.id, draft.id));
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(row!.unlimited, true);
});

/** True when the error is the database refusing the write by `constraint`. */
const refusedBy = (constraint: string) => (error: any) => [error?.constraint, error?.cause?.constraint].includes(constraint);

test("JB-21 the database refuses an attempt whose result contradicts it", async () => {
  const player = await account("attempt-row");
  await liveCampaign(seller, { rules: question("ما اللون؟", "أحمر"), rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 3 });
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "أحمر", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  const [attempt] = await db.select().from(birdAttempts).where(eq(birdAttempts.rewardId, won.data.rewardId));
  assert.ok(attempt, "the winning attempt names its reward");
  const copy = (patch: Record<string, unknown>) => ({ ...attempt!, id: randomUUID(), idempotencyKey: `k-${randomUUID()}`, ...patch });
  await assert.rejects(db.insert(birdAttempts).values(copy({ correct: false })), refusedBy("bird_attempts_result_valid"), "a wrong answer recorded as a win");
  await assert.rejects(db.insert(birdAttempts).values(copy({ outcome: "WRONG" })), refusedBy("bird_attempts_result_valid"), "a correct answer recorded as wrong");
  await assert.rejects(db.insert(birdAttempts).values(copy({ rewardId: null })), refusedBy("bird_attempts_result_valid"), "a win without its reward");
  await assert.rejects(db.insert(birdAttempts).values(copy({ outcome: "SOLD_OUT" })), refusedBy("bird_attempts_result_valid"), "a sold-out answer holding a reward");
  await assert.rejects(db.insert(birdAttempts).values(copy({ rewardId: randomUUID() })), refusedBy("bird_attempts_reward_fk"), "a reward that does not exist");
  await db.insert(birdAttempts).values(copy({ outcome: "SOLD_OUT", rewardId: null }));
});

test("JB-22 the database refuses a cash confirmation time that contradicts the cash state", async () => {
  const id = await liveCampaign(seller, { rules: question("نقد؟", "نعم"), rewardKind: "CASH", rewardLabel: "جائزة نقدية", rewardValueMinor: 2_000, inventoryTotal: 5 });
  const base = { birdCampaignId: id, sellerId: seller.id, kind: "CASH", label: "جائزة نقدية", valueMinor: 2_000, currency: "JOD", status: "ISSUED", expiresAt: new Date(Date.now() + 86_400_000) };
  const fresh = async () => ({ id: randomUUID(), userId: (await account("cash-time")).id, tokenHash: randomUUID(), codeHash: randomUUID() });
  const at = new Date();
  for (const bad of [
    { cashState: "USER_CONFIRMED", cashUserConfirmedAt: null },
    { cashState: "NONE", cashUserConfirmedAt: at },
    { cashState: "MERCHANT_MARKED_PAID", cashUserConfirmedAt: at },
  ])
    await assert.rejects(db.insert(birdRewards).values({ ...base, ...bad, ...(await fresh()) } as any), refusedBy("bird_rewards_cash_confirmed_valid"), JSON.stringify(bad));
  await db.insert(birdRewards).values({ ...base, cashState: "USER_CONFIRMED", cashUserConfirmedAt: at, ...(await fresh()) } as any);
  await db.insert(birdRewards).values({ ...base, cashState: "MERCHANT_MARKED_PAID", cashUserConfirmedAt: null, ...(await fresh()) } as any);
});

test("JB-23 the database refuses a reward or a contact that is not the campaign's and the reward's own", async () => {
  const id = await liveCampaign(seller, { rules: question("هدية؟", "نعم"), rewardKind: "PHYSICAL", rewardLabel: "هدية", inventoryTotal: 5 });
  const winner = await account("tie-row");
  const reward = { birdCampaignId: id, userId: winner.id, kind: "PHYSICAL", label: "هدية", status: "ISSUED", expiresAt: new Date(Date.now() + 86_400_000) };
  const fresh = () => ({ id: randomUUID(), tokenHash: randomUUID(), codeHash: randomUUID() });
  await assert.rejects(db.insert(birdRewards).values({ ...reward, sellerId: playerA.id, ...fresh() }), refusedBy("bird_rewards_campaign_seller_fk"), "another merchant on the reward");
  const own = fresh();
  await db.insert(birdRewards).values({ ...reward, sellerId: seller.id, ...own });
  const contact = { rewardId: own.id, birdCampaignId: id, sellerId: seller.id, userId: winner.id, phone: "+962790000000", consentVersion: 1, sharedAt: new Date() };
  for (const bad of [{ sellerId: playerA.id }, { userId: playerB.id }])
    await assert.rejects(db.insert(birdRewardContacts).values({ ...contact, ...bad }), refusedBy("bird_reward_contacts_reward_fk"), JSON.stringify(bad));
  const other = await createBirdDraft({ actorId: seller.id, market, listingId: await publish(seller, `منتج آخر ${randomUUID().slice(0, 4)}`) });
  await assert.rejects(db.insert(birdRewardContacts).values({ ...contact, birdCampaignId: other.id }), refusedBy("bird_reward_contacts_reward_fk"), "another campaign on the contact");
  await db.insert(birdRewardContacts).values(contact);
});

test("JB-24 a stored policy version that sets no exchange rates has none", async () => {
  const stub = (rows: unknown[]) => {
    const chain: any = { select: () => chain, from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => rows };
    return chain;
  };
  const stored = (policy: object) => [{ marketId: "XX", version: 9, policy, effectiveFrom: new Date(0) }];
  const bare = await getCommercialPolicy("XX", stub(stored({ welcomeSponsoredSlots: 2 })));
  assert.equal(bare.version, 9);
  assert.deepEqual(bare.birdExchangeRates, [], "a version without rates inherits none");
  assert.equal(birdFxRateFor(bare, "KWD"), null, "so a KWD wallet is refused, never charged at a rate version 9 does not hold");
  const withRates = await getCommercialPolicy("XX", stub(stored({ birdExchangeRates: [{ currencyCode: "KWD", perJod: "0.4400" }] })));
  assert.deepEqual(birdFxRateFor(withRates, "KWD"), { currencyCode: "KWD", perJod: "0.4400", policyVersion: 9 });
  const none = await getCommercialPolicy("XX", stub([]));
  assert.equal(none.version, 0);
  assert.ok(birdFxRateFor(none, "KWD"), "with no stored version the sandbox reference rates still apply");
});

test("JB-25 switching a prize to cash needs its amount in the same edit; an amount for another kind is not kept", async () => {
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId: await publish(seller, `منتج نقدي لاحقًا ${randomUUID().slice(0, 4)}`) });
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardKind: "COUPON", rewardLabel: "خصم", rewardValueMinor: 500 } });
  const [coupon] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(coupon!.rewardValueMinor, null, "an amount on a coupon is not stored");
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardKind: "CASH" } }), (error: any) => error?.code === "CASH_VALUE");
  // A row already holding a stale amount (written before this rule) is not reused either.
  await db.update(birdCampaigns).set({ rewardValueMinor: 500 } as any).where(eq(birdCampaigns.id, draft.id));
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardKind: "CASH" } }), (error: any) => error?.code === "CASH_VALUE", "a stored amount from another kind");
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardKind: "CASH", rewardValueMinor: 2_000 } });
  const [cash] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(cash!.rewardValueMinor, 2_000);
  await updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardLabel: "جائزة نقدية" } });
  const [kept] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(kept!.rewardValueMinor, 2_000, "a later edit of a cash prize keeps its amount");
});

test("JB-26 a round on screen whose campaign has ended is not shown again; another campaign is served instead", async () => {
  const player = await account("ended-round");
  const other = await liveCampaign(seller, { rules: question("سؤال آخر؟", "نعم"), rewardKind: "DIGITAL", rewardLabel: "بطاقة", inventoryTotal: 3 });
  const ending = await liveCampaign(seller, { rules: question("ما لون العلبة؟", "أحمر"), rewardKind: "DIGITAL", rewardLabel: "بطاقة", inventoryTotal: 3 });
  const t0 = new Date();
  const shown = await serveAutomaticBird({ userId: player.id, market, now: t0 });
  assert.equal((shown as any).bird?.campaign?.id, ending, JSON.stringify(shown));
  // The paid window ends while the round is still on screen; the other campaign is live again.
  await db.update(birdCampaigns).set({ endsAt: new Date(t0.getTime() + 10_000) }).where(eq(birdCampaigns.id, ending));
  await db.update(birdCampaigns).set({ status: "ACTIVE" }).where(eq(birdCampaigns.id, other));
  const later = await serveAutomaticBird({ userId: player.id, market, now: new Date(t0.getTime() + 20_000) });
  assert.equal(later.status, "SHOW", JSON.stringify(later));
  assert.equal((later as any).bird.campaign.id, other, "the ended campaign is never offered as playable");
  const [round] = await db.select().from(birdExposures).where(eq(birdExposures.id, (shown as any).bird.exposureId));
  assert.equal(round!.endReason, "CAMPAIGN_ENDED", "the ended round is the merchant's, so it starts no cooldown");
});

test("JB-27 a stored policy version that fails validation never brings back the sandbox reference rates", async () => {
  const stub = (rows: unknown[]) => {
    const chain: any = { select: () => chain, from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => rows };
    return chain;
  };
  // A JOD rate is refused by the schema, so this stored version fails validation as a whole.
  const invalid = [{ marketId: "XX", version: 11, policy: { birdExchangeRates: [{ currencyCode: "JOD", perJod: "1" }] }, effectiveFrom: new Date(0) }];
  const policy = await getCommercialPolicy("XX", stub(invalid));
  assert.deepEqual(policy.birdExchangeRates, [], "an invalid stored version holds no exchange rates");
  assert.equal(birdFxRateFor(policy, "KWD"), null, "so a KWD wallet is refused, never charged at an unconfirmed sandbox rate");
});

test("JB-28 a hint made only of spaces is left out; the question still saves", () => {
  const rules = validateRules("SINGLE_QUESTION", { stages: [{ prompt: "ما لون السماء؟", answers: ["أزرق"], hint: "   " }] });
  assert.equal(rules.stages[0]!.hint, undefined, "a blank hint is dropped, not refused as empty");
  const kept = validateRules("SINGLE_QUESTION", { stages: [{ prompt: "ما لون السماء؟", answers: ["أزرق"], hint: "  لون البحر  " }] });
  assert.equal(kept.stages[0]!.hint, "لون البحر");
});

test("JB-29 more winners on a sold-out campaign whose paid window has ended do not make it active again", async () => {
  const id = await liveCampaign(seller, { rules: question("ما الشكل؟", "دائرة"), rewardKind: "DIGITAL", rewardLabel: "بطاقة", inventoryTotal: 3 });
  const hourAgo = new Date(Date.now() - 3_600_000);
  await db.update(birdCampaigns).set({ status: "EXHAUSTED", issuedCount: 3, startsAt: new Date(hourAgo.getTime() - 3_600_000), endsAt: hourAgo }).where(eq(birdCampaigns.id, id));
  const after = await updateBirdCampaign({ actorId: seller.id, id, patch: { inventoryTotal: 5 } }).catch((error) => error);
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.notEqual(row!.status, "ACTIVE", `an ended paid window is never revived by more stock (${JSON.stringify(after?.status ?? after?.code)})`);
});

test("JB-30 approving an already-paid campaign again reports its real state and charges nothing", async () => {
  const id = await liveCampaign(seller, { rules: question("ما الطعم؟", "حلو"), rewardKind: "DIGITAL", rewardLabel: "بطاقة", inventoryTotal: 3 });
  await setBirdCampaignPaused({ actorId: seller.id, id, paused: true });
  const before = await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, `bird-wallet:${id}`));
  const again = await approveBirdCampaign({ actorId: seller.id, market, id });
  assert.equal(again.status, "PAUSED", "a paused campaign is not reported as active");
  assert.equal((again as any).created, false);
  const after = await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, `bird-wallet:${id}`));
  assert.equal(after.length, before.length, "a repeat charges nothing");
});

test("JB-31 the database refuses an attempt that names another player's or another campaign's reward", async () => {
  const player = await account("attempt-owner");
  const other = await account("attempt-other");
  const id = await liveCampaign(seller, { rules: question("ما الحيوان؟", "قطة"), rewardKind: "COUPON", rewardLabel: "خصم 5%", inventoryTotal: 3 });
  const elsewhere = await liveCampaign(seller, { rules: question("ما الفاكهة؟", "تفاح"), rewardKind: "COUPON", rewardLabel: "خصم 5%", inventoryTotal: 3 });
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(eq(birdCampaigns.id, elsewhere));
  await db.update(birdCampaigns).set({ status: "ACTIVE" }).where(eq(birdCampaigns.id, id));
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "قطة", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  const [attempt] = await db.select().from(birdAttempts).where(eq(birdAttempts.rewardId, won.data.rewardId));
  assert.ok(attempt);
  const copy = (patch: Record<string, unknown>) => ({ ...attempt!, id: randomUUID(), idempotencyKey: `k-${randomUUID()}`, ...patch });
  await assert.rejects(db.insert(birdAttempts).values(copy({ userId: other.id })), refusedBy("bird_attempts_reward_owner_fk"), "another player's reward");
  await assert.rejects(db.insert(birdAttempts).values(copy({ birdCampaignId: elsewhere })), refusedBy("bird_attempts_reward_owner_fk"), "another campaign's reward");
});

test("JB-32 a special-price prize gives the winner alone one agreed price for one item", async () => {
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId: await publish(seller, `منتج بسعر خاص ${randomUUID().slice(0, 4)}`) });
  await assert.rejects(
    updateBirdCampaign({ actorId: seller.id, id: draft.id, patch: { rewardKind: "COUPON", rewardLabel: "المنتج بثلاثين", specialPriceMinor: 30_000 } }),
    (error: any) => error?.code === "SPECIAL_PRICE",
    "a special price at or above the product's own price is refused",
  );
  const player = await account("special-price");
  const other = await account("special-price-other");
  const id = await liveCampaign(seller, { rules: question("كم سعر المنتج؟", "25"), rewardKind: "COUPON", rewardLabel: "المنتج بدينار بدل 25", specialPriceMinor: 1_000, inventoryTotal: 3 });
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.equal(campaign!.rewardValueMinor, 1_000);
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "25", idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  assert.match(won.data.message, /السعر الخاص/u);
  const agreed = await db.select().from(negotiations).where(and(eq(negotiations.listingId, campaign!.listingId), eq(negotiations.buyerId, player.id)));
  assert.equal(agreed.length, 1);
  assert.equal(agreed[0]!.status, "ACCEPTED");
  assert.equal(agreed[0]!.agreedAmountMinor, 1_000);
  assert.equal(agreed[0]!.quantity, 1);
  const mine = await orderableListing(campaign!.listingId, market, player.id);
  assert.equal(mine?.unitPriceMinor, 1_000, "the winner's order card carries the special price");
  assert.equal(mine?.agreedQuantity, 1);
  const theirs = await orderableListing(campaign!.listingId, market, other.id);
  assert.equal(theirs?.unitPriceMinor, 25_000, "anyone else pays the product's own price");
});
