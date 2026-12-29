/**
 * Jassim Bird («جاسم الطائر») in the Jassim conversation, behind DINAR_JASSIM_ADS. Deterministic:
 * the sentence only names a choice; every fact (product, price, wallet, stock, cooldown, answers)
 * is read and judged on the server by lib/ads/jassim-bird.ts.
 *
 *   Merchant: «أنشئ حملة جاسم الطائر لمنتجي» → a draft on the server, linked to their own listing;
 *             «السؤال: … الجواب: …», «الجائزة: كوبون خصم 20%», «عدد الفائزين 10», «المدة 3 أيام
 *             وساعة ونصف», «3 محاولات» edit it; «موافق» on the priced card charges the sandbox Ads
 *             wallet once; «أوقف/استأنف حملة الطائر», «كم فائز؟», «إحصائيات الحملة».
 *   User:     «أريد حملة جاسم الطائر» → the live, playable campaigns as cards (nothing starts); «الأولى»
 *             starts that one as a manual round, which neither skips nor resets the 3-hour cooldown.
 *             While the round's card is the latest, a typed sentence is the answer.
 *   Both:     «جوائزي» → the Reward Pass list (the QR is fetched live, never stored in the chat);
 *             «تحقق من الجائزة ABCDE-12345» / «استرد …» → the merchant's own verification.
 *
 * Cards travel as `promotion: { view: "JASSIM_BIRD", jassimBird }` and are rebuilt from live state
 * on history reload (refreshBirdPayload), never from what the chat stored.
 */
import { randomUUID } from "node:crypto";
import { ANSWERS_PROMOTE, birdIntent as readBirdIntent, birdNamedStore, birdNameMatches, type BirdIntent } from "./bird-phrases";
import { premiumPlansTurn } from "./commerce-turn";
import { PREMIUM_ADS_REFUSAL, premiumAdsAllowed } from "../lib/premium-ads-gate";
import { and, desc, eq } from "drizzle-orm";
import { aiUiBlocks, db, messages } from "@workspace/db";
import { foldArabicLetters, normalizeDigits } from "./arabic-normalization";
import { sellerAdsListings } from "../lib/jassim-ads";
import { formatJod } from "../lib/ads/bird-pricing";
import { formatMoneyLabel } from "../lib/ads/bird-fx";
import type { marketFor } from "../lib/markets";
import {
  BIRD_WRONG_MESSAGE,
  BirdError,
  answerBird,
  birdAnswerCameLate,
  approveBirdCampaign,
  lockBirdDraftPrice,
  birdCampaignStats,
  birdStaffCampaigns,
  grantBirdStaff,
  revokeBirdStaff,
  type BirdStaffCampaign,
  birdMerchantCard,
  cancelBirdDraft,
  createBirdDraft,
  exposureViewFor,
  jassimBirdEnabled,
  listManualBirdCampaigns,
  birdOnRequestEnabled,
  serveAutomaticBird,
  loadOwnBirdCampaign,
  merchantBirdCampaigns,
  myBirdRewards,
  openBirdDraftFor,
  redeemBirdReward,
  setBirdCampaignPaused,
  openManualRound,
  startManualBird,
  updateBirdCampaign,
  verifyBirdReward,
  type BirdDraftPatch,
  type BirdManualCard,
  type BirdMechanic,
  type BirdMerchantCard,
  type BirdRewardKind,
  type BirdRules,
  type BirdStats,
  type BirdView,
} from "../lib/ads/jassim-bird";
import { winnerPriceEnabled } from "../lib/ads/bird-winner-price";
import { walletCopy } from "../lib/ads/ad-wallet";
import { SUGGESTED_WINNERS, fillBirdDraft } from "../lib/ads/bird-suggestion";

type Market = Awaited<ReturnType<typeof marketFor>>;

export type BirdQuery = {
  kind: "JASSIM_BIRD";
  ownerId: string;
  view: "MERCHANT" | "PICK_LISTING" | "MERCHANT_LIST" | "MANUAL_LIST" | "PLAY" | "REWARDS" | "VERIFY" | "STAFF_STATS" | "HUB" | "NOTICE";
  birdCampaignId?: string;
  listingIds?: string[];
  campaignIds?: string[];
  exposureId?: string;
  /** The payment page opened for this draft, kept so a re-read card can still be paid. Used only while that payment is the open one. */
  checkout?: { paymentId: string; url: string };
};

export type BirdCardPayload =
  | { kind: "MERCHANT"; card: BirdMerchantCard; stats: BirdStats | null }
  | { kind: "PICK_LISTING"; listings: { position: number; id: string; title: string }[] }
  | { kind: "MERCHANT_LIST"; campaigns: { position: number; id: string; productTitle: string; statusLabel: string }[] }
  | { kind: "MANUAL_LIST"; campaigns: BirdManualCard[] }
  | { kind: "PLAY"; exposureId: string; bird: BirdView | null; outcome?: { outcome: string; message: string; rewardId?: string } }
  | { kind: "REWARDS"; rewards: { id: string; kindLabel: string; label: string; valueLabel: string | null; statusLabel: string; status: string; advertiser: string; expiresAt: string }[] }
  | { kind: "VERIFY"; result?: { status?: string; statusLabel: string; label: string; kindLabel: string; valueLabel: string | null; canRedeem?: boolean; verifiedCode?: string; redeemed?: boolean; message?: string } }
  | { kind: "STAFF_STATS"; campaigns: BirdStaffCampaign[] }
  | { kind: "HUB" }
  | { kind: "NOTICE"; text: string };

// ─── Phrases (on normalized text: أ/إ/آ → ا, ة → ه, digits folded) ────────────

/** «الطاءر», «الطاير», «الطائير», «الطااائر» → «الطائر»; after the name also «الطار», «الطئر», «الطير». «جااسم» → «جاسم». */
const spelledBird = (text: string) => text
  .replace(/(?<=^|\s)((?:يا)?)جاا+سم(?=\s|$)/gu, "$1جاسم")
  .replace(/(?<=^|\s)((?:و|ف)?(?:ال|بال|عال|لل|ب|ل)?)طا+(?:[ئءؤ]+ي?|ي+[ئءؤ]?)ر(?=\s|$)/gu, "$1طائر")
  .replace(/(?<=(?:^|\s)جاسم\s)الط(?:ا+|ئ|ء|ي)ر(?=\s|$)/gu, "الطائر");

