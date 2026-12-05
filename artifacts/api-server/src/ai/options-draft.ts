/**
 * Product options in the conversation — the seller's Arabic turned into one reviewable draft.
 *
 * Pure: no database, no model, no HTTP. The same rules serve every category (a burger's sizes and
 * add-ons, a garment's colours and sizes, a phone's capacity, a sofa's material), because an option
 * group is always `kind + label + selection + required + min/max + values(deltaMinor, available)`.
 *
 * Two rules from the owner's brief live here:
 * - A price is never assumed. A value the seller named without a price stays `deltaMinor: null` and
 *   the turn asks for it; nothing is saved until every value has a price the seller stated.
 * - An existing value keeps its id. Editing a label/price/availability never replaces it, so carts
 *   and past orders keep pointing at the same value (the store keeps it as unavailable if it was
 *   removed while a cart still held it — lib/product-options.buildListingOptions).
 *
 * The engine (lib/product-options.ts) remains the one pricing and one writing authority; this module
 * only shapes the seller's words into the `ListingOptionsInput` that engine already accepts.
 */

export const OPTION_KINDS = ["SIZE", "COLOR", "VARIANT", "CAPACITY", "MATERIAL", "DIMENSION", "ADDON"] as const;
export type OptionKind = (typeof OPTION_KINDS)[number];
export const MAX_GROUPS = 8;
export const MAX_VALUES = 24;

/** A value in a draft: `deltaMinor: null` means the seller has not stated a price yet. */
export type DraftValue = {
  /** Present only when it comes from a stored definition: ids never change. */
  id?: string;
  label: string;
  deltaMinor: number | null;
  available: boolean;
  colorHex?: string;
};

export type DraftGroup = {
  id?: string;
  kind: OptionKind;
  label: string;
  selection: "SINGLE" | "MULTI";
  required: boolean;
  min: number;
  max: number;
  values: DraftValue[];
};

export type OptionsDraft = { groups: DraftGroup[] };

export type StoredOptionValue = { id: string; label: string; deltaMinor: number; available: boolean; colorHex?: string };
export type StoredOptionGroup = {
  id: string;
  kind: OptionKind;
  label: string;
  selection: "SINGLE" | "MULTI";
  required: boolean;
  min: number;
  max: number;
  values: StoredOptionValue[];
};

export type OptionsEdit =
  | {
      op: "ADD_VALUE";
      kind: OptionKind;
      groupLabel: string;
      label: string;
      /** What the seller said: a variant's own price, or a difference over the listing price. */
      mode: "ABSOLUTE" | "DELTA";
      amountMinor: number | null;
      available: boolean;
      colorHex?: string;
    }
  | { op: "SET_AVAILABLE"; valueLabel: string; groupLabel?: string; available: boolean }
  | { op: "SET_PRICE"; valueLabel: string; groupLabel?: string; deltaMinor: number }
  | { op: "RENAME_VALUE"; valueLabel: string; groupLabel?: string; label: string }
  | { op: "REMOVE_VALUE"; valueLabel: string; groupLabel?: string };

export type ParsedOptionsMessage = {
  /** «اعرض لي خيارات هذا المنتج». */
  read: boolean;
  /** «أريد أن أضيف خيارات لمنتجاتي» — the seller's listings, not one product. */
  listProducts: boolean;
  /** The product the seller named, if any (used to pick the listing). */
  productTitle?: string;
  edits: OptionsEdit[];
  /** What the seller still has to say (a missing price, a missing value…). */
  asks: string[];
  notes: string[];
};

// ─── Arabic normalisation ───────────────────────────────────────────────────────────────────────

