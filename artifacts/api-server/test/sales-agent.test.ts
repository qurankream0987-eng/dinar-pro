/**
 * «جاسم روح بِع لي»: the marketer and the seller (DINAR_SALES_AGENT, owner decision 26/12). The seller's
 * limits, answers and offers inside them, the order from the agreement, and products told to people who
 * searched and found nothing. Real HTTP, disposable loopback DB, no model.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, demandSignals, listingPromotions, listingSalesRules, markets, negotiations, offers, orders, pool, promotionProducts, salesAgentEvents } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_SALES_AGENT = "true";
const { default: app } = await import("../src/app");
const { sellerReply, unitPriceFor } = await import("../src/lib/sales-agent");
const { questionParts, sellerWordsFor } = await import("../src/ai/listing-fact-question");
const { salesAgentIntent } = await import("../src/ai/sales-agent-turn");
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.49.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_000 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Direct-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, second, stranger] = await Promise.all(["بائع روح بع", "مشتري يفاوض", "مشترٍ يبحث", "غريب"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, extra: object = {}) {
  const made = await request("/listings", "POST", { title, description: "ماكينة منزلية بحالة ممتازة. تأتي مع غطاء زجاجي", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 9, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const DAY = 86_400_000;
await db.insert(promotionProducts).values({ id: "sa-demand-7d", marketId: "JO", name: "روح بِع لي", priceMinor: 4_000, currencyCode: "JOD", durationDays: 7, placement: "DEMAND", productType: "DEMAND_CAPTURE", subjectKinds: ["LISTING"] } as any).onConflictDoNothing();
/** The paid service, as a finished payment leaves it. */
async function serve(listingId: string) {
  await db.insert(listingPromotions).values({ id: randomUUID(), listingId, sellerId: seller!.id, marketId: "JO", productId: "sa-demand-7d", productNameSnapshot: "روح بِع لي", categoryIdSnapshot: "other", priceMinorSnapshot: 4_000, currencyCodeSnapshot: "JOD", placementSnapshot: "DEMAND", productTypeSnapshot: "DEMAND_CAPTURE", durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", startsAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 7 * DAY) } as any);
}
const LIMITS = { active: true, acceptOrders: true, lowestPrice: "15", bulkQuantity: 3, bulkPercent: 20, deliveryNote: "التوصيل داخل عمان بدينارين", notes: "ضمان سنة من المحل.\nلا يوجد إرجاع بعد فتح العلبة" };
const conversation = async (cookie: string) => {
  const started = await request("/ai/conversations", "POST", {}, cookie);
  return async (message: string) => {
    const turn = await request(`/ai/conversations/${started.data.id}/turns`, "POST", { message }, cookie);
    const complete = turn.raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
    assert.ok(complete, turn.raw.slice(0, 400));
    return complete.assistantMessage as { body: string; blocks: any[] };
  };
};
const negotiationOf = (message: { blocks: any[] }) => message.blocks.find((block) => block.payload?.negotiation)?.payload.negotiation;

await test("SA-00 pure: no answer passes the seller's limits", () => {
  const limits = { floorMinor: 15_000, bulkQuantity: 3, bulkDiscountBps: 2_000 };
  const base = { limits, listedMinor: 20_000, quantity: 1, scale: 3 };
  assert.deepEqual(sellerReply({ ...base, offerMinor: 15_000, round: 0 }), { decision: "ACCEPT" });
  assert.deepEqual([0, 1, 2, 9].map((round) => (sellerReply({ ...base, offerMinor: 5_000, round }) as any).amountMinor), [17_500, 16_250, 15_000, 15_000]);
  assert.deepEqual(sellerReply({ ...base, offerMinor: null, round: 0 }), { decision: "COUNTER", amountMinor: 17_500, final: false });
  assert.equal(unitPriceFor(limits, 20_000, 3), 16_000);
  const fixed = { floorMinor: null, bulkQuantity: null, bulkDiscountBps: null };
  assert.deepEqual(sellerReply({ ...base, limits: fixed, offerMinor: 19_999, round: 0 }), { decision: "COUNTER", amountMinor: 20_000, final: true });
  assert.equal(sellerReply({ ...base, listedMinor: null, offerMinor: 1, round: 0 }), null, "a product with no price stays with its seller");
  for (let run = 0; run < 3_000; run++) {
    const listed = 1 + Math.floor(Math.random() * 50_000);
    const floor = 1 + Math.floor(Math.random() * listed);
    const offer = 1 + Math.floor(Math.random() * listed);
    const reply = sellerReply({ limits: { ...fixed, floorMinor: floor }, listedMinor: listed, offerMinor: offer, quantity: 1, round: run % 4, scale: 3 })!;
    if (reply.decision === "ACCEPT") assert.ok(offer >= floor);
    else assert.ok(reply.amountMinor >= floor && reply.amountMinor <= listed && reply.amountMinor > offer, JSON.stringify({ listed, floor, offer, reply }));
  }
});

await test("SA-01 pure: answers are the seller's own words, or nothing", () => {
  const rules = { deliveryNote: LIMITS.deliveryNote, notes: LIMITS.notes, bulkQuantity: 3, bulkDiscountBps: 2_000 };
  const listing = { title: "ماكينة قهوة", description: "ماكينة منزلية. تأتي مع غطاء زجاجي", unitPriceMinor: 20_000 };
  const say = (question: string) => sellerWordsFor(question, rules, listing, (minor) => `${minor / 1000} JOD`);
  assert.equal(say("هل عليها ضمان؟"), "ضمان سنة من المحل");
  assert.equal(say("في توصيل؟"), LIMITS.deliveryNote);
  assert.equal(say("هل معها غطاء؟"), "تأتي مع غطاء زجاجي");
  assert.match(say("كم السعر لو أخذت كمية؟")!, /3 قطع.*16 JOD/u);
  for (const question of ["هل هي مقاومة للماء؟", "هل هذه ماكينة؟", "ما عاصمة الأردن؟"]) assert.equal(say(question), undefined, question);
  assert.deepEqual(questionParts("فيه ضمان وتوصيل؟"), ["فيه ضمان", "توصيل"]);
  for (const one of ["كم الوزن وزنها كامل؟", "هل فيها واي فاي؟", "هل عليها ضمان؟"]) assert.equal(questionParts(one).length, 1, one);
});

await test("SA-02 pure: the seller's words open the card; other words do not", () => {
  for (const said of ["البائع والمسوّق", "تقرير المسوق", "حدود البيع", "حدود التفاوض", "أقل سعر أقبله", "شو بعت لي", "كيف البيع في منتجاتي", "عدّل حدود البائع"]) assert.equal(salesAgentIntent(said), true, said);
  for (const said of ["من البائع؟", "تواصل مع البائع", "أريد أن أبيع", "كم سعره", "جاسم روح بيع لي", "أقل سعر عندك"]) assert.equal(salesAgentIntent(said), false, said);
});

let id = "";
await test("SA-03 the limits are the owner's, private, and do nothing before the service is paid", async () => {
  id = await publish(`ماكينة قهوة ${TOKEN}`);
  assert.equal((await request(`/sales-agent/listings/${id}`, "PUT", LIMITS, stranger!.cookie)).status, 404);
  assert.equal((await request(`/sales-agent/listings/${id}`, "PUT", LIMITS)).status, 401);
  assert.equal((await request(`/sales-agent/listings/${id}`, "PUT", { ...LIMITS, lowestPrice: "21" }, seller!.cookie)).status, 400);
  assert.equal((await request(`/sales-agent/listings/${id}`, "PUT", { ...LIMITS, bulkPercent: null }, seller!.cookie)).status, 400);
  const saved = await request(`/sales-agent/listings/${id}`, "PUT", LIMITS, seller!.cookie);
  assert.deepEqual([saved.status, saved.data.rules?.lowestPrice, saved.data.rules?.bulkPercent], [200, "15", 20], saved.raw);
  assert.deepEqual((await request("/sales-agent", "GET", undefined, stranger!.cookie)).data.items, []);
  const say = await conversation(second!.cookie);
  await say(`ابحث عن ماكينة قهوة ${TOKEN}`);
  await say("اعرض على البائع 16");
  const sent = await say("إرسال العرض");
  assert.deepEqual([negotiationOf(sent)?.status, negotiationOf(sent)?.agentNote], ["OPEN", undefined], sent.body);
});

await test("SA-04 Jassim answers, negotiates down to the limit, and the agreement becomes an accepted order", async () => {
  await serve(id);
  const say = await conversation(buyer!.cookie);
  await say(`ابحث عن ماكينة قهوة ${TOKEN}`);
  const warranty = await say("هل عليها ضمان؟");
  assert.match(warranty.body, /ضمان سنة من المحل/u);
  assert.match((await say("هل يوجد توصيل؟")).body, /بدينارين/u);
  assert.match((await say("فيه ضمان وتوصيل؟")).body, /البائع يقول عن .*ضمان سنة من المحل.*بدينارين/u, "both halves");
  assert.match((await say("هل معها غطاء ورخصة؟")).body, /مذكور في إعلان .*غطاء زجاجي.*لم يذكر شيئًا عن «رخصه»/u, "the listing's words are not called the seller's, and the open half is named");
  await say("اعرض على البائع 10");
  const first = await say("إرسال العرض");
  assert.deepEqual([negotiationOf(first)?.status, negotiationOf(first)?.counterAmount], ["COUNTERED", "17.500"], first.body);
  assert.match(first.body, /نيابةً عن البائع.*17\.5 JOD.*3 قطع.*16 JOD/u);
  assert.doesNotMatch(JSON.stringify(first), /15\.000|"15"|15 JOD/u, "the lowest price is not told");
  await say("عرض مقابل 15.5");
  const agreed = await say("نعم");
  assert.deepEqual([negotiationOf(agreed)?.status, negotiationOf(agreed)?.agreedAmount], ["ACCEPTED", "15.500"], agreed.body);
  const order = await say("اطلبه");
  const block = order.blocks.find((item) => item.payload?.surface === "CHECKOUT");
  assert.equal(block?.payload.resourceId, id, JSON.stringify(order).slice(0, 400));
  const placed = await request("/direct-orders", "POST", { listingId: id, ref: block.payload.resultSetId, quantity: 1, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: 15_500 }, buyer!.cookie);
  assert.deepEqual([placed.data?.status, placed.data?.total], ["ACCEPTED", "15.500"], placed.raw);
  assert.equal((await db.select().from(offers).where(eq(offers.id, id)))[0]!.unitPriceMinor, 20_000, "the public price is unchanged");
});

await test("SA-05 an order at the published price is accepted for the seller and shown to them", async () => {
  const placed = await request("/direct-orders", "POST", { listingId: id, ref: randomUUID(), quantity: 1, method: "CASH_IN_PERSON", phone: "+962790000556", expectedSubtotalMinor: 20_000 }, second!.cookie);
  assert.deepEqual([placed.data?.status, placed.data?.automatic], ["ACCEPTED", "SETTING"], placed.raw);
  const waiting = await request("/direct-orders/awaiting", "GET", undefined, seller!.cookie);
  assert.equal(waiting.data.accepted, true, waiting.raw);
});

await test("SA-06 best price, a switched-off seller, and a question with no answer", async () => {
  const say = await conversation(stranger!.cookie);
  await say(`ابحث عن ماكينة قهوة ${TOKEN}`);
  await say("هل هي مقاومة للماء؟");
  assert.equal((await db.select().from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, id), eq(salesAgentEvents.kind, "QUESTION_OPEN")))).length, 1);
  await say("كم آخر سعر؟");
  const asked = await say("نعم");
  assert.deepEqual([negotiationOf(asked)?.status, negotiationOf(asked)?.counterAmount], ["COUNTERED", "17.500"], asked.body);
  await request(`/sales-agent/listings/${id}`, "PUT", { ...LIMITS, active: false, acceptOrders: false }, seller!.cookie);
  const other = await conversation(second!.cookie);
  await other(`ابحث عن ماكينة قهوة ${TOKEN}`);
  await other("اعرض على البائع 11");
  assert.equal(negotiationOf(await other("إرسال العرض"))?.status, "OPEN", "the seller answers by hand");
  await request(`/sales-agent/listings/${id}`, "PUT", LIMITS, seller!.cookie);
});