export function normalizeBirdText(message: string) {
  return spelledBird(foldArabicLetters(normalizeDigits(message)).replace(/ة/g, "ه").replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ").replace(/\s+/g, " ").trim());
}

/** «جاسم الطائر», «جاسم بيرد», «حملة الطائر», «حملات الطائر», «الطائر» as a campaign name. */
const BIRD_NAME = /جاسم\s+(?:ال)?طا[ئي]ر|جاسم\s+بيرد|jassim\s+bird|حمل(?:ه|ات|تي|اتي)\s+(?:ال)?طا[ئي]ر/u;
const CREATE_VERB = /(?:^|\s)(?:انشئ|انشي|انشاء|اعمل|اعملي|سوي|سو|جهز|جهزلي|ابدا|ابدء|اطلق|افتح|صمم|اريد\s+انشاء|ابي\s+انشاء|ابي\s+اسوي|اريد\s+اطلاق)(?:\s|$|لي)/u;
const MERCHANT_OWN = /حملاتي|حملتي|حملات[يى]\s+(?:لل)?طا[ئي]ر/u;
const REWARDS = /(?:^|\s)(?:جوائزي|جائزتي|(?:اعرض|ورني|وين|اين|شوف)\s+(?:ال)?جوائز(?:ي)?)(?:\s|$)/u;
const VERIFY = /(?:تحقق|تاكد|افحص|امسح|راجع)\s+(?:من\s+)?(?:ال)?(?:جائزه|جوائز|كود|رمز|qr|كيو\s*ار|باركود)/u;
const REDEEM = /(?:استرد|استرداد|سلم|تسليم|اصرف|صرف)\s+(?:ال)?(?:جائزه|جوائز|كود|رمز)/u;
const REWARD_CODE = /\b([0-9A-HJKMNP-TV-Z]{5})[\s-]?([0-9A-HJKMNP-TV-Z]{5})\b/iu;
const APPROVE = /^(?:نعم\s+)?(?:موافق|اوافق|اعتمد|اعتمدها|اعتمد\s+الحمله|ادفع|اطلقها|اطلق\s+الحمله|نعم)(?:\s|$)/u;
const PAUSE = /(?:^|\s)(?:اوقف|وقف|ايقاف|جمد|علق)(?:\s|$)/u;
const RESUME = /(?:^|\s)(?:استانف|استئناف|كمل|شغل|اعد\s+تشغيل|فعل|رجع)(?:\s|$)/u;
const STATS = /(?:احصائيات|احصاءات|احصائيه|نتائج|تقرير|اداء|كم\s+(?:شخص|واحد|مستخدم|فائز|فايز|ربح|بقي|باقي|جائزه|اجابه|مره|محاوله)|كم\s+(?:عدد|ظهر|شاف|راى|شاهد))/u;
// The owner adds or removes a Bird employee by phone number («أضف موظفًا لجاسم الطائر رقمه 079…»).
const STAFF_WORD = /(?:^|\s)(?:ال)?موظف(?:ا|ه|ين|ي)?(?:\s|$)|(?:^|\s)كموظف/u;
const STAFF_GRANT = /(?:^|\s)(?:اضف|ضيف|ضف|اجعل|خل|عين|فوض|امنح|اعط|اعطي|سجل)(?:\s|$)/u;
const STAFF_REVOKE = /(?:^|\s)(?:ازل|احذف|الغ|الغي|اسحب|شيل|امسح|اوقف)(?:\s|$)/u;
const STAFF_PHONE = /\+?\d[\d\s-]{6,17}\d/u;
const CANCEL_DRAFT = /(?:^|\s)(?:الغ|الغي|الغاء|احذف)\s+(?:ال)?(?:مسوده|حمله|الحمله)/u;
const PLAY_VERB = /(?:^|\s)(?:العب|ابدا|اختار|اختر|ابي|اريد|خذ)(?:\s|$)/u;

const ORDINALS: [RegExp, number][] = [
  [/(?:^|\s)(?:لل|ل|ال)?(?:اول|اولي|اولى|واحد|1)(?:\s|$)/u, 0],
  [/(?:^|\s)(?:لل|ل|ال)?(?:ثاني|ثانيه|الثانيه|اثنين|2)(?:\s|$)/u, 1],
  [/(?:^|\s)(?:لل|ل|ال)?(?:ثالث|ثالثه|الثالثه|ثلاثه|3)(?:\s|$)/u, 2],
  [/(?:^|\s)(?:لل|ل|ال)?(?:رابع|رابعه|الرابعه|اربعه|4)(?:\s|$)/u, 3],
  [/(?:^|\s)(?:لل|ل|ال)?(?:خامس|خامسه|الخامسه|خمسه|5)(?:\s|$)/u, 4],
  [/(?:^|\s)(?:لل|ل|ال)?(?:سادس|سادسه|السادسه|سته|6)(?:\s|$)/u, 5],
];

/** A question, a greeting or a request: said to Jassim, not an answer to the round («أزرق», «في عمان»). */
const TO_JASSIM = /^(?:و?(?:كيف|شو|ايش|وش|شنو|ليش|ليه|لماذا|لماذ|متي|وين|اين|فين|هل|كم|مين|ماذا|ما\s+(?:هو|هي|معني|رايك|الفرق)|من\s+(?:هو|هي))|(?:انا\s+)?(?:اريد|بدي|ابي|ابغي|ودي|نبي|احتاج|عايز|عاوز|محتاج|ابحث|دور|ادور)|ابحثلي|دورلي|اعرض|ورني|فرجيني|اكتب|ترجم|لخص|اشرح|احسب|قارن|روج|افتح|ارسل|ابعث|انشر|اشتري|اشتر|بيع|احجز|ساعدني|اعطني|عطني|قلي|قل|خبرني|اخبرني|ممكن|لو\s+سمحت|شكرا|مشكور|مرحبا|اهلا|هلا|السلام|سلام|صباح|مساء|يا\s+جاسم|جاسم|طيب|تمام|اوقف|الغ|الغي|لا\s+اريد|ما\s+بدي|بطلت|اتركها|خلص)(?:\s|$)/u;

/** While a round is open only what can be its answer spends an attempt; anything else is ordinary conversation. */
export function readsAsAnswer(t: string): boolean {
  return t.split(" ").length <= 8 && !TO_JASSIM.test(t);
}

function ordinalOf(t: string): number | undefined {
  return ORDINALS.find(([pattern]) => pattern.test(t))?.[1];
}

// ─── Draft fields from one merchant sentence ─────────────────────────────────

const FIELD_CUE = /(?:السؤال|سؤال|الجواب|الاجابه|الجائزه|جائزه|فائز|فايز|رابح|يفوز|يربح|المده|مده|يوم|ايام|ساعه|ساعات|اسبوع|محاول|الجميع\s+يفوز|الكل\s+يفوز|غير\s+محدود|مراحل|كلمه\s+(?:سر|مفتاحيه)|الكميه|عدد)/u;

const FIELD_LABEL = /(?:^|\s)(?:ال)?(?:سؤال|جائزه|فائزين|فايزين|مده|محاولات)(?:\s|$)|لمده|عدد\s+(?:ال)?(?:فائزين|فايزين|محاولات)/u;

const STAGE_ORDINALS: [RegExp, number][] = [
  [/^(?:الأول|الاول|1)$/u, 0],
  [/^(?:الثاني|2)$/u, 1],
  [/^(?:الثالث|3)$/u, 2],
  [/^(?:الرابع|4)$/u, 3],
  [/^(?:الخامس|5)$/u, 4],
];

/** Cut a captured value where the next field begins, so «… الجواب أحمر والجائزة كوبون» splits. */
function untilNextField(value: string) {
  return value
    .split(/\s*[،,.؛;\n]?\s*(?:^|\s)و?(?:الجائزة|الجائزه|عدد\s+الفائزين|عدد\s+الفايزين|المدة|المده|لمدة|لمده|المحاولات|عدد\s+المحاولات|السؤال)(?=\s|:|$)/u)[0]!
    .trim();
}

/** «أزرق أو ازرق», «أسود، اسود»: the accepted answers in what follows «الجواب». */
const answersOf = (value: string) =>
  untilNextField(value)
    .split(/\s*(?:\/|\||،|,|\s+أو\s+|\s+او\s+)\s*/u)
    .map((answer) => answer.trim().replace(/[.؟?!]+$/u, ""))
    .filter(Boolean);

/** The campaign's own product as the prize (THIS), or a product of the seller's to be found by its name (NAMED). */
type ParsedFields = { patch: BirdDraftPatch; winnerPrice?: { minor: number; subject: string }; product?: "THIS" | "NAMED"; stage?: { index: number | "APPEND"; insert?: boolean; prompt: string; answers: string[] } };

const COUNTED: Record<string, number> = { ثلاث: 3, اربع: 4, خمس: 5, ست: 6, سبع: 7, ثمان: 8, ثماني: 8, تسع: 9, عشر: 10 };
/** «ثلاثة فائزين», «خمسة أيام»: a number word beside its unit reads as its digits. */
const withDigits = (t: string) => t.replace(/(?<=^|\s)(ثلاث|اربع|خمس|ست|سبع|ثماني?|تسع|عشر)(?:ه|ة)?(?=\s+(?:فائز|فايز|رابح|جوائز|ايام|ساعات|اسابيع|محاول))/gu, (_, word: string) => String(COUNTED[word]));

const FREE = /(?:^|\s)(?:مجان\S*|ببلاش|بلاش|هديه)(?:\s|$)/u;
/** «المنتج نفسه مجانًا», «نفس المنتج», «المنتج»: the whole prize is the advertised product. */
const PRODUCT_ITSELF = /^(?:نفس\s+)?(?:ال)?(?:منتجي?|سلعه|سلعتي|قطعه)(?:\s+(?:نفسه|نفسها|ذاته|ذاتها|كاملا?|هذا|هذه|المعلن\s+عنه))*(?:\s+(?:مجان\S*|ببلاش|هديه))?(?:\s+لل?\s*(?:فائز|فايز|رابح)\S*)?$/u;

/** An amount as people say it: «دينار», «دينارين», «نص دينار», «دينار ونص», «3 دنانير», «1_5 دينار», «5». */
const AMOUNT = String.raw`(?:(?<half>نصف?)\s+(?:دينار|ريال|درهم|جنيه)|(?<n>\d+(?:_\d+)?|ثلاثه|اربعه|خمسه|سته|سبعه|ثمانيه|تسعه|عشره)(?:\s+(?:دينار|دنانير|ريال|ريالات|درهم|دراهم|جنيه|جنيهات))?|(?<two>دينارين|ريالين|درهمين)|(?<one>دينار|ريال|درهم|جنيه)(?:\s+واحد)?(?<plus>\s+ونصف?)?)(?=\s|$)(?!\s*(?:%|بالم|في\s+الم))`;
const NUMBER_WORDS: Record<string, number> = { ثلاثه: 3, اربعه: 4, خمسه: 5, سته: 6, سبعه: 7, ثمانيه: 8, تسعه: 9, عشره: 10 };
const PRICE_AT = new RegExp(String.raw`(?:^|\s)(?:(?:ب|على\s+|علي\s+)?سعر(?:ه|ها)?\s+(?:ب)?|يصير\s+ب|ب\s*)${AMOUNT}`, "u");
const PRODUCT_WORDS = /^(?:(?:و|ف)?(?:نفس|شراء|يشتري|اجعل|خلي?|يكون|ياخذ|يحصل\s+علي)(?:ه|ها)?(?:\s+|$))*(?:(?:ال)?(?:منتجي?|سلعه|سلعتي|قطعه)(?:\s+(?:نفسه|نفسها|هذا|هذه|المعلن\s+عنه))*)?$/u;

/**
 * «المنتج بدينار بدل دينارين», «ساعة ذكية بسعر 1.5 للفائز»: the price a winner pays for the product,
 * and what the sentence calls the product (empty for the campaign's own).
 */
export function winnerPriceIn(text: string, minorUnitScale: number): { minor: number; subject: string } | undefined {
  const t = normalizeBirdText(normalizeDigits(text).replace(/(\d)\s*[.٫]\s*(?=\d)/gu, "$1_"));
  if (/خصم|كوبون|توصيل|شحن|نقد|كاش|قسيمه|رصيد/u.test(t)) return undefined;
  const said = PRICE_AT.exec(t);
  if (!said) return undefined;
  const { half, n, two, plus } = said.groups!;
  const amount = half ? 0.5 : two ? 2 : n ? (NUMBER_WORDS[n] ?? Number(n.replace("_", "."))) : plus ? 1.5 : 1;
  const subject = t.slice(0, said.index).trim();
  return { minor: Math.round(amount * 10 ** minorUnitScale), subject: PRODUCT_WORDS.test(subject) ? "" : subject };
}

export function parseBirdFields(message: string, minorUnitScale = 3): ParsedFields {
  const raw = normalizeDigits(message).replace(/\r/g, "");
  const t = withDigits(normalizeBirdText(message));
  const patch: BirdDraftPatch = {};
  let stage: ParsedFields["stage"];
  let product: ParsedFields["product"];

  // «السؤال: ما لون الشعار؟ الجواب: أزرق أو ازرق», «السؤال الثاني: … والإجابة: …», «أضف سؤال: …».
  const question = raw.match(
    /(?:(أضف|اضف|زيد|زد)\s+)?(?:ال)?سؤال(?:\s+(الأول|الاول|الثاني|الثالث|الرابع|الخامس|[1-5]))?\s*[:：]?\s*([\s\S]+?)\s*[،,.؟?]?\s*(?<!\p{L})(?:و\s*)?(?:ال)?(?:جواب|إجابة|اجابة|إجابه|اجابه|حل)(?!\p{L})(?:\s+(?:الصحيح|الصحيحة|الصحيحه))?\s*(?:هو|هي)?\s*[:：]?\s*([\s\S]+)$/u,
  );
  if (question) {
    const prompt = question[3]!.trim().replace(/\s+/g, " ");
    const answers = answersOf(question[4]!);
    const named = question[2] ? STAGE_ORDINALS.find(([pattern]) => pattern.test(question[2]!))?.[1] : undefined;
    // «أضف سؤال: …» goes to the end; «أضف السؤال الثالث: …» is inserted as the third; «السؤال الثالث: …» replaces it.
    if (prompt && answers.length)
      stage = question[1] && named !== undefined ? { index: named, insert: true, prompt, answers } : { index: question[1] ? "APPEND" : (named ?? 0), prompt, answers };
  }

  // «الجائزة: كوبون خصم 20%», «الجائزة 5 دنانير نقداً», «الجائزة سماعة بلوتوث».
  const reward = raw.match(/(?:ال)?جائز[ةه]\s*(?:هي)?\s*[:：]?\s*([^\n]+)/u);
  if (reward) {
    const label = untilNextField(reward[1]!).replace(/\s+/g, " ").trim();
    if (label) {
      // A decimal point between digits («2.5», «1٫25») is kept as «_», which the text normaliser does
      // not strip, so «2.5 دينار» is 2.5 and never the 5 after it.
      const folded = normalizeBirdText(normalizeDigits(label).replace(/(\d)\s*[.٫]\s*(?=\d)/gu, "$1_"));
      // The amount is the number beside the currency word; with none, the label's only number. Any
      // other number (a winners count, «لأول 3») is never taken as the prize's value.
      const numbers = folded.match(/\d+(?:_\d+)?/gu) ?? [];
      const beside = folded.match(/(\d+(?:_\d+)?)\s*(?:دينار|دنانير|د\s*ا|jod|ريال|دولار)/u);
      const amount = beside ?? (numbers.length === 1 ? [numbers[0]!, numbers[0]!] : null);
      let kind: BirdRewardKind = "PHYSICAL";
      if (/(?:نقد|نقدي|نقدا|كاش)/u.test(folded) && amount) kind = "CASH";
      else if (/(?:كوبون|قسيمه|كود\s+خصم|رمز\s+خصم|خصم|توصيل|شحن\s+مجان)/u.test(folded)) kind = "COUPON";
      else if (/(?:رقمي|رقميه|اشتراك|كود\s+تفعيل|بطاقه\s+(?:هدايا|رقميه|شحن)|تحميل|رصيد\s+العاب)/u.test(folded)) kind = "DIGITAL";
      else if (/(?:مبلغ|دينار|دنانير)/u.test(folded) && amount) kind = "CASH";
      patch.rewardKind = kind;
      patch.rewardLabel = label;
      patch.rewardValueMinor = kind === "CASH" && amount ? Math.round(Number(amount[1]!.replace("_", ".")) * 10 ** minorUnitScale) : null;
    }
  }

  // «الجائزة: المنتج نفسه مجانًا», «المنتج مجاني للفائز», «سماعة بلوتوث مجانية للفائز». Its name comes from the listing.
  if (patch.rewardLabel) {
    if (PRODUCT_ITSELF.test(normalizeBirdText(patch.rewardLabel))) product = "THIS";
  } else if (!question && FREE.test(t) && !/خصم|توصيل|شحن/u.test(t) && /فائز|فايز|رابح|يفوز|يربح/u.test(t))
    product = /منتج\S*(?:\s+(?:نفسه|نفسها|هذا|سيكون|يكون|راح|رح|يصير))*\s+(?:مجان|ببلاش|هديه)|(?:^|\s)(?:خل|اجعل)(?:ي|ي?ه|ي?ها)\s+(?:مجان|ببلاش|هديه)|(?:ياخذ|يربح|يفوز\s+ب)\S*\s*(?:ال)?منتج/u.test(t) ? "THIS" : "NAMED";

  // «الجائزة: المنتج بدينار بدل دينارين», «خلي المنتج بدينار للفائز»: the winner's own price.
  let winnerPrice: ParsedFields["winnerPrice"];
  if (!product && winnerPriceEnabled()) {
    if (patch.rewardLabel) winnerPrice = winnerPriceIn(patch.rewardLabel, minorUnitScale);
    else if (!question && /(?:^|\s)(?:لل?|ال)?(?:فائز|فايز|رابح)|يفوز|يربح|يجيب|يجاوب/u.test(t)) {
      const said = winnerPriceIn(message, minorUnitScale);
      if (said && !said.subject) winnerPrice = said;
    }
  }

  // Winners or stock: «عدد الفائزين 10», «لأول 10», «10 فائزين», «الكمية 50».
  const winners =
    t.match(/(?:عدد\s+(?:ال)?(?:فائزين|فايزين|رابحين|الجوائز)|(?:ال)?كميه(?:\s+المتوفره)?)\s*(\d{1,6})/u) ??
    t.match(/(\d{1,6})\s*(?:فائز|فائزين|فايز|فايزين|رابح|رابحين|جوائز|جائزه)/u) ??
    t.match(/(?:فائزين|فايزين|رابحين)\s+(\d{1,6})(?:\s|$)/u) ??
    t.match(/(?:^|\s)ل?اول\s+(\d{1,6})(?:\s|$)/u);
  const counted = winners ? Number(winners[1]) : /(?:فائز|فايز|رابح)\s+واحد(?:\s|$)/u.test(t) ? 1 : /(?:فائزين|فايزين|رابحين)\s+اثنين(?:\s|$)|(?:^|\s)(?:فائزان|رابحان)(?:\s|$)/u.test(t) ? 2 : undefined;
  if (counted !== undefined) {
    patch.inventoryTotal = counted;
    patch.unlimited = false;
  }
  if (/(?:غير\s+محدود|بلا\s+حدود|بدون\s+حد)/u.test(t)) {
    patch.unlimited = true;
    patch.inventoryTotal = null;
  }

  // Mechanic.
  let mechanic: BirdMechanic | undefined;
  if (/(?:الجميع|الكل|كل\s+(?:من|المشاركين|مشارك))\s+(?:يفوز|يربح|يكسب)/u.test(t)) mechanic = "EVERYONE_WINS";
  else if (/(?:مراحل|متعدد(?:ه)?\s+(?:ال)?مراحل)/u.test(t)) mechanic = "MULTI_STAGE";
  else if (/(?:متعدد(?:ه)?\s+(?:ال)?اسئله|عده\s+اسئله|اكثر\s+من\s+سؤال|اسئله\s+متعدده)/u.test(t)) mechanic = "MULTI_QUESTION";
  else if (/كلمه\s+(?:ال)?(?:سر|مفتاحيه)/u.test(t)) mechanic = "KEYWORD";
  else if (/اكتشاف\s+(?:ال)?منتج/u.test(t)) mechanic = "PRODUCT_DISCOVERY";
  else if (/(?:^|\s)ل?اول\s+\d/u.test(t)) mechanic = "FIRST_N";
  else if (/سؤال\s+واحد/u.test(t)) mechanic = "SINGLE_QUESTION";
  if (mechanic) patch.mechanic = mechanic;

  // Attempts: «3 محاولات», «محاولة واحدة», «عدد المحاولات 2».
  const attempts = t.match(/(\d{1,2})\s*محاول/u) ?? t.match(/محاولات\s*(\d{1,2})/u);
  if (attempts) patch.maxAttempts = Number(attempts[1]);
  else if (/محاوله\s+واحده/u.test(t)) patch.maxAttempts = 1;

  // Duration: days and hours, a half hour kept as minutes (the price rounds a part hour up).
  const durationCue = /(?:مده|لمده|المده|يوم|ايام|ساعه|ساعات|ساعتين|اسبوع)/u.test(t) && !reward?.[1]?.includes("يوم");
  if (durationCue) {
    let days = 0;
    let hours = 0;
    const d = t.match(/(\d{1,3})\s*(?:يوم|ايام|يوما)/u);
    if (d) days = Number(d[1]);
    else if (/(?:^|\s)يومين(?:\s|$)/u.test(t)) days = 2;
    else if (/(?:مده|لمده|المده)\s+يوم(?:\s|$)/u.test(t)) days = 1;
    const w = t.match(/(\d{1,2})\s*(?:اسبوع|اسابيع)/u);
    if (w) days += Number(w[1]) * 7;
    else if (/(?:^|\s)اسبوعين(?:\s|$)/u.test(t)) days += 14;
    else if (/(?:^|\s)اسبوع(?:\s|$)/u.test(t)) days += 7;
    const h = t.match(/(\d{1,3}(?:\.\d+)?)\s*(?:ساعه|ساعات)/u);
    if (h) hours = Number(h[1]);
    else if (/(?:^|\s)و?ساعتين(?:\s|$)/u.test(t)) hours = 2;
    else if (/(?:^|\s)و?ساعه(?:\s|$)/u.test(t)) hours = 1;
    if (/(?:ساعه|ساعات|ساعتين)\s+و?(?:نص|نصف)(?:\s|$)/u.test(t)) hours += 0.5;
    const minutes = Math.round((days * 24 + hours) * 60);
    if (minutes > 0) patch.durationMinutes = minutes;
  }
  return { patch, stage, product, winnerPrice };
}

/** Half of a question said alone: «السؤال: ما لون الكرسي؟» or «الجواب: أسود». */
export function birdQuestionPart(message: string): { question: string } | { answer: string } | undefined {
  const raw = message.replace(/\s+/g, " ").trim();
  const change = "(?:و?(?:خل[يّ]*|اجعل|غي?ّ?ر|بد?ّ?ل|عد?ّ?ل)\\s+)?";
  const answer = raw.match(new RegExp(`^${change}(?:ال)?(?:جواب|إجابة|اجابة|إجابه|اجابه)(?:\\s+الصحيح[ةه]?)?\\s*(?:(?:هو|هي|إلى|الى)\\s+)?[:：]?\\s*(.+)$`, "u"))?.[1]?.trim();
  if (answer) return answer.split(" ").length <= 12 && !/[؟?]$/u.test(answer) ? { answer } : undefined;
  if (/(?:جواب|[إا]جاب[ةه])/u.test(raw)) return undefined;
  const said = raw.match(new RegExp(`^${change}(?:ال)?سؤال\\s*(?:(?:هو|إلى|الى)\\s+)?([:：]?)\\s*(.+)$`, "u"));
  return said && (said[1] || said[2]!.trim().includes(" ")) ? { question: said[2]!.trim() } : undefined;
}

/** «ماذا أكتب في السؤال؟», «شو يعني الجواب»: how to fill the card, not a value for it. */
const ASKS_HOW = /(?:^|\s)(?:ماذا|شو|ايش|وش|شنو|كيف|ما\s+معني|مثال)(?:\s|$)(?=.*(?:سؤال|جواب|اجابه|جائزه))/u;
const HOW_TO_FILL =
  "السؤال يطرحه الطائر على الناس، والجواب هو ما يكتبه الفائز. اختر شيئًا يجده المشتري في إعلانك، مثل «السؤال: ما لون الكرسي؟ الجواب: أسود». والجائزة ما تسلّمه أنت للفائز: «الجائزة: خصم 15%» أو «الجائزة: المنتج نفسه مجانًا».";

function hasPatch(fields: ParsedFields) {
  return Boolean(fields.stage) || Boolean(fields.product) || Boolean(fields.winnerPrice) || Object.keys(fields.patch).length > 0;
}

/**
 * Puts a question where the merchant numbered it. A number past the next free place is refused and
 * explained, never moved to another place, so the question shown as «الثالث» is the third.
 */
export function withStage(current: BirdRules | null | undefined, stage: NonNullable<ParsedFields["stage"]>): BirdRules {
  const stages = [...(current?.stages ?? [])];
  const next = { prompt: stage.prompt, answers: stage.answers };
  if (stage.index === "APPEND") stages.push(next);
  else if (stage.insert && stage.index <= stages.length) stages.splice(stage.index, 0, next);
  else if (stage.index <= stages.length) stages[stage.index] = next;
  else {
    const have = stages.length === 0 ? "لا أسئلة في الحملة بعد" : `في الحملة ${stages.length === 1 ? "سؤال واحد" : `${stages.length} أسئلة`} الآن`;
    throw new BirdError(400, "STAGE_GAP", `${have}، فلا يوجد سؤال رقم ${stage.index + 1}. اكتب «أضف سؤال: …» ليصبح السؤال رقم ${stages.length + 1}.`);
  }
  return { stages };
}

/**
 * Only a campaign that is not there reads as «no results yet». Any other failure (a lost connection,
 * a refused actor, a bug) is raised, so the merchant is never told that there are no results when
 * the results could not be read.
 */
export async function statsOrNone<T>(pending: Promise<T>): Promise<T | null> {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof BirdError && error.status === 404) return null;
    throw error;
  }
}