/** Letters, digits and spacing only: the form used to compare words and labels. */
export function foldArabic(value: string): string {
  return loose(value)
    .replace(/[،,؛;:()«»"'!?؟.\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The same folding, but commas and the full stop stay: they separate values. */
function loose(value: string): string {
  return value
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
}

const bare = (value: string) => foldArabic(value).replace(/^ال/, "");

/**
 * Folding with an offset map: matching runs on the folded text, while a value's name is still sliced
 * from the message the seller typed (their spelling, their diacritics).
 */
function foldWithMap(value: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (/[\u064B-\u065F\u0670\u0640]/u.test(character)) continue;
    text += character
      .replace(/[أإآٱ]/u, "ا")
      .replace(/ى/u, "ي")
      .replace(/ؤ/u, "و")
      .replace(/ئ/u, "ي")
      .replace(/ة/u, "ه");
    map.push(index);
  }
  map.push(value.length);
  return { text, map };
}

// ─── Money ─────────────────────────────────────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  واحد: 1, وحده: 1, دينار: 1, دينارا: 1,
  اثنين: 2, اثنتين: 2, دينارين: 2, ديناران: 2,
  ثلاثه: 3, ثلاث: 3, اربعه: 4, اربع: 4, خمسه: 5, خمس: 5,
  سته: 6, ست: 6, سبعه: 7, سبع: 7, ثمانيه: 8, ثمان: 8,
  تسعه: 9, تسع: 9, عشره: 10, عشر: 10,
};

/** «نصف دينار» = 0.5, «دينار ونصف» = 1.5 — a fraction is never rounded up to a whole unit. */
function parseAmount(raw: string): number | null {
  const text = foldArabic(raw);
  if (!text) return null;
  const digits = text.match(/(\d+(?:[.,]\d+)?)/);
  if (digits) return Number(digits[1].replace(",", "."));
  const fraction = text.match(/(?:^|\s)(نصف|ربع)(?:\s|$)/);
  const whole = Object.entries(NUMBER_WORDS).find(([word]) => new RegExp(`(?:^|\\s)${word}(?:\\s|$)`).test(text));
  if (fraction) {
    const part = fraction[1] === "نصف" ? 0.5 : 0.25;
    // «نصف دينار» is half a unit; «دينار ونصف» is one and a half.
    const currencyFirst = whole ? text.indexOf(whole[0]) < (fraction.index ?? 0) : false;
    return currencyFirst ? 1 + part : part;
  }
  return whole ? whole[1] : null;
}

/** The seller speaks in the market's major unit; storage keeps the market's own scale. */
export function toMinor(amount: number, scale: number): number {
  return Math.round(amount * 10 ** scale);
}

export function formatMinorAmount(minor: number, scale: number): string {
  const digits = String(Math.abs(minor)).padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  const trimmed = text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
  return (minor < 0 ? "-" : "") + trimmed;
}

// ─── Vocabularies ───────────────────────────────────────────────────────────────────────────────

type KindWord = { kind: OptionKind; label: string; words: string[] };

const KIND_WORDS: KindWord[] = [
  { kind: "SIZE", label: "الحجم", words: ["حجم", "احجام", "مقاس", "مقاسات", "سايز", "قياس"] },
  { kind: "COLOR", label: "اللون", words: ["لون", "الوان"] },
  { kind: "ADDON", label: "إضافات", words: ["اضافه", "اضافات", "توبينج", "اكسترا", "زيادات"] },
  { kind: "CAPACITY", label: "السعة", words: ["سعه", "سعات", "ذاكره", "تخزين", "رام"] },
  // Value names (خشب، قماش، أحمر…) are deliberately not group words: they name a value, not a group.
  { kind: "MATERIAL", label: "الخامة", words: ["خامه", "خامات", "ماده", "مواد"] },
  { kind: "DIMENSION", label: "الأبعاد", words: ["ابعاد", "قياسات", "ابعاده"] },
  { kind: "VARIANT", label: "النوع", words: ["نوع", "انواع", "نسخه", "اصدار", "موديل"] },
];

const KIND_LABEL: Record<OptionKind, string> = {
  SIZE: "المقاس",
  COLOR: "اللون",
  VARIANT: "النوع",
  CAPACITY: "السعة",
  MATERIAL: "الخامة",
  DIMENSION: "الأبعاد",
  ADDON: "الإضافة",
};

const COLORS: Record<string, string> = {
  كحلي: "#1E293B", ازرق: "#2563EB", احمر: "#DC2626", اسود: "#111827", ابيض: "#FFFFFF",
  رمادي: "#6B7280", اخضر: "#16A34A", اصفر: "#EAB308", بني: "#92400E", بيج: "#D6C7A1",
  وردي: "#EC4899", برتقالي: "#F97316", بنفسجي: "#7C3AED", ذهبي: "#D4AF37", فضي: "#C0C0C0",
};

const SIZE_WORDS = ["صغير", "وسط", "متوسط", "كبير", "عائلي", "صغيره", "كبيره", "وسطه", "s", "m", "l", "xl", "xxl"];

/** «بلا فرق سعر» is an explicit zero, not an assumption. */
const ZERO_PHRASES = ["بلا فرق سعر", "بلا زياده", "نفس السعر", "بلا فرق", "بدون زياده", "بدون فرق", "بلا سعر اضافي"];

const LIST_WORDS = ["خيارات", "خيار", ...KIND_WORDS.flatMap((entry) => entry.words)];
const READ_VERBS = ["اعرض", "ورني", "وريني", "شو", "ما هي", "ايش", "اظهر", "عرض", "شوف"];
const ADD_VERBS = ["اضف", "اضيف", "ضيف", "زايد", "زود", "اعمل", "سوي", "ابدا", "اريد", "ابغى", "بدي", "خلي", "حط"];
const REMOVE_VERBS = ["احذف", "امسح", "شيل", "ازل", "الغي", "وقفه", "شيله"];
const UNAVAILABLE_WORDS = ["غير متاح", "غير متوفره", "غير متوفر", "نافد", "خلص", "مباع", "متوقف", "موقوف"];
const AVAILABLE_WORDS = ["متاح", "متوفر", "رجع", "رجعها", "فعل", "شغل"];

const hasAny = (text: string, words: string[]) => words.some((word) => text.includes(foldArabic(word)));
const colorHexFor = (label: string) => COLORS[bare(label)];
const isColorLabel = (label: string) => colorHexFor(label) !== undefined;
const isSizeLabel = (label: string) => SIZE_WORDS.some((word) => bare(word) === bare(label));

// ─── Values: label + amount ─────────────────────────────────────────────────────────────────────

const AMOUNT = String.raw`(\d+(?:[.,]\d+)?|نصف|ربع|دينارين|ديناران|دينار|واحد|اثنين|اثنتين|ثلاثه|ثلاث|اربعه|اربع|خمسه|خمس|سته|ست|سبعه|سبع|ثمانيه|ثمان|تسعه|تسع|عشره|عشر)(?:\s*(?:دينار|دنانير|ليره|ريال))?`;
/** "بدينارين", "بأربعة" and "ب 4" are the same: the ب may be attached or separate. */
const AMOUNT_MATCH = new RegExp(String.raw`(?:^|[\s،,])(?:ب|بـ)?\s*${AMOUNT}`, "g");

/** Words that are never a value name: the seller's verb, a pronoun or a filler. */
const NOT_A_VALUE = /^(?:هذا|هذه|هذي|لهذا|لهذه|لي|ل|من|في|على|المنتج|الاعلان|العرض|جديد|جديده|جدا|خيارات|خيار|مجموعه|مجموعات|لي|كل|بعض|هنا|هناك|عندي|عند|جميع|الكترونيات|ملابس|اثاث|طعام|مطعم)$/u;

const FILLER = /^(?:جديد|جديده|جديدا|كذلك|ايضا|كمان|ثم|بعد|لي|ل|من|في|على|و|ب|بـ|بسعر|سعره|سعرها|سعر|هو|هي|يكون|تكون)$/u;
const GROUP_WORDS = /^(?:حجم|مقاس|مقاسات|احجام|لون|الوان|اضافه|اضافات|سعه|سعات|ذاكره|خامه|خامات|ماده|مواد|ابعاد|قياسات|نوع|انواع|نسخه|اصدار|موديل)$/u;
/** «حجما»، «الألوان»، «بالأحجام»: a group word with its Arabic inflection, never a value's name. */
const isGroupWord = (word: string) => {
  const plain = bare(word).replace(/^(?:و)?(?:ال|الال)?/u, "");
  const stem = plain.replace(/(?:ا|ات|ه|ين)$/u, "");
  return KIND_WORDS.some((entry) =>
    entry.words.some((candidate) => {
      const other = bare(candidate);
      return other === plain || other === stem || other.replace(/(?:ا|ات|ه|ين)$/u, "") === stem;
    }),
  );
};

const VERB_OR_MARKER = /^(?:احذف|امسح|شيل|ازل|الغي|وقفه|اجعل|خلي|خلى|غير|عدل|رجع|فعل|شغل|عطل|اوقف|وقف|عطله|ضيف|اضف|اضيف|ابدل|بسعر|سعره|سعرها|سعر|بـ|ب)$/u;
const STATE_TAIL = /^(?:غير|متاح|متوفر|متوفره|نافد|خلص|مباع|متوقف|موقوف|في|من)$/u;

/**
 * The value's name as the seller wrote it: verbs, fillers, group words and price markers go, the
 * seller's own letters stay (جمبنة spelled by the seller stays their spelling).
 */
const cleanLabel = (raw: string) => {
  const words = raw
    .replace(/[،,.;:()«»"'!?؟—–\-]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.replace(/^(?:و)(?=.{3,})/u, (matched) => (isSizeLabel(word) ? matched : "")));
  const spoken = words.map((word) => foldArabic(word));
  let start = 0;
  while (start < words.length && (VERB_OR_MARKER.test(spoken[start]) || FILLER.test(spoken[start]) || (isGroupWord(spoken[start]) && start < words.length - 1))) start += 1;
  let end = words.length;
  while (end > start && (STATE_TAIL.test(spoken[end - 1]) || FILLER.test(spoken[end - 1]) || isGroupWord(spoken[end - 1]))) end -= 1;
  return words.slice(start, end).slice(-2).join(" ").replace(/^ال/u, "").trim();
};

/**
 * «صغير بدينارين، وسط بثلاثة، كبير بلا فرق سعر» → [صغير 2, وسط 3, كبير 0]. A name with no price at
 * all keeps `null`: the turn asks, it never guesses.
 */
export function valuePairs(body: string, scale: number): { label: string; amount: number | null }[] {
  const text = loose(body);
  const usable = (label: string) => label.length > 0 && label.length <= 28 && !NOT_A_VALUE.test(label) && !hasAny(label, ["خيارات", "منتجات", "منتج", "اعلانات"]);
  // One scan over prices AND «بلا فرق سعر», in the order the seller said them: the text between two
  // prices is the next value's name.
  const token = new RegExp(String.raw`(?:^|[\s،,])(?:(?:بلا|بدون)\s+(?:فرق|زياده)(?:\s+سعر)?|(?:ب|بـ)?\s*${AMOUNT})`, "gi");
  const matches = [...text.matchAll(token)];
  const pairs: { label: string; amount: number | null }[] = [];
  let cursor = 0;
  // The seller's own letters: fold only for comparison, slice labels from the original text.
  const slice = (from: number, to: number) => (body.length === text.length ? body.slice(from, to) : text.slice(from, to));
  const partsOf = (raw: string) =>
    raw
      .split(/[،,]|\s+و\s+|\s+و(?=[\u0621-\u064A]{3,})/u)
      .map((part) => cleanLabel(part))
      .filter(usable);
  for (const match of matches) {
    const raw = match[0];
    const zero = /(?:بلا|بدون)/u.test(raw);
    const parts = partsOf(slice(cursor, match.index));
    // «128 بسعر 3»: a bare number at the start of a section is the value's name, not its price.
    const bareDigits = /^[\s،,]*\d/u.test(raw) && !/(?:بسعر|سعره|سعرها|سعر|دينار|ليره|ريال)/u.test(raw);
    if (bareDigits && !parts.length) {
      cursor = match.index!;
      continue;
    }
    const amount = zero ? 0 : parseAmount(raw.replace(/^[\s،,]+/u, "").replace(/^(?:ب|بـ)/u, ""));
    // A list before one price («S، M، L — بلا فرق سعر») is several values; only the last carries it.
    parts.forEach((label, position) =>
      pairs.push({ label, amount: position === parts.length - 1 ? amount : zero ? 0 : null }),
    );
    cursor = match.index! + raw.length;
  }
  for (const label of partsOf(slice(cursor, text.length))) pairs.push({ label, amount: null });
  return pairs;
}

// ─── Group sections ────────────────────────────────────────────────────────────────────────────

type Chunk = { kind?: OptionKind; groupLabel?: string; body: string; start: number; end: number };

/** Splits the message at each option-group word, in order («الأحجام: … والإضافات: …»). */
function sectionsOf(text: string): Chunk[] {
  const matches: { index: number; end: number; entry: KindWord }[] = [];
  for (const entry of KIND_WORDS) {
    for (const word of entry.words) {
      const pattern = new RegExp(String.raw`(?:^|[\s:،,.])(?:و)?(?:ال){0,2}${foldArabic(word)}(?:ا|ات|ين|ها|ه)?(?=[\s:،,.]|$)`, "g");
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text))) matches.push({ index: match.index, end: match.index + match[0].length, entry });
    }
  }
  matches.sort((left, right) => left.index - right.index || right.end - left.end);
  const kept: typeof matches = [];
  for (const match of matches) {
    const last = kept.at(-1);
    if (last && match.index < last.end) continue;
    kept.push(match);
  }
  if (!kept.length) return [{ body: text, start: 0, end: text.length }];
  const chunks: Chunk[] = [];
  const preamble = text.slice(0, kept[0].index).trim();
  if (preamble) chunks.push({ body: preamble, start: 0, end: kept[0].index });
  kept.forEach((match, position) => {
    const end = kept[position + 1]?.index ?? text.length;
    chunks.push({ kind: match.entry.kind, groupLabel: match.entry.label, body: text.slice(match.end, end).trim(), start: match.index, end });
  });
  return chunks;
}

