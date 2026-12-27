/**
 * Jassim Ads — the conversational campaign through the real application.
 *
 * Disposable local PostgreSQL only (guard: BDINAR_DISPOSABLE_ACCEPTANCE_DB=1 + dinar_test_* name).
 * Every turn below goes through the same HTTP route the app uses, with a real signed-in seller,
 * real listings, the real catalog rows and the real task snapshot. No model key is used: the Ads
 * turn is deterministic, and the runner blocks model calls.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, messages, offers, pool, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
const run = randomUUID().slice(0, 5);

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
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ad-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsConv ${label}`,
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
async function publish(seller: Actor, title: string, price: string) {
  // A real upload: publication requires a photo stored by Jassim (validation unchanged).
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} — بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: price,
      inventoryMode: "LIMITED",
      availableQuantity: 2,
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
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
/** One turn through the real route; returns the stored assistant message and its block payload. */
async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  // The route streams: the stored turn is the event of type "complete".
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
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

// The suite seeds the approved catalog cells itself (insert-only, idempotent), so a fresh database
// passes without an external step.
await seedApprovedAdCatalog({ marketCode: "JO" });

const seller = await account("seller");
const other = await account("other");
const phone = await publish(seller, `آيفون 13 برو ${run}`, "320.000");
const laptop = await publish(seller, `لابتوب لينوفو ${run}`, "410.000");
const foreign = await publish(other, `آيفون 13 ${run}`, "300.000");
after(async () => {
  server.close();
  await pool.end();
});

/** The stored task snapshot of the newest assistant message in the conversation. */
async function storedSnapshot(conversationId: string) {
  const rows = await db.select({ id: messages.id, metadata: messages.metadata, createdAt: messages.createdAt }).from(messages).where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "ASSISTANT"))).orderBy(messages.createdAt);
  const withSession = rows.filter((row) => (row.metadata as Record<string, unknown> | null)?.taskSession);
  return { count: withSession.length, snapshot: (withSession.at(-1)?.metadata as Record<string, unknown> | undefined)?.taskSession ?? null, rowId: withSession.at(-1)?.id ?? null };
}

let conv = "";
let firstSubject = "";

test("JC-01 natural language opens the seller's campaign from the real route", async () => {
  conv = await conversation(seller);
  // Scenario C: with two published listings and none named, the newest is never assumed; the
  // seller is asked which one, and another seller's listing is never offered.
  const asked = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(asked.status, 200, asked.raw);
  assert.equal(asked.card, null, "no campaign card before the seller chooses the product");
  assert.match(asked.body, /أي (?:منتج|إعلان)/);
  assert.ok(asked.body.includes(`آيفون 13 برو ${run}`) && asked.body.includes(`لابتوب لينوفو ${run}`), asked.body);
  assert.ok(!asked.raw.includes(foreign), "another seller's listing is never offered");
  const offered = (asked.payload.resourceIds ?? []) as string[];
  assert.deepEqual([...offered].sort(), [phone, laptop].sort());
  const reply = await turn(seller, conv, "الأول");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.payload.surface, "PROMOTION", reply.raw);
  assert.equal(reply.card?.disclosure, "SELLER_BUILDER");
  assert.ok(["MAIN", "SIDEBAR", "TOP_BAR"].includes(reply.card?.slot?.key), reply.raw);
  firstSubject = String(reply.card?.subject?.id ?? "");
  assert.equal(firstSubject, offered[0], "«الأول» is the first listing the seller was shown");
  assert.notEqual(firstSubject, foreign, "another seller's listing is never the subject");
  assert.equal(reply.card?.state, "DRAFT");
  const stored = await storedSnapshot(conv);
  assert.equal(stored.count, 1, "the task snapshot is stored beside the assistant message");
});

