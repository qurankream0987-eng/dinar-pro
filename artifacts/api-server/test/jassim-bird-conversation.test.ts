/**
 * Jassim Bird in the Jassim conversation (2026-12-16), through the real turn route.
 *
 * Disposable local PostgreSQL only; the fee moves in the SANDBOX ad wallet (test-only top-up), no
 * provider, no money. Every reply is deterministic: no model call is made.
 *
 *  JBC-01 the merchant's sentence becomes draft fields (question and answers, reward kind and label,
 *         winners, attempts, 3 days + 1.5 hours) without inventing anything.
 *  JBC-02 the merchant creates a campaign in natural Arabic linked to their own product; the draft
 *         lives on the server; the card shows 7 JOD before approval; «موافق» with an empty wallet
 *         refuses and charges nothing; after a sandbox top-up «موافق» charges once; a reload rebuilds
 *         the card from live state; stats and report questions are answered from recorded events.
 *  JBC-03 a user asks «أريد حملة جاسم الطائر»: Jassim lists the live campaigns and starts nothing;
 *         the user picks one; a typed wrong answer gets the fixed message; the manual round leaves the
 *         automatic cooldown untouched; another user wins and sees the Reward Pass list without any
 *         QR token or code stored in the chat.
 *  JBC-04 the merchant verifies and redeems the winner's code in the chat, once; a repeat is refused.
 *  JBC-05 an unrelated sentence beside an open draft is not taken by the bird.
 *  JBC-10 a cash amount is the number beside the currency, never another number in the prize line.
 *  JBC-11 a decimal cash amount keeps its decimal point: «2.5 دينار» is 2.5 JOD, never 5.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { birdCampaigns, birdEvents, birdExposures, birdRewards, commercialLedger, db, offers, pool } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, reconcileAccount, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { BIRD_ALREADY_REDEEMED, BIRD_WRONG_MESSAGE, birdInvite, rewardCode, rewardToken } from "../src/lib/ads/jassim-bird";
import { parseBirdFields, statsOrNone, withStage } from "../src/ai/jassim-bird-turn";
import { BirdError } from "../src/lib/ads/jassim-bird";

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
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  // Suites that run in one chain share a database, and their number ranges can overlap: a number
  // another suite already registered is refused (409), so the next free number is taken instead.
  for (let attempt = 0; ; attempt++) {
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
    if (c.status === 409 && attempt < 20) continue;
    assert.equal(c.status, 201, c.raw);
    assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
    return { id: c.data.user.id, cookie: c.cookie };
  }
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

async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
/** One turn through the real route; returns the stored message body and the Bird card, if any. */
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
  const payload = blocks.find((block: any) => block?.payload?.promotion)?.payload ?? {};
  return { status: response.status, raw, bird: payload.promotion?.view === "JASSIM_BIRD" ? payload.promotion.jassimBird : null, body: String(data?.assistantMessage?.body ?? "") };
}
const ledgerRows = async (userId: string) => (await db.select().from(commercialLedger).where(eq(commercialLedger.userId, userId))).length;

after(async () => {
  server.close();
  await pool.end();
});

const seller = await account("seller");
const playerA = await account("a");
const playerB = await account("b");
let campaignId = "";
let sellerConv = "";