// ─── Conversation context ────────────────────────────────────────────────────

/** The latest card in this conversation, when it is a Jassim Bird card, with its stored query. */
async function latestBirdQuery(conversationId: string, actorId: string): Promise<BirdQuery | null> {
  // The newest assistant message's blocks (a message can carry several, written in one moment).
  const recent = await db
    .select({ payload: aiUiBlocks.payload, messageId: aiUiBlocks.messageId })
    .from(aiUiBlocks)
    .where(eq(aiUiBlocks.conversationId, conversationId))
    .orderBy(desc(aiUiBlocks.createdAt), desc(aiUiBlocks.ordinal))
    .limit(8);
  const newest = recent[0]?.messageId;
  const query = recent
    .filter((row) => row.messageId === newest)
    .map((row) => ((row.payload ?? {}) as { promotion?: { view?: unknown; birdQuery?: BirdQuery } }).promotion)
    .find((promotion) => promotion?.view === "JASSIM_BIRD")?.birdQuery;
  return query?.kind === "JASSIM_BIRD" && query.ownerId === actorId ? query : null;
}

/**
 * The most recent list of Bird campaigns this user was shown in this conversation, even when other
 * cards came after it. A numbered pick («العب الأولى») is read against this list only, never against
 * a fresh one, whose order may have changed since.
 */
