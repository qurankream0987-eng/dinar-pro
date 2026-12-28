/**
 * A temporary offer or a price the model restated from the seller's own wording («خليه بدل عشرة 6
 * لمدة سبع أيام» → «عرض بـ6 لمدة 7 أيام»). The model chooses the command, never the numbers: every
 * amount, percentage and duration must be one the seller said, or a discount computed from the two
 * prices they said. What is missing is asked for; nothing is guessed.
 */
import { cardinalWordValue, foldArabicLetters, normalizeDigits } from "./arabic-normalization";

const HOUR = 3_600_000;
const UNITS: [RegExp, number, boolean][] = [
  [/^ساعتين$/u, 2 * HOUR, true],
  [/^(?:ساعه|ساعات)$/u, HOUR, false],
  [/^يومين$/u, 48 * HOUR, true],
  [/^(?:يوم|ايام)$/u, 24 * HOUR, false],
  [/^اسبوعين$/u, 14 * 24 * HOUR, true],
  [/^(?:اسبوع|اسابيع)$/u, 7 * 24 * HOUR, false],
  [/^شهر$/u, 30 * 24 * HOUR, false],
];
const FRACTIONS: Record<string, number> = { نص: 50, نصف: 50, ربع: 25, ثلث: 33, تلت: 33 };

const fold = (text: string) =>
  foldArabicLetters(normalizeDigits(text))
    .replace(/[\u064B-\u0652ـ]/gu, "")
    .replace(/ة/gu, "ه")
    .replace(/ى/gu, "ي")
    .replace(/(\d)[,٫](\d)/gu, "$1.$2")
    .replace(/(\d)(?=[^\d.\s])/gu, "$1 ")
    .replace(/([^\d.\s])(?=\d)/gu, "$1 ")
    .replace(/[؟?!،,«»"():؛;]|\.(?!\d)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** «عشرة», «بعشرة», «وعشرين», «دينارين»: the number a word says, alone or behind an attached letter. */
function wordNumber(word: string): number | undefined {
  if (/^\d+(?:\.\d+)?$/u.test(word)) return Number(word);
  const bare = [word, word.replace(/^[بلو]/u, "")];
  for (const item of bare) {
    const value = cardinalWordValue(item);
    if (value !== undefined) return value;
    if (/^(?:دينارين|ريالين|درهمين|جنيهين)$/u.test(item)) return 2;
  }
  return undefined;
}

/** What the seller said: every number, and every length of time. */
function said(texts: readonly string[]) {
  const numbers = new Set<number>();
  const durations = new Set<number>();
  for (const text of texts) {
    const words = fold(text).split(" ");
    words.forEach((word, index) => {
      const bare = word.replace(/^[بلو]/u, "");
      const before = index ? wordNumber(words[index - 1]!) : undefined;
      const value = wordNumber(word);
      if (value !== undefined) {
        numbers.add(value);
        // «خمسة وعشرين» is 25.
        if (/^و/u.test(word) && value >= 20 && value < 100 && before !== undefined && before < 10) numbers.add(before + value);
      }
      // «صار بدينار»: one, when no number stands before it.
      if (/^(?:دينار|ريال|درهم|جنيه)$/u.test(bare) && before === undefined) numbers.add(1);
      const fraction = FRACTIONS[bare];
      if (fraction !== undefined) numbers.add(fraction);
      const unit = UNITS.find(([pattern]) => pattern.test(word) || pattern.test(bare));
      if (unit) durations.add(unit[2] ? unit[1] : (before ?? 1) * unit[1]);
    });
  }
  return { numbers, durations };
}

const isOffer = (text: string) => /^(?:(?:سوي|سو|اعمل|حط|نزل|ضيف|اضف)\s+)?(?:عرض|خصم)(?:\s|$)/u.test(text);
const isPrice = (text: string) => /^(?:غير|عدل|حدث|خلي|اجعل|حط|نزل|ارفع|خفض)\s+(?:ال)?(?:سعر|كميه)(?:\s|$)/u.test(text);

export type CanonicalOfferQuestion = { ask: "AMOUNT" | "DURATION"; message: string };

export const OFFER_QUESTIONS = {
  AMOUNT: "كم السعر الجديد أو نسبة الخصم التي تريدها؟ لم يتغير شيء.",
  DURATION: "كم يومًا تريد أن يستمر العرض؟ اكتب مثلًا: 7 أيام. لم يتغير شيء.",
  LISTING: "على أي إعلان من إعلاناتك تريد العرض؟ اكتب اسمه كما يظهر. لم يتغير شيء.",
} as const;

/** Undefined when the command is no offer or price, or every number in it is the seller's own. */
export function canonicalOfferQuestion(canonical: string, sellerWords: readonly string[]): CanonicalOfferQuestion | undefined {
  const text = fold(canonical);
  const offer = isOffer(text);
  if (!offer && !isPrice(text)) return undefined;
  const { numbers, durations } = said(sellerWords);
  const percent = text.match(/(\d+(?:\.\d+)?)\s*(?:%|٪|بالمي?ه)/u)?.[1];
  const amount = percent
    ?? (offer ? text.match(/^\S*(?:\s+\S+)*?\s*(?:ب|بسعر|سعره|سعر)\s+(\d+(?:\.\d+)?)/u) : text.match(/(\d+(?:\.\d+)?)(?!.*\d)/u))?.[1];
  if (amount === undefined) return { ask: "AMOUNT", message: OFFER_QUESTIONS.AMOUNT };
  const value = Number(amount);
  const computed = percent !== undefined && [...numbers].some((old) => [...numbers].some((now) => now < old && Math.abs(((old - now) / old) * 100 - value) < 1));
  if (!numbers.has(value) && !computed) return { ask: "AMOUNT", message: OFFER_QUESTIONS.AMOUNT };
  if (!offer) return undefined;
  const length = text.match(/لمده\s+(?:(\d+)\s+)?(\S+)/u);
  const unit = length && UNITS.find(([pattern]) => pattern.test(length[2]!));
  if (!unit || !durations.has(unit[2] ? unit[1] : Number(length[1] ?? 1) * unit[1])) return { ask: "DURATION", message: OFFER_QUESTIONS.DURATION };
  return undefined;
}

/** The command names an offer: its answer is the seller's review card or a question, never a search. */
export const isCanonicalOffer = (canonical: string) => isOffer(fold(canonical));
