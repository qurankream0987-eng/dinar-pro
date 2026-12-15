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
  | { kind: "LIST_CAMPAIGNS"; scope: "ACTIVE" | "PAST" | "ALL" }
  | { kind: "CAMPAIGN_DETAILS"; index?: number }
  | { kind: "STOP_CAMPAIGN" }
  | { kind: "CONFIRM_STOP" }
  | { kind: "CANCEL_STOP" };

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
  [/(?:الاعلان\s+الرئيسي|الشريط\s+الرئيسي|اعلى\s+الواجهه|في\s+الرئيسي|الرئيسي)/u, "MAIN"],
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

export function adsSlotIn(message: string): AdSlot | null {
  const text = normalizeAdsSentence(message);
  for (const [pattern, slot] of SLOT_PHRASES) if (pattern.test(text)) return slot;
  return null;
}

export function adsDaysIn(message: string): number | null {
  const text = normalizeAdsSentence(message);
  const digits = text.match(/(\d{1,3})\s*(?:يوم|يوما|ايام)/u);
  if (digits) {
    const days = Number(digits[1]);
    return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
  }
  for (const [pattern, days] of DAY_WORDS) if (pattern.test(text)) return days;
  return null;
}

const STOP = /(?:اوقف|ايقاف|وقف|اوقفها|الغاء|الغي|الغها)\s*(?:ال)?(?:حمله|الحمله|اعلان|الاعلان)/u;
const CONFIRM_STOP = /^(?:نعم|اجل|اكيد|تمام|موافق|اوقفها|اوقفيه|الغيها|الغيه|نعم\s+اوقفها|نعم\s+الغها)$/u;
const CANCEL_STOP = /^(?:لا|لا\s+توقف|الغ\s+الطلب|تراجع|خلاص\s+لا|مش\s+الان)$/u;

export function adsCampaignAction(message: string): AdsConversationAction | null {
  const text = normalizeAdsSentence(message);
  if (!text) return null;

  if (CANCEL_STOP.test(text)) return { kind: "CANCEL_STOP" };
  if (CONFIRM_STOP.test(text)) return { kind: "CONFIRM_STOP" };

  if (STOP.test(text)) return { kind: "STOP_CAMPAIGN" };

  // A question about this campaign's own numbers is a details request: the answer comes from the
  // recorded events, never from an estimate.
  if (
    /(?:كم)\s*(?:بقي|متبقي|يوم|مره|مرات|نقره|نقرات|ظهور|ظهورات|تفاعل)|(?:ظهر|ظهور|نقرات|نقر|تفاعل)\s*(?:حملتي|الحمله)|(?:نتائج|اداء)\s*(?:حملتي|الحمله)/u.test(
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

  if (/(?:موافق|وافق|اعتمد|اطلق|شغلها|انشرها)/u.test(text)) return { kind: "APPROVE" };

  // «قبل يومين», «امس», «الأسبوع الماضي» say when a listing was published, never how long a
  // campaign runs: a sentence that names a listing to promote opens the campaign for that listing.
  if (namesListingToPromote(message)) return { kind: "OPEN", campaignType: "PRODUCT" };
  const choiceText = stripListingReferenceText(text);

  const slot = adsSlotIn(choiceText);
  if (slot) return { kind: "SLOT", slot };

  const days = adsDaysIn(choiceText);
  if (days !== null) return { kind: "DAYS", days };

  // Opening: the seller names what to promote. The subject stays with the caller (its own listings).
  if (/(?:اريد|ابغى|ابي|بدي|ودي|حب)\s*(?:ان\s*)?(?:ا)?(?:روج|روّج|سوق|اسوق|اعلن|ترويج|تسويق)/u.test(text) || /(?:روج|روّج|اعلن)\s+(?:لي\s+)?(?:بضاعتي|منتجي|منتجاتي|اعلاني|خدمتي)/u.test(text)) {
    const store = /(?:متجري|المتجر|متجر\s+)/u.test(text);
    return { kind: "OPEN", campaignType: store ? "STORE" : "PRODUCT" };
  }

  return null;
}

/** The slot the seller named, if the sentence names one; kept for callers that only read placement. */
export function isKnownSlot(value: unknown): value is AdSlot {
  return typeof value === "string" && (AD_SLOTS as readonly string[]).includes(value);
}