await test("SA-07 a product that appears later is told to who searched and found nothing; free unlabelled, paid labelled", async () => {
  const say = await conversation(second!.cookie);
  await say(`ابحث عن طابعة ${TOKEN}ية`);
  const [signal] = await db.select().from(demandSignals).where(eq(demandSignals.state, "ZERO_RESULTS"));
  assert.ok(signal, "the empty search is remembered");
  const mine = async (cookie: string) => (await request("/demand-requests/matches", "GET", undefined, cookie)).data.matches.filter((row: any) => row.title.includes("طابعة"));
  assert.deepEqual(await mine(second!.cookie), []);
  const free = await publish(`طابعة ${TOKEN}ية مكتبية`);
  const [match] = await mine(second!.cookie);
  assert.deepEqual([match?.listingId, match?.status, match?.sponsored, match?.source], [free, "UNREAD", false, "SEARCH"]);
  assert.deepEqual(await mine(stranger!.cookie), [], "only who searched");
  assert.deepEqual(await mine(seller!.cookie), []);
  await serve(free);
  assert.equal((await mine(second!.cookie))[0]?.sponsored, true);
  const opened = await say("تنبيهاتي");
  assert.match(opened.body + JSON.stringify(opened.blocks), /بحثت سابقًا عن/u);
  const [seen] = await mine(second!.cookie);
  assert.equal(seen?.status, "SEEN");
  const events = await db.select().from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, free), eq(salesAgentEvents.kind, "MATCH_SHOWN")));
  assert.equal(events.length, 1);
  assert.ok(!JSON.stringify(events).includes(second!.id), "the event names no one");
  assert.match(opened.body, /أخفِ إعلانات روح بيع لي/u);
  await say("أخفِ إعلانات روح بيع لي");
  assert.deepEqual(await mine(second!.cookie), [], "the person can stop it");
});

