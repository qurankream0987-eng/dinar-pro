/**
 * Jassim Ads — one deterministic reading of the seller's sentence, into a campaign choice.
 *
 * The seller's own words are the input; the model is not. Each sentence changes at most the one
 * choice it names (placement, duration, type), so a later turn never erases an earlier one. A phrase
 * this module does not recognise is not a choice: the caller keeps the draft it already has and asks
 * a question instead of guessing.
 *
 * Pure: no database, no network, no model, no clock.
 */

import { namesListingToPromote, stripListingReferenceText } from "../../lib/ads/listing-reference";
import { foldArabicLetters, normalizeDigits } from "../arabic-normalization.ts";
import {
  AD_SLOTS,
  type AdSlot,
  type CampaignType,
} from "../../lib/ads/conversational-campaign.ts";

export type AdsConversationAction =
  | { kind: "OPEN"; campaignType: CampaignType }
  | { kind: "SLOT"; slot: AdSlot }
  | { kind: "DAYS"; days: number }
  | { kind: "BUDGET" }
  | { kind: "RESUME_DRAFT" }
  | { kind: "PREPARE" }
  | { kind: "APPROVE" }
  /**
   * PR-A3: «ادفع بالبطاقة» / «ادفع عبر بوابة الدفع»: the seller asks to pay this draft's catalog
   * price on the configured provider's page instead of the ads wallet. Nothing starts until the
   * provider's signed confirmation; the provider is whichever one the market's policy names.
   */
  | { kind: "PAY_PROVIDER" }
  | { kind: "LIST_CAMPAIGNS"; scope: "ACTIVE" | "PAST" | "ALL" }
  | { kind: "CAMPAIGN_DETAILS"; index?: number; campaignId?: string }
  | { kind: "STOP_CAMPAIGN"; index?: number }
  /** PR-A1c: «أوقف الحملة الأولى مؤقتًا»: the running placements pause; the term keeps running, nothing is returned. */
  | { kind: "PAUSE_CAMPAIGN"; index?: number }
  /** PR-A1c: «استأنف الحملة الأولى»: paused placements serve again inside their original term. */
  | { kind: "RESUME_CAMPAIGN"; index?: number }
  | { kind: "CONFIRM_STOP" }
  | { kind: "CANCEL_STOP" }
  /** «أخفِ بطاقة الحملة»: the card leaves the conversation; the campaign and its money do not move. */
  | { kind: "HIDE_CARD" }
  /** «أعد بطاقة حملتي»: the card comes back, rebuilt from what the server holds now. */
  | { kind: "SHOW_CARD" }
  /**
   * «مدّد/جدّد الحملة السابقة أسبوعًا»: one more paid period, same product and placement.
   * «زد ميزانية حملتي 3 دنانير» (`budget`, 2026-12-18): more budget for a live per-click campaign;
   * `amount` is the sum named, in the market's major unit, when the sentence names one.
   */
  | { kind: "EXTEND"; days?: number; budget?: true; amount?: number };