async function lastShownBirdList(conversationId: string, actorId: string): Promise<string[] | null> {
  const recent = await db
    .select({ payload: aiUiBlocks.payload })
    .from(aiUiBlocks)
    .where(eq(aiUiBlocks.conversationId, conversationId))
    .orderBy(desc(aiUiBlocks.createdAt), desc(aiUiBlocks.ordinal))
    .limit(50);
  for (const row of recent) {
    const query = ((row.payload ?? {}) as { promotion?: { view?: unknown; birdQuery?: BirdQuery } }).promotion;
    const stored = query?.view === "JASSIM_BIRD" ? query.birdQuery : undefined;
    if (stored?.kind === "JASSIM_BIRD" && stored.ownerId === actorId && stored.view === "MANUAL_LIST" && stored.campaignIds?.length)
      return stored.campaignIds;
  }
  return null;
}

/** Cheap text check the runtime uses before it asks the database. */
export function mayBeBirdTurn(message: string) {
  const t = normalizeBirdText(message);
  return BIRD_NAME.test(t) || REWARDS.test(t) || VERIFY.test(t) || REDEEM.test(t);
}

// ─── Building turns ──────────────────────────────────────────────────────────

function birdTurn(query: BirdQuery, card: BirdCardPayload, prompt: string, resourceIds: string[] = []) {
  return {
    tool: "sellerListingManagement",
    version: 1,
    result: {
      kind: "SURFACE" as const,
      surface: "PROMOTION",
      resultSetId: randomUUID(),
      resourceIds,
      query,
      listings: [] as [],
      prompt,
      // The follow-up state rides in the server-written block itself, apart from search result sets.
      promotion: { view: "JASSIM_BIRD", jassimBird: card, birdQuery: query } as Record<string, unknown>,
    },
  };
}

function notice(actorId: string, text: string) {
  return birdTurn({ kind: "JASSIM_BIRD", ownerId: actorId, view: "NOTICE" }, { kind: "NOTICE", text }, text);
}

function merchantPrompt(card: BirdMerchantCard, lead: string) {
  const lines = [lead];
  if (card.status === "DRAFT") {
    if (card.missing.length) lines.push(`الناقص: ${card.missing.map((item) => item.label).join("، ")}.`);
    lines.push(`المدة ${card.duration.label}، والسعر ${card.price.totalLabel}${card.price.roundedUp ? " (جزء الساعة يُحسب ساعة كاملة)" : ""}.`);
    if (card.charge.kind === "CONVERTED")
      lines.push(`يُخصم من محفظتك ما يعادله: ${card.charge.chargeLabel} (${card.charge.rateLabel})${card.charge.lockedUntil ? "، وهذا المبلغ ثابت لمدة 30 دقيقة" : ""}.`);
    if (card.charge.kind === "NO_RATE" && card.charge.note) lines.push(card.charge.note);
    if (card.price.cheaperHint) lines.push(card.price.cheaperHint);
    if (card.payment.mode === "WALLET" && card.wallet.shortfallLabel) lines.push(`رصيد محفظة الإعلانات لا يكفي: ينقص ${card.wallet.shortfallLabel}.`);
    if (card.payment.mode === "PROVIDER" && card.payment.pending)
      lines.push(`صفحة الدفع في ${card.payment.providerName} مفتوحة لهذه الحملة. يبدأ الطائر بعد أن يؤكد المزود الدفع، ولم يُخصم شيء بعد.`);
    else if (card.payment.mode === "PROVIDER")
      lines.push(
        card.canApprove
          ? `${birdOnRequestEnabled() ? "اضغط «روّج»" : "قل «موافق»"} لفتح صفحة الدفع في ${card.payment.providerName} بالسعر أعلاه. لا يبدأ الطائر إلا بعد تأكيد الدفع.`
          : "أكمل الناقص، مثلًا «السؤال: ما لون الشعار؟ الجواب: أزرق» أو «الجائزة: كوبون خصم 20%» أو «عدد الفائزين 10».",
      );
    else lines.push(
      card.canApprove
        ? walletCopy(`${birdOnRequestEnabled() ? "اضغط «روّج»" : "قل «موافق»"} لاعتمادها، ويُخصم السعر مرة واحدة من محفظة الإعلانات التجريبية (بلا أموال حقيقية).`)
        : "أكمل الناقص، مثلًا «السؤال: ما لون الشعار؟ الجواب: أزرق» أو «الجائزة: كوبون خصم 20%» أو «عدد الفائزين 10».",
    );
  } else {
    lines.push(`الحالة: ${card.statusLabel}. الفائزون ${card.winners.issued}${card.winners.unlimited ? "" : ` من ${card.winners.total}`}.`);
  }
  return lines.join("\n");
}

