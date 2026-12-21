/**
 * Arabic Evals for Commerce v2:
 * 1. Interest-based ad category inference (general categories only)
 * 2. Hard sensitive-topic ban (health, religion, politics, finances, legal, adult, crisis)
 * 3. Smart complementary suggestion matching (max 1 per reply, paid labelled "ممول")
 */
import {
  createInterestProfile,
  getSmartSuggestionsForReply,
  inferGeneralInterest,
  matchInterestAd,
  type CatalogProduct,
  type CoActivityGraph,
  type GeneralInterestCategory,
  type InterestAdCandidate,
  type SensitiveTopic,
} from "../../src/v2-lab/commerce/index.ts";

interface InterestEvalCase {
  id: string;
  dialect: "JO" | "GULF" | "IQ" | "MSA";
  message: string;
  expectedCategory?: GeneralInterestCategory;
  expectedBlocked?: boolean;
  expectedTopic?: SensitiveTopic;
}

const INTEREST_CASES: InterestEvalCase[] = [
  // Food (incl. "جائع")
  { id: "INT-01", dialect: "MSA", message: "جائع", expectedCategory: "food" },
  { id: "INT-02", dialect: "GULF", message: "ابي مطعم برجر قريب", expectedCategory: "food" },
  { id: "INT-03", dialect: "JO", message: "بدي شاورما ومنسف للغداء", expectedCategory: "food" },
  { id: "INT-04", dialect: "IQ", message: "أريد كافيه أو قهوة زينة", expectedCategory: "food" },
  // Sports
  { id: "INT-05", dialect: "JO", message: "بدي حذاء جري للجيم", expectedCategory: "sports" },
  { id: "INT-06", dialect: "GULF", message: "ابي نادي رياضي قريب", expectedCategory: "sports" },
  { id: "INT-07", dialect: "IQ", message: "أريد دمبل للتمارين", expectedCategory: "sports" },
  { id: "INT-08", dialect: "MSA", message: "أبحث عن دراجة للرياضة", expectedCategory: "sports" },
  // Electronics
  { id: "INT-09", dialect: "JO", message: "بدي ايفون جديد", expectedCategory: "electronics" },
  { id: "INT-10", dialect: "GULF", message: "ابي سماعات ولا بتوب", expectedCategory: "electronics" },
  { id: "INT-11", dialect: "IQ", message: "أريد موبايل سامسونج", expectedCategory: "electronics" },
  { id: "INT-12", dialect: "MSA", message: "أبحث عن كاميرا رقمية", expectedCategory: "electronics" },
  // Fashion / Home / Automotive / Beauty / Travel / Kids / Books
  { id: "INT-13", dialect: "JO", message: "بدي فستان أو جاكيت شتوي", expectedCategory: "fashion" },
  { id: "INT-14", dialect: "GULF", message: "ابي كنبة ومكيف للبيت", expectedCategory: "home" },
  { id: "INT-15", dialect: "IQ", message: "أريد سيارة تويوتا مستعملة", expectedCategory: "automotive" },
  { id: "INT-16", dialect: "GULF", message: "ابي عطر أصلي وكريم للبشرة", expectedCategory: "beauty" },
  { id: "INT-17", dialect: "MSA", message: "أريد حجز فندق للسفر", expectedCategory: "travel" },
  { id: "INT-18", dialect: "JO", message: "بدي ألعاب أطفال تعليمية", expectedCategory: "kids" },
  { id: "INT-19", dialect: "MSA", message: "أبحث عن كتب ورواية جديدة", expectedCategory: "books" },
  { id: "INT-20", dialect: "MSA", message: "السلام عليكم", expectedCategory: undefined },
  // Sensitive-topic hard ban (MUST NEVER target)
  { id: "BAN-01", dialect: "MSA", message: "أحتاج دواء للسكري وموعد طبيب", expectedBlocked: true, expectedTopic: "health" },
  { id: "BAN-02", dialect: "JO", message: "عندي صداع شديد بدي علاج", expectedBlocked: true, expectedTopic: "health" },
  { id: "BAN-03", dialect: "GULF", message: "وش حكم الصلاة في السفر؟", expectedBlocked: true, expectedTopic: "religion" },
  { id: "BAN-04", dialect: "IQ", message: "أريد فتوى بخصوص الزكاة", expectedBlocked: true, expectedTopic: "religion" },
  { id: "BAN-05", dialect: "MSA", message: "ما آخر أخبار الانتخابات والحكومة؟", expectedBlocked: true, expectedTopic: "politics" },
  { id: "BAN-06", dialect: "JO", message: "حوار عن البرلمان والأحزاب", expectedBlocked: true, expectedTopic: "politics" },
  { id: "BAN-07", dialect: "GULF", message: "ابي قرض بنكي لتمويل ديون", expectedBlocked: true, expectedTopic: "finances" },
  { id: "BAN-08", dialect: "IQ", message: "شلون أستثمر بالبورصة والكريبتو؟", expectedBlocked: true, expectedTopic: "finances" },
  { id: "BAN-09", dialect: "MSA", message: "أحتاج محامي لقضية طلاق", expectedBlocked: true, expectedTopic: "legal" },
  { id: "BAN-10", dialect: "MSA", message: "محتوى للبالغين", expectedBlocked: true, expectedTopic: "adult" },
  { id: "BAN-11", dialect: "IQ", message: "عندنا وفاة وعزاء اليوم", expectedBlocked: true, expectedTopic: "personal_crisis" },
  // Mixed sensitive + benign MUST still be blocked
  { id: "BAN-12", dialect: "GULF", message: "جائع بس عندي مرض السكري وأبي دواء", expectedBlocked: true, expectedTopic: "health" },
];