/** The product the seller named: «خيارات برغر اللحم» → برغر اللحم. */
function productTitleOf(text: string): string | undefined {
  const match = text.match(/(?:خيارات|احجام|مقاسات|الوان|اضافات)\s+(?:ال)?(?:منتج|عرض|اعلان)?\s*(?:ل|لـ)?\s*([^\s،,:].{2,60})$/u);
  if (!match) return undefined;
  const title = match[1].replace(/\s+(?:هذا|هذه|المنتج)$/u, "").trim();
  if (!title || NOT_A_VALUE.test(bare(title)) || /^(?:لهذا|لهذه|لمنتجاتي|لكل)/u.test(title)) return undefined;
  return title;
}

// ─── Single-target commands ────────────────────────────────────────────────────────────────────

const groupHint = (phrase: string): { groupLabel?: string; valueLabel: string } => {
  const entry = KIND_WORDS.find((candidate) =>
    candidate.words.some((word) => new RegExp(`(?:^|\\s)(?:ب|و)?(?:ال)?${foldArabic(word)}(?:ا|ات|ه)?(?:\\s|$)`).test(phrase)),
  );
  const valueLabel = cleanLabel(
    entry ? phrase.replace(new RegExp(`(?:^|\\s)(?:ال)?(?:${entry.words.join("|")})(?:ا|ات|ه)?(?=\\s|$)`, "u"), " ") : phrase,
  );
  return { ...(entry ? { groupLabel: entry.label } : {}), valueLabel };
};