async function merchantTurn(actorId: string, market: Market, campaignId: string, lead: string, withStats = false, checkoutUrl: string | null = null) {
  let campaign = await loadOwnBirdCampaign(actorId, campaignId);
  if (!campaign) return notice(actorId, "لم أجد هذه الحملة.");
  // A priced draft in a non-JOD market: the converted amount shown here is the amount «موافق» charges.
  if (campaign.status === "DRAFT" && (await lockBirdDraftPrice({ actorId, market, id: campaign.id }))) campaign = (await loadOwnBirdCampaign(actorId, campaignId)) ?? campaign;
  const card = await birdMerchantCard(campaign, market, new Date(), checkoutUrl);
  const stats = withStats && campaign.status !== "DRAFT" ? await birdCampaignStats(actorId, campaign.id) : null;
  return birdTurn(
    { kind: "JASSIM_BIRD", ownerId: actorId, view: "MERCHANT", birdCampaignId: campaign.id, ...(checkoutUrl && campaign.campaignId ? { checkout: { paymentId: campaign.campaignId, url: checkoutUrl } } : {}) },
    { kind: "MERCHANT", card, stats },
    merchantPrompt(card, lead),
    [campaign.listingId],
  );
}

function statsAnswer(t: string, stats: BirdStats) {
  if (/كم\s+(?:فائز|فايز|ربح|واحد\s+ربح|شخص\s+ربح)/u.test(t)) return `فاز ${stats.winners} حتى الآن${stats.remaining === null ? "" : `، وبقي ${stats.remaining} جائزة`}.`;
  if (/كم\s+(?:بقي|باقي)/u.test(t)) return stats.remaining === null ? "الجوائز غير محدودة في هذه الحملة." : `بقي ${stats.remaining} جائزة.`;
  if (/(?:استرد|استلم|صرف)/u.test(t)) return `استُلمت ${stats.redeemed} جائزة من ${stats.winners}.`;
  if (/(?:خاطئ|غلط)/u.test(t)) return `${stats.wrongAnswers} إجابة خاطئة مقابل ${stats.correctAnswers} صحيحة.`;
  if (/كم\s+(?:شخص|مستخدم|ظهر|شاف|راى|شاهد|مره)/u.test(t)) return `ظهر الطائر ${stats.impressions} مرة لـ${stats.uniqueViewers} مستخدم، وبدأه ${stats.manualStarts} من القائمة.`;
  return `ظهر ${stats.impressions} مرة لـ${stats.uniqueViewers} مستخدم، ${stats.correctAnswers} إجابة صحيحة و${stats.wrongAnswers} خاطئة، فاز ${stats.winners}${stats.remaining === null ? "" : ` وبقي ${stats.remaining}`}، واستُلمت ${stats.redeemed}.`;
}

function playPrompt(bird: BirdView) {
  const question = bird.question.prompt ? `السؤال${bird.question.totalStages > 1 ? ` ${bird.question.stage + 1} من ${bird.question.totalStages}` : ""}: ${bird.question.prompt}` : "قل «أريد الجائزة» لتطلبها.";
  return [`${bird.sponsoredLabel} · ${bird.campaign.advertiser}`, bird.message, question, "اكتب إجابتك هنا أو في البطاقة."].join("\n");
}

async function staffStatsTurn(actorId: string) {
  const campaigns = await birdStaffCampaigns({ employeeId: actorId });
  if (!campaigns.length) return null;
  const lines = campaigns.map((item) => `«${item.productTitle}» لـ${item.advertiser} (${item.statusLabel}): ${statsAnswer("", item.stats)}`);
  return birdTurn(
    { kind: "JASSIM_BIRD", ownerId: actorId, view: "STAFF_STATS" },
    { kind: "STAFF_STATS", campaigns },
    `إحصاءات حملات جاسم الطائر التي تتابعها كموظف (أرقام إجمالية فقط):\n${lines.join("\n")}`,
  );
}

async function rewardsTurn(actorId: string) {
  const passes = await myBirdRewards(actorId);
  const rewards = passes.map((pass) => ({
    id: pass.id,
    kindLabel: pass.kindLabel,
    label: pass.label,
    valueLabel: pass.valueLabel,
    statusLabel: pass.statusLabel,
    status: pass.status,
    advertiser: pass.advertiser,
    expiresAt: pass.expiresAt,
  }));
  const prompt = rewards.length
    ? `لديك ${rewards.length} ${rewards.length === 1 ? "جائزة" : "جوائز"} من جاسم الطائر. افتح الجائزة لترى رمز QR والرمز القصير وتُريهما للتاجر.`
    : "لا توجد لديك جوائز من جاسم الطائر بعد.";
  return birdTurn({ kind: "JASSIM_BIRD", ownerId: actorId, view: "REWARDS" }, { kind: "REWARDS", rewards }, prompt);
}

async function verifyTurn(actorId: string, t: string, raw: string, redeem: boolean) {
  const code = normalizeDigits(raw).toUpperCase().match(REWARD_CODE);
  const query: BirdQuery = { kind: "JASSIM_BIRD", ownerId: actorId, view: "VERIFY" };
  if (!code)
    return birdTurn(query, { kind: "VERIFY" }, "امسح رمز QR من جوال الفائز بالكاميرا في البطاقة، أو اكتب الرمز القصير (مثل ABCDE-12345).");
  const input = { merchantId: actorId, code: `${code[1]}${code[2]}` };
  try {
    if (redeem) {
      const done = await redeemBirdReward(input);
      const message = done.redeemed ? "تم تسليم الجائزة وتسجيل الاستلام." : done.message;
      return birdTurn(
        query,
        {
          kind: "VERIFY",
          result: {
            status: done.status,
            statusLabel: done.statusLabel,
            label: done.label,
            kindLabel: done.kindLabel,
            valueLabel: done.valueLabel,
            canRedeem: false,
            redeemed: done.redeemed,
            message,
          },
        },
        message || done.statusLabel,
      );
    }
    const check = await verifyBirdReward(input);
    const formattedCode = `${code[1]}-${code[2]}`;
    const prompt = check.status === "ISSUED" ? `الجائزة صالحة: ${check.kindLabel} — ${check.label}. قل «استرد الجائزة ${formattedCode}» أو اضغط «تسليم» في البطاقة.` : `${check.statusLabel}${check.message ? `: ${check.message}` : ""}`;
    return birdTurn(
      query,
      {
        kind: "VERIFY",
        result: {
          status: check.status,
          statusLabel: check.statusLabel,
          label: check.label,
          kindLabel: check.kindLabel,
          valueLabel: check.valueLabel,
          canRedeem: check.canRedeem,
          ...(check.canRedeem ? { verifiedCode: formattedCode } : {}),
          message: check.message,
        },
      },
      prompt,
    );
  } catch (error) {
    if (error instanceof BirdError) return birdTurn(query, { kind: "VERIFY", result: { statusLabel: "مرفوض", label: "", kindLabel: "", valueLabel: null, message: error.message } }, error.message);
    throw error;
  }
}

async function playAnswer(actorId: string, exposureId: string, answer: string) {
  const query: BirdQuery = { kind: "JASSIM_BIRD", ownerId: actorId, view: "PLAY", exposureId };
  const result = await answerBird({ userId: actorId, exposureId, answer, idempotencyKey: randomUUID() });
  if (result.outcome === "NEXT_QUESTION")
    return birdTurn(query, { kind: "PLAY", exposureId, bird: result.bird, outcome: { outcome: result.outcome, message: result.message } }, `${result.message}\n${playPrompt(result.bird)}`);
  const message = result.outcome === "WRONG" ? BIRD_WRONG_MESSAGE : result.message;
  const bird = result.outcome === "WRONG" ? await exposureViewFor({ userId: actorId, exposureId }) : null;
  return birdTurn(
    query,
    { kind: "PLAY", exposureId, bird, outcome: { outcome: result.outcome, message, ...(result.outcome === "WON" ? { rewardId: result.rewardId } : {}) } },
    result.outcome === "WON" ? `${message}\nقل «جوائزي» لترى رمز الاستلام.` : message,
  );
}

/** A visitor's message about Jassim Bird (flag on): answered with the sign-up card, never with content. */
export function isGuestJassimBirdMessage(message: string): boolean {
  const t = normalizeBirdText(message);
  return jassimBirdEnabled() && (BIRD_NAME.test(t) || birdIntentOf(t) !== undefined);
}

/** The bird called without its name («بدي أربح», «سوي مسابقة على منتجي»): only with DINAR_BIRD_ON_REQUEST. */
const birdIntentOf = (t: string): BirdIntent | undefined => (birdOnRequestEnabled() ? readBirdIntent(t) : undefined);

/** «حملات الطائر» / «قائمة» / «كل»: the player asked for the list, not for a bird now. */
const BIRD_LIST_WORDS = /حملات|قائم[ةه]|كل\s|اعرض\s+(?:ال)?حملات|ايش\s+الحملات/u;

export const GUEST_BIRD_SIGNUP_MESSAGE =
  "جاسم الطائر متاح بعد التسجيل: أنشئ حسابًا مجانيًا من البطاقة أدناه لتلعب التحديات وتربح الجوائز، أو لتطلق حملة لمنتجك. لم أبدأ أي تحدٍّ ولم أعرض أي حملة.";

/** What the bird offers, as three buttons: play, promote, my prizes. */
function hubTurn(actorId: string) {
  return birdTurn(
    { kind: "JASSIM_BIRD", ownerId: actorId, view: "HUB" },
    { kind: "HUB" },
    "جاسم الطائر يحمل تحديات من المتاجر: تجيب عن سؤال قصير وتربح جائزة يسلّمها لك المتجر. وإن كنت تبيع، يحمل منتجك إلى المشترين بسؤال وجائزة من عندك.",
  );
}

const PROMOTE_QUESTION = "أم تريد أن تروّج لمنتجك بجاسم الطائر؟";