await test("SA-08 the seller's card: the report counts what happened, with advice and no buyer", async () => {
  const say = await conversation(seller!.cookie);
  const opened = await say("البائع والمسوّق");
  assert.equal(opened.blocks.some((block) => block.payload?.advice?.salesAgent === true), true, JSON.stringify(opened).slice(0, 400));
  const desk = await request("/sales-agent", "GET", undefined, seller!.cookie);
  const item = desk.data.items.find((row: any) => row.listingId === id);
  assert.deepEqual([item.report.questionsAnswered, item.report.questionsOpen, item.report.offersCountered, item.report.offersAccepted, item.report.orders], [4, 1, 2, 1, 2], desk.raw);
  assert.ok(item.report.advice.some((line: string) => line.includes("صور")) && item.report.advice.some((line: string) => line.includes("لم أجد جوابه")));
  for (const person of [buyer!, second!, stranger!]) assert.ok(!desk.raw.includes(person.id));
  // Bounded: after 200 answers the question goes to the seller as before.
  await db.insert(salesAgentEvents).values(Array.from({ length: 200 }, () => ({ id: randomUUID(), listingId: id, kind: "QUESTION_ANSWERED" as const, ref: randomUUID() })));
  const ask = await conversation(buyer!.cookie);
  await ask(`ابحث عن ماكينة قهوة ${TOKEN}`);
  assert.doesNotMatch((await ask("هل عليها ضمان؟")).body, /ضمان سنة/u);
});

await test("SA-09 off: no route, no answer, no match", async () => {
  process.env.DINAR_SALES_AGENT = "false";
  try {
    assert.equal((await request("/sales-agent", "GET", undefined, seller!.cookie)).status, 404);
    assert.deepEqual((await request("/demand-requests/matches", "GET", undefined, second!.cookie)).data.matches, []);
  } finally { process.env.DINAR_SALES_AGENT = "true"; }
  assert.ok((await db.select().from(listingSalesRules)).length && (await db.select().from(negotiations)).length && (await db.select().from(orders)).length);
});

server.close();
await pool.end();