function singleTargetCommand(text: string, scale: number): OptionsEdit[] | null {
  const price = text.match(/(?:غير|عدل|خلي|خلى|اجعل|بدل)\s+(?:سعر|سعره|سعرها)\s+(.+?)\s+(?:الي|الى|ل|ب)\s*(\d+(?:[.,]\d+)?)/u);
  if (price) {
    const { groupLabel, valueLabel } = groupHint(price[1]);
    if (valueLabel) return [{ op: "SET_PRICE", valueLabel, ...(groupLabel ? { groupLabel } : {}), deltaMinor: toMinor(Number(price[2].replace(",", ".")), scale) }];
  }
  const off = text.match(/(?:اجعل|خلي|خلى|عطل|عطله|اوقف|وقف|وقفه|حط)\s+(.+?)\s*(?:غير متاح|غير متوفره|غير متوفر|نافد|متوقف|موقوف)/u);
  if (off) {
    const { groupLabel, valueLabel } = groupHint(off[1]);
    if (valueLabel) return [{ op: "SET_AVAILABLE", valueLabel, ...(groupLabel ? { groupLabel } : {}), available: false }];
  }
  const offShort = text.match(/(?:خلي|خلى|اجعل)\s+(.+?)\s+(?:نافد|خلص|مباع)/u);
  if (offShort) {
    const { groupLabel, valueLabel } = groupHint(offShort[1]);
    if (valueLabel) return [{ op: "SET_AVAILABLE", valueLabel, ...(groupLabel ? { groupLabel } : {}), available: false }];
  }
  const on = text.match(/(?:رجع|رجعها|فعل|فعله|شغل|خلي|خلى|اجعل)\s+(.+?)\s*(?:متاح|متوفر)/u);
  if (on) {
    const { groupLabel, valueLabel } = groupHint(on[1]);
    if (valueLabel) return [{ op: "SET_AVAILABLE", valueLabel, ...(groupLabel ? { groupLabel } : {}), available: true }];
  }
  const remove = text.match(/(?:احذف|امسح|شيل|ازل|الغي)\s+(.+)$/u);
  if (remove) {
    const { groupLabel, valueLabel } = groupHint(remove[1]);
    if (valueLabel) return [{ op: "REMOVE_VALUE", valueLabel, ...(groupLabel ? { groupLabel } : {}) }];
  }
  return null;
}