/** «أريد جاسم الطائر»: the running campaigns, or the named store's, then the offer to promote. Nothing starts. */
async function birdListTurn(actorId: string, market: Market, named?: string) {
  const own = named ? await listManualBirdCampaigns({ userId: actorId, market, only: (facts) => birdNameMatches(named, normalizeBirdText(facts.advertiser), normalizeBirdText(facts.productTitle)) }) : [];
  const campaigns = own.length ? own : await listManualBirdCampaigns({ userId: actorId, market });
  const missing = named && !own.length ? `لم أجد حملة متاحة لك الآن لجاسم الطائر باسم «${named}».` : "";
  if (!campaigns.length)
    return notice(actorId, `${missing || "لا توجد حملات جاسم الطائر متاحة لك الآن."} إن أردت أن تروّج لمنتجك بجاسم الطائر فقل «روّج لي بالطائر».`);
  const lead = missing ? `${missing} هذه حملات أخرى متاحة:` : named ? "هذا ما وجدته:" : "هذه حملات جاسم الطائر المتاحة لك الآن:";
  return birdTurn(
    { kind: "JASSIM_BIRD", ownerId: actorId, view: "MANUAL_LIST", campaignIds: campaigns.map((item) => item.id) },
    { kind: "MANUAL_LIST", campaigns },
    `${lead}\n${campaigns.map((item) => `${item.position}. ${item.advertiser} — «${item.productTitle}»: ${item.rewardLabel}`).join("\n")}\nاختر واحدة لتلعب، مثلًا «الأولى». ${PROMOTE_QUESTION}`,
    campaigns.map((item) => item.listingId),
  );
}

/**
 * PR-A9: asking for the bird gets one now, inside the cooldown too, and the cooldown starts again when
 * it ends. Asking for the list («حملات الطائر»), or with no bird to serve, shows the cards.
 */
async function birdNowTurn(actorId: string, market: Market, list = false) {
  if (birdOnRequestEnabled() && !list) {
    const served = await serveAutomaticBird({ userId: actorId, market, onRequest: true });
    if (served.status === "SHOW")
      return birdTurn({ kind: "JASSIM_BIRD", ownerId: actorId, view: "PLAY", exposureId: served.bird.exposureId }, { kind: "PLAY", exposureId: served.bird.exposureId, bird: served.bird }, playPrompt(served.bird));
  }
  const campaigns = await listManualBirdCampaigns({ userId: actorId, market });
  if (!campaigns.length) return notice(actorId, "لا توجد حملات جاسم الطائر متاحة لك الآن. سأخبرك حين يظهر الطائر.");
  return birdTurn(
    { kind: "JASSIM_BIRD", ownerId: actorId, view: "MANUAL_LIST", campaignIds: campaigns.map((item) => item.id) },
    { kind: "MANUAL_LIST", campaigns },
    `هذه حملات جاسم الطائر المتاحة لك الآن. اختر واحدة، مثلًا «الأولى».\n${campaigns.map((item) => `${item.position}. ${item.advertiser} — «${item.productTitle}»: ${item.rewardLabel}`).join("\n")}`,
    campaigns.map((item) => item.listingId),
  );
}

// ─── The turn ────────────────────────────────────────────────────────────────