/** Letters folded and digits normalised, punctuation removed: «الشريط العلوي؟» reads as words. */
export function normalizeAdsSentence(message: string): string {
  return foldArabicLetters(normalizeDigits(message))
    .replace(/ة/g, "ه")
    .replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SLOT_PHRASES: [RegExp, AdSlot][] = [
  [/(?:الشريط\s+فوق\s+المحادثه|فوق\s+المحادثه|الشريط\s+العلوي|شريط\s+علوي|اعلى\s+المحادثه|البانر\s+العلوي)/u, "TOP_BAR"],
  [/(?:الشريط\s+الجانبي|على\s+الجانب|في\s+الجانب|جانب\s+المحادثه)/u, "SIDEBAR"],
  [/(?:اسفل\s+الاجابه|تحت\s+الاجابه|اسفل\s+الرد|تحت\s+الرد)/u, "BELOW_ANSWER"],
  [/(?:داخل\s+المحادثه|في\s+المحادثه|الاعلان\s+السياقي|سياقي)/u, "IN_CONVERSATION"],
  [/(?:\bboost\b|بوست|رفع\s+(?:ال)?ظهور|تعزيز\s+(?:ال)?ظهور|(?:الظهور|ظهور|ترويج)\s+(?:\S+\s+)?في\s+البحث\s+والاقتراحات)/iu, "BOOST"],
  // After BOOST, so «في البحث والاقتراحات» stays Product Boost.
  [/(?:نتائج\s+البحث|البحث\s+الممول|بحث\s+ممول|اعلان\s+(?:في\s+)?البحث|اعلان\s+بحث|\bsponsored\s+search\b|\bsearch\s+ads?\b)/iu, "SEARCH"],
  [/(?:الاعلان\s+الرئيسي|الشريط\s+الرئيسي|اعلى\s+الواجهه|الواجهه\s+الرئيسيه|في\s+الرئيسي|الرئيسي)/u, "MAIN"],
];

const DAY_WORDS: [RegExp, number][] = [
  [/(?:اسبوعين|اسبوعان)/u, 14],
  [/(?:شهرين|شهران)/u, 60],
  [/(?:اسبوع|7\s*ايام|سبعه\s*ايام)/u, 7],
  [/(?:شهر|30\s*يوما|30\s*يوم|ثلاثين\s*يوما)/u, 30],
  [/(?:يومين|يومان)/u, 2],
  [/(?:يوم\s*واحد|يوم\s*واحده|لمده\s*يوم)/u, 1],
  [/(?:ثلاثه\s*ايام|ثلاث\s*ايام)/u, 3],
  [/(?:عشره\s*ايام|عشر\s*ايام)/u, 10],
];

const OPENS = /(?:اريد|ابغى|ابي|بدي|ودي|حب)\s*(?:ان\s*)?(?:ا)?(?:روج|روّج|سوق|اسوق|اعلن|ترويج|تسويق)|^(?:روج|سوق|اعلن)\s+(?:لي\s+)?(?:عن\s+|ل)?متجري/u;

export function adsSlotIn(message: string): AdSlot | null {
  const text = normalizeAdsSentence(message);
  for (const [pattern, slot] of SLOT_PHRASES) if (pattern.test(text)) return slot;
  return null;
}

export function adsDaysIn(message: string): number | null {
  const text = normalizeAdsSentence(message);
  const digits = text.match(/(\d{1,3})\s*(?:يوم|يوما|ايام|days?\b)/iu);
  if (digits) {
    const days = Number(digits[1]);
    return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
  }
  for (const [pattern, days] of DAY_WORDS) if (pattern.test(text)) return days;
  if (/\b(?:a|one)\s+day\b/iu.test(text)) return 1;
  if (/\b(?:a|one)\s+week\b/iu.test(text)) return 7;
  if (/\btwo\s+weeks\b/iu.test(text)) return 14;
  if (/\b(?:a|one)\s+month\b/iu.test(text)) return 30;
  return null;
}

const STOP = /(?:اوقف|ايقاف|وقف|اوقفها|الغاء|الغي|الغها)\s*(?:هذا\s*|هذه\s*|هاد\s*|هاذا\s*|هاي\s*)?(?:ال|هال)?(?:حمله|الحمله|اعلان|الاعلان|ترويج)|\b(?:stop|cancel)\s+(?:this\s+|that\s+|my\s+|the\s+)?(?:ad|campaign)\b/iu;
const CAMPAIGN_WORD = "(?:هذه\\s*|هاي\\s*)?(?:ال|هال)?(?:حمله|حملتي|ترويج|اعلان)";
/** PR-A1c: a pause names itself («مؤقتًا», «علّق», «pause»); a bare «أوقف» stays the confirmed stop. */
const PAUSE = new RegExp(
  `(?:(?:اوقف|وقف|ايقاف)\\s*${CAMPAIGN_WORD}(?:\\s+\\S+){0,3}\\s+(?:مؤقتا|موقتا|مؤقت|موقت)|(?:علق|جمد|تعليق)\\s*${CAMPAIGN_WORD}|\\bpause\\s+(?:this\\s+|my\\s+|the\\s+)?(?:ad|campaign)\\b)`,
  "iu",
);
const RESUME = new RegExp(`(?:استانف|استئناف|اعد\\s+تشغيل|شغل)\\s*${CAMPAIGN_WORD}|\\bresume\\s+(?:this\\s+|my\\s+|the\\s+)?(?:ad|campaign)\\b`, "iu");
const ORDINALS: [RegExp, number][] = [
  [/(?:الاول|الاولى|الاولي|الاوله|اول|اولي)(?:\s|$)/u, 1],
  [/(?:الثاني|الثانيه|ثاني)(?:\s|$)/u, 2],
  [/(?:الثالث|الثالثه|ثالث)(?:\s|$)/u, 3],
  [/(?:الرابع|الرابعه|رابع)(?:\s|$)/u, 4],
  [/(?:الخامس|الخامسه|خامس)(?:\s|$)/u, 5],
];
/** «الحملة الأولى» / «الحملة رقم 2» / «الحملة 3»: the position in the list the seller was shown, or null. */
export function campaignOrdinalIn(text: string): number | null {
  const number = text.match(/(?:حمله|الحمله|حملتي|ترويج|الترويج|اعلان|الاعلان)\s*(?:رقم\s*)?(\d{1,2})(?:\s|$)/u)?.[1];
  if (number) return Number(number);
  for (const [pattern, index] of ORDINALS) if (pattern.test(text)) return index;
  return null;
}
// «كم بقي / كم يوم / كم مرة» also asks about stock, delivery or the AI allowance: it is a campaign
// question only when the sentence names the campaign or ad, or is the bare «كم بقي؟» itself.
const REMAINING_OR_COUNT = /(?:^|\s)كم\s*(?:بقي|متبقي|يوم|مره|مرات)/u;
const NAMES_CAMPAIGN = /حمله|حملتي|حملاتي|حملات|اعلان|ترويج|ممول/u;
const BARE_REMAINING = /^كم\s+(?:يوم\s+)?(?:بقي|متبقي)$/u;
/** «ألغي الإعلان المسودة» discards an unpublished listing draft; it is not a paid campaign. */
const LISTING_DRAFT = /(?:^|\s)(?:ال)?اعلان\s+(?:ال)?مسوده(?:\s|$)|(?:^|\s)(?:ال)?مسوده\s+(?:ال)?اعلان(?:\s|$)/u;
const CONFIRM_STOP = /^(?:نعم|اجل|اكيد|تمام|موافق|اوقفها|اوقفيه|الغيها|الغيه|نعم\s+اوقفها|نعم\s+الغها)$/u;
const CANCEL_STOP = /^(?:لا|لا\s+توقف|الغ\s+الطلب|تراجع|خلاص\s+لا|مش\s+الان)$/u;

const CARD = "(?:ال)?بطاق(?:ه|ات)?";
const HIDE_CARD = new RegExp(`(?:اخف|اخفي|اخفاء|خبي|خبئ|شيل|ازل|ازيل|سكر|hide)\\s*(?:لي\\s*)?(?:هذه\\s*|هاي\\s*)?${CARD}|\\bhide\\s+(?:the\\s+|my\\s+)?(?:campaign\\s+)?card\\b`, "iu");
const SHOW_CARD = new RegExp(
  `(?:اعد|اعيد|ارجع|رجع|رجعلي|اظهر|اعرض|وريني|ورني|افتح|هات|جيب|show|restore)\\s*(?:لي\\s*)?${CARD}|\\b(?:show|restore|bring\\s+back)\\s+(?:the\\s+|my\\s+)?(?:campaign\\s+)?card\\b`,
  "iu",
);
const EXTEND = /(?:^|\s)(?:مدد|مددها|تمديد|مد|جدد|جددها|تجديد)\s*(?:لي\s*)?(?:ال)?(?:حمله|حملتي|اعلان|اعلاني)|(?:^|\s)(?:زد|زيد|زود|ارفع|زياده)\s*(?:لي\s*)?(?:في\s*)?(?:ال)?(?:ميزانيه|ميزانيتي|مده)(?:\s|$)|(?:^|\s)(?:اضف|زد|زيد|زود)\s+(?:\S+\s+){0,4}(?:ل|الى\s+|على\s+)(?:ال)?(?:ميزانيه|ميزانيتي)(?:\s|$)|(?:^|\s)(?:اضف|زيد|زد)\s+(?:\S+\s+){0,2}(?:لل|الى\s+ال|على\s+ال)(?:حمله|حملتي)|\b(?:extend|renew|top\s*up\s+(?:the\s+)?budget|increase\s+(?:the\s+)?budget)\b/iu;

const PAY_PROVIDER =
  /(?:^|\s)(?:ادفع|ابي\s+ادفع|بدي\s+ادفع|اريد\s+ان\s+ادفع|اريد\s+الدفع|الدفع)\s+(?:لها\s+|لهذه\s+الحمله\s+)?(?:بالبطاقه|ببطاقه|بالفيزا|بالكارت|عبر\s+(?:ال)?(?:بطاقه|مزود|بوابه)|من\s+(?:ال)?(?:بطاقه|بوابه)|اونلاين|اون\s+لاين|الكترونيا|الكتروني|بالبوابه|عن\s+طريق\s+(?:ال)?(?:بطاقه|بوابه|مزود))|\bpay\s+(?:by|with|via)\s+(?:card|provider|checkout)\b/iu;

/** «3 دنانير» / «2.5 دينار» / «4 JOD»: the sum a budget sentence names, in major units, or null. */
export function budgetAmountIn(message: string): number | null {
  const match = normalizeDigits(message).match(/(\d+(?:[.,٫]\d+)?)\s*(?:دينار|دنانير|jod\b|د\s*\.?\s*ا(?:\s|$))/iu);
  if (!match) return null;
  const amount = Number(match[1]!.replace(/[,٫]/u, "."));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export function adsCampaignAction(message: string): AdsConversationAction | null {
  const text = normalizeAdsSentence(message);
  if (!text) return null;

  if (CANCEL_STOP.test(text)) return { kind: "CANCEL_STOP" };
  if (CONFIRM_STOP.test(text)) return { kind: "CONFIRM_STOP" };

  if (PAUSE.test(text)) {
    const index = campaignOrdinalIn(text);
    return { kind: "PAUSE_CAMPAIGN", ...(index ? { index } : {}) };
  }
  if (RESUME.test(text)) {
    const index = campaignOrdinalIn(text);
    return { kind: "RESUME_CAMPAIGN", ...(index ? { index } : {}) };
  }
  if (STOP.test(text) && LISTING_DRAFT.test(text)) return null;
  if (STOP.test(text)) {
    const index = campaignOrdinalIn(text);
    return { kind: "STOP_CAMPAIGN", ...(index ? { index } : {}) };
  }

  // The campaign card: hiding it is presentation only; asking for it back rebuilds it from the server.
  if (HIDE_CARD.test(text)) return { kind: "HIDE_CARD" };
  if (SHOW_CARD.test(text)) return { kind: "SHOW_CARD" };

  // More of the same campaign: a fixed-price placement grows by duration, paid as one more period.
  if (EXTEND.test(text)) {
    // More budget, not more days: the sum named is read from the sentence with its decimal point
    // (the folded sentence drops punctuation), and a number there is never taken as days.
    if (/ميزان|budget/iu.test(text)) {
      const amount = budgetAmountIn(message);
      return { kind: "EXTEND", budget: true, ...(amount !== null ? { amount } : {}) };
    }
    // «I started it 3 days ago» says when, not how long: the extension is read without it.
    const days = adsDaysIn(stripListingReferenceText(text));
    return { kind: "EXTEND", ...(days !== null ? { days } : {}) };
  }

  // A question about this campaign's own numbers is a details request: the answer comes from the
  // recorded events, never from an estimate.
  if (
    (REMAINING_OR_COUNT.test(text) && (NAMES_CAMPAIGN.test(text) || BARE_REMAINING.test(text))) ||
    /(?:كم)\s*(?:نقره|نقرات|ظهور|ظهورات|تفاعل)|(?:ظهر|ظهور|نقرات|نقر|تفاعل)\s*(?:حملتي|الحمله)|(?:نتائج|اداء)\s*(?:حملتي|الحمله)/u.test(
      text,
    )
  )
    return { kind: "CAMPAIGN_DETAILS" };

  const listScope = /(?:حملاتي|الحملات)/u.test(text);
  if (listScope && /(?:سابقه|السابقه|منتهيه|المنتهيه|قديمه|القديمه|تاريخيه|التاريخيه)/u.test(text))
    return { kind: "LIST_CAMPAIGNS", scope: "PAST" };
  if (listScope && !/(?:اوقف|تفاصيل|اعرض|كم|نتائج|تقرير|كيف\s+تسير|تسير|اداء)/u.test(text))
    return { kind: "LIST_CAMPAIGNS", scope: /(?:النشطه|نشطه|الحاليه|حاليا)/u.test(text) ? "ACTIVE" : "ALL" };

  if (/(?:تفاصيل|اعرض|بيانات|حاله)\s*(?:ال)?(?:حمله|الحمله)/u.test(text)) {
    const index = text.match(/(?:الحمله|حمله)\s*(?:رقم\s*)?(\d{1,2})/u)?.[1];
    return { kind: "CAMPAIGN_DETAILS", ...(index ? { index: Number(index) } : {}) };
  }

  if (/(?:هل\s+)?(?:رصيدي|الرصيد|ميزانيتي|الميزانيه|محفظتي|يكفي)/u.test(text) && /(?:رصيد|ميزان|محفظ|يكفي)/u.test(text))
    return { kind: "BUDGET" };

  if (/(?:اكمل|كمل|تابع|رجع|ارجع)\s*(?:لي\s*)?(?:ال)?(?:اعلان|الاعلان|حمله|الحمله)|(?:الاعلان|الحمله)\s+الذي\s+كنا\s+نجهزه/u.test(text))
    return { kind: "RESUME_DRAFT" };

  if (/(?:جهز|جهزلي|حضر|راجع)\s*(?:لي\s*)?(?:ال)?(?:اعلان|الاعلان|حمله|الحمله)/u.test(text))
    return { kind: "PREPARE" };

  if (PAY_PROVIDER.test(text)) return { kind: "PAY_PROVIDER" };

  if (/(?:موافق|وافق|اعتمد|اطلق|شغلها|انشرها)/u.test(text)) return { kind: "APPROVE" };

  // «قبل يومين», «امس», «الأسبوع الماضي» say when a listing was published, never how long a
  // campaign runs: a sentence that names a listing to promote opens the campaign for that listing.
  if (namesListingToPromote(message)) return { kind: "OPEN", campaignType: "PRODUCT" };
  const choiceText = stripListingReferenceText(text);

  const slot = adsSlotIn(choiceText);
  // «أعلن عن متجري في الواجهة الرئيسية» opens the store's campaign; the caller reads the spot.
  if (slot && OPENS.test(text) && /متجري/u.test(text)) return { kind: "OPEN", campaignType: "STORE" };
  if (slot) return { kind: "SLOT", slot };

  const days = adsDaysIn(choiceText);
  if (days !== null) return { kind: "DAYS", days };

  // Opening: the seller names what to promote. The subject stays with the caller (its own listings).
  if (OPENS.test(text) || /(?:روج|روّج|اعلن)\s+(?:لي\s+)?(?:بضاعتي|منتجي|منتجاتي|اعلاني|خدمتي)/u.test(text)) {
    const store = /(?:متجري|المتجر|متجر\s+)/u.test(text);
    return { kind: "OPEN", campaignType: store ? "STORE" : "PRODUCT" };
  }

  return null;
}

/** The slot the seller named, if the sentence names one; kept for callers that only read placement. */
export function isKnownSlot(value: unknown): value is AdSlot {
  return typeof value === "string" && (AD_SLOTS as readonly string[]).includes(value);
}