test("JBC-01 one merchant sentence becomes draft fields", () => {
  const parsed = parseBirdFields(
    "السؤال: ما لون شعار المتجر؟ الجواب: أزرق أو ازرق\nالجائزة: كوبون خصم 20% على السماعة\nعدد الفائزين 10، 3 محاولات، المدة 3 أيام وساعة ونصف",
  );
  assert.deepEqual(parsed.stage, { index: 0, prompt: "ما لون شعار المتجر", answers: ["أزرق", "ازرق"] });
  assert.equal(parsed.patch.rewardKind, "COUPON");
  assert.equal(parsed.patch.rewardLabel, "كوبون خصم 20% على السماعة");
  assert.equal(parsed.patch.inventoryTotal, 10);
  assert.equal(parsed.patch.maxAttempts, 3);
  assert.equal(parsed.patch.durationMinutes, 3 * 24 * 60 + 90);
  const cash = parseBirdFields("الجائزة 5 دنانير نقداً");
  assert.equal(cash.patch.rewardKind, "CASH");
  assert.equal(cash.patch.rewardValueMinor, 5000);
  assert.equal(parseBirdFields("الجائزة سماعة بلوتوث").patch.rewardKind, "PHYSICAL");
  // A special price for the winner: the price before «بدل», read as a coupon with an amount.
  const special = parseBirdFields("الجائزة: المنتج بدينار بدل دينارين");
  assert.equal(special.patch.rewardKind, "COUPON");
  assert.equal(special.patch.specialPriceMinor, 1000);
  assert.equal(special.patch.rewardValueMinor, null, "the cash amount stays empty");
  assert.equal(parseBirdFields("الجائزة: يشتري المنتج بـ 1.5 دينار بدل 3").patch.specialPriceMinor, 1500);
  assert.equal(parseBirdFields("الجائزة: كوبون خصم 20%").patch.specialPriceMinor, undefined, "a plain coupon carries no price");
  assert.equal(parseBirdFields("الجميع يفوز").patch.mechanic, "EVERYONE_WINS");
  assert.equal(parseBirdFields("السؤال الثاني: كم سنة ضمان؟ والإجابة: سنتين").stage?.index, 1);
  assert.deepEqual(parseBirdFields("مرحبا كيف حالك").patch, {}, "nothing is invented");
  // The answer keyword is a word of its own: «الحلوى» and «محلنا» inside a question never split it.
  assert.deepEqual(parseBirdFields("السؤال: ما هي الحلوى المفضلة؟ الجواب: كنافة").stage, { index: 0, prompt: "ما هي الحلوى المفضلة", answers: ["كنافة"] });
  assert.deepEqual(parseBirdFields("السؤال: أين محلنا؟ الحل: عمان").stage, { index: 0, prompt: "أين محلنا", answers: ["عمان"] });
});