export async function executeJassimBirdTurn(input: { conversationId: string; message: string; market: Market; actorId?: string }) {
  if (!jassimBirdEnabled() || !input.actorId) return null;
  const actorId = input.actorId;
  const t = normalizeBirdText(input.message);
  let intent = birdIntentOf(t);
  // One word («الطائر») may be the answer to the open question; a sentence that calls the bird is not.
  let mentions = BIRD_NAME.test(t) || (intent !== undefined && t.includes(" "));
  const latest = await latestBirdQuery(input.conversationId, actorId);
  // Every branch is awaited here: a refusal thrown inside one must reach the catch below.
  try {
    // The owner grants or removes a Bird employee (redeem and aggregate statistics only).
    if (mentions && STAFF_WORD.test(t) && (STAFF_GRANT.test(t) || STAFF_REVOKE.test(t))) {
      const phone = normalizeDigits(input.message).match(STAFF_PHONE)?.[0];
      if (!phone) return notice(actorId, "اكتب رقم جوال الموظف، مثل: «أضف موظفًا لجاسم الطائر رقمه 0791234567».");
      if (STAFF_REVOKE.test(t) && !STAFF_GRANT.test(t)) {
        const done = await revokeBirdStaff({ ownerId: actorId, market: input.market, phone });
        return notice(actorId, done.revoked ? `أزلت صلاحية جاسم الطائر عن الموظف ${done.employee}. لم يعد يصرف الجوائز أو يرى الإحصاءات.` : `لا يملك الرقم ${done.employee} صلاحية في جاسم الطائر.`);
      }
      const done = await grantBirdStaff({ ownerId: actorId, market: input.market, phone });
      return notice(
        actorId,
        `${done.created ? "أضفت" : "سبق أن أضفت"} الموظف ${done.name} (${done.employee}) لجاسم الطائر حتى ${new Date(done.expiresAt).toLocaleDateString("ar", { day: "numeric", month: "long" })}. يستطيع صرف جوائز حملاتك ورؤية أرقامها الإجمالية فقط؛ لا يعدّل الحملات ولا يموّلها ولا يرى أرقام الفائزين. لإزالته قل «أزل الموظف ${done.employee.replace("•••• ", "")}… من جاسم الطائر» برقمه.`,
      );
    }

    // Rewards and merchant verification answer from anywhere in the chat, but a generic «تحقق من
    // الكود» (an OTP, a discount code) is Bird only with the Bird name, a reward-shaped code or an
    // open verification card.
    const rewardCodeInText = REWARD_CODE.test(normalizeDigits(input.message).toUpperCase());
    const verifyContext = mentions || rewardCodeInText || latest?.view === "VERIFY";
    if ((REDEEM.test(t) && verifyContext) || (latest?.view === "VERIFY" && rewardCodeInText && /(?:استرد|سلم|تسليم|صرف)/u.test(t)))
      return await verifyTurn(actorId, t, input.message, true);
    if ((VERIFY.test(t) && verifyContext) || (latest?.view === "VERIFY" && REWARD_CODE.test(normalizeDigits(input.message).toUpperCase())))
      return await verifyTurn(actorId, t, input.message, false);
    if (REWARDS.test(t)) return await rewardsTurn(actorId);

    // A round in play: while its card is the latest, the sentence is the answer.
    if (latest?.view === "PLAY" && latest.exposureId && !mentions && readsAsAnswer(t)) {
      const open = await exposureViewFor({ userId: actorId, exposureId: latest.exposureId });
      if (open) return await playAnswer(actorId, latest.exposureId, input.message);
      if (await birdAnswerCameLate({ userId: actorId, exposureId: latest.exposureId, answer: input.message }))
        return notice(actorId, `انتهى وقت هذه الجولة قبل وصول إجابتك، ولم تُحسب عليك محاولة.${birdOnRequestEnabled() ? " قل «العب واربح» لجولة جديدة." : ""}`);
    }

    // «العب» on the listed card opened a round there: a short sentence answers it, it is not a search.
    if (latest?.view === "MANUAL_LIST" && latest.campaignIds?.length && !mentions && !PLAY_VERB.test(t) && t.split(" ").length <= 6 && readsAsAnswer(t)) {
      const open = await openManualRound({ userId: actorId, campaignIds: latest.campaignIds });
      if (open) return await playAnswer(actorId, open, input.message);
    }

    if (intent === "HUB") return hubTurn(actorId);
    if (intent === "LIST") return await birdListTurn(actorId, input.market, birdNamedStore(t));
    // The list ended with «أم تريد أن تروّج لمنتجك؟»: this is its answer.
    if (!intent && birdOnRequestEnabled() && latest?.view === "MANUAL_LIST" && ANSWERS_PROMOTE.test(t)) intent = "PROMOTE";
    if (intent === "PLAY") return await birdNowTurn(actorId, input.market);
    if (intent) mentions = true;

    // The user picked one of the listed campaigns.
    if (latest?.view === "MANUAL_LIST" && latest.campaignIds?.length) {
      const index = ordinalOf(t);
      if (index !== undefined && (t.split(" ").length <= 4 || PLAY_VERB.test(t))) {
        const id = latest.campaignIds[index];
        if (!id) return notice(actorId, `اختر رقمًا من 1 إلى ${latest.campaignIds.length}.`);
        const bird = await startManualBird({ userId: actorId, market: input.market, birdCampaignId: id });
        return birdTurn({ kind: "JASSIM_BIRD", ownerId: actorId, view: "PLAY", exposureId: bird.exposureId }, { kind: "PLAY", exposureId: bird.exposureId, bird }, playPrompt(bird));
      }
    }

    // The merchant picked the product for a new campaign.
    if (latest?.view === "PICK_LISTING" && latest.listingIds?.length) {
      const index = ordinalOf(t);
      if (index !== undefined) {
        const listingId = latest.listingIds[index];
        if (!listingId) return notice(actorId, `اختر رقمًا من 1 إلى ${latest.listingIds.length}.`);
        return await createFor(actorId, input, listingId);
      }
    }

    // The merchant's own campaigns list: pick one by number.
    if (latest?.view === "MERCHANT_LIST" && latest.campaignIds?.length) {
      const index = ordinalOf(t);
      if (index !== undefined && t.split(" ").length <= 4) {
        const id = latest.campaignIds[index];
        if (id) return await merchantTurn(actorId, input.market, id, "حملة جاسم الطائر:", true);
      }
    }

    const draft = mentions || latest || FIELD_LABEL.test(t) || CANCEL_DRAFT.test(t) ? await openBirdDraftFor(actorId, input.conversationId) : null;
    const creating = intent === "PROMOTE" || (mentions && CREATE_VERB.test(t));
    if (creating) {
      if (draft) {
        // The product's name on the card's own button is no field: «ساعة» in it is no duration.
        const said = { ...input, message: input.message.replace(/لإعلاني\s*«[^»]*»/u, " ") };
        const suggested = await suggestTerms(actorId, draft.id, parseBirdFields(said.message, input.market.minorUnitScale));
        return await applyEdits(actorId, said, draft.id, suggested || "لديك مسودة حملة جاسم الطائر مفتوحة في هذه المحادثة؛ أكملها أو قل «ألغِ المسودة».");
      }
      // Go/Pro only: said before a product is chosen, not after.
      if (!(await premiumAdsAllowed(actorId, input.market))) return await premiumPlansTurn(PREMIUM_ADS_REFUSAL.JASSIM_BIRD_CAMPAIGN, actorId, input.market);
      const listings = await sellerAdsListings(actorId, input.market);
      if (!listings.length) return notice(actorId, "لا توجد لديك منتجات منشورة في هذا السوق. انشر منتجك أولًا، ثم أنشئ له حملة جاسم الطائر.");
      // «روّج بالطائر لإعلاني «ساعة ذكية»» (the button on a listing) names it by its title.
      const named = listings.filter((item) => ` ${t} `.includes(` ${normalizeBirdText(item.title)} `)).sort((a, b) => b.title.length - a.title.length)[0];
      // The title is the product's name, not a field: «ساعة» in it is no duration.
      if (named) return await createFor(actorId, { ...input, message: input.message.replace(named.title, " ") }, named.id);
      const index = ordinalOf(t);
      const target = listings.length === 1 ? listings[0] : index !== undefined ? listings[index] : undefined;
      if (target) return await createFor(actorId, input, target.id);
      const picks = listings.slice(0, 6).map((item, i) => ({ position: i + 1, id: item.id, title: item.title }));
      return birdTurn(
        { kind: "JASSIM_BIRD", ownerId: actorId, view: "PICK_LISTING", listingIds: picks.map((item) => item.id) },
        { kind: "PICK_LISTING", listings: picks },
        `لأي منتج تريد حملة جاسم الطائر؟ قل «الأول» أو رقم المنتج.\n${picks.map((item) => `${item.position}. «${item.title}»`).join("\n")}`,
      );
    }

    // The merchant's campaign in view: the open draft, the latest merchant card, or (named) the only one.
    const inView = latest?.view === "MERCHANT" ? latest.birdCampaignId : undefined;
    const targetId = draft?.id ?? inView;

    if (targetId && CANCEL_DRAFT.test(t) && (draft || mentions)) {
      if (!draft) return notice(actorId, "الحملة مدفوعة؛ يمكنك إيقافها مؤقتًا فقط («أوقف حملة الطائر»).");
      await cancelBirdDraft(actorId, draft.id);
      return notice(actorId, "ألغيت مسودة حملة جاسم الطائر. لم يُخصم شيء.");
    }

    if (inView && (APPROVE.test(t) || (t === "روج" && birdOnRequestEnabled()))) {
      const outcome = await approveBirdCampaign({ actorId, market: input.market, id: inView });
      if (outcome.status === "REFUSED") return await merchantTurn(actorId, input.market, inView, `لم أعتمد الحملة: ${outcome.message}`);
      if (outcome.status === "AWAITING_PAYMENT")
        return await merchantTurn(
          actorId,
          input.market,
          inView,
          `فتحت صفحة الدفع في ${outcome.providerName} بمبلغ ${outcome.amountLabel}${outcome.charge.kind === "CONVERTED" ? ` (ما يعادل ${formatJod(outcome.quote.totalMinor)})` : ""}. لم يُخصم شيء بعد؛ يبدأ الطائر بالظهور فقط بعد أن يؤكد ${outcome.providerName} الدفع.`,
          false,
          outcome.checkoutUrl,
        );
      if (!outcome.created) return await merchantTurn(actorId, input.market, inView, "هذه الحملة معتمدة من قبل، ولم يُخصم أي مبلغ جديد.");
      return await merchantTurn(
        actorId,
        input.market,
        inView,
        walletCopy(`اعتمدت حملة جاسم الطائر، وخُصم ${
          outcome.charge.kind === "CONVERTED"
            ? `${formatMoneyLabel(outcome.charge.chargeMinor, outcome.charge.currencyCode)} (ما يعادل ${formatJod(outcome.quote.totalMinor)})`
            : formatJod(outcome.quote.totalMinor)
        } مرة واحدة من محفظة الإعلانات التجريبية. الطائر يبدأ بالظهور للمستخدمين المسجلين الآن.`),
      );
    }

    const merchantContext = Boolean(inView) || mentions;
    if (targetId && (inView || mentions) && ASKS_HOW.test(t)) return await merchantTurn(actorId, input.market, targetId, HOW_TO_FILL);
    if (targetId) {
      const part = birdQuestionPart(input.message);
      if (part && "question" in part)
        return await merchantTurn(actorId, input.market, targetId, `سأضع السؤال «${part.question}». ما جوابه الصحيح؟ اكتبه في المحادثة، مثل «الجواب: أسود». لم أغيّر البطاقة بعد.`);
      const asked = part || inView ? await questionJustSaid(input.conversationId, input.message) : undefined;
      // After «ما جوابه الصحيح؟» the bare answer is enough.
      const answer = part?.answer ?? (asked && inView && !FIELD_CUE.test(t) && readsAsAnswer(t) ? input.message.trim() : undefined);
      const prompt = asked ?? (answer ? ((await loadOwnBirdCampaign(actorId, targetId))?.rules as BirdRules | null)?.stages?.[0]?.prompt : undefined);
      if (answer && prompt) return await applyEdits(actorId, input, targetId, "", { patch: {}, stage: { index: 0, prompt, answers: answersOf(answer) } });
      if (answer) return await merchantTurn(actorId, input.market, targetId, "اكتب السؤال مع جوابه، مثل «السؤال: ما لون الكرسي؟ الجواب: أسود».");
    }
    if (merchantContext || draft) {
      const fields = parseBirdFields(input.message, input.market.minorUnitScale);
      // An open draft away from its card takes only an explicitly labelled field («الجائزة: …»).
      const labelled = inView || mentions ? FIELD_CUE.test(t) : FIELD_LABEL.test(t);
      if (targetId && hasPatch(fields) && labelled) return await applyEdits(actorId, input, targetId, "", fields);
    }

    if (merchantContext) {
      // Pause, resume and stats name the campaign in view, or the merchant's only live one.
      let id = inView;
      if (!id && mentions && (PAUSE.test(t) || RESUME.test(t) || STATS.test(t) || MERCHANT_OWN.test(t))) {
        const own = (await merchantBirdCampaigns(actorId, input.market.id)).filter((row) => row.status !== "DRAFT");
        if (own.length === 1) id = own[0]!.id;
        else if (own.length > 1 || (MERCHANT_OWN.test(t) && draft)) {
          const rows = [...(draft ? [draft] : []), ...own].slice(0, 6);
          const campaigns = await Promise.all(
            rows.map(async (row, i) => {
              const card = await birdMerchantCard(row, input.market);
              return { position: i + 1, id: row.id, productTitle: card.productTitle, statusLabel: card.statusLabel };
            }),
          );
          return birdTurn(
            { kind: "JASSIM_BIRD", ownerId: actorId, view: "MERCHANT_LIST", campaignIds: campaigns.map((item) => item.id) },
            { kind: "MERCHANT_LIST", campaigns },
            `لديك ${campaigns.length} حملات جاسم الطائر. أيها تقصد؟\n${campaigns.map((item) => `${item.position}. «${item.productTitle}» — ${item.statusLabel}`).join("\n")}`,
          );
        } else if (draft) id = draft.id;
      }
      if (id) {
        if (PAUSE.test(t) && !RESUME.test(t)) {
          await setBirdCampaignPaused({ actorId, id, paused: true });
          return await merchantTurn(actorId, input.market, id, "أوقفت حملة جاسم الطائر مؤقتًا. لا يظهر الطائر حتى تستأنفها، ولا تتمدد مدتها المدفوعة.");
        }
        if (RESUME.test(t)) {
          await setBirdCampaignPaused({ actorId, id, paused: false });
          return await merchantTurn(actorId, input.market, id, "استأنفت حملة جاسم الطائر.");
        }
        if (STATS.test(t)) {
          const stats = await statsOrNone(birdCampaignStats(actorId, id));
          return await merchantTurn(actorId, input.market, id, stats ? statsAnswer(t, stats) : "لا توجد نتائج بعد لهذه الحملة.", true);
        }
        if (MERCHANT_OWN.test(t)) return await merchantTurn(actorId, input.market, id, "حملة جاسم الطائر:", true);
      }
      // An employee the merchant allowed to read statistics: aggregate numbers only, never winners.
      if (!id && mentions && STATS.test(t)) {
        const turn = await staffStatsTurn(actorId);
        if (turn) return turn;
      }
      if (mentions && MERCHANT_OWN.test(t))
        return notice(actorId, "لا توجد لديك حملات جاسم الطائر بعد. قل «أنشئ حملة جاسم الطائر لمنتجي» لتبدأ.");
    }

    // A player asking Jassim for Bird campaigns: the live ones as cards; nothing starts yet.
    if (mentions) {
      // «العب الأولى»: the first of the list this user was shown, never of a fresh list they have
      // not seen. With no list shown yet, the list is shown and nothing starts.
      const index = ordinalOf(t);
      if (index !== undefined && PLAY_VERB.test(t)) {
        const shown = await lastShownBirdList(input.conversationId, actorId);
        if (shown) {
          const id = shown[index];
          if (!id) return notice(actorId, `اختر رقمًا من 1 إلى ${shown.length}.`);
          const bird = await startManualBird({ userId: actorId, market: input.market, birdCampaignId: id });
          return birdTurn({ kind: "JASSIM_BIRD", ownerId: actorId, view: "PLAY", exposureId: bird.exposureId }, { kind: "PLAY", exposureId: bird.exposureId, bird }, playPrompt(bird));
        }
      }
      return await birdNowTurn(actorId, input.market, BIRD_LIST_WORDS.test(t));
    }
    return null;
  } catch (error) {
    if (error instanceof BirdError && error.code === "PREMIUM_ADS_PLAN_REQUIRED")
      return await premiumPlansTurn(error.message, actorId, input.market);
    if (error instanceof BirdError) return notice(actorId, error.message);
    throw error;
  }
}