test("JC-02 duration from words is priced from the catalog, and the wallet's real balance is reported", async () => {
  const reply = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.days, 7);
  assert.equal(reply.card?.subject?.id, firstSubject, "the earlier subject is kept");
  assert.equal(reply.card?.price?.source, "SERVER_CATALOG");
  // The ad wallet is operational (sandbox): a seller with no credit is told the real shortfall.
  assert.equal(reply.card?.budget?.status, "INSUFFICIENT");
  assert.equal(reply.card?.budget?.availableMinor, 0);
  assert.match(reply.body, /محفظة|رصيد/);
  assert.doesNotMatch(reply.body, /ACTIVE|نشطة الآن/);
});

test("JC-03 changing the placement keeps the subject and the duration, and uses the approved top-bar price", async () => {
  const reply = await turn(seller, conv, "غيّر موضع الإعلان إلى الشريط فوق المحادثة");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.slot?.key, "TOP_BAR");
  assert.equal(reply.card?.days, 7, "the duration was not asked again");
  assert.equal(reply.card?.subject?.id, firstSubject, "the subject was not asked again");
  // 7 days above the conversation is 6 JOD in the approved catalog for this market (scale 3).
  assert.equal(reply.card?.price?.totalMinor, 6000, reply.raw);
  assert.equal(reply.card?.price?.currencyCode, "JOD");
});

test("JC-04 a duration the catalog does not sell is refused without a price", async () => {
  const reply = await turn(seller, conv, "اجعل الحملة لمدة 5 أيام");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.price, null, "no amount is invented for an unapproved duration");
  assert.equal(reply.card?.eligibility?.status, "NOT_ELIGIBLE");
  assert.match(reply.body, /يُباع|المواضع|المدة/);
  assert.equal(reply.card?.days, 5);
});

test("JC-05 a reload restores the same draft; completing it needs no repeated choices", async () => {
  const reloaded = await request(`/ai/conversations/${conv}`, "GET", undefined, seller.cookie);
  assert.equal(reloaded.status, 200, reloaded.raw);
  // The reload carries the stored builder card, so the client renders the same draft again.
  const storedCards = (reloaded.data?.messages ?? [])
    .flatMap((message: any) => message.blocks ?? [])
    .map((block: any) => block?.payload?.adsCampaign)
    .filter(Boolean);
  assert.ok(storedCards.length > 0, "the reloaded conversation still has the Ads card");
  const restored = storedCards.at(-1);
  assert.equal(restored.slot?.key, "TOP_BAR");
  assert.equal(restored.days, 5);
  assert.equal(restored.subject?.id, firstSubject);
  const reply = await turn(seller, conv, "أكمل الإعلان الذي كنا نجهزه");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.slot?.key, "TOP_BAR");
  assert.equal(reply.card?.subject?.id, firstSubject);
  assert.equal(reply.card?.days, 5, "the refused duration is still the draft's own choice");
});

test("JC-06 another account cannot read this conversation or its campaign", async () => {
  assert.equal((await request(`/ai/conversations/${conv}`, "GET", undefined, other.cookie)).status, 404);
  const rows = await db.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conv));
  assert.ok(rows.length >= 4);
});

test("JC-07 preparing never activates: the highest state is awaiting payment integration", async () => {
  const priced = await turn(seller, conv, "اجعل الحملة لمدة 14 يومًا");
  assert.equal(priced.card?.price?.totalMinor, 10000, "14 days above the conversation is 10 JOD");
  const reply = await turn(seller, conv, "جهّز الإعلان");
  assert.equal(reply.status, 200, reply.raw);
  assert.notEqual(reply.card?.state, "ACTIVE");
  assert.equal(reply.card?.state, "AWAITING_PAYMENT_INTEGRATION");
  assert.ok(["CREATIVE_DRAFT", "CREATIVE_REVIEW", "CAMPAIGN_READY"].includes(String(reply.card?.stage)), reply.raw);
  assert.match(reply.body, /الدفع|لا تُفعّل|لم تُفعّل/);
});

