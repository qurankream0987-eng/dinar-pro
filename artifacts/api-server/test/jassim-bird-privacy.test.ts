/**
 * Jassim Bird and the player's privacy rights (2026-12-18): the export and account deletion.
 * Disposable local PostgreSQL only; sandbox wallet (test-only top-up); no provider, no money moves.
 *
 *  BP-01 a winner's export holds their own Bird records: rounds played, their answers, the prizes won
 *        (never the QR token or code, not even as hashes) and the number they shared with the advertiser.
 *  BP-02 an advertiser's export holds their Bird campaigns but never a winner's number; the export says
 *        that winners' numbers are left out as the winners' own data.
 *  BP-03 when a winner deletes their account, the number they shared is erased, their typed answers are
 *        emptied and no round stays open; the advertiser no longer sees the number.
 *  BP-04 when an advertiser deletes their account, their live Bird campaign stops flying and every
 *        winner number shared with them is erased.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { birdAttempts, birdCampaigns, birdExposures, birdRewardContacts, db, offers, pool } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { approveBirdCampaign, createBirdDraft, updateBirdCampaign } from "../src/lib/ads/jassim-bird";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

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
type Actor = { id: string; cookie: string; phone: string; password: string };
const phoneBase = 55_710_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Jb-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `BirdP ${label}`,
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
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}`, password };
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


async function win(player: Actor, campaignId: string, answer: string) {
  await clearCooldown(player.id);
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.equal(shown.data?.bird?.campaign?.id, campaignId, shown.raw);
  const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer, idempotencyKey: `k-${randomUUID()}` }, player.cookie);
  assert.equal(won.data.outcome, "WON", won.raw);
  return won.data.rewardId as string;
}
async function exportOf(actor: Actor) {
  const response = await request("/account/privacy/exports", "POST", { currentPassword: actor.password, idempotencyKey: `bp-export-${randomUUID()}` }, actor.cookie);
  assert.equal(response.status, 200, response.raw);
  return response.data.export;
}
async function deleteAccount(actor: Actor) {
  const response = await request("/account/deletion", "POST", { currentPassword: actor.password, confirm: true }, actor.cookie);
  assert.equal(response.status, 200, response.raw);
}
after(async () => {
  server.close();
  await pool.end();
});

const seller = await account("seller");
const winner = await account("winner");
let campaignId = "";
let rewardId = "";

test("BP-01 a winner's export holds their own Bird records, never the prize's token or code", async () => {
  campaignId = await liveCampaign(seller, { rules: question("ما لون الساعة؟", "فضي"), rewardKind: "PHYSICAL", rewardLabel: "ساعة يد", inventoryTotal: 3 });
  rewardId = await win(winner, campaignId, "فضي");
  const shared = await request(`/jassim-bird/rewards/${rewardId}/contact`, "POST", { phone: "0791234567", consent: true }, winner.cookie);
  assert.equal(shared.status, 200, shared.raw);
  const exported = await exportOf(winner);
  const bird = exported.jassimBird;
  assert.ok(bird, "the export has a Jassim Bird section");
  assert.equal(bird.participations.items.length, 1);
  assert.equal(bird.participations.items[0].birdCampaignId, campaignId);
  assert.equal(bird.participations.items[0].status, "WON");
  assert.deepEqual(bird.attempts.items.map((row: any) => [row.answerText, row.correct]), [["فضي", true]]);
  assert.equal(bird.rewards.items.length, 1);
  assert.equal(bird.rewards.items[0].id, rewardId);
  assert.equal(bird.rewards.items[0].kind, "PHYSICAL");
  assert.equal(bird.rewards.items[0].label, "ساعة يد");
  assert.equal(bird.sharedContacts.items.length, 1);
  assert.match(bird.sharedContacts.items[0].phone, /791234567$/);
  assert.equal(bird.sharedContacts.items[0].rewardId, rewardId);
  assert.ok(bird.rounds.items.length >= 1, "the rounds shown to them");
  const text = JSON.stringify(exported);
  assert.doesNotMatch(text, /tokenHash|codeHash|token_hash|code_hash/, "no token or code, not even hashed");
  const summary = await request("/account/privacy", "GET", undefined, winner.cookie);
  assert.ok(summary.data.categories.some((item: any) => item.key === "jassimBird" && item.count === 1), summary.raw);
});

test("BP-02 an advertiser's export holds their Bird campaigns, never a winner's number", async () => {
  const exported = await exportOf(seller);
  const campaigns = exported.jassimBird.campaigns.items;
  const mine = campaigns.find((row: any) => row.id === campaignId);
  assert.ok(mine, JSON.stringify(campaigns));
  assert.equal(mine.status, "ACTIVE");
  assert.equal(mine.rewardLabel, "ساعة يد");
  assert.equal(mine.issuedCount, 1);
  assert.doesNotMatch(JSON.stringify(exported), /791234567/, "a winner's number is the winner's data");
  assert.ok(exported.withheld.some((row: any) => row.field === "jassimBird.winnerContacts"), JSON.stringify(exported.withheld));
});

test("BP-03 a winner's deletion erases their shared number and typed answers", async () => {
  await deleteAccount(winner);
  const [contact] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, rewardId));
  assert.equal(contact?.phone, null);
  assert.equal(contact?.eraseReason, "ACCOUNT_DELETED");
  assert.ok(contact?.erasedAt);
  const answers = await db.select({ answerText: birdAttempts.answerText }).from(birdAttempts).where(eq(birdAttempts.userId, winner.id));
  assert.ok(answers.length >= 1);
  assert.ok(answers.every((row) => row.answerText === ""), JSON.stringify(answers));
  const open = await db.select().from(birdExposures).where(and(eq(birdExposures.userId, winner.id), isNull(birdExposures.endedAt)));
  assert.equal(open.length, 0);
  const contacts = await request(`/jassim-bird/merchant/campaigns/${campaignId}/contacts`, "GET", undefined, seller.cookie);
  assert.equal(contacts.status, 200, contacts.raw);
  assert.doesNotMatch(contacts.raw, /791234567/);
});

test("BP-04 an advertiser's deletion stops their Bird and erases the numbers shared with them", async () => {
  const other = await account("winner-two");
  const second = await win(other, campaignId, "فضي");
  assert.equal((await request(`/jassim-bird/rewards/${second}/contact`, "POST", { phone: "0781112223", consent: true }, other.cookie)).status, 200);
  await deleteAccount(seller);
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, campaignId));
  assert.equal(campaign?.status, "ENDED");
  const [contact] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, second));
  assert.equal(contact?.phone, null);
  assert.equal(contact?.eraseReason, "ACCOUNT_DELETED");
  const player = await account("player-after");
  await clearCooldown(player.id);
  const shown = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.notEqual(shown.data?.bird?.campaign?.id, campaignId, "it no longer flies");
});