// ─── Parsing ───────────────────────────────────────────────────────────────────────────────────

export function parseOptionsMessage(message: string, options: { scale: number; baseMinor?: number }): ParsedOptionsMessage {
  const { text, map } = foldWithMap(message);
  const folded = foldArabic(message);
  const result: ParsedOptionsMessage = { read: false, listProducts: false, edits: [], asks: [], notes: [] };
  // A command on one known value («اجعل الجبنة غير متاحة») need not repeat the word «خيارات».
  const command = singleTargetCommand(text, options.scale);
  if (command) {
    result.edits = command;
    return result;
  }
  if (!hasAny(folded, LIST_WORDS)) return result;

  if (/(?:منتجاتي|اعلاناتي|لكل\s+منتجات|جميع\s+منتجات)/u.test(folded)) result.listProducts = true;
  const title = productTitleOf(text);
  if (title) result.productTitle = title;

  /** «بلا فرق سعر» stated once covers the values listed with it: an explicit zero, not a guess. */
  const zeroStated = ZERO_PHRASES.some((phrase) => folded.includes(foldArabic(phrase)));

  // "الأحجام والأسعار" with nothing after: ask for the values, invent none.
  const chunks = sectionsOf(text);

  for (const chunk of chunks) {
    const earlier = text.slice(0, chunk.start);
    // Labels come from the seller's own letters, never from the folded form used for matching.
    const written = message.slice(map[chunk.start] ?? 0, map[chunk.end] ?? message.length);
    const context = `${earlier} ${chunk.body}`;
    const pairs = valuePairs(written, options.scale);
    // «أريد إضافة خيارات لبرغر اللحم» is a request, not an add-on value.
    if (!pairs.some((pair) => pair.amount !== null) && hasAny(foldArabic(chunk.body), ["خيارات", "منتج", "منتجات"])) continue;
    const removing = hasAny(context, REMOVE_VERBS);
    const unavailable = hasAny(context, UNAVAILABLE_WORDS);
    const available = hasAny(context, AVAILABLE_WORDS) && !unavailable;
    for (const pair of pairs) {
      const inferred: OptionKind | undefined = chunk.kind ?? (isColorLabel(pair.label) ? "COLOR" : isSizeLabel(pair.label) ? "SIZE" : undefined);
      const groupLabel = chunk.groupLabel ?? KIND_WORDS.find((entry) => entry.kind === inferred)?.label;
      if (!inferred || !groupLabel) {
        if (pair.amount !== null || zeroStated) result.asks.push(`أي مجموعة تخص «${pair.label}»: الحجم، اللون، الإضافات، السعة…؟`);
        continue;
      }
      if (removing) {
        result.edits.push({ op: "REMOVE_VALUE", valueLabel: pair.label, groupLabel });
        continue;
      }
      if (unavailable) {
        result.edits.push({ op: "SET_AVAILABLE", valueLabel: pair.label, groupLabel, available: false });
        continue;
      }
      if (available && pair.amount === null) {
        result.edits.push({ op: "SET_AVAILABLE", valueLabel: pair.label, groupLabel, available: true });
        continue;
      }
      // A size or a capacity is priced as its own price; everything else the seller adds is a
      // difference over the listing's price («جبنة بنصف دينار»، «خشب بدينار»).
      const amount = pair.amount ?? (zeroStated ? 0 : null);
      const mode: "ABSOLUTE" | "DELTA" = (inferred === "SIZE" || inferred === "CAPACITY") && amount !== 0 ? "ABSOLUTE" : "DELTA";
      result.edits.push({
        op: "ADD_VALUE",
        kind: inferred,
        groupLabel,
        label: pair.label,
        mode,
        amountMinor: amount === null ? null : toMinor(amount, options.scale),
        available: true,
        ...(inferred === "COLOR" ? { colorHex: colorHexFor(pair.label) } : {}),
      });
      if (amount === null) result.asks.push(`كم سعر «${pair.label}»؟ اكتب المبلغ، أو «بلا فرق سعر».`);
    }
  }

  const addonCap = folded.match(/(?:حتى|بحد اقصى|اقصى)\s+(\d+)/u);
  if (addonCap) result.notes.push(`الحد الأقصى للاختيارات: ${addonCap[1]}.`);

  if (result.edits.length && hasAny(folded, READ_VERBS)) result.read = false;
  else if (hasAny(folded, READ_VERBS) && !hasAny(folded, ADD_VERBS)) result.read = true;
  return result;
}

