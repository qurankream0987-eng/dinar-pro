/**
 * AUTH-INTENT: Jassim tells a request to create an account from a request to sign in, across
 * dialects, and both open the same in-chat AUTH card (the mode only picks its first tab).
 * An account word that is arithmetic, a bank account, a published policy, account deletion,
 * a refusal or another surface is never a sign-in request. Pure functions, no model, no database.
 *   AI-01 sign-up phrasings → REGISTER, surface AUTH
 *   AI-02 sign-in phrasings → LOGIN, surface AUTH
 *   AI-03 «حساب» elsewhere, policies, deletion, refusals and neighbouring surfaces are not AUTH
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNeed, authIntentMode, wantsJassimPlan, surfaceIntent } from "../src/ai/intent";

const REGISTER = [
  "أنشئ لي حساب جديد", "ابي افتح حساب", "افتحلي حساب بجاسم", "سوّي لي حساب", "سجلني", "سجّلني عندكم",
  "ابي اسجل", "بدي سجّل بجاسم", "كيف أسجل؟", "أريد التسجيل", "حساب جديد", "إنشاء حساب", "عايز أعمل حساب",
  "ودي أسوي حساب عندكم", "انا مستخدم جديد", "sign up", "ابغى اسجل حساب جديد", "وين اسجل", "ممكن تسجلني؟",
];
const LOGIN = [
  "سجلني دخول", "تسجيل الدخول", "سجل دخولي", "ابي اسجل دخول", "أبغى أدخل حسابي", "دخّلني على حسابي",
  "عندي حساب", "عندي حساب وابي ادخل", "login", "ادخلني", "بدي فوت على حسابي", "خش حسابي", "تسجيل دخول لو سمحت",
];
const NOT_AUTH: [string, string | undefined][] = [
  ["حسابي في البنك", undefined], ["رصيد حسابي", undefined], ["احسب لي المجموع", undefined],
  ["حساب الضريبة على 100", undefined], ["افتح حساب بنكي", undefined], ["ابي حساب التوصيل", undefined],
  ["كم حساب عندك", undefined], ["حساب السعر النهائي", undefined], ["لا تسجلني", undefined],
  ["ما ابي حساب", undefined], ["ما اقدر ادخل حسابي", undefined], ["ابي اسجل رقمي", undefined],
  ["سجل طلبي", undefined],
];

test("AI-01 sign-up phrasings open the AUTH card on the register tab", () => {
  for (const message of REGISTER) {
    assert.equal(authIntentMode(message), "REGISTER", message);
    assert.equal(surfaceIntent(message), "AUTH", message);
  }
});

test("AI-02 sign-in phrasings open the AUTH card on the sign-in tab", () => {
  for (const message of LOGIN) {
    assert.equal(authIntentMode(message), "LOGIN", message);
    assert.equal(surfaceIntent(message), "AUTH", message);
  }
});

test("AI-03 an account word that asks for something else never opens the AUTH card", () => {
  for (const [message] of NOT_AUTH) {
    assert.equal(authIntentMode(message), undefined, message);
    assert.notEqual(surfaceIntent(message), "AUTH", message);
  }
  // Published terms and account deletion keep their own path ahead of sign-up.
  assert.equal(surfaceIntent("حذف حسابي"), "POLICIES");
  assert.notEqual(surfaceIntent("شروط التسجيل"), "AUTH", "a question about the terms is answered, not a sign-up");
  assert.notEqual(surfaceIntent("ابي اسجل حساب جديد واقرأ شروط التسجيل"), "AUTH");
  // Neighbouring surfaces are unchanged.
  assert.equal(surfaceIntent("سجلني خروج"), "LOGOUT");
  assert.equal(surfaceIntent("افتح حسابي"), "ACCOUNT");
  assert.notEqual(surfaceIntent("كيف اسجل اعلان"), "AUTH");
  assert.notEqual(surfaceIntent("ابي اشتري ايفون"), "AUTH");
});

test("AI-04 a request for a Jassim plan is understood in any wording, and only that", () => {
  for (const yes of ["بدي اشترك مع جاسم في خطة برو او جو", "أريد أن أشترك", "جاسم اريد ان اشترك", "جاسم بدي أشترك في جاسم", "اريد اشترك في جاسم", "كيف أشترك؟", "ابغى الاشتراك الشهري", "ودي اشترك في باقة Go"])
    assert.equal(wantsJassimPlan(yes), true, yes);
  for (const no of ["بدي اشترك في نتفلكس", "ما بدي اشترك", "اشترك", "بدي ايفون برو", "اشتراك جيم في عمان", "الغاء اشتراكي", "اريد حساب جديد", "كم سعر ايفون 13 برو"])
    assert.equal(wantsJassimPlan(no), false, no);
});

test("AI-05 what a person says about their own allowance or plan, in any wording, and only that", () => {
  const expected = {
    "SUBSCRIPTION/ENDED": ["جاسم اشتراكي انتهى", "خلص اشتراكي شو اعمل", "بدي أجدد اشتراكي", "جدد اشتراكي", "هل انتهى اشتراكي؟"],
    "LISTINGS/ENDED": ["جاسم رصيد إعلاناتي انتهى", "استهلكت جميع إعلاناتي", "خلصت اعلاناتي", "ما ضل عندي إعلانات", "خلصت بطاقات البيع"],
    "LISTINGS/MORE": ["بدي اشتري إعلانات زيادة", "زيدلي الإعلانات"],
    "LISTINGS/LEFT": ["كم إعلان باقي لي؟"],
    "VOICE/ENDED": ["انتهت دقائق المكالمات", "خلص رصيد الصوت"],
    "VOICE/MORE": ["بدي دقايق زيادة"],
    "MESSAGES/ENDED": ["خلصت رسائلي", "حصتي خلصت"],
  };
  for (const [need, messages] of Object.entries(expected))
    for (const message of messages) {
      const found = accountNeed(message);
      assert.equal(found && `${found.of}/${found.asks}`, need, message);
    }
  for (const other of ["انتهت صلاحية الحليب", "ما بدي اجدد اشتراكي", "ما خلصت اعلاناتي", "اوقف تجديد اشتراكي", "الغي اشتراكي", "بدي اشتري ايفون", "اشتري اعلان سيارة", "بدي اعلانات سيارات", "اشتراك نتفلكس انتهى", "اعرض اعلاناتي", "كم رصيدي"])
    assert.equal(accountNeed(other), undefined, other);
});
