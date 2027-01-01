import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSearch } from "../src/ai/search-context";
import { guestDeliveryAsk, guestJobAsk, guestPlansAsk } from "../src/lib/guest-asks";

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
  for (const m of ["جدد اشتراكي", "اشتراكي انتهى", "باقتي"]) assert.equal(guestPlansAsk(read(m)), false, m);
});
