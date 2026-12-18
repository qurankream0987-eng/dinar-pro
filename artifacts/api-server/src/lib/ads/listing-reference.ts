/**
 * Jassim Ads — which of the seller's own listings a sentence points at.
 *
 * «روّج المنتج الذي نشرته قبل يومين», «المنتج الأخير», «هالمنتج», «نفس المنتج السابق»,
 * «the product I posted yesterday»: the seller names a listing by when they published it, by its
 * place in the conversation or by its title, never by an id. This module reads the sentence
 * (parseListingReference) and then picks among the seller's own listings that the server read
 * (resolveListingReference). It never invents a listing and never guesses: two equally plausible
 * listings come back AMBIGUOUS, so the conversation asks the seller to choose.
 *
 * Pure: no database, no clock of its own and no model call. The caller passes the seller's own
 * listings (ownership is decided by the query that read them) and the current time.
 */
import { foldArabicLetters, normalizeDigits } from "../../ai/arabic-normalization";

export type ListingReference =
  /** Published N calendar days ago (fromDaysAgo..toDaysAgo, inclusive); `wide` is the tolerant range. */
  | { kind: "WINDOW"; fromDaysAgo: number; toDaysAgo: number; wide: [number, number]; plural: boolean }
  | { kind: "LATEST" }
  /** «هذا المنتج», «هالمنتج», «this product»: the listing in view in this conversation. */
  | { kind: "IN_VIEW" }
  /** «نفس المنتج السابق», «الحملة السابقة»: the listing of the seller's previous campaign. */
  | { kind: "PREVIOUS_CAMPAIGN" }
  /** «الأول», «الثاني»: a place in a list this conversation already showed. */
  | { kind: "ORDINAL"; index: number };

export interface ListingCandidate {
  id: string;
  title: string;
  /** When the listing was first published (the creation time where no publication time exists). */
  publishedAt: Date;
}

export type ListingResolution =
  | { status: "UNIQUE"; id: string; via: ListingReference["kind"] | "TITLE" | "ONLY_ONE" }
  | { status: "AMBIGUOUS"; ids: string[]; via: ListingReference["kind"] | "TITLE" | "UNSPECIFIED" }
  | { status: "NONE"; via: ListingReference["kind"] | "TITLE"; reason: "NO_MATCH" | "NO_CONTEXT" | "NO_LISTINGS" | "GONE" }
  | { status: "UNSPECIFIED" };