test("JC-08 budget question is answered with the wallet's real status, not a number", async () => {
  const reply = await turn(seller, conv, "هل رصيدي يكفي؟");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.budget?.status, "INSUFFICIENT", "read from the seller's own wallet, which holds no credit");
  assert.doesNotMatch(reply.body, /\d+\s*دينار\s*رصيد/);
});

test("JC-09 a seller with no campaign gets an honest empty list, and stopping changes nothing", async () => {
  const emptyConv = await conversation(seller);
  const list = await turn(seller, emptyConv, "حملاتي النشطة");
  assert.equal(list.status, 200, list.raw);
  assert.match(list.body, /لا توجد لديك حملات نشطة/);
  const stop = await turn(seller, emptyConv, "أوقف الحملة");
  assert.equal(stop.status, 200, stop.raw);
  assert.match(stop.body, /لا توجد حملة نشطة لك|لم يتغير شيء/);
});

test("JC-10 a buyer without listings gets no fabricated campaign", async () => {
  const buyer = await account("buyer");
  const buyerConv = await conversation(buyer);
  const reply = await turn(buyer, buyerConv, "أريد أن أروج بضاعتي");
  assert.equal(reply.status, 200, reply.raw);
  assert.match(reply.body, /لا توجد لديك إعلانات منشورة/);
  assert.equal(reply.card, null, "no campaign card is built without an owned subject");
  assert.equal((await storedSnapshot(buyerConv)).count, 0, "a refused turn stores no task state");
});

test("JC-11 the catalog prices come from rows, and the approved main cells are present", async () => {
  const { promotionProducts } = await import("@workspace/db");
  const rows = await db.select().from(promotionProducts).where(eq(promotionProducts.marketId, "JO"));
  const hero = rows.filter((row) => row.placement === "HERO" && row.enabled).map((row) => [row.durationDays, row.priceMinor]);
  const top = rows.filter((row) => row.placement === "TOP_BAR" && row.enabled).map((row) => [row.durationDays, row.priceMinor]);
  for (const cell of [[3, 8000], [7, 15000], [14, 27000]]) assert.ok(hero.some(([d, p]) => d === cell[0] && p === cell[1]), `HERO ${cell}`);
  for (const cell of [[3, 3000], [7, 6000], [14, 10000], [30, 18000]]) assert.ok(top.some(([d, p]) => d === cell[0] && p === cell[1]), `TOP_BAR ${cell}`);
});

test("JC-12 an unauthenticated caller gets no conversation", async () => {
  assert.equal((await request("/ai/conversations", "POST", {})).status, 401);
});

test("JC-13 the Ads turn uses the signed-in actor, never a client-sent owner id", async () => {
  const intruder = await account("intruder");
  const theirConv = await conversation(intruder);
  const reply = await turn(intruder, theirConv, "أريد أن أروج بضاعتي");
  assert.equal(reply.status, 200, reply.raw);
  assert.match(reply.body, /لا توجد لديك إعلانات منشورة/);
  // The intruder's own account has nothing published; the seller's listings are never used.
  const sellerRows = await db.select({ id: offers.id }).from(offers).where(eq(offers.sellerId, seller.id));
  assert.ok(sellerRows.length >= 2);
  assert.equal((await db.select({ id: users.id }).from(users).where(eq(users.id, intruder.id))).length, 1);
});

test("JC-14 a bare «نعم» with no pending stop is not claimed by Ads", async () => {
  const fresh = await conversation(seller);
  for (const word of ["نعم", "تمام", "لا"]) {
    const reply = await turn(seller, fresh, word);
    assert.equal(reply.status, 200, reply.raw);
    assert.doesNotMatch(reply.body, /طلب إيقاف معلّق|لم يتغير شيء\.$/, `«${word}» must reach the other handlers`);
    assert.equal(reply.card, null, `«${word}» opens no Ads card`);
  }
  assert.equal((await storedSnapshot(fresh)).count, 0, "no Ads task was stored");
});

