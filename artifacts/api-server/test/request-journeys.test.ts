/**
 * Batch 1 in the one conversation (owner acceptance): each journey runs start to finish inside a
 * single conversation per party, with cards from the existing engine, and nothing is sent,
 * published or shared before the user's explicit sentence or button.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, rfqs, serviceRequests } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isRequestTurn } from "../src/ai/request-turns";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { publish, register, turn } = await import("./batch1-helpers");

const actions = (card: any) => JSON.stringify(card ?? {}).match(/"message":"[^"]+"/gu) ?? [];

test("detection stays narrow", () => {
  for (const phrase of ["أبي عروض أسعار على 500 كرتونة", "أرسل طلب العروض", "طلبات التسعير", "سعري للطلب 1: 1.75", "أحتاج سباك في خلدا", "انشر طلب الخدمة", "طلبات الخدمات", "ردي على طلب الخدمة 1: أصل خلال ساعة", "ردود طلب الخدمة", "اختر مقدم الخدمة 2", "شارك رقمي مع مقدم الخدمة"])
    assert.ok(isRequestTurn(phrase), phrase);
  for (const phrase of ["ابحث عن سباك", "كم سعر الكرتونة؟", "أحتاج جوال", "أبي أبيع كراتين", "عرض بـ15 لمدة 3 أيام"]) assert.ok(!isRequestTurn(phrase), phrase);
});

test("performance journey: one answer, a card with each listing's figures and an «افتح» that focuses it", async () => {
  const seller = await register("بائع رحلة الأداء");
  await publish(seller, "مروحة سقف رحلة");
  await publish(seller, "مكنسة رحلة");
  const first = await turn(seller.cookie, "كيف أداء عروضي؟");
  assert.equal(first.insight?.topic, "PERFORMANCE", first.body);
  assert.equal(first.insight.metrics.length, 2);
  const opened = await turn(seller.cookie, "الأول", first.conversationId);
  assert.match(opened.body, /حددت «/u, opened.body);
});

test("RFQ journey: search → draft card → edit by speech → send → seller quotes in their chat → buyer compares and contacts", async () => {
  const [buyer, s1, s2] = await Promise.all(["مشتري رحلة التسعير", "مورد رحلة 1", "مورد رحلة 2"].map(register));
  await publish(s1, "كراتين تغليف رحلة متينة", "2");
  await publish(s2, "كراتين تغليف رحلة مقواة", "2.2");

  const before = await turn(buyer.cookie, "أبي عروض أسعار على 500 كرتونة");
  assert.match(before.body, /ابحث أولًا/u, "without results the RFQ asks for a search first");

  const conv = before.conversationId;
  const search = await turn(buyer.cookie, "أريد كراتين تغليف رحلة", conv);
  assert.ok(search.body.length > 0);
  const draft = await turn(buyer.cookie, "أبي عروض أسعار على 500 كرتونة", conv);
  assert.equal(draft.surface, "RFQ_REVIEW", draft.body);
  assert.equal(draft.card?.state, "PENDING_REVIEW");
  assert.ok(actions(draft.card).some((a) => a.includes("أرسل طلب العروض")));
  assert.equal((await db.select().from(rfqs).where(eq(rfqs.buyerId, buyer.id))).length, 0, "nothing is sent before «أرسل»");

  const edited = await turn(buyer.cookie, "الكمية 300", conv);
  assert.match(JSON.stringify(edited.card), /"value":"300"/u, edited.body);

  const sent = await turn(buyer.cookie, "أرسل طلب العروض", conv);
  assert.equal(sent.surface, "RFQ_STATUS", sent.body);
  assert.match(sent.body, /أرسلت طلب عروض الأسعار إلى 2 موردين/u);
  const [stored] = await db.select().from(rfqs).where(eq(rfqs.buyerId, buyer.id));
  assert.equal(stored?.quantity, 300);
  assert.match((await turn(buyer.cookie, "أرسل طلب العروض", conv)).body, /لا توجد مسودة/u, "a second «أرسل» sends nothing");

  // The seller works in their own single conversation.
  const inbox = await turn(s1.cookie, "طلبات التسعير");
  assert.equal(inbox.surface, "RFQ_INBOX", inbox.body);
  const quoted = await turn(s1.cookie, "سعري للطلب 1: 1.8 التوصيل خلال يومين", inbox.conversationId);
  assert.match(quoted.body, /أرسلت عرضك/u, quoted.body);
  const s2Inbox = await turn(s2.cookie, "طلبات التسعير");
  await turn(s2.cookie, "اعتذر عن الطلب 1", s2Inbox.conversationId);

  const compared = await turn(buyer.cookie, "تابع عروض الأسعار", conv);
  assert.equal(compared.surface, "RFQ_STATUS");
  assert.match(compared.body, /1 من 2 موردين ردوا/u, compared.body);
  assert.match(JSON.stringify(compared.card), /1\.800/u);
  assert.match(JSON.stringify(compared.card), /540\.000/u, "300 × 1.800, computed by the server");
  const contact = await turn(buyer.cookie, "تواصل مع المورد 1", conv);
  assert.equal(contact.surface, "SELLER_CONTACT", contact.body);
});

test("service journey: need → review card → publish → provider answers in their chat → requester chooses and shares the number", async () => {
  const [requester, provider, other] = await Promise.all(["طالب خدمة رحلة", "سباك رحلة", "مزود آخر رحلة"].map(register));
  const draft = await turn(requester.cookie, "أحتاج سباك في خلدا بميزانية 25");
  assert.equal(draft.surface, "SERVICE_REQUEST_REVIEW", draft.body);
  assert.match(JSON.stringify(draft.card), /خلدا/u);
  assert.equal((await db.select().from(serviceRequests).where(eq(serviceRequests.requesterId, requester.id))).length, 0, "nothing is published before «انشر»");
  const conv = draft.conversationId;
  const published = await turn(requester.cookie, "انشر طلب الخدمة", conv);
  assert.equal(published.surface, "SERVICE_REQUESTS", published.body);

  const board = await turn(provider.cookie, "طلبات الخدمات");
  assert.equal(board.surface, "SERVICE_BOARD", board.body);
  assert.ok(!JSON.stringify(board.card).includes(requester.id));
  const place = (JSON.stringify(board.card).match(/"title":"(\d)\. (?:أحتاج )?سباك في خلدا/u) ?? [])[1];
  assert.ok(place, JSON.stringify(board.card));
  const replied = await turn(provider.cookie, `ردي على طلب الخدمة ${place}: أصل خلال ساعة بـ 20`, board.conversationId);
  assert.match(replied.body, /أرسلت ردك/u, replied.body);

  const followed = await turn(requester.cookie, "ردود طلب الخدمة", conv);
  assert.match(followed.body, /وصله 1 رد/u, followed.body);
  assert.match(JSON.stringify(followed.card), /20\.000/u);
  const chosen = await turn(requester.cookie, "اختر مقدم الخدمة 1", conv);
  assert.match(chosen.body, /لم يُشارك رقمك بعد/u, chosen.body);

  const beforeShare = await turn(provider.cookie, "ردودي على الخدمات", board.conversationId);
  assert.match(beforeShare.body, /اختارك أصحاب 1/u, beforeShare.body);
  assert.ok(!JSON.stringify(beforeShare.card).includes("service-requester-phone"), "no number before consent");

  await turn(requester.cookie, "شارك رقمي مع مقدم الخدمة", conv);
  const afterShare = await turn(provider.cookie, "ردودي على الخدمات", board.conversationId);
  assert.ok(JSON.stringify(afterShare.card).includes("service-requester-phone"), "the chosen provider sees the shared number");
  const outsider = await turn(other.cookie, "ردودي على الخدمات");
  assert.ok(!JSON.stringify(outsider).includes("service-requester-phone"), "nobody else sees it");
});

test("freelance project journey: need → review card → publish → freelancer offers → owner chooses and shares", async () => {
  const [owner, freelancer] = await Promise.all(["صاحب مشروع رحلة", "مستقل رحلة"].map(register));
  for (const phrase of ["أحتاج مصمم لشعار مطعم", "عندي مشروع: موقع لمحل ورد", "انشر المشروع", "المشاريع", "ردي على المشروع 1: أنجزه خلال 3 أيام بـ 40", "اختر المستقل 1", "شارك رقمي مع المستقل"]) assert.ok(isRequestTurn(phrase), phrase);
  const draft = await turn(owner.cookie, "أحتاج مصمم لشعار مطعم شاورما بميزانية 50");
  assert.equal(draft.surface, "SERVICE_REQUEST_REVIEW", draft.body);
  assert.match(JSON.stringify(draft.card), /مشروع عمل حر/u);
  assert.match(JSON.stringify(draft.card), /عن بُعد/u, "a freelance project is remote unless a place is named");
  assert.ok(actions(draft.card).some((a) => a.includes("انشر المشروع")));
  assert.equal((await db.select().from(serviceRequests).where(eq(serviceRequests.requesterId, owner.id))).length, 0, "nothing is published before «انشر»");
  const conv = draft.conversationId;
  const published = await turn(owner.cookie, "انشر المشروع", conv);
  assert.match(published.body, /نشرت المشروع للمستقلين/u, published.body);
  const [stored] = await db.select().from(serviceRequests).where(eq(serviceRequests.requesterId, owner.id));
  assert.equal(stored?.categoryId, "digital-services");

  const board = await turn(freelancer.cookie, "المشاريع");
  assert.equal(board.surface, "SERVICE_BOARD", board.body);
  const place = (JSON.stringify(board.card).match(/"title":"(\d)\. مصمم لشعار مطعم/u) ?? [])[1];
  assert.ok(place, JSON.stringify(board.card));
  const services = await turn(freelancer.cookie, "طلبات الخدمات");
  assert.ok(!JSON.stringify(services.card ?? {}).includes("مصمم لشعار مطعم"), "projects stay on their own board");
  const offered = await turn(freelancer.cookie, `ردي على المشروع ${place}: أنجزه خلال 3 أيام بـ 40`, board.conversationId);
  assert.match(offered.body, /أرسلت ردك لصاحب الطلب بسعر 40/u, offered.body);

  const followed = await turn(owner.cookie, "ردود المشروع", conv);
  assert.match(followed.body, /وصله 1 رد/u, followed.body);
  const chosen = await turn(owner.cookie, "اختر المستقل 1", conv);
  assert.match(chosen.body, /لم يُشارك رقمك بعد/u, chosen.body);
  await turn(owner.cookie, "شارك رقمي مع المستقل", conv);
  const mine = await turn(freelancer.cookie, "ردودي على الخدمات", board.conversationId);
  assert.ok(JSON.stringify(mine.card).includes("service-requester-phone"), "the chosen freelancer sees the shared number");
});