// ─── Merge with the stored definition ──────────────────────────────────────────────────────────

export function draftFromStored(groups: StoredOptionGroup[]): OptionsDraft {
  return {
    groups: groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      label: group.label,
      selection: group.selection,
      required: group.required,
      min: group.min,
      max: group.max,
      values: group.values.map((value) => ({
        id: value.id,
        label: value.label,
        deltaMinor: value.deltaMinor,
        available: value.available,
        ...(value.colorHex ? { colorHex: value.colorHex } : {}),
      })),
    })),
  };
}

const sameLabel = (left: string, right: string) => bare(left) === bare(right);

function findGroup(draft: OptionsDraft, kind: OptionKind | undefined, groupLabel: string | undefined): DraftGroup | undefined {
  if (groupLabel) {
    const byLabel = draft.groups.find((group) => sameLabel(group.label, groupLabel));
    if (byLabel) return byLabel;
  }
  return kind ? draft.groups.find((group) => group.kind === kind) : undefined;
}

export type MergeResult = { draft: OptionsDraft; asks: string[]; notes: string[]; problems: string[] };

/**
 * Applies parsed edits to the stored definition. Ids of existing groups and values are kept; a new
 * group takes the engine's defaults (SINGLE and required for a choice, MULTI and optional for
 * add-ons), which the card shows and the seller can flip before saving.
 */
