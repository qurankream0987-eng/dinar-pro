/**
 * Intent Router v2 — pure deterministic Arabic correction rules.
 *
 * Covers root causes from design-lab/INTENT-FIXES.md and v2 failures:
 * - Bare price replies ("450 ألف دينار", "120 ألف ريال", "2.5 مليون دينار") & price questions
 * - Draft cancellation ("إلغاء المسودة", "الغِ", "خلاص لا تنشر", Iraqi/Gulf/JO/MSA)
 * - Promote vs Search collisions & Jassim Ads phrasings
 * - Plan / quota / upgrade questions
 * - Deal thread & negotiation phrases
 * - Iraqi & MSA search / sell / price-edit gaps
 * - Multi-turn follow-up references using previousIntent
 *
 * INTENTIONALLY SKIPPED (owned by another agent):
 * - Time-based listing edits ("الإعلان اللي نزلته الأسبوع الماضي")
 * - Photo / visual-search / upload requests
 */
import {
  foldArabicLetters,
  normalizeDigits,
  normalizeMarketplaceText,
  type NumericMention,
} from "../../../artifacts/api-server/src/ai/arabic-normalization.ts";
import { contextText } from "../../../artifacts/api-server/src/ai/context-intent.ts";

/** Normalizes Arabic text for deterministic v2 matching (folds hamza/alef/taa-marbuta, digits, punctuation). */
export function normalizeV2(message: string): string {
  return foldArabicLetters(normalizeDigits(message))
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/ة/g, "ه")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/[؟?!،,؛;:()«»"'\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extracts city token heuristically (same convention as eval runner). */
export function extractCity(message: string): string | undefined {
  const norm = normalizeMarketplaceText(message);
  const match = norm.match(/(?:^|\s)(?:في|بمدينة|مدينة)\s+([\p{L}]+)(?:\s|$)/u);
  return match?.[1];
}

// ── 1. Draft cancellation (Root Cause 2 / KF-04, CD-01..CD-08) ───────────────
const DRAFT_CANCEL_BASE_RE = /^(?:لا|كلا|الغاء|الغ|الغي|تراجع|لا تنشر)$/u;
const DRAFT_CANCEL_V2_RE =
  /^(?:(?:لا|كلا|خلاص)\s+)?(?:(?:بلاش\s+تنشر(?:\s+الاعلان)?|تراجع(?:\s+عن\s+(?:ال)?(?:مسوده|اعلان))?|لا\s+تنشر)(?:\s+(?:الغي|الغ(?:\s+(?:ال)?مسوده)?))?|(?:اريد\s+)?(?:الغاء|الغ|الغي|لغيتها|كنسل)(?:\s+(?:ل)?(?:ال)?(?:مسوده|مسودتي|اعلان\s+المسوده|مسوده\s+الاعلان))?(?:\s+لا\s+تنشر)?)$/u;

export function isDraftCancelBase(message: string): boolean {
  return DRAFT_CANCEL_BASE_RE.test(contextText(message));
}

export function isDraftCancelV2(message: string): boolean {
  const norm = normalizeV2(message);
  if (DRAFT_CANCEL_BASE_RE.test(contextText(message))) return true;
  if (DRAFT_CANCEL_V2_RE.test(norm)) return true;
  // Also catch explicit "مسودة" + cancel verb anywhere in short sentences (prevents ads:STOP_CAMPAIGN collision on CD-06)
  if (norm.split(" ").length <= 7 && /(?:مسوده|مسودتي)/u.test(norm) && /(?:الغاء|الغ|الغي|لغيتها|كنسل|تراجع|بلاش|لا\s+تنشر)/u.test(norm)) {
    return true;
  }
  return false;
}

// ── 2. Plan / quota / upgrade questions (Root Cause 5 / PL-* & PU-*) ─────────
const PLAN_V2_RE =
  /(?:^|\s)(?:(?:ال)?باقات|باقتي|باق(?:ه|ت)\s+(?:ال)?(?:تاجر|مجانيه|اعمال|برو|جو|محترف|go|pro|business)|(?:باقه|باقة)\s+(?:go|pro)|(?:اسعار|سعر|تكلفه|مميزات|حدود)\s+(?:ال)?(?:اشتراك|باقه|باقات|مجاني|مجانيه)|(?:متى|هل)\s+(?:تتجدد|يتجدد)\s+(?:ال)?(?:حصه|حصتي|اشتراك|اشتراكي)|(?:اريد|ابي|بدي|ابغي|ابغى|ارغب\s+في)\s+(?:ان\s+)?(?:ارقي|ترقيه|ترقية|اشترك|أشترك)\s+(?:في\s+|الى\s+|الي\s+)?(?:باقتي|اشتراكي|باقه|الباقه)|(?:كم|شكد)\s+(?:باقي|متبقي|ضايل|ضايله|نسبه|عدد)\s+(?:لي\s+|من\s+)?(?:حصتي|استهلاكي|استخدامي|رسائلي|رسائل|الرسائل|محادثات|المحادثات)|(?:ليش|لماذا)\s+(?:الذكاء|المساعد)\s+(?:وقف|توقف|ما\s+يرد)|(?:خلص|نفد|خلصت)\s+(?:رصيد|رصيدي)(?:\s+من\s+الرسائل|\s+رسائلي)?|(?:رسائلي|الرسائل)\s+(?:المتبقيه|المتبقية)|(?:شو|وش|ايش|شنو|ما\s+هو)\s+الفرق\s+بين\s+باقه)/iu;

export function isPlanQuestionV2(message: string): boolean {
  const norm = normalizeV2(message);
  if (PLAN_V2_RE.test(norm)) return true;
  if (/(?:متبقي|باقي|ضايل|ضايله|نسبه\s+استهلاك)/u.test(norm) && /(?:رسائلي|رساله|رسائل|حصتي|اشتراكي|محادثات)/u.test(norm)) {
    return true;
  }
  return false;
}

// ── 3. Deal / negotiation thread phrases (Root Cause 4 & 9 / DL-* & DT-*) ───
const DEAL_STATUS_V2_RE =
  /(?:^|\s)(?:شو|وش|شنو|ايش|ما|وين|هل|كم)\s+(?:صار|اخبار|مصير|حاله|وصل|رد|اخر)\s+(?:ب|على|في|عند|ال)?(?:التفاوض|تفاوض|المفاوضه|مفاوضه|العرض|عرضي|عرض\s+الشراء|الاتفاق|اتفاق|الصفقه|صفقه)/u;

const DEAL_ACTION_V2_RE =
  /(?:^|\s)(?:البائع|المشتري|التاجر)\s+(?:وافق|رفض|رد|قبل|انقبل|شاف)/u;

const DEAL_TERMS_V2_RE =
  /(?:^|\s)(?:اوافق|ارفض|اقترح|اؤكد|جهز|افتح|تمت\s+الموافقه|هل\s+(?:وافق|قبل|رفض|تم\s+قبول|وصل\s+عرضي))\s+(?:على\s+|استلام\s+|محادثه\s+|الاتفاق\s+|طريقه\s+)?(?:الدفع\s+عند\s+الاستلام|طريقه\s+الدفع|الاتفاق\s+النهائي|الاتفاق|شروط\s+الصفقه|المبلغ\s+من\s+المشتري|محادثه\s+الصفقه|الصفقه|السعر\s+الجديد|سعري|عرضي|عرض\s+الشراء|عرض\s+مضاد)/u;

const DEAL_EXTRA_V2_RE =
  /(?:^|\s)(?:عرضي\s+(?:لسه|بعده|مازال|لا\s+يزال)\s+معلق|ارسال\s+عرض\s+مضاد|عرض\s+مضاد|الدفع\s+عند\s+الاستلام|طريقه\s+الدفع|استلام\s+المبلغ|الاتفاق\s+النهائي|شروط\s+الصفقه|محادثه\s+الصفقه|عرض\s+الشراء|مصير\s+المفاوضه|انقبل\s+عرضي|رد\s+على\s+العرض|تمت\s+الموافقه\s+على\s+سعري|اخبار\s+عرضي)/u;

export function isDealThreadV2(message: string): boolean {
  const norm = normalizeV2(message);
  return (
    DEAL_STATUS_V2_RE.test(norm) ||
    DEAL_ACTION_V2_RE.test(norm) ||
    DEAL_TERMS_V2_RE.test(norm) ||
    DEAL_EXTRA_V2_RE.test(norm)
  );
}

/** True when `ads:APPROVE` fired on a deal/buyer/seller sentence rather than an ad approval. */
export function isFalsePositiveAdApprove(message: string): boolean {
  const norm = normalizeV2(message);
  if (/(?:حمله|حملتي|الحمله|اعلاني|اعلان\s+مميز|ترويج)/u.test(norm)) return false;
  return isDealThreadV2(message) || /(?:بائع|مشتري|سعري|السعر\s+الجديد|دفع\s+عند\s+الاستلام|طريقه\s+الدفع|اتفاق|صفقه|عرضي)/u.test(norm);
}

/** True when `ads:SLOT` fired on a normal marketplace search like "اعرض لي نتائج البحث عن تويوتا". */
export function isFalsePositiveAdSlotSearch(message: string): boolean {
  const norm = normalizeV2(message);
  if (/(?:اعلان|اعلاني|حمله|حملتي|ممول|ترويج|روج|vip|بوست|ميزه|مميز|طائر\s+جاسم|شريط|بانر|اسفل\s+الاجابه|سياقي)/iu.test(norm)) {
    return false;
  }
  return /(?:اعرض|ورني|وريني|راويني|ارني|هات|جيب).*(?:نتائج\s+البحث)/u.test(norm);
}

/** True when `ads:CAMPAIGN_DETAILS` fired on a quota question like "كم متبقي من رسائلي اليوم؟". */
export function isFalsePositiveAdDetailsQuota(message: string): boolean {
  const norm = normalizeV2(message);
  if (/(?:حمله|حملتي|الحمله|اعلان|اعلاني|ترويج|نقره|نقرات|ظهور)/u.test(norm)) return false;
  return isPlanQuestionV2(message);
}

// ── 4. Promote / Jassim Ads v2 (PR-16 & AD-* gaps) ───────────────────────────
const PROMOTE_V2_RE =
  /(?:^|\s)(?:حملاتي(?:\s+(?:النشطه|السابقه|المنتهيه))?|الحملات\s+(?:المنتهيه|السابقه|النشطه)|(?:ورني|اعرض(?:\s+لي)?|افتح)\s+(?:حملاتي|الحملات|تفاصيل\s+الحمله|خيارات\s+الترويج)|(?:كم|شكد)\s+(?:ظهور|نقره|نقرات|بقي\s+من\s+ايام\s+حملتي)|(?:هل\s+رصيدي\s+يكفي\s+لترويج)|(?:اريد|ابي|ابغى|بدي|سويلي|سو\s+لي|اعمل\s+لي)\s+(?:بوست|اعلان\s+vip|اعلان\s+مميز|اعلان\s+ممول|ترويج)|(?:اسوق|تسويق)\s+(?:منتجي|بضاعتي|اعلاني)|(?:طائر\s+جاسم)|(?:ميزانيه\s+حملتي)|(?:بطاقه\s+الحمله|بطاقه\s+حملتي)|(?:تحديث\s+(?:ل)?اعلاني\s+القديم|الاعلان\s+المنشور))/iu;

export function isPromoteV2(message: string): boolean {
  const norm = normalizeV2(message);
  return PROMOTE_V2_RE.test(norm);
}

// ── 5. Greeting fast-path (Root Cause 3 / GR-01..GR-08) ──────────────────────
const GREETING_V2_RE =
  /^(?:السلام\s+عليكم(?:\s+ورحمه\s+الله(?:\s+وبركاته)?)?|مرحبا(?:\s+يعطيك\s+العافيه|\s+يا\s+جاسم)?|اهلا(?:\s+وسهلا)?|هلا(?:\s+والله)?(?:\s+شخبارك|\s+شلونك)?|هلو(?:\s+شلونك(?:\s+عيني)?)?|يسعد\s+(?:مساك|صباحك)(?:\s+يا\s+جاسم)?|صباح\s+(?:الخير|النور|الورد)|مساء\s+(?:الخير|النور|الورد)|يعطيك\s+العافيه|شلونك(?:\s+عيني|\s+يا\s+طيب)?|شلون\s+صحتك(?:\s+يا\s+طيب)?|شخبارك|كيفك(?:\s+يا\s+جاسم)?|كيف\s+حالك)$/u;

export function isGreetingV2(message: string): boolean {
  return GREETING_V2_RE.test(normalizeV2(message));
}

// ── 6. Ask price & bare price replies (Root Cause 1 / KF-01, AP-01..AP-12) ──
const PRICE_QUESTION_V2_RE =
  /(?:^|\s)(?:قديش|بيش|شكد|بكم|كم\s+سعر|ما\s+هو\s+سعر|شو\s+سعر|وش\s+سعر|شنو\s+سعر|كم\s+ثمن)(?:\s|$)/u;

const BARE_PRICE_REPLY_RE =
  /^(?:السعر\s+)?\d+(?:[.,]\d+)?\s*(?:الف|الاف|آلاف|مليون|ملايين)?\s*(?:دينار|دنانير|ريال|دولار|درهم)?(?:\s+تقريبا)?$/u;

export function isAskPriceV2(message: string, mentions: NumericMention[]): boolean {
  const norm = normalizeV2(message);
  if (PRICE_QUESTION_V2_RE.test(norm)) return true;
  const hasPriceValue = mentions.some((m) => m.kind === "PRICE" || (m.kind === "GENERAL" && m.value >= 10));
  if (hasPriceValue && BARE_PRICE_REPLY_RE.test(norm)) return true;
  return false;
}

// ── 7. Leading discovery / Iraqi & Jordanian search (Root Cause 6 / SR-*) ───
const LEADING_DISCOVERY_RE =
  /^(?:(?:يا\s+)?(?:جاسم|دينار)\s+)?(?:راويني|وريني|ورني|ورجيني|فرجيني|شوفلي|شوف\s+لي|ابحث(?:\s+لي)?|دور(?:\s+لي)?|دورلي|هاتلي|جيبلي|اعرض(?:\s+لي)?)\s+/u;

const IRAQI_AVAILABILITY_SEARCH_RE =
  /^(?:(?:في|فيه|هل|شو|وش|ايش|شنو|اكو)\s+)*(?:عندكم|عدكم|لديكم|عندك)\s+/u;

export function isLeadingDiscoverySearch(message: string): boolean {
  const norm = normalizeV2(message);
  if (LEADING_DISCOVERY_RE.test(norm)) return true;
  if (IRAQI_AVAILABILITY_SEARCH_RE.test(norm)) return true;
  if (/^شنو\s+اكو\s+/u.test(norm)) return true;
  return false;
}

// ── 8. Iraqi & MSA sell draft gaps (Root Cause 8 / SL-13, SL-14, SL-19) ─────
const SELL_DRAFT_V2_RE =
  /^(?:سو|سوي|سويلي|اعملي|اعمل|جهز|جهزلي)\s+اعلان\s+ل\S+|^(?:عندي|لدي)\s+\d+\s+(?:قطعه|قطع|حبه|حبات|وحده|وحدات)\s+.*(?:بسعر|ب)\s*\d|(?:^|\s)(?:اريد\s+|ارغب\s+في\s+)?(?:اقدم|اوفر|عرض)\s+(?:خدمه|خدمتي)(?=\s|$)/u;

export function isSellDraftV2(message: string): boolean {
  return SELL_DRAFT_V2_RE.test(normalizeV2(message));
}

// ── 9. Price edit gaps (Root Cause 7 / ED-01, ED-03, ED-11) ─────────────────
const PRICE_EDIT_V2_RE =
  /(?:^|\s)(?:عدل|عدلي|غير|غيرلي|خلي|اخلي|ارفع|نزل|خفض|زود|قلل)\s+(?:لي\s+)?(?:السعر|سعر(?:\s+الاعلان)?|سعرها|سعره|المبلغ)\s+(?:الى|الي|ل|ب)?\s*\d+(?:[.,]\d+)?(?:\s*(?:دينار|دنانير|ريال|دولار|درهم|الف|الاف))?(?:\s|$)/u;

export function isPriceEditV2(message: string): boolean {
  return PRICE_EDIT_V2_RE.test(normalizeV2(message));
}

// ── 10. Multi-turn follow-up reference (MT-* cases) ─────────────────────────
const FOLLOWUP_REF_EXTRA_RE =
  /(?:^|\s)(?:(?:واللي|اللي|والي)\s+(?:بعده|قبله)|(?:ال)?(?:اول|ثاني|ثالث|رابع|اخير)\s+(?:شنو|شو|وش|كم)|(?:اي|أي)\s+واحد\s+الارخص|(?:راويني|اعرضها|ورني)\s+(?:الارخص\s+منه|مع\s+الصور)|(?:لا\s+)?(?:قصدي|اقصد)\s+(?:في\s+|ال)?(?:عمان|الارخص|الاغلى|الاخير|الخيار|الثاني))/u;

export function isFollowupRefV2(message: string): boolean {
  return FOLLOWUP_REF_EXTRA_RE.test(normalizeV2(message));
}

/** True for search filter refinements sent as a follow-up to an active search. */
const SEARCH_FILTER_FOLLOWUP_RE =
  /^(?:(?:بس\s+)?خليها\s+(?:اقل\s+من\s+\d+|تحت\s+\d+|مستعمله?|جديده?)|اعرض\s+(?:المستعمل|الجديد)\s+فقط)/u;

export function isSearchFilterFollowupV2(message: string): boolean {
  return SEARCH_FILTER_FOLLOWUP_RE.test(normalizeV2(message));
}