test("JBC-02 merchant creates, prices, approves and asks about a campaign in conversation", async () => {
  const listingId = await publish(seller, "سماعة الطائر المحادثة");
  sellerConv = await conversation(seller);
  const created = await turn(seller, sellerConv, "أنشئ حملة جاسم الطائر لمنتجي");
  assert.equal(created.status, 200, created.raw);
  assert.equal(created.bird?.kind, "MERCHANT", created.raw);
  assert.equal(created.bird.card.status, "DRAFT");
  assert.equal(created.bird.card.productTitle, "سماعة الطائر المحادثة");
  campaignId = created.bird.card.id;
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, campaignId));
  assert.equal(row?.listingId, listingId, "linked to the merchant's own catalog product");
  assert.equal(row?.conversationId, sellerConv, "the draft lives on the server");
  assert.deepEqual(created.bird.card.missing.map((item: any) => item.key).sort(), ["QUESTION", "REWARD", "WINNERS"]);

  const edited = await turn(
    seller,
    sellerConv,
    "السؤال: ما لون السماعة في الصورة؟ الجواب: أسود\nالجائزة: كوبون خصم 20%\nعدد الفائزين 1، المدة 3 أيام وساعة ونصف",
  );
  assert.equal(edited.bird?.kind, "MERCHANT", edited.raw);
  assert.deepEqual(edited.bird.card.missing, []);
  assert.equal(edited.bird.card.price.totalLabel, "7.000 د.أ", "3 days + 1.5 hours: the half hour is billed as a full hour");
  assert.equal(edited.bird.card.price.roundedUp, true);
  assert.equal(edited.bird.card.questions[0].answersCount, 1);
  assert.ok(!JSON.stringify(edited.bird).includes("أسود") && !edited.body.includes("أسود"), "the accepted answer is never sent back");
  assert.match(edited.body, /7\.000 د\.أ/);

  const before = await ledgerRows(seller.id);
  const refused = await turn(seller, sellerConv, "موافق");
  assert.equal(refused.bird?.card.status, "DRAFT", refused.raw);
  assert.match(refused.body, /لم أعتمد الحملة/);
  assert.equal(await ledgerRows(seller.id), before, "an empty wallet charges nothing");

  const intent = await createTopupIntent({ userId: seller.id, market, amountMinor: 20_000, idempotencyKey: `jbc-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId: seller.id, market, topupId: intent.id })).credited, true);
  const approved = await turn(seller, sellerConv, "موافق");
  assert.equal(approved.bird?.card.status, "ACTIVE", approved.raw);
  assert.match(approved.body, /7\.000 د\.أ/);
  const again = await turn(seller, sellerConv, "موافق");
  assert.equal(again.bird?.card.status, "ACTIVE");
  const charges = (await db.select().from(commercialLedger).where(eq(commercialLedger.userId, seller.id))).filter((entry: any) => entry.productType === "JASSIM_BIRD");
  assert.equal(charges.length, 1, "approved twice, charged once");
  assert.equal((await reconcileAccount((charges[0] as any).accountId)).matches, true);

  const reloaded = await request(`/ai/conversations/${sellerConv}`, "GET", undefined, seller.cookie);
  assert.equal(reloaded.status, 200, reloaded.raw);
  const cards = (reloaded.data?.messages ?? [])
    .flatMap((message: any) => message.blocks ?? [])
    .map((block: any) => block?.payload?.promotion?.jassimBird)
    .filter(Boolean);
  assert.ok(cards.length >= 3);
  assert.ok(cards.every((card: any) => card.kind !== "MERCHANT" || card.card.status === "ACTIVE"), "every reloaded card shows the live state");
  const foreign = await request(`/ai/conversations/${sellerConv}`, "GET", undefined, playerA.cookie);
  assert.notEqual(foreign.status, 200);

  // Only this campaign plays in the next tests.
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(ne(birdCampaigns.id, campaignId), eq(birdCampaigns.status, "ACTIVE")));
  const stats = await turn(seller, sellerConv, "كم شخص شاف حملة جاسم الطائر؟");
  assert.equal(stats.bird?.kind, "MERCHANT", stats.raw);
  assert.ok(stats.bird.stats, "the card carries recorded stats");
  assert.match(stats.body, /ظهر الطائر 0 مرة/);
});

let winnerCode = "";
test("JBC-03 a user asks Jassim for Bird campaigns, picks one and plays", async () => {
  const conv = await conversation(playerA);
  const listed = await turn(playerA, conv, "أريد حملة جاسم الطائر");
  assert.equal(listed.bird?.kind, "MANUAL_LIST", listed.raw);
  assert.equal(listed.bird.campaigns.length, 1);
  assert.equal(listed.bird.campaigns[0].id, campaignId);
  assert.equal(listed.bird.campaigns[0].productTitle, "سماعة الطائر المحادثة");
  assert.equal((await db.select().from(birdExposures).where(eq(birdExposures.userId, playerA.id))).length, 0, "listing starts nothing");
  // The conversation is re-read right after a turn: the list must still be there, with no new list view counted.
  const listViews = async () => (await db.select().from(birdEvents).where(and(eq(birdEvents.birdCampaignId, campaignId), eq(birdEvents.eventType, "MANUAL_LIST")))).length;
  const viewsBefore = await listViews();
  const reread = await request(`/ai/conversations/${conv}`, "GET", undefined, playerA.cookie);
  assert.equal(reread.status, 200, reread.raw);
  const rereadCards = (reread.data?.messages ?? []).flatMap((message: any) => message.blocks ?? []).map((block: any) => block?.payload?.promotion?.jassimBird).filter(Boolean);
  const rereadList = rereadCards.at(-1);
  assert.equal(rereadList?.kind, "MANUAL_LIST", JSON.stringify(rereadCards));
  assert.equal(rereadList.campaigns[0].id, campaignId);
  assert.equal(rereadList.campaigns[0].position, 1);
  assert.equal(await listViews(), viewsBefore, "a re-read counts no list view");

  const picked = await turn(playerA, conv, "الأولى");
  assert.equal(picked.bird?.kind, "PLAY", picked.raw);
  assert.equal(picked.bird.bird.mode, "MANUAL");
  assert.equal(picked.bird.bird.question.prompt, "ما لون السماعة في الصورة");
  assert.equal(picked.bird.bird.sponsoredLabel, "مُموَّل");
  const wrong = await turn(playerA, conv, "أبيض");
  assert.equal(wrong.bird?.outcome?.outcome, "WRONG", wrong.raw);
  assert.equal(wrong.body, BIRD_WRONG_MESSAGE);
  const cooldown = await request("/jassim-bird/cooldown", "GET", undefined, playerA.cookie);
  assert.equal(cooldown.status, 200, cooldown.raw);
  assert.equal(cooldown.data.cooldownUntil ?? null, null, "a manual round neither starts nor resets the automatic cooldown");

  const convB = await conversation(playerB);
  assert.equal((await turn(playerB, convB, "هل يوجد حملات جاسم الطائر؟")).bird?.kind, "MANUAL_LIST");
  // «العب» on the card starts the round outside the chat; the typed answer still belongs to it.
  assert.equal((await request(`/jassim-bird/campaigns/${campaignId}/play`, "POST", {}, playerB.cookie)).status, 200);
  const won = await turn(playerB, convB, "أسود");
  assert.equal(won.bird?.outcome?.outcome, "WON", won.raw);
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.userId, playerB.id));
  assert.ok(reward, "the reward was committed before the win was told");
  winnerCode = rewardCode(reward.id);
  const passes = await turn(playerB, convB, "جوائزي");
  assert.equal(passes.bird?.kind, "REWARDS", passes.raw);
  assert.equal(passes.bird.rewards.length, 1);
  assert.ok(!passes.raw.includes(rewardToken(reward.id)) && !passes.raw.includes(winnerCode.replace("-", "")) && !passes.raw.includes(winnerCode), "no token or code is stored in the chat");
});

test("JBC-04 the merchant verifies and redeems the winner's code in conversation, once", async () => {
  const conv = await conversation(seller);
  const outsider = await turn(playerA, await conversation(playerA), `تحقق من الجائزة ${winnerCode}`);
  assert.equal(outsider.bird?.kind, "VERIFY");
  assert.equal(outsider.bird.result?.statusLabel, "مرفوض", "another account cannot see or redeem it");
  const checked = await turn(seller, conv, `تحقق من الجائزة ${winnerCode}`);
  assert.equal(checked.bird?.kind, "VERIFY", checked.raw);
  assert.equal(checked.bird.result?.statusLabel, "صالحة للاستلام");
  // On the open verification card, «سلم» and the code in Arabic-Indic digits hands the prize over.
  const arabicDigits = (code: string) => code.replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]!);
  const redeemed = await turn(seller, conv, `سلم ${arabicDigits(winnerCode)}`);
  assert.equal(redeemed.bird?.result?.redeemed, true, redeemed.raw);
  const repeat = await turn(seller, conv, `استرد الجائزة ${winnerCode}`);
  assert.equal(repeat.bird?.result?.redeemed, false, repeat.raw);
  assert.equal(repeat.body, BIRD_ALREADY_REDEEMED);
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.userId, playerB.id));
  assert.equal(reward?.status, "REDEEMED");
});

test("JBC-05 an unrelated sentence beside an open draft is not the bird's", async () => {
  await publish(seller, "منتج ثاني للطائر");
  const conv = await conversation(seller);
  const asked = await turn(seller, conv, "أنشئ حملة جاسم الطائر");
  assert.equal(asked.bird?.kind, "PICK_LISTING", asked.raw);
  const picked = await turn(seller, conv, "الثاني");
  assert.equal(picked.bird?.kind, "MERCHANT", picked.raw);
  const unrelated = await turn(seller, conv, "كيف الجو اليوم في عمان؟");
  assert.equal(unrelated.bird, null, unrelated.raw);
  const cancelled = await turn(seller, conv, "ألغِ المسودة");
  assert.equal(cancelled.bird?.kind, "NOTICE", cancelled.raw);
  assert.match(cancelled.body, /ألغيت مسودة/);
});

test("JBC-06 a numbered question goes to its own place; a number past the next free place is refused, never moved", () => {
  const third = parseBirdFields("السؤال الثالث: ما لون الشعار؟ والإجابة: أزرق").stage!;
  assert.equal(third.index, 2);
  assert.throws(() => withStage({ stages: [] }, third), (error: any) => error?.code === "STAGE_GAP" && /رقم 3/.test(error.message) && /رقم 1/.test(error.message));
  assert.throws(() => withStage({ stages: [{ prompt: "سؤال؟", answers: ["نعم"] }] }, third), (error: any) => error?.code === "STAGE_GAP" && /رقم 2\./.test(error.message));
  const two = { stages: [{ prompt: "أ؟", answers: ["1"] }, { prompt: "ب؟", answers: ["2"] }] };
  assert.deepEqual(withStage(two, third).stages.map((s) => s.prompt), ["أ؟", "ب؟", "ما لون الشعار"], "the next free place is the third");
  assert.deepEqual(withStage(two, { ...third, index: 0 }).stages.map((s) => s.prompt), ["ما لون الشعار", "ب؟"], "an existing number is replaced");
});

test("JBC-07 a numbered pick plays only from a list the user was shown, never from a fresh one", async () => {
  // The campaign gets more prizes, so it is playable again.
  await db.update(birdCampaigns).set({ inventoryTotal: 10, status: "ACTIVE" }).where(eq(birdCampaigns.id, campaignId));
  const playerC = await account("c");
  const conv = await conversation(playerC);
  const unseen = await turn(playerC, conv, "العب حملة جاسم الطائر الأولى");
  assert.equal(unseen.bird?.kind, "MANUAL_LIST", unseen.raw);
  assert.equal((await db.select().from(birdExposures).where(eq(birdExposures.userId, playerC.id))).length, 0, "no list was shown, so nothing starts");
  const shown = unseen.bird.campaigns.map((item: any) => item.id);
  // Another card comes between the list and the pick: the pick still reads the list that was shown.
  await turn(playerC, conv, "جوائزي");
  const picked = await turn(playerC, conv, "العب الأولى من حملات جاسم الطائر");
  assert.equal(picked.bird?.kind, "PLAY", picked.raw);
  const [exposure] = await db.select().from(birdExposures).where(eq(birdExposures.userId, playerC.id));
  assert.equal(exposure?.birdCampaignId, shown[0]);
});

test("JBC-08 «أضف السؤال الثالث» adds the question as the third, never at the end and never over one", () => {
  const added = parseBirdFields("أضف السؤال الثالث: ما لون العلبة؟ والإجابة: أحمر").stage!;
  assert.equal(added.index, 2, "the number is kept");
  const q = (prompt: string) => ({ prompt, answers: ["x"] });
  assert.deepEqual(withStage({ stages: [q("أ؟"), q("ب؟")] }, added).stages.map((s) => s.prompt), ["أ؟", "ب؟", "ما لون العلبة"]);
  assert.deepEqual(
    withStage({ stages: [q("أ؟"), q("ب؟"), q("ج؟"), q("د؟")] }, added).stages.map((s) => s.prompt),
    ["أ؟", "ب؟", "ما لون العلبة", "ج؟", "د؟"],
    "the old third moves to fourth; nothing is replaced and nothing goes to the end",
  );
  assert.throws(() => withStage({ stages: [q("أ؟")] }, added), (error: any) => error?.code === "STAGE_GAP");
  const plain = parseBirdFields("أضف سؤال: ما المقاس؟ الجواب: كبير").stage!;
  assert.equal(plain.index, "APPEND", "with no number it still goes to the end");
});

test("JBC-09 only a missing campaign reads as «no results yet»; any other stats failure is not hidden", async () => {
  assert.equal(await statsOrNone(Promise.reject(new BirdError(404, "NOT_FOUND", "الحملة غير موجودة."))), null);
  await assert.rejects(statsOrNone(Promise.reject(new Error("connection terminated"))), /connection terminated/);
  await assert.rejects(statsOrNone(Promise.reject(new BirdError(403, "FORBIDDEN", "x"))), (error: any) => error?.code === "FORBIDDEN");
  assert.deepEqual(await statsOrNone(Promise.resolve({ impressions: 3 })), { impressions: 3 });
});

test("JBC-10 the cash amount is the number beside the currency, never the winners count before it", () => {
  const parsed = parseBirdFields("الجائزة نقداً لأول 3 فائزين 5 دنانير").patch;
  assert.equal(parsed.rewardKind, "CASH");
  assert.equal(parsed.rewardValueMinor, 5_000, "5 JOD, not 3");
  assert.equal(parseBirdFields("الجائزة 5 دنانير نقداً").patch.rewardValueMinor, 5_000);
  assert.equal(parseBirdFields("الجائزة: 7 نقدا").patch.rewardValueMinor, 7_000, "a single number with no currency word is the amount");
  // Two bare numbers and no currency word: no amount is guessed.
  assert.equal(parseBirdFields("الجائزة نقدا 3 او 5").patch.rewardValueMinor ?? null, null);
});


test("JBC-11 a decimal cash amount keeps its decimal point", () => {
  assert.equal(parseBirdFields("الجائزة نقداً 2.5 دينار").patch.rewardValueMinor, 2_500, "2.5 JOD, not 5");
  assert.equal(parseBirdFields("الجائزة: 1٫25 دينار نقدا").patch.rewardValueMinor, 1_250, "the Arabic decimal separator too");
  assert.equal(parseBirdFields("الجائزة نقدا 4.75").patch.rewardValueMinor, 4_750, "a single decimal number with no currency word");
});

test("JBC-12 the cloud line is the seller's own words, never a prize, a count or a duration", () => {
  assert.deepEqual(parseBirdFields("نص السحابة: سماعات بنص السعر لأول 3 أيام!").patch, { invite: "سماعات بنص السعر لأول 3 أيام!" });
  assert.deepEqual(parseBirdFields("غيّر نص السحابة إلى «تعال اربح معنا»").patch, { invite: "تعال اربح معنا" });
  assert.deepEqual(parseBirdFields("خلي كلام الغيمة هو: الطائر جاب لك هدية").patch, { invite: "الطائر جاب لك هدية" });
  const both = parseBirdFields("عدد الفائزين 2 ونص السحابة: جرّب حظك");
  assert.equal(both.patch.inventoryTotal, 2, "a field said before the cloud line is still read");
  assert.equal(both.patch.invite, "جرّب حظك");
  assert.deepEqual(parseBirdFields("رجّع نص السحابة الأصلي").patch, { invite: null });
  assert.equal(birdInvite({ advertiser: "متجر سارة" }, { stages: [], invite: "تعال اربح" }), "تعال اربح", "the flying bird says the seller's line");
  assert.equal(birdInvite({ advertiser: "متجر سارة" }, { stages: [] }), "متجر سارة يحضّر لك مفاجأة!");
});

test("JBC-13 the seller sets the cloud line in conversation; the card and the bird show it; the questions keep their version", async () => {
  await publish(seller, "مصباح السحابة");
  const conv = await conversation(seller);
  const asked0 = await turn(seller, conv, "أنشئ حملة جاسم الطائر لمنتجي");
  const created = asked0.bird?.kind === "PICK_LISTING" ? await turn(seller, conv, String(asked0.bird.listings.find((item: any) => item.title === "مصباح السحابة").position)) : asked0;
  assert.equal(created.bird?.kind, "MERCHANT", created.raw);
  const id = created.bird.card.id;
  assert.equal(created.bird.card.invite.own, false);
  assert.match(created.bird.card.invite.text, /يحضّر لك مفاجأة/u, "the default line before the seller writes one");
  const set = await turn(seller, conv, "غيّر نص السحابة إلى مصباح بنص السعر للفائزين!");
  assert.equal(set.bird?.kind, "MERCHANT", set.raw);
  assert.deepEqual(set.bird.card.invite, { text: "مصباح بنص السعر للفائزين!", own: true });
  const [before] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  const asked = await turn(seller, conv, "السؤال: ما لون المصباح؟ الجواب: أبيض");
  assert.equal(asked.bird.card.invite.text, "مصباح بنص السعر للفائزين!", "a new question keeps the cloud line");
  const [after] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
  assert.equal(after?.rulesVersion, before?.rulesVersion, "a draft's question edit and the cloud line bump no version");
  const refused = await turn(seller, conv, "نص السحابة: كلمني على 0791234567");
  assert.equal(refused.bird.card.invite.text, "مصباح بنص السعر للفائزين!", "a contact number is refused, the line stays");
  process.env.DINAR_BIRD_CLOUD_CHECK = "on";
  const insult = await turn(seller, conv, "نص السحابة: يلا يا ابن الكلب اربح");
  assert.equal(insult.bird.card.invite.text, "مصباح بنص السعر للفائزين!", "an insult is refused in code, the line stays");
  assert.match(insult.raw, /كلمة لا تصلح لإعلان/u);
  const unsure = await turn(seller, conv, "نص السحابة: طعام كلاب ببلاش");
  assert.equal(unsure.bird.card.invite.text, "مصباح بنص السعر للفائزين!", "with no model to ask, a doubtful line is not taken");
  const fine = await turn(seller, conv, "نص السحابة: تعال اربح مصباحًا معنا");
  assert.equal(fine.bird.card.invite.text, "تعال اربح مصباحًا معنا");
  delete process.env.DINAR_BIRD_CLOUD_CHECK;
  const reset = await turn(seller, conv, "رجّع نص السحابة الأصلي");
  assert.equal(reset.bird.card.invite.own, false);
});

test("JBC-14 the cloud line check: code for the clear ones, the model only for a doubtful word", async () => {
  const { cloudLineRefusal, judgeCloudLine } = await import("../src/lib/ads/bird-cloud-check");
  for (const line of ["تعال اربح معنا", "عطر الكرز بنص السعر", "دمية هدية لكل فائز", "كسوة العيد وصلت", "زبدة بلدية طازجة", "أدمن على قهوتنا", "نيكون كاميرا لأول فائز", "مخدة قطن هدية"]) assert.equal(judgeCloudLine(line), "FINE", line);
  for (const line of ["يا ابن الكلب", "ش ر م و ط", "شررررموطة", "يلعن ابوك", "fuck you", "مسدس حقيقي هدية"]) assert.equal(judgeCloudLine(line), "REFUSED", line);
  for (const line of ["طعام كلاب مجاني", "مين الغبي اللي ما بيشارك", "لحم بقرة طازج"]) assert.equal(judgeCloudLine(line), "DOUBTFUL", line);
  const asked: string[] = [];
  const check = (text: string, answer: boolean | null) => cloudLineRefusal({ text, marketId: "JO", actorId: seller.id }, async (said) => { asked.push(said); return answer; });
  assert.equal(await check("طعام كلاب مجاني", false), null, "off: as before");
  process.env.DINAR_BIRD_CLOUD_CHECK = "on";
  assert.equal(await check("تعال اربح معنا", false), null);
  assert.ok(await check("يا ابن الكلب", true));
  assert.deepEqual(asked, [], "a clear line costs no call");
  assert.equal(await check("طعام كلاب مجاني", true), null);
  assert.ok(await check("مين الغبي اللي ما بيشارك", false));
  assert.ok(await check("طعام كلاب مجاني", null));
  assert.equal(asked.length, 3);
  delete process.env.DINAR_BIRD_CLOUD_CHECK;
});