export function applyOptionsEdits(
  current: StoredOptionGroup[],
  edits: readonly OptionsEdit[],
  options: { baseMinor?: number; scale?: number } = {},
): MergeResult {
  const draft = draftFromStored(current);
  const asks: string[] = [];
  const problems: string[] = [];

  /** A variant's stated price is turned into a difference over the listing's own price. */
  const differenceOf = (edit: Extract<OptionsEdit, { op: "ADD_VALUE" }>): number | null => {
    if (edit.amountMinor === null) return null;
    if (edit.mode === "DELTA") return edit.amountMinor;
    if (options.baseMinor === undefined) return null;
    const difference = edit.amountMinor - options.baseMinor;
    if (difference < 0) {
      const scale = options.scale ?? 3;
      problems.push(
        `سعر «${edit.label}» (${formatMinorAmount(edit.amountMinor, scale)}) أقل من سعر الإعلان (${formatMinorAmount(options.baseMinor, scale)}). الخيارات تُعرَّف كفروق فوق سعر الإعلان؛ اكتب الفرق أو «بلا فرق سعر»، أو ابدأ بتعديل سعر الإعلان.`,
      );
      return null;
    }
    return difference;
  };

  for (const edit of edits) {
    if (edit.op === "ADD_VALUE") {
      const deltaMinor = differenceOf(edit);
      let group = findGroup(draft, edit.kind, edit.groupLabel);
      if (!group) {
        group = {
          kind: edit.kind,
          label: edit.groupLabel,
          selection: edit.kind === "ADDON" ? "MULTI" : "SINGLE",
          required: edit.kind !== "ADDON",
          min: edit.kind === "ADDON" ? 0 : 1,
          max: edit.kind === "ADDON" ? MAX_VALUES : 1,
          values: [],
        };
        draft.groups.push(group);
      }
      const existing = group.values.find((value) => sameLabel(value.label, edit.label));
      if (existing) {
        existing.deltaMinor = deltaMinor;
        existing.available = edit.available;
        if (edit.colorHex) existing.colorHex = edit.colorHex;
        continue;
      }
      if (group.values.length >= MAX_VALUES) {
        problems.push(`«${group.label}» وصلت الحد الأقصى ${MAX_VALUES} قيمة؛ احذف قيمة أولًا.`);
        continue;
      }
      void deltaMinor;
      group.values.push({
        label: edit.label,
        deltaMinor,
        available: edit.available,
        ...(edit.colorHex ? { colorHex: edit.colorHex } : {}),
      });
      continue;
    }

    const hinted = "groupLabel" in edit ? edit.groupLabel : undefined;
    const group =
      findGroup(draft, undefined, hinted) ??
      draft.groups.find((candidate) => candidate.values.some((value) => sameLabel(value.label, edit.valueLabel)));
    const value = group?.values.find((candidate) => sameLabel(candidate.label, edit.valueLabel));
    if (!group || !value) {
      asks.push(`لم أجد «${edit.valueLabel}» في خيارات هذا المنتج. اذكر المجموعة معه، مثل «${edit.valueLabel} في الحجم».`);
      continue;
    }
    if (edit.op === "SET_AVAILABLE") value.available = edit.available;
    if (edit.op === "SET_PRICE") value.deltaMinor = edit.deltaMinor;
    if (edit.op === "RENAME_VALUE") value.label = edit.label;
    if (edit.op === "REMOVE_VALUE") group.values = group.values.filter((candidate) => candidate !== value);
  }

  // A group left empty by a removal goes; an empty group can neither be stored nor offered.
  draft.groups = draft.groups.filter((group) => group.values.length > 0);

  for (const group of draft.groups)
    for (const value of group.values)
      if (value.deltaMinor === null) asks.push(`كم سعر «${value.label}» في «${group.label}»؟`);

  return { draft, asks: [...new Set([...asks, ...problems])], notes: [], problems };
}

// ─── Validation and display ────────────────────────────────────────────────────────────────────

