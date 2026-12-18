/**
 * Jassim Bird, phase C (2026-12-16): the owner's three decisions.
 *
 * Disposable local PostgreSQL only. The fee moves in the SANDBOX ad wallet (test-only top-up); no
 * provider is configured and no money moves. Exchange rates are the sandbox reference table in the
 * commercial policy (owner to confirm before any real use).
 *
 *  JBC-01 a Kuwaiti-dinar wallet: the card shows the JOD price and the KWD amount; approving without a
 *         fresh lock re-locks and charges nothing; with the lock, the KWD amount is charged once; a stale
 *         lock (over 30 minutes) is refreshed again; a market switch is refused. Cash prizes use KWD.
 *  JBC-02 physical prize contact: consent required, physical only, winner only; the owner alone reads
 *         the number; withdraw, redemption and expiry erase it.
 *  JBC-03 employee: the owner grants by phone in the conversation (a business delegation); the employee
 *         verifies and redeems the owner's rewards, reads aggregate statistics only, never numbers,
 *         never another merchant, never edits; revoking ends it.
 *  JBC-06 the owner's rule for the shared number: the registered number fills the box first, and the
 *         winner may send another; the consent names the number written, not "my number".
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { birdCampaigns, birdEvents, birdRewardContacts, birdRewards, businessDelegations, commercialLedger, db, offers, pool, promotionCampaigns, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import {
  approveBirdCampaign,
  birdMerchantCard,
  createBirdDraft,
  lockBirdDraftPrice,
  grantBirdStaff,
  setBirdCampaignPaused,
  sweepBirdRewardContacts,
  updateBirdCampaign,
} from "../src/lib/ads/jassim-bird";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", origin: new URL(base).origin, "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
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
const phoneBase = 55_640_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Jb-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `BirdC ${label}`,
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
async function topUp(actor: Actor, amountMinor: number, inMarket = market) {
  const intent = await createTopupIntent({ userId: actor.id, market: inMarket, amountMinor, idempotencyKey: `jb-${randomUUID()}` });
  const captured = await simulateTopupCapture({ userId: actor.id, market: inMarket, topupId: intent.id });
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


async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  const raw = await response.text();
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5));
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.promotion || block?.payload?.business)?.payload ?? {};
  return { status: response.status, raw, payload, bird: payload.promotion?.view === "JASSIM_BIRD" ? payload.promotion.jassimBird : null, body: String(data?.assistantMessage?.body ?? "") };
}
async function chat(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
async function win(player: Actor, campaignId: string, answer: string) {
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.equal(shown.data?.bird?.campaign?.id, campaignId, shown.raw);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer, idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  return won.data.rewardId as string;
}
after(async () => {
  server.close();
  await pool.end();
});

const seller = await account("seller");

test("JBC-01 a Kuwaiti-dinar wallet pays the JOD price converted, at the amount it saw", async () => {
  const kw = await marketFor({ actor: { activeMarketId: "KW" } });
  assert.equal(kw.currencyCode, "KWD");
  const merchant = await account("kw-merchant");
  assert.equal((await request("/account/market", "PATCH", { marketId: "KW" }, merchant.cookie)).status, 200);
  const photo = await uploadListingPhoto(base, merchant.cookie);
  const listing = await request(
    "/listings",
    "POST",
    {
      title: "ساعة جاسم الطائر",
      description: "ساعة ذكية جديدة مع العلبة",
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "حولي",
      city: "الكويت",
      attributes: { condition: "جديد" },
      unitPrice: "20",
      inventoryMode: "LIMITED",
      availableQuantity: 5,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    merchant.cookie,
  );
  assert.equal(listing.status, 201, listing.raw);
  await db.update(offers).set({ data: { ...(listing.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, listing.data.id));
  const draft = await createBirdDraft({ actorId: merchant.id, market: kw, listingId: listing.data.id });
  const edited = await updateBirdCampaign({
    actorId: merchant.id,
    id: draft.id,
    patch: { rules: question("ما لون الساعة؟", "أسود"), rewardKind: "CASH", rewardLabel: "جائزة نقدية", rewardValueMinor: 2500, inventoryTotal: 2, durationMinutes: 3 * 24 * 60 + 90 },
  });
  assert.equal(edited.rewardCurrency, "KWD", "a cash prize is in the campaign's market currency");
  const card = await birdMerchantCard(edited, kw);
  assert.equal(card.price.totalMinor, 7000, "the price stays in JOD");
  assert.equal(card.price.totalLabel, "7.000 د.أ");
  assert.equal(card.charge.kind, "CONVERTED");
  assert.equal(card.charge.currencyCode, "KWD");
  assert.equal(card.charge.chargeMinor, 3036, "7 JOD × 0.4337 = 3.0359 KWD, rounded half up to 3.036");
  assert.equal(card.charge.chargeLabel, "3.036 د.ك");
  assert.match(String(card.charge.rateLabel), /1 د\.أ = 0\.4337 د\.ك/);
  assert.match(JSON.stringify(card), /2\.500 د\.ك/, "the cash prize shows in KWD");
  assert.equal(card.canApprove, false, "an empty wallet cannot pay");
  // A cash prize always carries its amount and its currency in the database (0106).
  const cashRule = (e: any) => /bird_campaigns_cash_value_valid/.test(String(e?.cause?.constraint ?? e?.cause?.message ?? e?.message));
  await assert.rejects(db.update(birdCampaigns).set({ rewardValueMinor: null }).where(eq(birdCampaigns.id, edited.id)), cashRule);
  await assert.rejects(db.update(birdCampaigns).set({ rewardCurrency: null }).where(eq(birdCampaigns.id, edited.id)), cashRule);

  await topUp(merchant, 10_000, kw);
  const ledgerKey = `bird-wallet:${draft.id}`;
  const unlocked = await approveBirdCampaign({ actorId: merchant.id, market: kw, id: draft.id });
  assert.equal(unlocked.status, "REFUSED");
  assert.equal((unlocked as any).code, "PRICE_REFRESHED", "no fresh lock: it re-locks and asks again");
  assert.match((unlocked as any).message, /3\.036 د\.ك/);
  assert.equal((await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, ledgerKey))).length, 0, "nothing charged");

  const otherMarket = await approveBirdCampaign({ actorId: merchant.id, market, id: draft.id });
  assert.equal(otherMarket.status, "REFUSED");
  assert.equal((otherMarket as any).code, "MARKET_CHANGED");

  // A lock older than 30 minutes is refreshed, not used.
  await db.execute(sql`update bird_campaigns set price_breakdown = jsonb_set(price_breakdown, '{lockedAt}', to_jsonb(${new Date(Date.now() - 31 * 60_000).toISOString()}::text)) where id = ${draft.id}`);
  const stale = await approveBirdCampaign({ actorId: merchant.id, market: kw, id: draft.id });
  assert.equal((stale as any).code, "PRICE_REFRESHED");

  const shown = await lockBirdDraftPrice({ actorId: merchant.id, market: kw, id: draft.id });
  void shown;
  const approved = await approveBirdCampaign({ actorId: merchant.id, market: kw, id: draft.id });
  assert.equal(approved.status, "ACTIVE", JSON.stringify(approved));
  assert.equal((approved as any).charge.kind, "CONVERTED");
  assert.equal((approved as any).charge.chargeMinor, 3036);
  const entries = await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, ledgerKey));
  assert.equal(entries.length, 1, "charged once");
  assert.equal(entries[0]!.amountMinor, 3036);
  assert.equal((entries[0] as any).currencyCode, "KWD");
  assert.equal((entries[0]!.metadata as any).jodMinor, 7000);
  assert.equal((entries[0]!.metadata as any).perJod, "0.4337");
  const [promo] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.idempotencyKey, ledgerKey));
  assert.equal(promo!.currencyCode, "KWD");
  assert.equal(promo!.totalMinor, 3036);
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
  assert.equal(row!.priceCurrency, "KWD");
  assert.equal(row!.priceMinor, 3036);
  const again = await approveBirdCampaign({ actorId: merchant.id, market: kw, id: draft.id });
  assert.equal(again.status, "ACTIVE");
  assert.equal((await db.select().from(commercialLedger).where(eq(commercialLedger.idempotencyKey, ledgerKey))).length, 1, "a repeat charges nothing");
  const paidCard = await birdMerchantCard(row!, kw);
  assert.equal(paidCard.charge.chargeLabel, "3.036 د.ك", "the paid card shows what was charged");
});

test("JBC-06 the owner's rule: the registered number is offered first and the winner may change it", async () => {
  const player = await account("contact-change");
  const id = await liveCampaign(seller, { rules: question("ما لون القلم؟", "أزرق"), rewardKind: "PHYSICAL", rewardLabel: "قلم", inventoryTotal: 2 });
  const rewardId = await win(player, id, "أزرق");
  const pass = (await request(`/jassim-bird/rewards/${rewardId}`, "GET", undefined, player.cookie)).data.reward;
  assert.equal(pass.contact.suggestedPhone, player.phone, "the box starts with the number the winner registered with");
  // The consent names the number written in the box, which may be the registered one or another.
  assert.match(pass.contact.consentText, /الرقم المكتوب/);
  assert.doesNotMatch(pass.contact.consentText, /رقمي/);
  const changed = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: "0797654321", consent: true }, player.cookie);
  assert.equal(changed.status, 200, changed.raw);
  assert.equal(changed.data.reward.contact.phone, "0797654321", "a number other than the registered one is accepted");
  const [row] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId));
  assert.equal(row!.consentVersion, 2, "the consent given is the one that names the written number");
});

test("JBC-02 a physical prize: the winner chooses to share a number with that advertiser only", async () => {
  const player = await account("contact");
  const otherMerchant = await account("contact-other");
  const id = await liveCampaign(seller, { rules: question("ما لون الحقيبة؟", "أحمر"), rewardKind: "PHYSICAL", rewardLabel: "حقيبة جلد", inventoryTotal: 3 });
  const rewardId = await win(player, id, "أحمر");
  const pass = (await request(`/jassim-bird/rewards/${rewardId}`, "GET", undefined, player.cookie)).data.reward;
  assert.equal(pass.contact.eligible, true);
  assert.equal(pass.contact.shared, false);
  assert.equal(pass.contact.suggestedPhone, player.phone, "the account's own number is offered, not sent");
  assert.match(pass.contact.consentText, /وحده/);
  assert.equal((await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId))).length, 0, "nothing is shared before consent");

  const noConsent = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: player.phone, consent: false }, player.cookie);
  assert.equal(noConsent.status, 400);
  assert.equal(noConsent.data.code, "CONSENT_REQUIRED");
  const badPhone = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: "12", consent: true }, player.cookie);
  assert.equal(badPhone.status, 400);
  assert.equal(badPhone.data.code, "PHONE_INVALID");
  const stranger = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: "0791234567", consent: true }, otherMerchant.cookie);
  assert.equal(stranger.status, 404, "only the winner shares");

  const shared = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: "٠٧٩١٢٣٤٥٦٧", consent: true }, player.cookie);
  assert.equal(shared.status, 200, shared.raw);
  assert.equal(shared.data.reward.contact.shared, true);
  assert.equal(shared.data.reward.contact.phone, "0791234567");
  const owner = await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, seller.cookie);
  assert.equal(owner.status, 200, owner.raw);
  assert.equal(owner.data.contacts.length, 1);
  assert.equal(owner.data.contacts[0].phone, "0791234567");
  assert.equal(owner.data.contacts[0].rewardLabel, "حقيبة جلد");
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, otherMerchant.cookie)).status, 404, "another merchant never reads it");
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, player.cookie)).status, 404);

  const withdrawn = await request(`/jassim-bird/rewards/${rewardId}/contact`, "DELETE", {}, player.cookie);
  assert.equal(withdrawn.status, 200, withdrawn.raw);
  assert.equal(withdrawn.data.reward.contact.shared, false);
  const [erased] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId));
  assert.equal(erased!.phone, null);
  assert.equal(erased!.eraseReason, "WITHDRAWN");
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, seller.cookie)).data.contacts.length, 0);

  // Shared again, then the merchant hands the prize over: the number is erased with the redemption.
  assert.equal((await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: player.phone, consent: true }, player.cookie)).status, 200);
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, seller.cookie)).data.contacts.length, 1);
  const redeemed = await request("/jassim-bird/merchant/redeem", "POST", { code: pass.code }, seller.cookie);
  assert.equal(redeemed.data.result.redeemed, true, redeemed.raw);
  const [afterRedeem] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId));
  assert.equal(afterRedeem!.phone, null);
  assert.equal(afterRedeem!.eraseReason, "REDEEMED");
  const late = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: player.phone, consent: true }, player.cookie);
  assert.equal(late.status, 409, "a redeemed prize takes no number");

  // Expiry erases a shared number too.
  const second = await account("contact-2");
  const secondReward = await win(second, id, "أحمر");
  assert.equal((await request(`/jassim-bird/rewards/${secondReward}/contact`, "POST", { phone: second.phone, consent: true }, second.cookie)).status, 200);
  await db.update(birdRewards).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(birdRewards.id, secondReward));
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, seller.cookie)).data.contacts.length, 0);
  const [expired] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, secondReward));
  assert.equal(expired!.phone, null);
  assert.equal(expired!.eraseReason, "EXPIRED");

  // A coupon is not a physical prize: no number is taken.
  const coupon = await liveCampaign(seller, { rules: question("كوبون؟", "نعم"), rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 2 });
  const third = await account("contact-3");
  const couponReward = await win(third, coupon, "نعم");
  const couponPass = (await request(`/jassim-bird/rewards/${couponReward}`, "GET", undefined, third.cookie)).data.reward;
  assert.equal(couponPass.contact, null);
  const refused = await request(`/jassim-bird/rewards/${couponReward}/contact`, "POST", { phone: third.phone, consent: true }, third.cookie);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, "NOT_PHYSICAL");
});

test("JBC-03 employee: granted in the conversation, redeems and reads totals only, revoked", async () => {
  const employee = await account("employee");
  const otherMerchant = await account("employee-other");
  const ownerChat = await chat(seller);
  const business = await turn(seller, ownerChat, "عندي متجر اسمه متجر الطائر التجريبي");
  assert.equal(business.payload?.business?.view, "SETUP", business.raw.slice(0, 400));

  const noPhone = await turn(seller, ownerChat, "أضف موظفًا لجاسم الطائر");
  assert.match(noPhone.body, /اكتب رقم جوال الموظف/);
  const granted = await turn(seller, ownerChat, `أضف موظفًا لجاسم الطائر رقمه ${employee.phone}`);
  assert.match(granted.body, /أضفت الموظف BirdC employee \(•••• \d{4}\) لجاسم الطائر/, granted.body);
  const grants = await db.select().from(businessDelegations).where(and(eq(businessDelegations.employeeUserId, employee.id), eq(businessDelegations.grantorActorId, seller.id)));
  assert.equal(grants.length, 1);
  assert.equal(grants[0]!.status, "ACTIVE");
  assert.deepEqual([...(grants[0]!.capabilities as string[])].sort(), ["business.bird.redeem", "business.bird.stats"]);
  const repeat = await turn(seller, ownerChat, `أضف موظفًا لجاسم الطائر رقمه ${employee.phone}`);
  assert.match(repeat.body, /سبق أن أضفت/);
  assert.equal((await db.select().from(businessDelegations).where(eq(businessDelegations.employeeUserId, employee.id))).length, 1);
  const unknown = await turn(seller, ownerChat, "أضف موظفًا لجاسم الطائر رقمه +96555999999");
  assert.match(unknown.body, /لا يوجد حساب جاسم نشط/);

  // The employee redeems the owner's reward: recorded as theirs, on the owner's behalf.
  const player = await account("employee-player");
  const id = await liveCampaign(seller, { rules: question("ما المنتج؟", "قلم"), rewardKind: "PHYSICAL", rewardLabel: "قلم فاخر", inventoryTotal: 4 });
  // Staff never play their employer's campaigns (review fix: no prize farming by employees).
  const staffView = await request("/jassim-bird/current", "GET", undefined, employee.cookie);
  assert.notEqual(staffView.data?.bird?.campaign?.id, id, staffView.raw);
  const rewardId = await win(player, id, "قلم");
  assert.equal((await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: player.phone, consent: true }, player.cookie)).status, 200);
  const pass = (await request(`/jassim-bird/rewards/${rewardId}`, "GET", undefined, player.cookie)).data.reward;
  const checked = await request("/jassim-bird/merchant/verify", "POST", { code: pass.code }, employee.cookie);
  assert.equal(checked.status, 200, checked.raw);
  assert.equal(checked.data.check.canRedeem, true);
  assert.equal(JSON.stringify(checked.data).includes(player.phone.slice(-6)), false, "the check shows no winner's number");
  const redeemed = await request("/jassim-bird/merchant/redeem", "POST", { token: pass.qrPayload }, employee.cookie);
  assert.equal(redeemed.data.result.redeemed, true, redeemed.raw);
  const [row] = await db.select().from(birdRewards).where(eq(birdRewards.id, rewardId));
  assert.equal(row!.redeemedBy, employee.id);
  const [event] = await db.select().from(birdEvents).where(and(eq(birdEvents.birdCampaignId, id), eq(birdEvents.eventType, "REDEEM")));
  assert.deepEqual(event!.metadata, { staff: true, onBehalfOf: seller.id });

  // Another merchant's reward stays unknown to the employee.
  const foreignCampaign = await liveCampaign(otherMerchant, { rules: question("سؤال؟", "جواب"), rewardKind: "COUPON", rewardLabel: "كوبون", inventoryTotal: 2 });
  const foreignPlayer = await account("employee-foreign");
  const foreignReward = await win(foreignPlayer, foreignCampaign, "جواب");
  const foreignPass = (await request(`/jassim-bird/rewards/${foreignReward}`, "GET", undefined, foreignPlayer.cookie)).data.reward;
  const foreign = await request("/jassim-bird/merchant/redeem", "POST", { code: foreignPass.code }, employee.cookie);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.data.code, "UNKNOWN_REWARD");
  await db.update(birdCampaigns).set({ status: "ACTIVE" }).where(eq(birdCampaigns.id, id));
  // Only the owner's campaign serves from here on, so later rounds are deterministic.
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(eq(birdCampaigns.id, foreignCampaign));

  // Aggregate statistics only; no contacts, no edits.
  const staff = await request("/jassim-bird/staff/campaigns", "GET", undefined, employee.cookie);
  assert.equal(staff.status, 200, staff.raw);
  const mine = staff.data.campaigns.find((c: any) => c.id === id);
  assert.ok(mine, staff.raw);
  assert.equal(mine.stats.winners, 1);
  assert.equal(mine.stats.redeemed, 1);
  assert.equal(staff.data.campaigns.some((c: any) => c.id === foreignCampaign), false);
  assert.equal(staff.raw.includes(player.phone.slice(-6)), false);
  assert.equal((await request(`/jassim-bird/staff/campaigns/${id}`, "GET", undefined, employee.cookie)).status, 200);
  assert.equal((await request(`/jassim-bird/staff/campaigns/${foreignCampaign}`, "GET", undefined, employee.cookie)).status, 404);
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}/contacts`, "GET", undefined, employee.cookie)).status, 404, "employees never read numbers");
  assert.equal((await request(`/jassim-bird/merchant/campaigns/${id}`, "GET", undefined, employee.cookie)).status, 404, "nor the owner's card");
  await assert.rejects(setBirdCampaignPaused({ actorId: employee.id, id, paused: true }), /غير موجودة/);
  await assert.rejects(updateBirdCampaign({ actorId: employee.id, id, patch: { inventoryTotal: 9 } }), /غير موجودة/);
  const [still] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.equal(still!.status, "ACTIVE");
  assert.equal(still!.inventoryTotal, 4);
  const employeeChat = await chat(employee);
  const stats = await turn(employee, employeeChat, "احصائيات جاسم الطائر");
  assert.equal(stats.bird?.kind, "STAFF_STATS", stats.raw.slice(0, 600));
  assert.equal(stats.bird.campaigns.some((c: any) => c.id === id), true);
  assert.match(stats.body, /أرقام إجمالية فقط/);

  // Revoked in the conversation: access ends at once.
  const revoked = await turn(seller, ownerChat, `أزل الموظف ${employee.phone} من جاسم الطائر`);
  assert.match(revoked.body, /أزلت صلاحية جاسم الطائر/, revoked.body);
  const second = await account("employee-player-2");
  await clearCooldown(second.id);
  const secondReward = await win(second, id, "قلم");
  const secondPass = (await request(`/jassim-bird/rewards/${secondReward}`, "GET", undefined, second.cookie)).data.reward;
  const denied = await request("/jassim-bird/merchant/verify", "POST", { code: secondPass.code }, employee.cookie);
  assert.equal(denied.status, 404);
  assert.equal((await request("/jassim-bird/staff/campaigns", "GET", undefined, employee.cookie)).data.campaigns.length, 0);

  // Review fix: the same employee can be added again the same day after a removal.
  const again = await turn(seller, ownerChat, `أضف موظفًا لجاسم الطائر رقمه ${employee.phone}`);
  assert.match(again.body, /أضفت الموظف/, again.body);
  const active = await db.select().from(businessDelegations).where(and(eq(businessDelegations.employeeUserId, employee.id), eq(businessDelegations.status, "ACTIVE")));
  assert.equal(active.length, 1);
  assert.match((await turn(seller, ownerChat, `أزل الموظف ${employee.phone} من جاسم الطائر`)).body, /أزلت صلاحية جاسم الطائر/);
  void ne;
});

test("JBC-04 review fixes: an unverified number is never granted, and shared numbers are erased once a prize lapses", async () => {
  // An active account whose phone was never verified cannot be made an employee.
  const unverifiedId = `jbc-unverified-${randomUUID().slice(0, 8)}`;
  const digits = String(55_000_000 + Math.floor(Math.random() * 999_999));
  await db.insert(users).values({
    id: unverifiedId, displayName: "غير موثق", phoneCountryCode: "+965", phoneNumber: digits, normalizedPhone: `+965${digits}`,
    accountCountry: "KW", activeMarketId: "JO", passwordHash: "fixture-not-a-hash", status: "ACTIVE", phoneVerified: false,
  });
  await assert.rejects(grantBirdStaff({ ownerId: seller.id, market, phone: `+965${digits}` }), (e: any) => e.code === "EMPLOYEE_NOT_FOUND");
  assert.equal((await db.select().from(businessDelegations).where(eq(businessDelegations.employeeUserId, unverifiedId))).length, 0);

  // A merchant prize label may not carry contact details, including Arabic-Indic digits.
  const live = await liveCampaign(seller, { rules: question("ما اللون؟", "أحمر"), rewardKind: "PHYSICAL", rewardLabel: "كوب", inventoryTotal: 3 });
  await assert.rejects(updateBirdCampaign({ actorId: seller.id, id: live, patch: { rewardLabel: "اتصل ٠٧٩٠١٢٣٤٥٦٧" } }), (e: any) => e.code === "CONTACT_IN_TEXT");

  // A prize that expires unredeemed: the sweep marks it expired and erases the shared number.
  const winner = await account("sweep-winner");
  await clearCooldown(winner.id);
  const rewardId = await win(winner, live, "أحمر");
  assert.equal((await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: winner.phone, consent: true }, winner.cookie)).status, 200);
  await db.update(birdRewards).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(birdRewards.id, rewardId));
  const swept = await sweepBirdRewardContacts(new Date());
  assert.ok(swept.expired >= 1 && swept.erased >= 1, JSON.stringify(swept));
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.id, rewardId));
  assert.equal(reward!.status, "EXPIRED");
  const [contact] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId));
  assert.equal(contact!.phone, null);
  assert.equal(contact!.eraseReason, "EXPIRED");
  assert.ok(contact!.erasedAt);
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(eq(birdCampaigns.id, live));
});

test("JBC-05 review fixes: a blank answer slot, a merchant's pause, and more than 50 live campaigns", async () => {
  // A blank extra answer slot is left out, not refused as an empty answer.
  const first = await liveCampaign(seller, { rules: { stages: [{ prompt: "ما اللون؟", answers: ["أحمر", "", "  "] }] }, rewardKind: "COUPON", rewardLabel: "خصم 10%", inventoryTotal: 5 });
  const [saved] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, first));
  assert.equal((saved!.rules as { stages: { answers: string[] }[] }).stages[0]!.answers.length, 1, JSON.stringify(saved!.rules));

  // The merchant pauses while a viewer's automatic bird is open: the viewer gets no 3-hour cooldown for it.
  const viewer = await account("pause-viewer");
  await clearCooldown(viewer.id);
  const shown = await request("/jassim-bird/current", "GET", undefined, viewer.cookie);
  assert.equal(shown.data?.bird?.campaign?.id, first, shown.raw);
  await setBirdCampaignPaused({ actorId: seller.id, id: first, paused: true });
  const afterPause = await request("/jassim-bird/current", "GET", undefined, viewer.cookie);
  assert.notEqual(afterPause.data?.reason, "COOLDOWN", afterPause.raw);
  const cooldown = await request("/jassim-bird/cooldown", "GET", undefined, viewer.cookie);
  assert.ok(!cooldown.data?.cooldownUntil || new Date(cooldown.data.cooldownUntil) <= new Date(), cooldown.raw);

  // Fifty older live campaigns this viewer cannot play (their listing is no longer published)
  // never hide a newer campaign the viewer can play.
  const playable = await liveCampaign(seller, { rules: question("ما الشكل؟", "دائري"), rewardKind: "COUPON", rewardLabel: "خصم 5%", inventoryTotal: 5 });
  const [template] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, playable));
  const [paid] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, template!.campaignId!));
  const hidden = await publish(seller, `منتج مسحوب ${randomUUID().slice(0, 4)}`);
  await db.update(offers).set({ status: "ARCHIVED" }).where(eq(offers.id, hidden));
  const older = new Date(template!.startsAt!.getTime() - 60 * 60_000);
  for (let i = 0; i < 50; i += 1) {
    const campaignId = `jbc-filler-${randomUUID()}`;
    await db.insert(promotionCampaigns).values({ ...paid!, id: campaignId, idempotencyKey: `jbc-filler-${randomUUID()}`, paymentReference: paid!.paymentReference ? `jbc-filler-${randomUUID()}` : null });
    await db.insert(birdCampaigns).values({ ...template!, id: `jbc-filler-${randomUUID()}`, campaignId, listingId: hidden, startsAt: older });
  }
  const other = await account("page-viewer");
  await clearCooldown(other.id);
  const served = await request("/jassim-bird/current", "GET", undefined, other.cookie);
  assert.equal(served.data?.bird?.campaign?.id, playable, served.raw);

  // A live paid campaign cannot lose its end time or its price in the database (0105).
  await assert.rejects(db.update(birdCampaigns).set({ endsAt: null }).where(eq(birdCampaigns.id, playable)), (e: any) => /bird_campaigns_live_paid/.test(String(e?.cause?.constraint ?? e?.cause?.message ?? e?.message)));
  await assert.rejects(db.update(birdCampaigns).set({ priceMinor: null }).where(eq(birdCampaigns.id, playable)), (e: any) => /bird_campaigns_live_paid/.test(String(e?.cause?.constraint ?? e?.cause?.message ?? e?.message)));
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(eq(birdCampaigns.sellerId, seller.id), eq(birdCampaigns.status, "ACTIVE")));
});
