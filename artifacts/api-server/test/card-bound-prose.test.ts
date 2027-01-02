/**
 * Answer quality with C-12 safety: the model's own explanation is kept when it is bound to the
 * card it ships with, and replaced by DINAR's facts line otherwise. Pure function, no provider.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { askedByModel, cardBoundModelProse, keptAdvice, keptModelProse, numbersIn, overBudgetNote, resultFacts } from "../src/ai/smart-turn";

const pixel = { id: "p", title: "جوال بكسل 7 مستعمل", unitPrice: "180.000" };
const redmi = { id: "r", title: "جوال ريدمي نوت 12", unitPrice: "120.000" };
const sofa = { id: "s", title: "كنبة زاوية رمادية", unitPrice: "250.000" };
const ac = { id: "a", title: "مكيف سبليت 18 ألف", unitPrice: "300.000" };
const read = (...listings: object[]) => [{ tool: "searchListings", status: "SUCCEEDED", result: { listings } }];

test("a helpful answer about the card keeps the model's voice", () => {
  const prose = "بكسل 7 خيار ممتاز للاستخدام اليومي: كاميرا قوية وتحديثات طويلة، وسعره 180 دينار. إذا كانت البطارية أولويتك فاسأل البائع عن حالتها.";
  assert.equal(cardBoundModelProse(prose, read(pixel), [pixel]), prose);
  // A comparison across the two listings in the card, with both real prices.
  const compare = "الفرق بين بكسل 7 بسعر 180 وريدمي نوت بسعر 120 هو 60؛ بكسل أقوى بالكاميرا وريدمي أوفر.";
  assert.equal(cardBoundModelProse(compare, read(pixel, redmi), [pixel, redmi]), undefined, "60 is a derived amount, not a card price: DINAR's calculator owns it");
  assert.ok(cardBoundModelProse("بكسل 7 أقوى بالكاميرا وريدمي نوت أوفر للبطارية.", read(pixel, redmi), [pixel, redmi]));
});

test("C-12: prose about a listing that is not in the card is replaced", () => {
  // The original live defect: the reply described the sofa while the card showed the AC.
  assert.equal(cardBoundModelProse("الكنبة الزاوية الرمادية مناسبة لصالتك", read(sofa, ac), [ac]), undefined);
  // Paraphrased product words still count, with or without the article.
  assert.equal(cardBoundModelProse("الكنبه هي الأنسب لك", read(sofa, ac), [ac]), undefined);
});

test("amounts, actions and empty references are refused", () => {
  assert.equal(cardBoundModelProse("بكسل 7 بسعر 150 فقط", read(pixel), [pixel]), undefined, "a price not in the card");
  assert.equal(cardBoundModelProse("تمت إضافة بكسل 7 إلى السلة", read(pixel), [pixel]), undefined, "a completed action");
  assert.equal(cardBoundModelProse("كلام عن منتج غير موثق", read(pixel), [pixel]), undefined, "names nothing in the card");
  assert.equal(cardBoundModelProse(undefined, read(pixel), [pixel]), undefined);
});

test("advice asked for is kept with its general figures, never with an amount of its own", () => {
  const asked = "شو بتنصحني أشتري جوال بحدود 150 دينار؟";
  const prose = "اختر ذاكرة 8 غيغابايت وبطارية 5000 مللي أمبير على الأقل، وضمن 150 دينار ابحث عن تحديثات طويلة.";
  assert.equal(cardBoundModelProse(prose, read(pixel), [pixel]), undefined);
  assert.equal(cardBoundModelProse(prose, read(pixel), [pixel], asked), prose);
  assert.equal(cardBoundModelProse("خذه بسعر 90 دينار", read(pixel), [pixel], asked), undefined, "an amount nobody stated");
  assert.equal(cardBoundModelProse("الكنبة أنسب لك", read(sofa, pixel), [pixel], asked), undefined);
  assert.match(overBudgetNote(asked, [pixel]) ?? "", /فوق 150 التي ذكرتها/u);
  assert.match(overBudgetNote(asked, [pixel, redmi]) ?? "", /بعضها فوق 150/u);
  assert.equal(overBudgetNote(asked, [redmi]), undefined);
  assert.equal(overBudgetNote("بدي جوال", [pixel]), undefined);
});

test("one sentence with a number of its own does not cost the whole answer", () => {
  const card = [pixel, redmi];
  const answer = "وجدت 2 خيارات تناسبك. بكسل 7 أقوى بالكاميرا بسعر 180 دينار. الفرق بينهما 60 دينار. وريدمي نوت أوفر للبطارية.\n1. بكسل للتصوير\n2. ريدمي للاستخدام الطويل";
  const kept = keptModelProse(answer, read(...card), card);
  assert.match(kept ?? "", /^وجدت 2 خيارات تناسبك\. بكسل 7 أقوى بالكاميرا بسعر 180 دينار\. وريدمي نوت أوفر/u);
  assert.match(kept ?? "", /1\. بكسل للتصوير\n2\. ريدمي/u);
  assert.doesNotMatch(kept ?? "", /60/u, "a derived amount is never shown");
  assert.equal(keptModelProse("بكسل ممتاز. خذه بسعر 2 دينار.", read(...card), card), "بكسل ممتاز.", "the count of results is no price");
  // The safety rules hold for the whole text.
  assert.equal(keptModelProse("بكسل ممتاز. الكنبة أجمل بسعر 99.", read(sofa, pixel), [pixel]), undefined);
  assert.equal(keptModelProse("بكسل ممتاز بسعر 99. تمت إضافة بكسل إلى السلة", read(pixel), [pixel]), undefined);
  assert.equal(keptModelProse("بسعر 99 فقط", read(pixel), [pixel]), undefined);
});

test("what the model asked follows the facts, and the facts name the nearest five", () => {
  assert.equal(askedByModel("الخيارات كثيرة جدًا. ما ميزانيتك التقريبية؟", read(pixel), [pixel]), "ما ميزانيتك التقريبية؟");
  assert.equal(askedByModel("هل تناسبك الكنبة؟", read(sofa, pixel), [pixel]), undefined);
  assert.equal(askedByModel("هل يناسبك 90 دينار؟", read(pixel), [pixel]), undefined);
  const many = Array.from({ length: 24 }, (_, i) => ({ title: `سماعة ${i}`, unitPrice: "10.000", currency: "JOD", isSponsored: i === 0 }));
  const facts = resultFacts(many);
  assert.match(facts, /^وجدت 23 من العروض/u);
  assert.equal(facts.match(/«/gu)?.length, 5);
  assert.ok(!facts.includes("«سماعة 0»"), "an ad is not named as a nearest result");
});

test("digits of an id, a time or an address are not the listing's numbers", () => {
  const known = numbersIn([{ ...pixel, id: "0b61d9aa-61ab-4c61-9961-61aa61bb61cc", createdAt: "2026-12-28T13:47:59.061Z", imageUrl: "/api/storage/61/x61.jpg", photo: "https://cdn.example/61.png", note: "مستعمل 3 أشهر، 1/2 السعر" }]);
  assert.deepEqual([...known].sort((a, b) => a - b), [1, 2, 3, 7, 180]);
});

test("a heading whose lines were all left out goes with them", () => {
  const prose = "جوال بكسل 7 مستعمل مناسب للتصوير.\n1. **الكاميرا**:\n   - العدسة 64 ميجابكسل.\n2. **البطارية**:\n   - تدوم يومًا كاملًا.\n   - سعتها 5000.";
  assert.equal(keptModelProse(prose, read(pixel), [pixel]), "جوال بكسل 7 مستعمل مناسب للتصوير.\n2. **البطارية**:\n   - تدوم يومًا كاملًا.");
});

test("advice loses the sentence with a price nobody recorded, not the whole of it", () => {
  const advice = "ركّز على البطارية ومعيار IPX4. سعرها عادة 99 دينار. وجرّب الثبات قبل الشراء.";
  assert.equal(keptAdvice(advice, read(pixel), [pixel], "شو الأنسب؟"), "ركّز على البطارية ومعيار IPX4. وجرّب الثبات قبل الشراء.");
});