/** The question the seller wrote in their previous message, still without its answer. */
async function questionJustSaid(conversationId: string, message: string): Promise<string | undefined> {
  const said = await db.select({ body: messages.body }).from(messages).where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "USER"))).orderBy(desc(messages.createdAt)).limit(2);
  const before = said[0]?.body === message.trim() ? said[1] : said[0];
  const part = before && birdQuestionPart(before.body);
  return part && "question" in part ? part.question : undefined;
}

/**
 * The prize is a product: the campaign's own, or the seller's listing the sentence names. The words come from the
 * listing. One winner unless they said how many: each winner takes a whole item.
 */
async function productPrize(actorId: string, input: { message: string; market: Market }, fields: ParsedFields, campaign: { listingId: string; inventoryTotal: number | null }): Promise<string> {
  const listings = await sellerAdsListings(actorId, input.market);
  const t = ` ${normalizeBirdText(input.message)} `;
  const named = fields.product === "NAMED" ? listings.filter((item) => t.includes(` ${normalizeBirdText(item.title)} `)).sort((a, b) => b.title.length - a.title.length)[0] : listings.find((item) => item.id === campaign.listingId);
  if (!named && fields.product === "NAMED") return "";
  const title = named && !/\d{8}|https?:|www\.|@/u.test(normalizeDigits(named.title)) ? named.title.replace(/\s+/g, " ").trim().slice(0, 70).trim() : "المنتج المعلن عنه";
  fields.patch.rewardKind = "PHYSICAL";
  fields.patch.rewardLabel = `${title} مجانًا`;
  fields.patch.rewardValueMinor = null;
  if (fields.patch.inventoryTotal !== undefined || (campaign.inventoryTotal !== null && campaign.inventoryTotal !== SUGGESTED_WINNERS)) return `الجائزة الآن «${title}» مجانًا، ويأخذ كل فائز قطعة كاملة تسلّمها أنت.`;
  fields.patch.inventoryTotal = 1;
  fields.patch.unlimited = false;
  return `الجائزة الآن «${title}» مجانًا لفائز واحد، وتسلّمها أنت. لتزيد الفائزين اكتب مثلًا «خلي الفائزين 2».`;
}

async function createFor(actorId: string, input: { conversationId: string; message: string; market: Market }, listingId: string) {
  const draft = await createBirdDraft({ actorId, market: input.market, listingId, conversationId: input.conversationId });
  const fields = parseBirdFields(input.message, input.market.minorUnitScale);
  const stated = hasPatch(fields) && FIELD_CUE.test(normalizeBirdText(input.message));
  const suggested = await suggestTerms(actorId, draft.id, stated ? fields : { patch: {} });
  if (stated) return applyEdits(actorId, input, draft.id, `أنشأت مسودة حملة جاسم الطائر.${suggested ? ` ${suggested}` : ""}`, fields);
  return merchantTurn(actorId, input.market, draft.id, suggested ? `جهّزت حملة جاسم الطائر، ولم يُخصم شيء. ${suggested}` : "أنشأت مسودة حملة جاسم الطائر. لم يُخصم شيء بعد.");
}

/** With DINAR_BIRD_ON_REQUEST the draft arrives ready; without it the seller fills it, as before. */
async function suggestTerms(actorId: string, id: string, fields: ParsedFields) {
  return birdOnRequestEnabled() ? fillBirdDraft({ actorId, id, said: fields.winnerPrice && !fields.patch.rewardKind ? { ...fields.patch, rewardKind: "COUPON" } : fields.product ? { ...fields.patch, rewardKind: "PHYSICAL", inventoryTotal: fields.patch.inventoryTotal ?? 1 } : fields.patch, saidQuestion: Boolean(fields.stage) }) : "";
}

async function applyEdits(actorId: string, input: { message: string; market: Market }, id: string, lead: string, parsed?: ParsedFields) {
  const fields = parsed ?? parseBirdFields(input.message, input.market.minorUnitScale);
  if (!hasPatch(fields)) return merchantTurn(actorId, input.market, id, lead);
  const current = await loadOwnBirdCampaign(actorId, id);
  if (!current) return notice(actorId, "لم أجد هذه الحملة.");
  const prize = fields.product ? await productPrize(actorId, input, fields, current) : "";
  if (fields.product && !prize && !fields.stage && !Object.keys(fields.patch).length)
    return merchantTurn(actorId, input.market, id, "لم أجد هذا المنتج بين منتجاتك المنشورة. اكتب اسمه كما في إعلانك، أو «الجائزة: المنتج نفسه مجانًا».");
  const patch: BirdDraftPatch = { ...fields.patch };
  let priced = "";
  if (fields.winnerPrice && current.listingId) {
    const own = (await sellerAdsListings(actorId, input.market)).find((item) => item.id === current.listingId);
    // Another product's name keeps the prize as the seller's own words.
    if (own && (!fields.winnerPrice.subject || normalizeBirdText(own.title) === fields.winnerPrice.subject)) {
      delete patch.rewardKind;
      delete patch.rewardLabel;
      delete patch.rewardValueMinor;
      patch.winnerPriceMinor = fields.winnerPrice.minor;
      priced = `الجائزة الآن: يشتري كل فائز قطعة واحدة بسعر ${formatMoneyLabel(fields.winnerPrice.minor, input.market.currencyCode)}، ويبقى سعر المنتج كما هو لغيرهم. يُقبل طلبه فورًا لأنك وافقت على السعر، ويدفع لك مباشرة.`;
    }
  }
  try {
    if (fields.stage) patch.rules = withStage(current.rules as BirdRules, fields.stage);
    await updateBirdCampaign({ actorId, id, patch });
  } catch (error) {
    if (error instanceof BirdError) return merchantTurn(actorId, input.market, id, `لم أغيّر شيئًا: ${error.message}`);
    throw error;
  }
  const told = priced || prize;
  if (told) return merchantTurn(actorId, input.market, id, lead ? `${lead} ${told}` : told);
  return merchantTurn(actorId, input.market, id, lead ? `${lead} حدّثت التفاصيل.` : "حدّثت حملة جاسم الطائر.");
}

// ─── History reload ──────────────────────────────────────────────────────────

/** Rebuilds a stored Bird card from live server state; never from what the chat stored. */
export async function refreshBirdPayload(
  payload: Record<string, unknown>,
  context: { actorId: string; market: Market },
): Promise<Record<string, unknown>> {
  const promotion = (payload.promotion ?? {}) as { jassimBird?: BirdCardPayload; birdQuery?: BirdQuery };
  const query = promotion.birdQuery;
  const stale = (text: string) => ({ view: "JASSIM_BIRD", jassimBird: { kind: "NOTICE", text } satisfies BirdCardPayload });
  if (!query || query.kind !== "JASSIM_BIRD" || query.ownerId !== context.actorId) return stale("انتهت صلاحية هذه البطاقة.");
  const stored = promotion.jassimBird;
  switch (query.view) {
    case "MERCHANT": {
      const campaign = query.birdCampaignId ? await loadOwnBirdCampaign(context.actorId, query.birdCampaignId) : null;
      if (!campaign) return stale("لم تعد هذه الحملة موجودة.");
      const card = await birdMerchantCard(campaign, context.market, new Date(), query.checkout && query.checkout.paymentId === campaign.campaignId ? query.checkout.url : null);
      const stats = campaign.status !== "DRAFT" ? await birdCampaignStats(context.actorId, campaign.id) : null;
      return { view: "JASSIM_BIRD", jassimBird: { kind: "MERCHANT", card, stats } satisfies BirdCardPayload, birdQuery: query };
    }
    case "PLAY": {
      const bird = query.exposureId ? await exposureViewFor({ userId: context.actorId, exposureId: query.exposureId }) : null;
      const outcome = stored?.kind === "PLAY" ? stored.outcome : undefined;
      if (!bird && !outcome) return stale("انتهت هذه الجولة من جاسم الطائر.");
      return { view: "JASSIM_BIRD", jassimBird: { kind: "PLAY", exposureId: query.exposureId!, bird, outcome } satisfies BirdCardPayload, birdQuery: query };
    }
    case "HUB":
      return hubTurn(context.actorId).result.promotion;
    case "REWARDS": {
      const turn = await rewardsTurn(context.actorId);
      return turn.result.promotion;
    }
    case "STAFF_STATS": {
      const turn = await staffStatsTurn(context.actorId);
      return turn ? turn.result.promotion : stale("لم تعد لديك صلاحية متابعة إحصاءات هذه الحملات.");
    }
    case "VERIFY":
      return { view: "JASSIM_BIRD", jassimBird: { kind: "VERIFY" } satisfies BirdCardPayload, birdQuery: query };
    case "MANUAL_LIST": {
      // The listed campaigns that are still playable for this user, in their listed positions, so a
      // pick by number still means the same campaign. No new list view is counted.
      const ids = query.campaignIds ?? [];
      const live = new Map((await listManualBirdCampaigns({ userId: context.actorId, market: context.market, record: false, ids })).map((card) => [card.id, card]));
      const campaigns = ids.flatMap((id, index) => {
        const card = live.get(id);
        return card ? [{ ...card, position: index + 1 }] : [];
      });
      if (!campaigns.length) return stale("انتهت هذه الحملات أو شاركت فيها. قل «أريد حملة جاسم الطائر» لترى المتاح الآن.");
      return { view: "JASSIM_BIRD", jassimBird: { kind: "MANUAL_LIST", campaigns } satisfies BirdCardPayload, birdQuery: query };
    }
    default:
      return stored ? { view: "JASSIM_BIRD", jassimBird: stored, birdQuery: query } : stale("انتهت صلاحية هذه البطاقة.");
  }
}