/** The sentence as the reference rules read it: Arabic letters folded, digits Western, no punctuation. */
export function normalizeReferenceText(message: string): string {
  return foldArabicLetters(normalizeDigits(message))
    .toLowerCase()
    .replace(/ة/g, "ه")
    .replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const AR_COUNTS: Record<string, number> = {
  واحد: 1, يوم: 1, يومين: 2, ثلاث: 3, ثلاثه: 3, تلات: 3, تلاته: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5,
  ست: 6, سته: 6, سبع: 7, سبعه: 7, ثمان: 8, ثمانيه: 8, تمان: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10,
};
const EN_COUNTS: Record<string, number> = { one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** «قبل/من/صار له» + a time: the sentence says when something happened, not how long a campaign runs. */
const AGO_AR = /(?:قبل|من|صار\s*له|صارلو|صار\s*لها|من\s*حوالي|قبل\s*حوالي)\s+(?:(\d{1,2})\s*(?:يوم|ايام|يومين)|(يومين|يوم)|(واحد|ثلاث|ثلاثه|تلات|تلاته|اربع|اربعه|خمس|خمسه|ست|سته|سبع|سبعه|ثمان|ثمانيه|تمان|تسع|تسعه|عشر|عشره)\s*(?:ايام|يوم)|(اسبوع|جمعه)|(اسبوعين)|(شهر))/u;
// The count starts at a word boundary, so «120 days ago» is 120 and never the tail «20».
const AGO_EN = /(?<![\p{L}\p{N}])(\d{1,3}|one|a|two|three|four|five|six|seven|eight|nine|ten)\s+(day|days|week|weeks)\s+ago/u;

/** The reference phrases in a sentence; callers strip them before reading a campaign duration. */
const TIME_REFERENCE_PHRASES: RegExp[] = [
  new RegExp(AGO_AR.source, "gu"),
  new RegExp(AGO_EN.source, "gu"),
  /(?:^|\s)(?:امس|مبارح|البارحه|اول\s*امس|قبل\s*امس|yesterday|today|اليوم)(?=\s|$)/gu,
  /(?:الاسبوع|الجمعه|الشهر|last)\s*(?:الماضي|الفايت|اللي\s*فات|الي\s*فات|السابق|week|month)/gu,
  /(?:هذا|هاد|هالـ?)\s*(?:الاسبوع|الشهر)|this\s+(?:week|month)/gu,
];

/** Removes the "when it was published" phrases so «قبل يومين» is never read as a 2-day campaign. */
export function stripListingReferenceText(normalized: string): string {
  return TIME_REFERENCE_PHRASES.reduce((text, pattern) => text.replace(pattern, " "), normalized).replace(/\s+/g, " ").trim();
}

function window(days: number, plural: boolean, slack = 1): ListingReference {
  return { kind: "WINDOW", fromDaysAgo: days, toDaysAgo: days, wide: [Math.max(0, days - slack), days + slack], plural };
}

const PLURAL = /(?:منتجات|المنتجات|اعلانات|الاعلانات|بضاعه|products|listings|items)/u;

/** Reads the reference a sentence makes, or null when it names no listing by time, place or campaign. */
export function parseListingReference(message: string): ListingReference | null {
  const text = normalizeReferenceText(message);
  if (!text) return null;
  const plural = PLURAL.test(text);

  // The seller's previous campaign: «نفس المنتج السابق», «الحملة السابقة», «same product as before».
  if (
    /(?:نفس\s+(?:ال)?(?:منتج|اعلان|بضاعه|شي)|(?:ال)?(?:منتج|اعلان)\s+(?:ال)?سابق|(?:ال)?حمله\s+(?:ال)?سابقه|(?:ال)?حمله\s+(?:ال)?ماضيه|اخر\s+حمله|same\s+(?:product|listing|item|one)|previous\s+campaign|last\s+campaign)/u.test(text)
  )
    return { kind: "PREVIOUS_CAMPAIGN" };

  const agoAr = text.match(AGO_AR);
  if (agoAr) {
    if (agoAr[1]) return window(Number(agoAr[1]), plural);
    if (agoAr[2]) return window(agoAr[2] === "يومين" ? 2 : 1, plural);
    if (agoAr[3]) return window(AR_COUNTS[agoAr[3]] ?? 1, plural);
    if (agoAr[4]) return window(7, plural, 2);
    if (agoAr[5]) return window(14, plural, 3);
    if (agoAr[6]) return window(30, plural, 5);
  }
  const agoEn = text.match(AGO_EN);
  if (agoEn) {
    const count = /^\d+$/.test(agoEn[1]!) ? Number(agoEn[1]) : EN_COUNTS[agoEn[1]!] ?? 1;
    return agoEn[2]!.startsWith("week") ? window(count * 7, plural, 2) : window(count, plural);
  }
  if (/(?:^|\s)(?:اول\s*امس|قبل\s*امس)(?=\s|$)/u.test(text)) return window(2, plural);
  if (/(?:^|\s)(?:امس|مبارح|البارحه|yesterday)(?=\s|$)/u.test(text)) return window(1, plural);
  if (/(?:الاسبوع|الجمعه)\s*(?:الماضي|الفايت|اللي\s*فات|الي\s*فات|السابق)|last\s+week/u.test(text))
    return { kind: "WINDOW", fromDaysAgo: 7, toDaysAgo: 13, wide: [5, 16], plural };
  if (/(?:الشهر)\s*(?:الماضي|الفايت|اللي\s*فات|الي\s*فات|السابق)|last\s+month/u.test(text))
    return { kind: "WINDOW", fromDaysAgo: 28, toDaysAgo: 60, wide: [25, 65], plural };
  if (/(?:هذا|هاد)\s*الاسبوع|this\s+week/u.test(text)) return { kind: "WINDOW", fromDaysAgo: 0, toDaysAgo: 6, wide: [0, 7], plural };
  if (/(?:نشرته|نزلته|حطيته|اضفته|نشرتها|نزلتها|posted|published|listed|added)\s*(?:ال)?يوم|(?:^|\s)today(?=\s|$)/u.test(text))
    return window(0, plural, 0);

  // The newest one: «المنتج الأخير», «آخر منتج», «أحدث إعلان», «my latest product».
  if (
    /(?:ال(?:منتج|اعلان|شي|بضاعه)\s+ال(?:اخير|جديد|احدث))|(?:(?:منتجي|اعلاني)\s+(?:ال)?(?:اخير|جديد|احدث))|(?:(?:^|\s)(?:اخر|احدث)\s+(?:منتج|اعلان|شي|بضاعه|واحد))|latest\s+(?:product|listing|item|one)|(?:last|newest)\s+(?:product|listing|item)\s*(?:i\s+)?(?:posted|published|listed|added)?|(?:^|\s)(?:الاخير|الاخيره)(?=\s|$)/u.test(
      text,
    )
  )
    return { kind: "LATEST" };

  // The listing in view: «هذا المنتج», «هالمنتج», «هاد الإعلان», «this product».
  if (/(?:^|\s)(?:هذا|هذه|هذي|هاد|هادا|هاي)\s*(?:ال)?(?:منتج|اعلان|خدمه|عرض|بضاعه)|(?:^|\s)هال(?:منتج|اعلان|خدمه|عرض)|this\s+(?:product|listing|item|one)/u.test(text))
    return { kind: "IN_VIEW" };

  // «أول مرة», «ثاني مرة», «first time» count occasions, not the shown list.
  const notOccasion = "(?!\\s*(?:مره|مرات|مرتين|time|times)(?:\\s|$))";
  const ordinal: [RegExp, number][] = [
    [new RegExp(`(?:^|\\s)(?:لل|ل|ال)?(?:اول|الاولى|first)${notOccasion}(?:\\s|$)`, "u"), 0],
    [new RegExp(`(?:^|\\s)(?:لل|ل|ال)?(?:ثاني|الثانيه|second)${notOccasion}(?:\\s|$)`, "u"), 1],
    [new RegExp(`(?:^|\\s)(?:لل|ل|ال)?(?:ثالث|الثالثه|third)${notOccasion}(?:\\s|$)`, "u"), 2],
    [new RegExp(`(?:^|\\s)(?:لل|ل|ال)?(?:رابع|الرابعه|fourth)${notOccasion}(?:\\s|$)`, "u"), 3],
    [new RegExp(`(?:^|\\s)(?:لل|ل|ال)?(?:خامس|الخامسه|fifth)${notOccasion}(?:\\s|$)`, "u"), 4],
  ];
  const ord = ordinal.find(([pattern]) => pattern.test(text));
  if (ord) return { kind: "ORDINAL", index: ord[1] };
  const digit = text.match(/^(?:رقم\s*|number\s*|#)?([1-9])$/u);
  if (digit) return { kind: "ORDINAL", index: Number(digit[1]) - 1 };
  return null;
}

/** Words that say what the seller wants, not which listing: never counted as a title match. */
const STOP_WORDS = new Set(
  (
    "اريد ابي ابغى ابغي بدي ودي حب ان روج روّج اروج سوق اسوق اعلن ترويج تسويق اعلان الاعلان اعلاني منتج المنتج منتجي منتجات " +
    "المنتجات بضاعه بضاعتي الذي اللي الي التي نشرته نشرتها نزلته نزلتها حطيته قبل من يوم يومين ايام اسبوع الاسبوع الماضي امس " +
    "هذا هذه هاد لي على عن في مع و او حمله الحمله جاسم يا لو سمحت الله promote advertise boost my the a an i posted published " +
    "product listing item that which please for to of"
  ).split(" "),
);

function titleTokens(value: string): string[] {
  return normalizeReferenceText(value)
    .split(" ")
    .map((token) => token.replace(/^(?:وال|بال|لل|ال|و|ب)(?=\S{3,})/u, ""))
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

/** Calendar days between two instants in the market's local time (default UTC+3). */
function daysAgo(now: Date, then: Date, tzOffsetMinutes: number): number {
  const day = (instant: Date) => Math.floor((instant.getTime() + tzOffsetMinutes * 60_000) / 86_400_000);
  return day(now) - day(then);
}

/**
 * Picks among the seller's own listings. Never guesses: equally plausible listings are AMBIGUOUS.
 * `candidates` must be the seller's own promotable listings, newest first or in any order.
 */
export function resolveListingReference(input: {
  message: string;
  reference?: ListingReference | null;
  candidates: readonly ListingCandidate[];
  now: Date;
  tzOffsetMinutes?: number;
  /** The seller's listing in view in this conversation (latest card), when exactly one is. */
  inViewId?: string | null;
  /** The listing of the seller's previous campaign. */
  previousCampaignListingId?: string | null;
  /** The list this conversation last asked the seller to choose from, in its shown order. */
  pendingPickIds?: readonly string[] | null;
}): ListingResolution {
  const { candidates, now } = input;
  const tz = input.tzOffsetMinutes ?? 180;
  const reference = input.reference === undefined ? parseListingReference(input.message) : input.reference;
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));

  // Title words narrow any reference («الكنبة اللي نزلتها امس»); alone they are a reference too.
  const words = new Set(titleTokens(input.message));
  const scored = candidates
    .map((candidate) => ({ id: candidate.id, score: titleTokens(candidate.title).filter((token) => words.has(token)).length }))
    .filter((row) => row.score > 0);
  const best = scored.reduce((max, row) => Math.max(max, row.score), 0);
  const titled = scored.filter((row) => row.score === best).map((row) => row.id);
  // When the title words and the time point at different listings, neither wins alone: the seller
  // is asked to choose among both, rather than the title being dropped silently.
  const narrow = (ids: string[]) => {
    if (!titled.length || !ids.length) return ids;
    const both = ids.filter((id) => titled.includes(id));
    return both.length ? both : [...new Set([...ids, ...titled])];
  };
  const verdict = (ids: string[], via: ListingReference["kind"] | "TITLE"): ListingResolution =>
    ids.length === 1 ? { status: "UNIQUE", id: ids[0]!, via } : ids.length ? { status: "AMBIGUOUS", ids, via } : { status: "NONE", via, reason: "NO_MATCH" };

  if (!reference) {
    if (titled.length) return verdict(titled, "TITLE");
    if (!candidates.length) return { status: "UNSPECIFIED" };
    return candidates.length === 1 ? { status: "UNIQUE", id: candidates[0]!.id, via: "ONLY_ONE" } : { status: "UNSPECIFIED" };
  }
  if (!candidates.length) return { status: "NONE", via: reference.kind, reason: "NO_LISTINGS" };

  switch (reference.kind) {
    case "IN_VIEW": {
      if (input.inViewId && byId.has(input.inViewId)) return { status: "UNIQUE", id: input.inViewId, via: "IN_VIEW" };
      if (titled.length) return verdict(titled, "TITLE");
      return candidates.length === 1 ? { status: "UNIQUE", id: candidates[0]!.id, via: "ONLY_ONE" } : { status: "NONE", via: "IN_VIEW", reason: "NO_CONTEXT" };
    }
    case "PREVIOUS_CAMPAIGN": {
      if (input.previousCampaignListingId && byId.has(input.previousCampaignListingId))
        return { status: "UNIQUE", id: input.previousCampaignListingId, via: "PREVIOUS_CAMPAIGN" };
      return { status: "NONE", via: "PREVIOUS_CAMPAIGN", reason: "NO_CONTEXT" };
    }
    case "ORDINAL": {
      // The ordinal counts the list as it was shown; a listing gone since then is not skipped over.
      const shown = input.pendingPickIds?.[reference.index];
      // A listing that was on the list but is no longer published is named as gone, so the seller is
      // told why and offered what is published now, never another listing in its place.
      if (shown) return byId.has(shown) ? { status: "UNIQUE", id: shown, via: "ORDINAL" } : { status: "NONE", via: "ORDINAL", reason: "GONE" };
      return { status: "NONE", via: "ORDINAL", reason: "NO_CONTEXT" };
    }
    case "LATEST": {
      const sorted = [...candidates].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
      const newest = sorted[0]!;
      // Two listings published within the same five minutes are equally «the latest»: ask.
      const tied = sorted.filter((candidate) => newest.publishedAt.getTime() - candidate.publishedAt.getTime() < 5 * 60_000).map((candidate) => candidate.id);
      return verdict(narrow(tied), "LATEST");
    }
    case "WINDOW": {
      const within = (from: number, to: number) =>
        candidates.filter((candidate) => {
          const days = daysAgo(now, candidate.publishedAt, tz);
          return days >= from && days <= to;
        }).map((candidate) => candidate.id);
      const exact = narrow(within(reference.fromDaysAgo, reference.toDaysAgo));
      if (exact.length) return verdict(exact, "WINDOW");
      // People round: «قبل يومين» may be yesterday or three days ago. The wider range is offered,
      // but more than one listing there is still the seller's choice.
      return verdict(narrow(within(reference.wide[0], reference.wide[1])), "WINDOW");
    }
  }
}

/** The sentence names a listing to promote by time, place or title, so it opens a campaign. */
export function namesListingToPromote(message: string): boolean {
  const text = normalizeReferenceText(message);
  const verb = /(?:روج|روّج|اروج|سوق|اسوق|اعلن|ترويج|تسويق|promote|advertise|boost)/u.test(text);
  return verb && parseListingReference(message) !== null && !/(?:متجري|المتجر|my\s+store)/u.test(text);
}