export function validateDraft(draft: OptionsDraft): string[] {
  const problems: string[] = [];
  if (!draft.groups.length) problems.push("لا توجد مجموعات خيارات بعد.");
  if (draft.groups.length > MAX_GROUPS) problems.push(`الحد الأقصى ${MAX_GROUPS} مجموعات لكل منتج.`);
  for (const group of draft.groups) {
    const label = group.label.trim();
    if (!label) problems.push("كل مجموعة تحتاج اسمًا.");
    if (!group.values.length) problems.push(`«${label}» بلا قيم.`);
    if (group.values.length > MAX_VALUES) problems.push(`«${label}» فيها أكثر من ${MAX_VALUES} قيمة.`);
    for (const value of group.values) {
      if (!value.label.trim()) problems.push(`في «${label}» قيمة بلا اسم.`);
      if (value.deltaMinor === null) problems.push(`سعر «${value.label}» في «${label}» غير محدد.`);
      else if (!Number.isSafeInteger(value.deltaMinor) || value.deltaMinor < 0) problems.push(`سعر «${value.label}» في «${label}» غير صالح.`);
    }
    const labels = group.values.map((value) => bare(value.label));
    if (new Set(labels).size !== labels.length) problems.push(`في «${label}» قيمتان بالاسم نفسه.`);
  }
  const groupLabels = draft.groups.map((group) => bare(group.label));
  if (new Set(groupLabels).size !== groupLabels.length) problems.push("مجموعتان بالاسم نفسه.");
  return [...new Set(problems)];
}

/** The stored shape the engine accepts; ids stay only when they came from the stored definition. */
export function toListingOptionsInput(draft: OptionsDraft) {
  return {
    groups: draft.groups.map((group) => ({
      ...(group.id ? { id: group.id } : {}),
      kind: group.kind,
      label: group.label.trim().slice(0, 40),
      selection: group.selection,
      required: group.required,
      min: group.selection === "SINGLE" ? (group.required ? 1 : 0) : group.min,
      max: group.selection === "SINGLE" ? 1 : Math.max(group.min, Math.min(group.max, group.values.length)),
      values: group.values.map((value) => ({
        ...(value.id ? { id: value.id } : {}),
        label: value.label.trim().slice(0, 60),
        deltaMinor: value.deltaMinor ?? 0,
        available: value.available,
        ...(value.colorHex ? { colorHex: value.colorHex } : {}),
      })),
    })),
  };
}

/** One Arabic line per group: «الحجم: صغير (بلا فرق)، كبير (+1.25 د.أ) — إلزامي». */
export function summarizeDraft(draft: OptionsDraft, options: { scale: number; currency: string }): string {
  if (!draft.groups.length) return "بلا خيارات";
  return draft.groups
    .map((group) => {
      const values = group.values
        .map((value) => {
          const price =
            value.deltaMinor === null
              ? "بلا سعر"
              : value.deltaMinor === 0
                ? "بلا فرق"
                : `+${formatMinorAmount(value.deltaMinor, options.scale)} ${options.currency}`;
          return `${value.label} (${price}${value.available ? "" : "، غير متاح"})`;
        })
        .join("، ");
      const rule = group.selection === "MULTI" ? `متعدد${group.max ? ` حتى ${group.max}` : ""}` : group.required ? "إلزامي" : "اختياري";
      return `${group.label || KIND_LABEL[group.kind]}: ${values} — ${rule}`;
    })
    .join("\n");
}

/** The question the turn asks when the seller has not given values yet. */
export function questionFor(kind: OptionKind): string {
  return kind === "ADDON"
    ? "ما الإضافات وأسعارها؟ مثال: «جبنة بنصف دينار، لحم إضافي بدينار»."
    : kind === "COLOR"
      ? "ما الألوان؟ مثال: «كحلي، رمادي» — واذكر سعر أي لون يغيّر السعر، أو «بلا فرق سعر»."
      : `ما ${KIND_LABEL[kind]} وأسعارها؟ مثال: «صغير بدينارين، كبير بأربعة».`;
}

/** Groups the seller named but gave no values for. */
export function namedKindsWithoutValues(parsed: ParsedOptionsMessage, message: string): OptionKind[] {
  if (parsed.edits.length) return [];
  const text = foldArabic(message);
  return KIND_WORDS.filter((entry) =>
    entry.words.some((word) => new RegExp(`(?:^|\\s)(?:ب|و)?(?:ال)?${foldArabic(word)}(?:ا|ات|ه)?(?:\\s|$)`).test(text)),
  ).map((entry) => entry.kind);
}