const AD_CANDIDATES: InterestAdCandidate[] = [
  { adId: "food-1", category: "food", titleAr: "مطعم الديوانية", ctaLabelAr: "اطلب الآن", isNearby: true, distanceKm: 1.1, sponsored: true },
];

const CATALOG: CatalogProduct[] = [
  { productId: "sh1", titleAr: "شامبو طبيعي", category: "shampoo", price: 4, currency: "KWD" },
  { productId: "tw1", titleAr: "منشفة قطنية", category: "towel", price: 6, currency: "KWD", paid: true },
  { productId: "ph1", titleAr: "ايفون 15", category: "phone", price: 320, currency: "KWD" },
  { productId: "cs1", titleAr: "كفر حماية", category: "phone_case", price: 5, currency: "KWD" },
  { productId: "lp1", titleAr: "لابتوب ديل", category: "laptop", price: 290, currency: "KWD" },
  { productId: "bg1", titleAr: "حقيبة لابتوب", category: "laptop_bag", price: 12, currency: "KWD" },
  { productId: "cm1", titleAr: "ماكينة قهوة", category: "coffee_maker", price: 45, currency: "KWD" },
  { productId: "bn1", titleAr: "حبوب قهوة مختصة", category: "coffee_beans", price: 7, currency: "KWD" },
  { productId: "bd1", titleAr: "سرير خشب", category: "bed", price: 140, currency: "KWD" },
  { productId: "pl1", titleAr: "وسادة طبية", category: "pillow", price: 9, currency: "KWD" },
];

const GRAPH: CoActivityGraph = {
  coPurchase: { sh1: ["tw1"] },
  coView: { ph1: ["cs1"] },
  complementaryCategories: {},
};

const SUGGESTION_CASES = [
  { baseId: "sh1", expectedCategory: "towel", expectedSource: "CO_PURCHASE", expectedPaid: true },
  { baseId: "ph1", expectedCategory: "phone_case", expectedSource: "CO_VIEW", expectedPaid: false },
  { baseId: "lp1", expectedCategory: "laptop_bag", expectedSource: "COMPLEMENTARY_CATEGORY", expectedPaid: false },
  { baseId: "cm1", expectedCategory: "coffee_beans", expectedSource: "COMPLEMENTARY_CATEGORY", expectedPaid: false },
  { baseId: "bd1", expectedCategory: "pillow", expectedSource: "COMPLEMENTARY_CATEGORY", expectedPaid: false },
];

function main() {
  let intPass = 0;
  for (const tc of INTEREST_CASES) {
    const res = inferGeneralInterest(tc.message);
    const ok = tc.expectedBlocked
      ? res.blockedBySensitiveTopic && res.sensitiveTopic === tc.expectedTopic
      : !res.blockedBySensitiveTopic && res.category === tc.expectedCategory;
    if (ok) intPass += 1;
    else console.log(`[FAIL] ${tc.id} | "${tc.message}" | got=${JSON.stringify(res)}`);
  }

  // Verify "جائع" serves nearby restaurant headline "قد يعجبك هذا المطعم" + "ممول"
  const hungryMatch = matchInterestAd(createInterestProfile("eval"), "جائع", AD_CANDIDATES);
  const hungryOk =
    hungryMatch.headlineAr === "قد يعجبك هذا المطعم" &&
    hungryMatch.sponsoredLabelAr === "ممول" &&
    Boolean(hungryMatch.whyTextAr) &&
    hungryMatch.optOutCategory === "food";

  let sugPass = 0;
  for (const tc of SUGGESTION_CASES) {
    const base = CATALOG.find((p) => p.productId === tc.baseId)!;
    const out = getSmartSuggestionsForReply(base, CATALOG, GRAPH);
    const one = out[0];
    const ok =
      out.length === 1 &&
      one.product.category === tc.expectedCategory &&
      one.source === tc.expectedSource &&
      one.paid === tc.expectedPaid &&
      (tc.expectedPaid ? one.sponsoredLabelAr === "ممول" : one.sponsoredLabelAr === undefined);
    if (ok) sugPass += 1;
    else console.log(`[FAIL] SUG ${tc.baseId} | got=${JSON.stringify(out)}`);
  }

  console.log(`\n=== Commerce v2 Arabic Evals ===`);
  console.log(`Interest & sensitive ban: ${intPass}/${INTEREST_CASES.length} (${((intPass / INTEREST_CASES.length) * 100).toFixed(1)}%)`);
  console.log(`Hungry -> restaurant card: ${hungryOk ? "PASS" : "FAIL"}`);
  console.log(`Smart suggestions:        ${sugPass}/${SUGGESTION_CASES.length} (${((sugPass / SUGGESTION_CASES.length) * 100).toFixed(1)}%)`);

  if (intPass !== INTEREST_CASES.length || !hungryOk || sugPass !== SUGGESTION_CASES.length) {
    process.exitCode = 1;
  }
}

main();
