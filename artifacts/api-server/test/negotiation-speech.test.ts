/**
 * Bargaining the way people say it, from both sides: the offer, the seller's notice, the counter and the
 * agreement. Every step still waits for its own confirmation. No model or provider is contacted.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, notificationLog, pool } from "@workspace/db";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, { DINAR_DIRECT_ORDERS: "true", DINAR_PUSH: "true" });
delete process.env.BDINAR_COMMERCE_MODE;
delete process.env.DINAR_SALES_AGENT;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });
let ip = 0;
async function send(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { "content-type": "application/json", origin, cookie, "X-Forwarded-For": `198.51.8.${(ip++ % 250) + 1}` }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await r.text();
  let data: any;
  try { data = JSON.parse(text); } catch { /* an event stream */ }
  return { status: r.status, data, raw: text, text, headers: r.headers, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function account(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const phoneNumber = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const made = await send("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(made.status, 201, made.text);
  await send("/account/market", "PATCH", { marketId: "JO" }, made.cookie);
  return { cookie: made.cookie, id: (made.data.user?.id ?? made.data.id) as string };
}
async function chat(cookie: string) {
  const made = (await send("/ai/conversations", "POST", {}, cookie)).data;
  const conv = made.id ?? made.conversation?.id;
  return async (message: string) => {
    const r = await send(`/ai/conversations/${conv}/turns`, "POST", { message, clientMessageId: randomUUID() }, cookie);
    const done = r.text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return {}; } }).find((e: any) => e.type === "complete");
    const payload = (done?.assistantMessage?.blocks ?? [])[0]?.payload ?? {};
    return { body: String(done?.assistantMessage?.body ?? ""), n: payload.negotiation ?? {}, payload, raw: r.text };
  };
}
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function listing(cookie: string, title: string, unitPrice: string) {
  const photo = await uploadListingPhoto(`${origin}/api`, cookie);
  const body = { title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice, inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321" };
  const made = await send("/listings", "POST", body, cookie);
  assert.equal(made.status, 201, made.text);
  return made.data.id as string;
}
/** The buyer opens the listing the way the web card does. */
async function open(say: Awaited<ReturnType<typeof chat>>, title: string) {
  const found = await say(`ابحث عن ${title} ${TOKEN}`);
  const shown = await say("افتح الأول");
  assert.ok(shown.payload.presentation === "DETAILS" || found.payload.resourceIds?.length === 1, `${found.body} | ${shown.body}`);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const unread = async (id: string) => (await db.select().from(notificationLog).where(eq(notificationLog.userId, id))).filter((row) => !row.readAt).map((row) => row.event);

const seller = await account("بائع الكراسي");
const buyer = await account("مشتري الكراسي");

test("NS-01 a buyer's offer in everyday words becomes the offer review, and nothing is sent before it", async () => {
  await listing(seller.cookie, "كنبة", "260.000");
  const cases: [string, string][] = [
    ["احكي مع البائع وشوف إذا بينزل لـ 240", "240.000"],
    ["فاوض البائع على 240", "240.000"],
    ["بعطيك 230 دينار بالكنبة", "230.000"],
    ["بتبيعها بـ 235؟", "235.000"],
    ["باخذها بـ 225.5 دينار", "225.500"],
    ["بتعطيني الكنبة بـ 220؟", "220.000"],
    ["تبيعني الكنبة الرمادية بـ 221", "221.000"],
    ["240 دينار", "240.000"],
  ];
  const wrong: string[] = [];
  for (const [said, amount] of cases) {
    const say = await chat(buyer.cookie);
    await open(say, "كنبة");
    const answer = await say(said);
    if (answer.n.action !== "SEND_NEGOTIATION_OFFER" || answer.n.offerAmount !== amount) wrong.push(`${said} → ${answer.n.action} ${answer.n.offerAmount} ${answer.body.slice(0, 160)}`);
  }
  assert.deepEqual(wrong, []);
  const say = await chat(buyer.cookie);
  await open(say, "كنبة");
  assert.match((await say("فاوض البائع")).body, /اكتب المبلغ الذي تعرضه/u);
  assert.equal((await say("طيب 238 دينار")).n.offerAmount, "238.000");
  // «قدّم عرض سعر»: the card asks for the amount in a field, and the field's sentence opens the review of that listing.
  const asked = await say("قدّم عرض سعر");
  assert.deepEqual((asked.payload.advice as { offerAmount?: unknown })?.offerAmount, { currencyCode: "JOD", price: "260.000 JOD" });
  assert.equal((await say("اعرض على البائع 237")).n.offerAmount, "237.000");
  assert.equal((await send("/negotiations/awaiting", "GET", undefined, seller.cookie)).data.count, 0);
});

test("NS-02 the seller hears about the offer, answers in their words, and the buyer agrees", async () => {
  await listing(seller.cookie, "كرسي مكتب", "45.000");
  const buy = await chat(buyer.cookie);
  await open(buy, "كرسي مكتب");
  assert.match((await (await chat(seller.cookie))("شو في جديد عندي؟")).body, /لا جديد الآن/u);
  await buy("بعطيك 30 دينار بالكرسي");
  assert.match((await buy("نعم")).body, /أُرسل عرضك للبائع/u);
  await settle();
  assert.deepEqual(await unread(seller.id), ["deal.offer_new"]);
  const waiting = await send("/negotiations/awaiting", "GET", undefined, seller.cookie);
  assert.deepEqual([waiting.data.count, waiting.data.latest.role, waiting.data.latest.amount], [1, "SELLER", "30.000 JOD"]);

  for (const said of ["شو في جديد عندي؟", "في حدا عرض علي سعر؟", "في جديد؟"]) {
    const sell = await chat(seller.cookie);
    const answer = await sell(said);
    assert.equal(answer.n.view, "LIST", `${said} → ${answer.body}`);
    assert.match(answer.body, /30\.000/u);
  }
  assert.deepEqual(await unread(seller.id), []);
  const fresh = await chat(seller.cookie);
  assert.equal((await fresh("اقبل العرض")).n.action, "ACCEPT_NEGOTIATION");
  await fresh("إلغاء");
  const sell = await chat(seller.cookie);
  await sell("عندي عروض اسعار؟");
  const counter = await sell("طيب 40 دينار");
  assert.deepEqual([counter.n.action, counter.n.view], ["COUNTER_NEGOTIATION", "REVIEW"], counter.body);
  await sell("نعم");
  await settle();
  assert.deepEqual(await unread(buyer.id), ["deal.offer_answered"]);
  assert.equal((await send("/negotiations/awaiting", "GET", undefined, buyer.cookie)).data.latest.role, "BUYER");

  // The buyer comes back later, in another conversation.
  const later = await chat(buyer.cookie);
  const agree = await later("موافق على السعر");
  assert.equal(agree.n.action, "ACCEPT_NEGOTIATION", agree.body);
  assert.equal((await later("طيب 39 دينار")).n.action, "COUNTER_NEGOTIATION");
  await later("نعم");
  const last = await chat(seller.cookie);
  await last("شو في جديد عندي؟");
  assert.equal((await last("موافق على السعر")).n.action, "ACCEPT_NEGOTIATION");
  const agreed = await last("موافق على السعر");
  assert.equal(agreed.n.status, "ACCEPTED", agreed.body);
  assert.equal(agreed.n.agreedAmount, "39.000");
  await settle();
  const order = await chat(buyer.cookie);
  await order("وش صار على عرضي؟");
  assert.doesNotMatch((await order("اطلبه")).body, /لا يوجد سعر/u);
});

test("NS-03 the same words elsewhere keep their meaning", async () => {
  const say = await chat(buyer.cookie);
  assert.notEqual((await say("بدي كرسي بـ 30 دينار")).payload.surface, "NEGOTIATION_REVIEW");
  const other = await chat((await account("بلا عروض")).cookie);
  assert.notEqual((await other("اقبل العرض")).payload.surface, "NEGOTIATION_REVIEW");
});

test("NS-06 the live test's words: an amount beside a position, a title as it is written, and an accept that asks once", async () => {
  const owner = await account("بائع الطاولات");
  const asker = await account("مشتري الطاولات");
  await listing(owner.cookie, "طاولة سفرة خشب", "12.000");
  await listing(owner.cookie, "طاولة سفرة زجاج", "14.000");
  // The title alone, exactly as the card writes it.
  const titled = await (await chat(asker.cookie))(`طاولة سفرة زجاج ${TOKEN}`);
  assert.equal(titled.payload.resourceIds?.length ?? titled.payload.listings?.length, 1, titled.body);

  const buy = await chat(asker.cookie);
  const found = await buy(`ابحث عن طاولة سفرة ${TOKEN}`);
  const second = found.payload.resourceIds?.[1];
  assert.ok(second, found.body);
  const offer = await buy("بدي أقدم عرض 10 دنانير على الطاولة الثانية");
  assert.deepEqual([offer.n.view, Number(offer.n.offerAmount), offer.n.listingId], ["REVIEW", 10, second], offer.body);
  assert.match((await buy("نعم")).body, /أُرسل عرضك للبائع/u);

  // Typed, «اقبل العرض» is reviewed; the card's button names the amount, and another amount is never accepted.
  const typed = await chat(owner.cookie);
  assert.equal((await typed("اقبل العرض")).n.view, "REVIEW");
  await typed("إلغاء");
  const card = await chat(owner.cookie);
  await card("عندي عروض اسعار؟");
  const wrong = await card("نعم، أقبل العرض بـ 9");
  assert.notEqual(wrong.n.status, "ACCEPTED", wrong.body);
  const pressed = await card("نعم، أقبل العرض بـ 10");
  assert.deepEqual([pressed.n.status, pressed.n.agreedAmount], ["ACCEPTED", "10.000"], pressed.body);
  // «شو صار على عرضي؟» once answered leaves no notice behind.
  await settle();
  await (await chat(asker.cookie))("شو صار على عرضي؟");
  assert.deepEqual(await unread(asker.id), []);
});

test("NS-07 «أؤكد» sends the reviewed offer, and an offer the conversation moved past is reviewed again, never stuck", async () => {
  const owner = await account("بائع الخزانة");
  const asker = await account("مشتري الخزانة");
  await listing(owner.cookie, "خزانة ملابس", "120.000");
  const awaiting = async () => (await send("/negotiations/awaiting", "GET", undefined, owner.cookie)).data.count;

  const buy = await chat(asker.cookie);
  await open(buy, "خزانة ملابس");
  const review = await buy("بعطيك 100 دينار بالخزانة");
  assert.equal(review.n.view, "REVIEW", review.body);
  // The conversation moves on: a bare yes sends nothing, and says how to go on.
  await buy(`ابحث عن خزانة ملابس ${TOKEN}`);
  const late = await buy("أؤكد");
  assert.doesNotMatch(late.body, /أُرسل عرضك/u);
  assert.equal(await awaiting(), 0);
  // Naming the offer reviews the same offer again; only the new review is confirmed.
  const again = await buy("إرسال العرض");
  assert.deepEqual([again.n.view, again.n.action, again.n.offerAmount], ["REVIEW", "SEND_NEGOTIATION_OFFER", "100.000"], again.body);
  assert.notEqual(again.n.actionId, review.n.actionId);
  assert.equal(await awaiting(), 0);
  const sent = await buy("أؤكد");
  assert.match(sent.body, /أُرسل عرضك للبائع/u);
  assert.equal(await awaiting(), 1);
  // Already sent: the same words do not open it again.
  assert.notEqual((await buy("إرسال العرض")).n.view, "REVIEW");
  assert.equal(await awaiting(), 1);
});

test("NS-08 the notice of an answer opens on the answer, for an acceptance and a refusal, and the earlier step no longer waits", async () => {
  const owner = await account("بائع المكتبة");
  const asker = await account("مشتري المكتبة");
  await listing(owner.cookie, "مكتبة خشبية", "80.000");
  const buy = await chat(asker.cookie);
  await open(buy, "مكتبة خشبية");
  await buy("بعطيك 70 دينار بالمكتبة");
  const sent = await buy("نعم");
  assert.match(sent.raw, /لم يُتفق على سعر بعد/u);
  const sell = await chat(owner.cookie);
  await sell("شو في جديد عندي؟");
  await sell("اقبل السعر");
  assert.equal((await sell("نعم")).n.status, "ACCEPTED");
  await settle();
  assert.deepEqual(await unread(asker.id), ["deal.offer_answered"]);
  const news = await chat(asker.cookie);
  const answer = await news("شو في جديد عندي؟");
  assert.deepEqual([answer.n.view, answer.n.status, answer.n.agreedAmount], ["STATUS", "ACCEPTED", "70.000"], answer.body);
  assert.match(answer.body, /قبل البائع عرضك/u);
  assert.deepEqual(await unread(asker.id), []);
  assert.doesNotMatch((await news("اطلبه")).body, /لا يوجد سعر/u);
  // The seller decided it, so it is no news to them.
  assert.match((await (await chat(owner.cookie))("شو في جديد عندي؟")).body, /لا جديد الآن/u);
  // The buyer's first conversation, read again.
  const list = (await send("/ai/conversations", "GET", undefined, asker.cookie)).data;
  const ids = (list.conversations ?? list.items ?? list).map((row: { id: string }) => row.id);
  const texts = await Promise.all(ids.map(async (id: string) => (await send(`/ai/conversations/${id}`, "GET", undefined, asker.cookie)).text));
  assert.ok(texts.some((text) => /تم الاتفاق على السعر بعد هذه الخطوة/u.test(text)));
  assert.ok(texts.every((text) => !/لم يُتفق على سعر بعد/u.test(text)));

  await listing(owner.cookie, "رف حائط", "20.000");
  const other = await account("مشتري الرف");
  const shelf = await chat(other.cookie);
  await open(shelf, "رف حائط");
  await shelf("بعطيك 9 دينار بالرف");
  await shelf("أؤكد");
  const refuse = await chat(owner.cookie);
  await refuse("شو في جديد عندي؟");
  await refuse("ارفض العرض");
  await refuse("نعم");
  assert.match((await (await chat(other.cookie))("شو في جديد عندي؟")).body, /رفض البائع عرضك/u);
});

test("NS-09 a counter waiting among the buyer's other offers opens as its card, and every way of answering it works", async () => {
  const owner = await account("بائع المكاتب");
  const asker = await account("مشتري المكاتب");
  await listing(owner.cookie, "مكتب دراسي", "12.000");
  await listing(owner.cookie, "مصباح قراءة", "20.000");
  const buy = await chat(asker.cookie);
  await open(buy, "مصباح قراءة");
  await buy("بعطيك 15 دينار بالمصباح");
  await buy("نعم");
  const offerAndCounter = async (offer: number, counter: number) => {
    const say = await chat(asker.cookie);
    await open(say, "مكتب دراسي");
    await say(`بعطيك ${offer} دينار بالمكتب`);
    await say("نعم");
    const sell = await chat(owner.cookie);
    const offers = await sell("شو في جديد عندي؟");
    const at = (offers.n.items as any[]).findIndex((item) => String(item.title).startsWith("مكتب")) + 1;
    await sell(`عرض مضاد ${counter}${at ? ` على رقم ${at}` : ""}`).then(async (review) => { if (review.n.view !== "REVIEW") { await sell(at === 1 ? "الأول" : "الثاني"); await sell(`عرض مضاد ${counter}`); } });
    const written = await sell(`عرض مضاد ${counter}`);
    assert.deepEqual([written.n.view, Number(written.n.proposedAmount)], ["REVIEW", counter], written.body);
    assert.equal((await sell("نعم")).n.status, "COUNTERED");
  };
  const waiting = async () => (await send("/negotiations/awaiting", "GET", undefined, asker.cookie)).data;

  await offerAndCounter(8, 10);
  assert.deepEqual([(await waiting()).count, (await waiting()).latest.role], [1, "BUYER"]);
  // The strip's button: the counter itself, with its amount, though another offer of theirs is open too.
  const say = await chat(asker.cookie);
  const card = await say("شو في جديد عندي؟");
  assert.deepEqual([card.n.view, card.n.action, card.n.status, card.n.counterAmount], ["REVIEW", "ACCEPT_NEGOTIATION", "PENDING", "10.000"], card.body);
  // The buyer's own list names the amount and keeps the decision on the row.
  const mine = await say("عروض أسعاري");
  assert.equal(mine.n.view, "LIST", mine.body);
  assert.match(mine.body, /10\.000/u);
  const row = (mine.n.items as any[]).findIndex((item) => item.status === "COUNTERED");
  assert.deepEqual(mine.n.items[row].decisions.includes("ACCEPT"), true);
  const refused = await say(row === 0 ? "ارفض الأول" : "ارفض الثاني");
  assert.equal(refused.n.action, "REJECT_NEGOTIATION", refused.body);
  await say("إلغاء");
  // A named amount is accepted only when it is the one on the table; nothing starts a search.
  const wrong = await say("أقبل العرض المضاد بـ9");
  assert.match(wrong.body, /10\.000/u);
  assert.equal((await waiting()).count, 1);
  for (const words of ["أقبل العرض المضاد بـ10", "اقبل العرض المقابل", "أقبل العرض بـ10 دنانير"]) {
    const review = await (await chat(asker.cookie))(words);
    assert.deepEqual([review.n.view, review.n.action], ["REVIEW", "ACCEPT_NEGOTIATION"], `${words}: ${review.body}`);
  }
  // «قبول» answers the card, also after the conversation asked something in between.
  const plain = await chat(asker.cookie);
  await plain("عروض أسعاري");
  const review = await plain("قبول");
  assert.deepEqual([review.n.view, review.n.action], ["REVIEW", "ACCEPT_NEGOTIATION"], review.body);
  assert.equal((await waiting()).count, 1);
  const agreed = await plain("قبول");
  assert.deepEqual([agreed.n.status, agreed.n.agreedAmount], ["ACCEPTED", "10.000"], agreed.body);
  assert.equal((await waiting()).count, 0);
});

test("NS-10 the example amount fits the listing's own price", async () => {
  const asker = await account("مشتري الكتب");
  const buy = await chat(asker.cookie);
  await open(buy, "مصباح قراءة");
  const asked = await buy("بدي أتفاوض على السعر");
  assert.match(asked.body, /اعرض على البائع 18/u);
  assert.doesNotMatch(asked.body, /85/u);
});
