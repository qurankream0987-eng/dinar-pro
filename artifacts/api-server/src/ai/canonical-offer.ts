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
export function wordNumber(word: string): number | undefined {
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
      // «كام يوم», «ايام»: some days, not one.
      const vague = before === undefined && !unit?.[2] && (/^(?:كم|كام|كمن|بضع|عده|شويه|شويت|كل|اي|نفس|هال)$/u.test(words[index - 1] ?? "") || /^(?:ساعات|ايام|اسابيع)$/u.test(bare));
      if (unit && !vague) durations.add(unit[2] ? unit[1] : (before ?? 1) * unit[1]);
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

/** Every length of time in these words, in milliseconds. */
export const durationsSaid = (texts: readonly string[]): number[] => [...said(texts).durations];

/** The number starting at this word: «25», «عشرة», «خمسة وعشرين», «دينارين». */
function numberAt(words: readonly string[], index: number): { value: number; next: number } | undefined {
  const value = words[index] === undefined ? undefined : wordNumber(words[index]!);
  if (value === undefined) return undefined;
  const tens = words[index + 1]?.startsWith("و") ? wordNumber(words[index + 1]!) : undefined;
  return tens !== undefined && value < 10 && tens >= 20 && tens < 100 ? { value: value + tens, next: index + 2 } : { value, next: index + 1 };
}

/** «بدل 25 صار 20»: the price the seller says it had. */
export function oldPriceSaid(text: string): number | undefined {
  const words = fold(text).split(" ");
  const index = words.findIndex((word) => word === "بدل" || word === "بدال");
  return index < 0 ? undefined : numberAt(words, index + 1)?.value;
}

const BECOMES = /^(?:ب|بسعر|صار|صارت|يصير|تصير|خليه|خليها|خله|خلها|اجعله|اجعلها|الي|ل)$/u;
/** «عرض بـ20», «بدل 25 صار 20», «بدل عشرة ستة», «خصم 20%»: the one new price or percentage said, or nothing when it is not plain. */
export function newAmountSaid(text: string): { price?: string; percent?: number } {
  const words = fold(text.replace(/%|٪/gu, " بالميه ")).split(" ").filter(Boolean);
  const prices = new Set<number>();
  const percents = new Set<number>();
  let afterOld = -1;
  for (let index = 0; index < words.length;) {
    // «بستة», «لعشرين»: the letter belongs to the number.
    const read = numberAt(words, index) ?? (/^ب(?:دينار|ريال|درهم|جنيه)$/u.test(words[index]!) ? { value: 1, next: index + 1 } : undefined);
    if (!read) { index += 1; continue; }
    const before = words[index - 1] ?? "";
    const after = words[read.next] ?? "";
    if (/^بالمي?ه$/u.test(after)) percents.add(read.value);
    else if (UNITS.some(([pattern]) => pattern.test(after))) { /* a length of time */ }
    else if (before === "بدل" || before === "بدال") {
      afterOld = /^(?:دينار|دنانير|ريال|درهم|جنيه)$/u.test(after) ? read.next + 1 : read.next;
    } else if (BECOMES.test(before) || index === afterOld || (/^[بل]/u.test(words[index]!) && !/^\d/u.test(words[index]!))) prices.add(read.value);
    index = read.next;
  }
  if (prices.size === 1 && !percents.size) return { price: String([...prices][0]) };
  if (percents.size === 1 && !prices.size) return { percent: [...percents][0]! };
  return {};
}

/** The one listing whose title carries a word of the message that no other title carries; nothing when two could be meant. */
export function listingSaid<T extends { title?: unknown }>(message: string, listings: readonly T[]): T | undefined {
  const bare = (text: string) => fold(text).split(" ").map((word) => word.replace(/^(?:وال|بال|لل|ال)/u, "")).filter((word) => word.length >= 3 && !/\d/u.test(word));
  const words = new Set(bare(message));
  const found = listings.map((item) => ({ item, hits: new Set(bare(String(item.title ?? "")).filter((word) => words.has(word))).size })).filter((entry) => entry.hits);
  const most = Math.max(0, ...found.map((entry) => entry.hits));
  const best = found.filter((entry) => entry.hits === most);
  return best.length === 1 ? best[0]!.item : undefined;
}

const FILLER = /^(?:لمده|المده|مده|خليه|خليها|خله|خلها|اجعلها|اجعله|بس|يعني|السعر|سعره|سعرها|بسعر|خصم|ب|دينار|دنانير|ريال|درهم|جنيه|فقط)$/u;
/** A message that is nothing but the missing part of an offer: a length, a price or a percentage. */
export function offerAnswer(message: string): { price?: string; percent?: number; durationMs?: number } | undefined {
  if (message.length > 40) return undefined;
  const words = fold(message.replace(/%|٪/gu, " بالميه ")).split(" ").filter(Boolean);
  const answer: { price?: string; percent?: number; durationMs?: number } = {};
  for (let index = 0; index < words.length;) {
    const read = numberAt(words, index);
    const after = words[read?.next ?? index];
    const unit = after === undefined ? undefined : UNITS.find(([pattern]) => pattern.test(after));
    if (unit && !(read && unit[2])) {
      if (answer.durationMs !== undefined || (!read && /^(?:ساعات|ايام|اسابيع)$/u.test(after!))) return undefined;
      answer.durationMs = unit[2] ? unit[1] : (read?.value ?? 1) * unit[1];
      index = (read?.next ?? index) + 1;
    } else if (read) {
      if (answer.price !== undefined || answer.percent !== undefined) return undefined;
      if (/^بالمي?ه$/u.test(after ?? "")) {
        answer.percent = read.value;
        index = read.next + 1;
      } else {
        answer.price = String(read.value);
        index = read.next;
      }
    } else if (FILLER.test(words[index]!)) index += 1;
    else return undefined;
  }
  return Object.keys(answer).length ? answer : undefined;
}