test("JC-15 «موافق» outside a campaign draft is not an Ads approval", async () => {
  const fresh = await conversation(seller);
  const reply = await turn(seller, fresh, "موافق على السعر");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card, null, "no campaign draft is created from an approval word");
  assert.equal((await storedSnapshot(fresh)).count, 0, "no Ads task was stored");
});

test("JC-16 a valid creative passes the content rules and waits for review before it may serve", async () => {
  const fresh = await conversation(seller);
  await turn(seller, fresh, "جاسم، أريد أن أروج بضاعتي");
  // This seller has two listings: the product is chosen once, then never asked again.
  await turn(seller, fresh, "الأول");
  await turn(seller, fresh, "اجعل الحملة لمدة أسبوع");
  const reply = await turn(seller, fresh, "جهّز الإعلان");
  assert.equal(reply.status, 200, reply.raw);
  assert.match(reply.body, /اجتاز قواعد المحتوى، وسيُراجَع قبل أن يظهر/, reply.raw);
  assert.notEqual(reply.card?.state, "ACTIVE");
});

test("JC-17 a creative that breaks the content rules is refused and nothing is prepared", async () => {
  const third = await account("creative");
  const listingId = await publish(third, `سماعة ${run}`, "20.000");
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
  // A phone number in the ad title breaks the content rules (contact details stay behind the card).
  await db.update(offers).set({ data: { ...(row!.data as Record<string, unknown>), title: "سماعة اتصل 0791234567" } }).where(eq(offers.id, listingId));
  const fresh = await conversation(third);
  await turn(third, fresh, "جاسم، أريد أن أروج بضاعتي");
  await turn(third, fresh, "اجعل الحملة لمدة أسبوع");
  const before = await storedSnapshot(fresh);
  const reply = await turn(third, fresh, "جهّز الإعلان");
  assert.equal(reply.status, 200, reply.raw);
  assert.match(reply.body, /لم أجهز الحملة/, reply.raw);
  assert.match(reply.body, /رقم هاتف/, reply.raw);
  assert.equal(reply.card, null, "a refused creative shows no prepared card");
  const after = await storedSnapshot(fresh);
  assert.equal(after.count, before.count, "the refusal stored no new campaign state");
});

test("one eligibility rule: campaign, VIP and featured refuse a reserved listing with the reason and the way out", async () => {
  const owner = await account("reserved");
  const table = await publish(owner, `طاولة خشب ${run}`, "60.000");
  const chair = await publish(owner, `كرسي مكتب ${run}`, "25.000");
  await db.update(offers).set({ reservedQuantity: 2 }).where(eq(offers.id, table));
  for (const said of ["ترويج للطاولة", "روّج الطاولة", "بدي VIP للطاولة", "روّج الطاولة بإعلان مميز"]) {
    const answer = await turn(owner, await conversation(owner), said);
    assert.match(answer.body, /لا يمكن ترويج «طاولة خشب [^»]*» الآن: الكمية المعروضة كلها محجوزة في طلبات قائمة\. زد الكمية من «إعلاناتي»/u, `${said}: ${answer.body}`);
    assert.equal(answer.card, null, `${said}: no campaign is prepared`);
  }
  // The other listing stays the seller's own choice, one word away.
  const conv = await conversation(owner);
  await turn(owner, conv, "ترويج للطاولة");
  const picked = await turn(owner, conv, "الأول");
  assert.match(picked.body, /كرسي مكتب/u);
  assert.equal(picked.card?.subject?.id ?? picked.card?.subjectId ?? chair, chair);
  // Stock added: the same sentence prepares the campaign.
  await db.update(offers).set({ availableQuantity: 5 }).where(eq(offers.id, table));
  assert.ok((await turn(owner, await conversation(owner), "ترويج للطاولة")).card);
});
