/**
 * PR-A9 (DINAR_BIRD_ON_REQUEST): the Bird on request inside the cooldown, and the visitor's bird.
 * Disposable local PostgreSQL only; no provider, no network.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { birdCampaigns, birdEvents, birdRewardContacts, birdRewards, businessDelegations, commercialLedger, db, negotiations, offers, pool, promotionCampaigns, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { birdExposures, birdParticipations } from "@workspace/db";
import { approveBirdCampaign, createBirdDraft, updateBirdCampaign } from "../src/lib/ads/jassim-bird";
import { birdIntent, birdNamedStore } from "../src/ai/bird-phrases";
import { suggestedQuestion } from "../src/lib/ads/bird-suggestion";
import { birdQuestionPart, isGuestJassimBirdMessage, normalizeBirdText, parseBirdFields } from "../src/ai/jassim-bird-turn";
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
    displayName: `BirdR ${label}`,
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
after(async () => {
  server.close();
  await pool.end();
});
const on = (value: boolean) => {
  if (value) process.env.DINAR_BIRD_ON_REQUEST = "true";
  else delete process.env.DINAR_BIRD_ON_REQUEST;
};

const seller = await account("seller");
const campaignId = await liveCampaign(seller, { rules: question("ما لون السماء؟", "أزرق"), rewardKind: "PHYSICAL", rewardLabel: "قلم", inventoryTotal: 20 });
const player = await account("player");

test("BR-00 Bird switched off: the two calls every page makes get an ordinary answer; the rest stays 404", async () => {
  const before = process.env.DINAR_JASSIM_ADS;
  delete process.env.DINAR_JASSIM_ADS;
  try {
    for (const path of ["/jassim-bird/current", "/jassim-bird/guest"]) {
      const off = await request(path);
      assert.equal(off.status, 200, off.raw);
      assert.deepEqual(off.data, { status: "NONE", reason: "DISABLED" });
    }
    assert.equal((await request("/jassim-bird/cooldown")).status, 404);
  } finally {
    if (before === undefined) delete process.env.DINAR_JASSIM_ADS;
    else process.env.DINAR_JASSIM_ADS = before;
  }
});

test("BR-01 flag off: nothing changes (no visitor bird; asking in the cooldown gives no bird)", async () => {
  on(false);
  const guest = await request("/jassim-bird/guest");
  assert.equal(guest.data.status, "NONE");
  assert.equal(guest.data.reason, "DISABLED");
  const first = await request("/jassim-bird/current", "GET", undefined, player.cookie);
  assert.equal(first.data.status, "SHOW", first.raw);
  await request(`/jassim-bird/exposures/${first.data.bird.exposureId}/dismiss`, "POST", {}, player.cookie);
  assert.equal((await request("/jassim-bird/current", "GET", undefined, player.cookie)).data.reason, "COOLDOWN");
  const asked = await turn(player, await chat(player), "أبي جاسم الطائر");
  assert.notEqual(asked.bird?.kind, "PLAY", asked.raw.slice(0, 400));
});

test("BR-02 flag on: asking gets a bird now inside the cooldown, and the cooldown starts again when it ends", async () => {
  on(true);
  try {
    assert.equal((await request("/jassim-bird/current", "GET", undefined, player.cookie)).data.reason, "COOLDOWN");
    const before = Date.now();
    const asked = await turn(player, await chat(player), "نادي جاسم الطائر");
    assert.equal(asked.bird?.kind, "PLAY", asked.raw.slice(0, 600));
    assert.equal(asked.bird.bird.campaign.id, campaignId);
    const [exposure] = await db.select().from(birdExposures).where(eq(birdExposures.id, asked.bird.exposureId));
    assert.equal(exposure!.mode, "AUTO", "a requested bird is an automatic round");
    await request(`/jassim-bird/exposures/${asked.bird.exposureId}/dismiss`, "POST", {}, player.cookie);
    const after = await request("/jassim-bird/cooldown", "GET", undefined, player.cookie);
    assert.ok(Date.parse(after.data.cooldownUntil) >= before + 3 * 60 * 60 * 1000 - 5_000, after.raw);
    // «حملات جاسم الطائر» still lists the cards.
    const listed = await turn(player, await chat(player), "اعرض حملات جاسم الطائر");
    assert.equal(listed.bird?.kind, "MANUAL_LIST", listed.raw.slice(0, 400));
  } finally {
    on(false);
  }
});

test("BR-03 a visitor sees the bird's public face only; nothing is recorded; once per window", async () => {
  on(true);
  try {
    const exposuresBefore = (await db.select().from(birdExposures)).length;
    const participationsBefore = (await db.select().from(birdParticipations)).length;
    const jo = "bdinar_guest_market=JO";
    const shown = await request("/jassim-bird/guest", "GET", undefined, jo);
    assert.equal(shown.data.status, "SHOW", shown.raw);
    assert.ok(shown.cookie, "the visitor gets a server-issued guest id");
    assert.equal(shown.data.teaser.campaignId, campaignId);
    assert.match(shown.data.teaser.signupMessage, /لن تُحسب عليك أي محاولة/);
    assert.doesNotMatch(shown.raw, /ما لون السماء|أزرق|exposureId|answers/u, "no question, answer or round reaches a visitor");
    assert.equal((await db.select().from(birdExposures)).length, exposuresBefore);
    assert.equal((await db.select().from(birdParticipations)).length, participationsBefore);
    const again = await request("/jassim-bird/guest", "GET", undefined, `${shown.cookie}; ${jo}`);
    assert.equal(again.data.status, "NONE", again.raw);
    assert.equal(again.data.reason, "COOLDOWN");
    // A signed-in caller is never served the visitor's face.
    assert.equal((await request("/jassim-bird/guest", "GET", undefined, player.cookie)).data.status, "NONE");
  } finally {
    on(false);
  }
});

test("BR-04 after sign-up the same campaign opens", async () => {
  const fresh = await account("after-signup");
  const opened = await request(`/jassim-bird/campaigns/${campaignId}/play`, "POST", {}, fresh.cookie);
  assert.equal(opened.status, 200, opened.raw);
  assert.equal(opened.data.bird.campaign.id, campaignId);
});

const CALLS: Record<string, string[]> = {
  PLAY: ["بدي أربح", "العب واربح", "بدي ألعب وأربح", "كيف أربح جائزة؟", "كيف أربح معك؟", "في جوائز؟", "شو المسابقات اليوم؟", "بدي مسابقة", "عندك تحديات؟", "وين الطائر؟", "نادي الطائر", "طيّر الطائر", "استدعي الطائر", "هات الطائر", "خلي الطائر يطير", "الطائر", "بدي ألعب مع الطائر", "جاسم طير", "أريد أن أربح", "ابعثلي الطائر", "بدي أربح هدية"],
  LIST: ["أريد جاسم الطائر", "أبي جاسم الطائر", "جاسم الطائر", "بدي الطائر", "أريد حملة جاسم الطائر", "اعرض حملات جاسم الطائر الموجودة", "أريد جاسم الطائر الخاص بمطعم النخيل", "بدي جاسم الطائر تبع محل أحمد", "أريد جاسم الطائر لمتجر الورد",
    // Spelled as people type it, and asked of Jassim.
    "جاسم الطاءر", "جااسم الطاءر", "أريد جاسم الطاير", "بدي جاسم الطائير", "جاسم الطار", "جاسم الطير", "أعطني جاسم الطائر", "اعطيني جاسم الطاءر", "أطلب منك جاسم الطائر", "بطلب منك جاسم الطاءر", "محتاج جاسم الطائر", "نريد جاسم الطائر"],
  PROMOTE: ["أريد جاسم الطائر لمنتجي", "أريد جاسم الطائر لمتجري", "روّج لي بالطائر", "روّج لمنتجي بالطائر", "روّج بالطائر لإعلاني «ساعة ذكية»", "أعلن عن منتجي مع جاسم الطائر", "سوي مسابقة على منتجي", "اعمل تحدي لمنتجي", "بدي أعطي جوائز للزباين", "بدي أوزع هدايا لزبائني", "حملة جوائز", "اعمل لي حملة جوائز لمتجري", "خلي الطائر يروج لمنتجي", "بدي الطائر يعلن عن بضاعتي", "كيف أروج لبضاعتي بالطائر؟", "بدي أروج بضاعتي بجاسم الطائر", "أنشئ مسابقة لمتجري", "بدي أبيع بضاعتي بالطائر"],
  HUB: ["شو جاسم الطائر؟", "ما هو جاسم الطائر", "كيف أستخدم الطائر؟", "شو أقدر أعمل مع جاسم الطائر؟", "احكيلي عن جاسم الطائر"],
  NONE: ["بدي أبيع طائر", "طائر كناري", "بدي طائر", "قفص طائر للبيع", "كيف أربح من التجارة؟", "بدي أربح مصاري", "ابحث عن هدايا", "بدي هدية لأمي", "روّج لمنتجي", "اعمل إعلان لمنتجي", "جوائزي", "بدي أشتري هدايا للأطفال", "كم سرعة الطائر؟", "مسابقة شعر", "أوقف حملة الطائر", "اكتب لي قصة عن الطائر", "بدي ألعاب", "بيع لي طائر حسون", "عندك هدايا للأطفال", "كيف أكسب زبائن", "أعلن عن وظيفة", "بدي أبيع قفص طائر", "روّج إعلاني عن طائر الكناري", "ارسل الطائر للمشتري", "اعطني طائر كناري", "بدي طاير حسون", "الطير الحر", "أطلب منك المساعدة"]};

test("BR-05 many ways to call the bird, and a pet bird or a gift is none of them", () => {
  for (const [intent, sentences] of Object.entries(CALLS))
    for (const said of sentences) assert.equal(birdIntent(normalizeBirdText(said)) ?? "NONE", intent, said);
});

test("BR-08 a general request lists the campaigns and offers to promote; a named one shows that store's, or says there is none", async () => {
  for (const [said, name] of [["أريد جاسم الطائر الخاص بمطعم النخيل", "النخيل"], ["بدي جاسم الطائر تبع محل أحمد", "احمد"], ["أريد جاسم الطائر الخاص بالرجل سامي", "سامي"], ["أريد جاسم الطائر لمتجر الورد", "الورد"], ["أريد جاسم الطائر الخاص بمتجري", undefined], ["أريد جاسم الطائر الخاص بي", undefined], ["أريد جاسم الطائر", undefined]] as const)
    assert.equal(birdNamedStore(normalizeBirdText(said)), name, said);
  on(true);
  const palm = await account("palm");
  const palmId = await liveCampaign(palm, { rules: question("كم نخلة؟", "خمس"), rewardKind: "PHYSICAL", rewardLabel: "وجبة", inventoryTotal: 5 }, "وجبة النخيل العائلية");
  await db.update(birdCampaigns).set({ status: "ACTIVE" }).where(eq(birdCampaigns.id, campaignId));
  try {
    const asker = await account("asker");
    const room = await chat(asker);
    const general = await turn(asker, room, "أريد جاسم الطائر");
    assert.equal(general.bird?.kind, "MANUAL_LIST", general.raw.slice(0, 600));
    assert.deepEqual(new Set(general.bird.campaigns.map((item: any) => item.id)), new Set([campaignId, palmId]));
    assert.match(general.body, /أم تريد أن تروّج لمنتجك بجاسم الطائر؟$/u);
    assert.equal((await db.select().from(birdExposures).where(eq(birdExposures.userId, asker.id))).length, 0, "listing starts nothing");
    const named = await turn(asker, room, "أريد جاسم الطائر الخاص بمطعم النخيل");
    assert.deepEqual(named.bird?.campaigns.map((item: any) => item.id), [palmId], named.raw.slice(0, 600));
    const none = await turn(asker, room, "أريد جاسم الطائر الخاص بمحل الياسمين");
    assert.match(none.body, /^لم أجد حملة متاحة لك الآن لجاسم الطائر باسم «الياسمين»/u);
    assert.equal(none.bird?.campaigns.length, 2, none.raw.slice(0, 600));
    // «نعم» answers the closing question: the seller's way, not a round.
    assert.match((await turn(asker, room, "نعم")).body, /انشر منتجك أولًا/u);
    await turn(asker, room, "أريد جاسم الطائر");
    assert.equal((await turn(asker, room, "الأولى")).bird?.kind, "PLAY");
    for (const said of ["جاسم الطائر", "جاسم الطاءر", "جاسم الطير", "يا جاسم الطائر", "جااسم الطاءر", "أعطني جاسم الطاءر", "أطلب منك جاسم الطائر"])
      assert.equal((await turn(asker, await chat(asker), said)).bird?.kind, "MANUAL_LIST", said);
  } finally {
    await db.update(birdCampaigns).set({ status: "PAUSED" }).where(eq(birdCampaigns.id, palmId));
    on(false);
  }
});

test("BR-06 the phrases follow the switch: a player gets a bird, a seller a campaign on the named product", async () => {
  on(false);
  assert.equal(isGuestJassimBirdMessage("بدي أربح"), false);
  assert.equal((await request("/auth/me")).data.birdOnRequest, false);
  on(true);
  try {
    assert.equal(isGuestJassimBirdMessage("بدي أربح"), true);
    assert.equal((await request("/auth/me")).data.birdOnRequest, true);
    const winner = await account("caller");
    const room = await chat(winner);
    const hub = await turn(winner, room, "شو أقدر أعمل مع جاسم الطائر؟");
    assert.equal(hub.bird?.kind, "HUB", hub.raw.slice(0, 600));
    const asked = await turn(winner, room, "بدي أربح");
    assert.equal(asked.bird?.kind, "PLAY", asked.raw.slice(0, 600));
    // While the question is open, calling the bird again is not an answer: no attempt is spent.
    const again = await turn(winner, room, "وين الطائر؟");
    assert.notEqual(again.bird?.outcome?.outcome, "WRONG", again.raw.slice(0, 600));
    assert.equal((await turn(winner, room, "أزرق")).bird?.outcome?.outcome, "WON");

    await publish(seller, "ساعة ذكية 2 ساعة");
    const shop = await chat(seller);
    const picked = await turn(seller, shop, "سوي مسابقة على منتجي");
    assert.equal(picked.bird?.kind, "PICK_LISTING", picked.raw.slice(0, 600));
    const made = await turn(seller, await chat(seller), "روّج بالطائر لإعلاني «ساعة ذكية 2 ساعة»");
    assert.equal(made.bird?.kind, "MERCHANT", made.raw.slice(0, 600));
    assert.equal(made.bird.card.productTitle, "ساعة ذكية 2 ساعة");
    assert.equal(made.bird.card.status, "DRAFT", "nothing is paid or started");
    assert.doesNotMatch(made.body, /حدّثت/u, "the title is not read as a duration");
    // The draft arrives ready, and says what was suggested; the seller's own words come first.
    assert.deepEqual(made.bird.card.missing, []);
    assert.equal(made.bird.card.reward.label, "خصم 10%");
    assert.equal(made.bird.card.winners.total, 5);
    assert.equal(made.bird.card.questions[0].prompt, "هل «ساعة ذكية 2 ساعة» جديد أم مستعمل؟");
    assert.match(made.body, /اقترحت لك: السؤال «.+» وإجابته «جديد»، الجائزة «خصم 10%»، 5 فائزين/u);
    const own = await chat(seller);
    const stated = await turn(seller, own, "أنشئ حملة جاسم الطائر للأول، الجائزة: قهوة مجانية، عدد الفائزين 2");
    assert.equal(stated.bird?.card.reward.label, "قهوة مجانية", stated.raw.slice(0, 600));
    assert.equal(stated.bird.card.winners.total, 2);
    assert.doesNotMatch(stated.body, /خصم 10%/u);
    // Each edit the card sends changes that term alone.
    const edited = await turn(seller, own, "السؤال: كم لونًا للساعة؟ الجواب: ثلاثة");
    assert.equal(edited.bird.card.questions[0].prompt, "كم لونًا للساعة", edited.raw.slice(0, 600));
    assert.equal((await turn(seller, own, "الجائزة: خصم 20%")).bird.card.reward.label, "خصم 20%");
    assert.equal((await turn(seller, own, "عدد الفائزين 8")).bird.card.winners.total, 8);
    const longer = await turn(seller, own, "المدة 7 أيام");
    assert.match(longer.bird.card.duration.label, /7/u);
    assert.equal(longer.bird.card.questions[0].prompt, "كم لونًا للساعة");
    // A draft from before the suggestions is completed by the card's button; the title's «ساعة» is no duration.
    await db.update(birdCampaigns).set({ rules: { stages: [] }, rewardKind: null, rewardLabel: null, inventoryTotal: null }).where(eq(birdCampaigns.id, longer.bird.card.id));
    const completed = await turn(seller, own, "روّج بالطائر لإعلاني «ساعة ذكية 2 ساعة»");
    assert.deepEqual([completed.bird.card.id, completed.bird.card.missing.length, completed.bird.card.duration.label], [longer.bird.card.id, 0, longer.bird.card.duration.label], completed.raw.slice(0, 600));
    for (const [data, prompt, answer] of [
      [{ title: "جاكيت", attributes: { color: "أسود", brand: "Zara" } }, "ما لون «جاكيت»؟", "أسود"],
      [{ title: "جاكيت", attributes: { color: "أسود، أبيض، أحمر", brand: "Zara" } }, "ما ماركة «جاكيت»؟", "Zara"],
      // A question never carries its own answer: another fact is asked, or the name is left out.
      [{ title: "كرسي مكتب أسود مستعمل", attributes: { color: "أسود", brand: "Ikea", condition: "مستعمل" } }, "ما ماركة «كرسي مكتب أسود مستعمل»؟", "Ikea"],
      [{ title: "كرسي مكتب أسود مستعمل", attributes: { condition: "مستعمل" } }, "هل هذا المنتج جديد أم مستعمل؟", "مستعمل"],
      [{ title: "ان البيع جاكيتي" }, "ما المنتج الذي يحمله لك جاسم الطائر؟", "جاكيتي"],
    ] as const) {
      const question = suggestedQuestion(data);
      assert.deepEqual([question?.prompt, question?.answers[0]], [prompt, answer]);
    }
    assert.equal(suggestedQuestion({ title: "12" }), undefined);
    // A seller with nothing published is told what to do first.
    assert.match((await turn(winner, await chat(winner), "روّج لي بالطائر")).body, /انشر منتجك أولًا/u);
  } finally {
    on(false);
  }
});

test("BR-10 the campaign is filled from the composer: the product itself as the prize, half a question, plain words", async () => {
  for (const [said, product, winners] of [
    ["الجائزة: المنتج نفسه مجانًا", "THIS", undefined],
    ["خلي المنتج مجاني للفائز", "THIS", undefined],
    ["الجائزة المنتج نفسه مجاناً وعدد الفائزين 2", "THIS", 2],
    ["الفائز يأخذ المنتج مجانا", "THIS", undefined],
    ["خليها مجانية للفائز", "THIS", undefined],
    ["كوب قهوة سيكون مجانيا للفائز", "NAMED", undefined],
    ["الجائزة: قهوة مجانية", undefined, undefined],
    ["توصيل مجاني للفائز", undefined, undefined],
    ["خصم 20% للفائز وهدية", undefined, undefined],
    ["خلي الفائزين ثلاثة", undefined, undefined],
    ["ثلاثة فائزين", undefined, 3],
    ["لفائز واحد", undefined, 1],
  ] as const) {
    const fields = parseBirdFields(said);
    assert.deepEqual([fields.product, fields.patch.inventoryTotal], [product, winners], said);
  }
  assert.deepEqual(birdQuestionPart("خلي السؤال ما لون الكوب؟"), { question: "ما لون الكوب؟" });
  assert.deepEqual(birdQuestionPart("غيّر الجواب إلى أسود"), { answer: "أسود" });
  assert.equal(birdQuestionPart("ما الجواب؟"), undefined);
  on(true);
  try {
    await publish(seller, "كوب قهوة");
    const room = await chat(seller);
    const made = await turn(seller, room, "روّج بالطائر لإعلاني «كوب قهوة»");
    const id = made.bird?.card.id;
    assert.ok(id, made.raw.slice(0, 600));
    const free = await turn(seller, room, "الجائزة: المنتج نفسه مجانًا");
    assert.deepEqual([free.bird.card.id, free.bird.card.reward.label, free.bird.card.reward.kind, free.bird.card.winners.total], [id, "كوب قهوة مجانًا", "PHYSICAL", 1], free.raw.slice(0, 600));
    // Each winner takes a whole item: the seller's own number is kept, and never raised for them.
    assert.equal((await turn(seller, room, "خلي الفائزين 3")).bird.card.winners.total, 3);
    assert.equal((await turn(seller, room, "ساعة ذكية 2 ساعة مجانا للفائز")).bird.card.reward.label, "ساعة ذكية 2 ساعة مجانًا");
    const other = await turn(seller, room, "المنتج نفسه مجاني للفائز");
    assert.deepEqual([other.bird.card.reward.label, other.bird.card.winners.total], ["كوب قهوة مجانًا", 3]);
    // The prize is whatever the seller writes.
    for (const [prize, kind] of [["عشاء لشخصين في مطعمنا", "PHYSICAL"], ["توصيل مجاني", "COUPON"], ["خصم 5 دنانير", "COUPON"], ["هدية مع الطلب", "PHYSICAL"]] as const) {
      const card = (await turn(seller, room, `الجائزة: ${prize}`)).bird.card;
      assert.deepEqual([card.reward.label, card.reward.kind, card.winners.total], [prize, kind, 3]);
    }
    const help = await turn(seller, room, "ماذا أكتب في السؤال وماذا في الجواب؟");
    assert.match(help.body, /السؤال يطرحه الطائر/u);
    assert.equal(help.bird.card.id, id);
    // The question first, then its answer in its own message.
    const asked = await turn(seller, room, "السؤال: كم حجم الكوب بالمل؟");
    assert.match(asked.body, /ما جوابه الصحيح/u);
    assert.notEqual(asked.bird.card.questions[0].prompt, "كم حجم الكوب بالمل؟");
    assert.equal((await turn(seller, room, "كبير")).bird.card.questions[0].prompt, "كم حجم الكوب بالمل؟");
    const both = await turn(seller, room, "الجواب: كبير أو وسط");
    assert.deepEqual([both.bird.card.questions[0].prompt, both.bird.card.questions[0].answersCount], ["كم حجم الكوب بالمل؟", 2]);
    assert.match((await turn(seller, room, "خليها خمسة أيام")).bird.card.duration.label, /5/u);
    const started = await turn(seller, await chat(seller), "روّج بالطائر لإعلاني «كوب قهوة» والمنتج مجاني للفائز");
    assert.deepEqual([started.bird.card.reward.label, started.bird.card.winners.total], ["كوب قهوة مجانًا", 1], started.body);
    assert.doesNotMatch(started.body, /خصم 10%|5 فائزين/u);
    // The message says which card sent it, for the page to draw the answer in that card's place.
    const press = await request(`/ai/conversations/${room}/turns`, "POST", { message: "خلي الفائزين 2", fromCard: "card-message" }, seller.cookie);
    assert.equal(press.status, 200);
    const read = await request(`/ai/conversations/${room}`, "GET", undefined, seller.cookie);
    assert.equal(read.data.messages.findLast((item: any) => item.actor === "USER").fromCard, "card-message");
  } finally {
    on(false);
  }
});

test("BR-11 the winner's price: only the winner buys at it, once; the public price stays; a cancelled order returns it", async () => {
  const mode = process.env.BDINAR_COMMERCE_MODE;
  delete process.env.BDINAR_COMMERCE_MODE;
  assert.equal(parseBirdFields("الجائزة: المنتج بدينار بدل دينارين").winnerPrice, undefined, "off: the seller's own words");
  process.env.DINAR_DIRECT_ORDERS = "true";
  process.env.DINAR_BIRD_WINNER_PRICE = "true";
  on(true);
  try {
    for (const [said, price] of [
      ["الجائزة: المنتج بدينار بدل دينارين", { minor: 1000, subject: "" }],
      ["الجائزة: المنتج بسعر 1.5 للفائز", { minor: 1500, subject: "" }],
      ["الجائزة: المنتج نفسه بنص دينار", { minor: 500, subject: "" }],
      ["الجائزة: مصباح طاولة بسعر ٣ دنانير", { minor: 3000, subject: "مصباح طاوله" }],
      ["خلي المنتج بدينارين للفائز", { minor: 2000, subject: "" }],
      ["خلي سعره دينار فقط للفائز", { minor: 1000, subject: "" }],
      ["الجائزة: 5 دنانير نقداً", undefined],
      ["الجائزة: خصم 5 دنانير", undefined],
      ["الجائزة: المنتج نفسه مجانًا", undefined],
      ["الجائزة: كوبون بدينار", undefined],
      ["الجائزة: عشاء لشخصين", undefined],
      ["خلي الفائزين 3", undefined],
      ["المدة 3 أيام", undefined],
    ] as const)
      assert.deepEqual(parseBirdFields(said).winnerPrice, price, said);

    const listingId = await publish(seller, "مصباح طاولة");
    const room = await chat(seller);
    const made = await turn(seller, room, "روّج بالطائر لإعلاني «مصباح طاولة»");
    assert.equal(made.bird.card.winnerPriceBelow, "25.000 د.أ", made.raw.slice(0, 600));
    const id = made.bird.card.id;
    assert.match((await turn(seller, room, "الجائزة: المنتج بسعر 30")).body, /أقل من سعر المنتج/u);
    const priced = await turn(seller, room, "الجائزة: المنتج بدينار بدل 25");
    assert.deepEqual([priced.bird.card.reward.label, priced.bird.card.reward.kindLabel], ["مصباح طاولة بسعر 1.000 د.أ", "سعر خاص للفائز"], priced.body);
    assert.match(priced.body, /يبقى سعر المنتج كما هو/u);
    // Another term keeps it, and more winners than pieces cannot be paid for.
    const many = await turn(seller, room, "خلي الفائزين 9");
    assert.deepEqual([many.bird.card.reward.label, many.bird.card.winners.total], ["مصباح طاولة بسعر 1.000 د.أ", 9]);
    await updateBirdCampaign({ actorId: seller.id, id, patch: { rules: question("ما لون المصباح؟", "أبيض") } });
    await topUp(seller, 20_000);
    const refused = await approveBirdCampaign({ actorId: seller.id, market, id });
    assert.equal(refused.status === "REFUSED" && refused.code, "WINNER_PRICE_INVALID", JSON.stringify(refused));
    await updateBirdCampaign({ actorId: seller.id, id, patch: { inventoryTotal: 2 } });
    assert.equal((await approveBirdCampaign({ actorId: seller.id, market, id })).status, "ACTIVE");
    await assert.rejects(updateBirdCampaign({ actorId: seller.id, id, patch: { winnerPriceMinor: 5000 } }), /ثابت بعد التفعيل/u);
    await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(ne(birdCampaigns.id, id), eq(birdCampaigns.status, "ACTIVE")));

    const win = async (label: string) => {
      const winner = await account(label);
      const shown = await request("/jassim-bird/current", "GET", undefined, winner.cookie);
      assert.equal(shown.data.bird?.campaign.id, id, shown.raw);
      await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/open`, "POST", {}, winner.cookie);
      const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "أبيض", idempotencyKey: `k-${randomUUID()}` }, winner.cookie);
      assert.equal(won.data.outcome, "WON", won.raw);
      assert.match(won.data.message, /لتشتري بسعرك/u);
      const pass = async () => (await request(`/jassim-bird/rewards/${won.data.rewardId}`, "GET", undefined, winner.cookie)).data.reward;
      return { winner, rewardId: won.data.rewardId as string, pass };
    };
    const form = (who: Actor) => request(`/direct-orders/form?listingId=${listingId}&ref=${randomUUID()}&another=1`, "GET", undefined, who.cookie);
    const order = (who: Actor, quantity: number, expectedSubtotalMinor: number) =>
      request("/direct-orders", "POST", { listingId, ref: randomUUID(), quantity, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor, another: true }, who.cookie);
    const first = await win("winner-one");
    assert.deepEqual((await first.pass()).buy, { listingId, priceLabel: "1.000 د.أ" });
    const outsider = await account("outsider");
    assert.equal((await order(outsider, 1, 1_000)).status, 409, "nobody else buys at it");
    assert.equal((await form(first.winner)).data.kind, "FORM");
    assert.notEqual((await order(first.winner, 2, 2_000)).status, 201, "one piece only");
    const placed = await order(first.winner, 1, 1_000);
    assert.equal(placed.status, 201, placed.raw);
    assert.deepEqual([(await first.pass()).status, (await first.pass()).buy], ["REDEEMED", null]);
    assert.equal((await order(first.winner, 1, 1_000)).status, 409, "once only");
    const [listing] = await db.select().from(offers).where(eq(offers.id, listingId));
    assert.equal(listing!.unitPriceMinor, 25_000);
    // The seller could not deliver: the prize is the winner's again.
    for (const who of [first.winner, seller]) {
      const ended = await request(`/orders/${placed.data.orderId}/not-completed`, "POST", { outcome: "NOT_COMPLETED" }, who.cookie);
      assert.equal(ended.status, 200, ended.raw);
    }
    assert.equal((await first.pass()).status, "ISSUED");
    assert.equal((await order(first.winner, 1, 1_000)).status, 201);
    // Handed over in the shop by its code: no order can use it after that.
    const second = await win("winner-two");
    const done = await request("/jassim-bird/merchant/redeem", "POST", { code: (await second.pass()).code }, seller.cookie);
    assert.equal(done.data.result.redeemed, true, done.raw);
    assert.equal((await order(second.winner, 1, 1_000)).status, 409);
    const [closed] = await db.select().from(negotiations).where(eq(negotiations.id, second.rewardId));
    assert.equal(closed!.status, "WITHDRAWN");
  } finally {
    // The first campaign flies again for the tests after this one.
    await db.update(birdCampaigns).set({ status: "PAUSED" }).where(eq(birdCampaigns.status, "ACTIVE"));
    await db.update(birdCampaigns).set({ status: "ACTIVE" }).where(eq(birdCampaigns.id, campaignId));
    on(false);
    delete process.env.DINAR_DIRECT_ORDERS;
    delete process.env.DINAR_BIRD_WINNER_PRICE;
    if (mode !== undefined) process.env.BDINAR_COMMERCE_MODE = mode;
  }
});

test("BR-07 a Free seller who asks for a campaign gets the plan's words, and a late answer is told so", async () => {
  on(true);
  const gate = process.env.DINAR_PREMIUM_ADS_GATE;
  process.env.DINAR_PREMIUM_ADS_GATE = "true";
  try {
    const free = await account("free-seller");
    await publish(free, "كرسي مكتب");
    await publish(free, "طاولة مكتب");
    // Two products and none named: the plan is said first, not after one was chosen.
    for (const said of ["روّج بالطائر لإعلاني «كرسي مكتب»", "سوي مسابقة على منتجي", "أنشئ حملة جاسم الطائر"]) {
      const refused = await turn(free, await chat(free), said);
      assert.match(refused.body, /متاح لمشتركي جاسم جو وجاسم برو/u, `${said}: ${refused.raw.slice(0, 500)}`);
      assert.ok(!refused.bird, "no draft is opened");
      assert.match(refused.raw, /"surface":"AI_PLANS"/u, "the plans, with their subscribe buttons");
    }
    const late = await account("late");
    const room = await chat(late);
    const asked = await turn(late, room, "بدي أربح");
    assert.equal(asked.bird?.kind, "PLAY", asked.raw.slice(0, 500));
    await db.update(birdExposures).set({ shownAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 30_000) }).where(eq(birdExposures.id, asked.bird.exposureId));
    assert.match((await turn(late, room, "أزرق")).body, /انتهى وقت هذه الجولة/u);
  } finally {
    if (gate === undefined) delete process.env.DINAR_PREMIUM_ADS_GATE; else process.env.DINAR_PREMIUM_ADS_GATE = gate;
    on(false);
  }
});

test("BR-09 an open round takes an answer, never a request or a question said to Jassim", async () => {
  const { readsAsAnswer } = await import("../src/ai/jassim-bird-turn");
  for (const said of ["أزرق", "الأزرق", "لونها أزرق", "في عمان", "خمس", "اثنين وعشرين", "ساعة ذكية سوداء"]) assert.equal(readsAsAnswer(normalizeBirdText(said)), true, said);
  for (const said of ["كيف حالك؟", "شو هذا", "بدي سماعات", "أريد أن أبيع سيارتي", "قارن بين اللابتوبات", "لماذا لم تفهمني؟", "اعرض السماعات", "شكرا", "مرحبا", "كم سعر التوصيل؟", "أنا قلت لك قبل قليل إن الذي أحتاجه شيء آخر تمامًا"]) assert.equal(readsAsAnswer(normalizeBirdText(said)), false, said);
});
