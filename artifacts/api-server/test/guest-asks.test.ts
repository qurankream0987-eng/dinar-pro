import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSearch } from "../src/ai/search-context";
import { guestAccountAsk, guestAdvertiseAsk, guestDeliveryAsk, guestJobAsk, guestJourneyAnswer, guestPlansAsk } from "../src/lib/guest-asks";

const read = (message: string) => normalizeSearch(message);

test("GA-01 a visitor's delivery ask is read as one, and a product with delivery is not", () => {
  for (const m of ["أبي توصيل غرض من عمان للزرقاء", "ابغى مندوب يوصل طلب لبيت اهلي", "بدي سائق توصيل", "احتاج كابتن"]) assert.equal(guestDeliveryAsk(read(m)), true, m);
  for (const m of ["ابي ايفون 13 مع توصيل", "سيارة توصيل للبيع", "كم سعر التوصيل للزرقاء"]) assert.equal(guestDeliveryAsk(read(m)), false, m);
});

test("GA-02 a job ask is read as one, and a how-to is not", () => {
  for (const m of ["أبحث عن وظيفة محاسب في عمان", "بدي شغل", "نحتاج موظف مبيعات", "وظفني"]) assert.equal(guestJobAsk(read(m)), true, m);
  for (const m of ["كيف اكتب سيرة ذاتية لوظيفة", "ساعدني في عمل خطة", "ابي ايفون"]) assert.equal(guestJobAsk(read(m)), false, m);
});

test("GA-03 a question about the plans is read as one, and the visitor's own plan is not", () => {
  for (const m of ["شو الباقات والأسعار عندكم؟", "كم سعر الاشتراك", "ما هي خطط جاسم"]) assert.equal(guestPlansAsk(read(m)), true, m);
  for (const m of ["أريد أعمل إعلان لمنتجي", "بدي أعمل إعلان ممول لمنتجاتي", "أريد أعلن عن منتجي", "بدي أروج لمحلي"]) assert.equal(guestAdvertiseAsk(read(m)), true, m);
  for (const m of ["أريد إعلان كرسي", "بدي لوحة إعلانات", "كيف أعمل إعلان ممول؟", "ابحث عن منتجي المفضل", "أعلن عن كرسي بسعر 20"]) assert.equal(guestAdvertiseAsk(read(m)), false, m);
  for (const m of ["جدد اشتراكي", "اشتراكي انتهى", "باقتي"]) assert.equal(guestPlansAsk(read(m)), false, m);
});

test("GA-04 a visitor's order step, setting or store check is an account's own, and ordinary talk is not", () => {
  for (const m of ["أوقف إشعارات الطلبات", "فعّل الإشعارات", "اقبل الطلب", "ألغِ طلبي", "رمز التسليم 1234", "شخّص ربط متجري", "غيّر مدينتي إلى عمان", "سمّ المحادثة هدايا العيد", "أوقف الإعلانات المخصصة", "ألغِ التوصيل", "شارك رقمي مع البائع"])
    assert.equal(guestAccountAsk(m), true, m);
  for (const m of ["حاول مرة ثانية", "رجع", "محادثة جديدة", "غير المدينة إلى الزرقاء", "ابي ايفون 13", "بدي سماعة صوت", "كيف أوقف إشعارات الواتساب؟", "بدي اعلانات سيارات", "شو رايك بمتجري", "اكتب لي رسالة شكر"])
    assert.equal(guestAccountAsk(m), false, m);
});

test("GA-05 a visitor's everyday sentence gets the fact, or the account it needs, never a search or a model", () => {
  assert.equal(guestJourneyAnswer("كم عمولة جاسم"), null, "off without the switch");
  process.env.DINAR_JOURNEY_WORDS = "true";
  process.env.DINAR_SHEET_TEMPLATE = "true";
  for (const [m, body, account] of [
    ["كم عمولة جاسم", /بلا عمولة/u, false], ["كيف أدفع", /للبائع مباشرة/u, false], ["احذف حسابي", /لم يُحذف شيء/u, false],
    ["أنا مورد وبدي أبيع جملة", /موردًا/u, true], ["أعطني قالب Excel", /موردًا/u, true], ["عندي شركة توصيل", /التوصيل مع جاسم/u, true], ["سجلني سائق", /التوصيل مع جاسم/u, true],
    ["كم سعر الإعلان الرئيسي", /الإعلان الممول/u, true], ["بدي أشتكي على بائع", /يخص حسابك/u, true],
  ] as const) {
    const answer = guestJourneyAnswer(m);
    assert.match(answer?.body ?? "", body, m);
    assert.equal(answer?.requiresAuth, account, m);
  }
  for (const m of ["أبحث عن كرسي", "بدي أشتري كرسي", "ايفون 13", "مرحبا", "كيف أكتب سيرة ذاتية", "ابي سائق للبيت", "قالب كيك", "اكتب لي عن شركة توصيل ناجحة"]) assert.equal(guestJourneyAnswer(m), null, m);
  delete process.env.DINAR_JOURNEY_WORDS;
  delete process.env.DINAR_SHEET_TEMPLATE;
});
