/**
 * A seller names their own listing by when they posted it and what it is (owner request
 * 2026-12-21): «غير سعر الجاكيت اللي رفعته قبل أسبوع إلى 8», «خصم 20% لمدة يومين على اللي نزلته
 * أمس», «وقف آخر واحد حطيته», «الإعلان اللي نشرته الشهر الماضي».
 *
 * This module only reads the reference out of the sentence and gives back the command without it.
 * Resolution is against the seller's own live listings in the active market, using the server's
 * createdAt; several matches are a question with a pick list, never a guess.
 *
 * Calendar words («أمس», «اليوم», «الشهر الماضي») use one fixed offset, UTC+3 (Jordan and the Gulf
 * markets); «قبل أسبوع» is approximate by nature, so it is a window around that age.
 */
import { normalizeSearch } from "./search-context";

export type ListingReference = {
  /** The command with the reference removed («غير سعر الجاكيت اللي رفعته قبل أسبوع إلى 8» → «غير السعر إلى 8»). */
  command: string;
  /** Words the title must contain («جاكيت»); absent when the seller said only «الإعلان» or «واحد». */
  name?: string;
  window?: { from: Date; to: Date };
  order?: "NEWEST" | "OLDEST";
  /** The reference as the seller wrote it, for the reply. */
  phrase: string;
};

const DAY = 86_400_000;
const OFFSET = 3 * 3_600_000;
const RELATIVE = "(?:اللي|الي|التي|الذي|اللى)";
const POSTED =
  "(?:رفعت|رفعته|رفعتها|حطيت|حطيته|حطيتها|حطيتو|نزلت|نزلته|نزلتها|نشرت|نشرته|نشرتها|عرضت|عرضته|عرضتها|اضفت|اضفته|اضفتها|ضفته|ضفتها|اعلنت|اعلنته|اعلنتها)";
const GENERIC = /^(?:ال)?(?:اعلان|عرض|منتج|قطع[ةه]|شي|شيء|غرض|حاج[ةه]|واحد[ةه]?|بضاع[ةه])$/u;
const FIELD_OR_VERB =
  /^(?:غير|عدل|حدث|خلي|خل|اجعل|زود|زيد|زد|نزل|قلل|ارفع|خفض|وقف|اوقف|رجع|استانف|ارشف|احذف|افتح|اعرض|ورجيني|سعر|السعر|سعره|الكمي[ةه]|كمي[ةه]|العنوان|الوصف|المدين[ةه]|الموقع|على|علي|عن|في|ل|خصم|عرض|مؤقت|لمد[ةه])$/u;
const NUMBER_WORDS: Record<string, number> = { يومين: 2, اسبوعين: 2, شهرين: 2, ثلاث: 3, ثلاثة: 3, ثلاثه: 3, اربع: 4, اربعة: 4, اربعه: 4, خمس: 5, خمسة: 5, خمسه: 5, عشر: 10, عشرة: 10, عشره: 10 };

function startOfLocalDay(now: Date, daysAgo: number) {
  const local = now.getTime() + OFFSET;
  return new Date(local - (local % DAY) - daysAgo * DAY - OFFSET);
}

function approxAge(days: number, now: Date) {
  const tolerance = Math.max(1, Math.ceil(days * 0.3));
  return { from: new Date(now.getTime() - (days + tolerance) * DAY), to: new Date(now.getTime() - Math.max(0, days - tolerance) * DAY) };
}

/** The time words, longest forms first. Each returns its window for `now`. */
const TIMES: [RegExp, (match: RegExpMatchArray, now: Date) => ListingReference["window"]][] = [
  [/(?:^|\s)(?:قبل|من)\s+(\d{1,3}|يومين|اسبوعين|شهرين|ثلاث[ةه]?|اربع[ةه]?|خمس[ةه]?|عشر[ةه]?)?\s*(يوم|ايام|يومين|اسبوع|اسابيع|اسبوعين|شهر|اشهر|شهور|شهرين)(?=\s|$)/u, (m, now) => {
    const unit = m[2]!;
    const raw = m[1];
    const count = raw ? Number(raw) || NUMBER_WORDS[raw] || 1 : /ين$/u.test(unit) ? 2 : 1;
    const days = /^(?:يوم|ايام|يومين)$/u.test(unit) ? count : /^(?:اسبوع|اسابيع|اسبوعين)$/u.test(unit) ? count * 7 : count * 30;
    return approxAge(days, now);
  }],
  [/(?:^|\s)(?:الاسبوع|الجمع[ةه])\s+(?:الماضي|الفايت|اللي\s+فات|السابق)(?=\s|$)/u, (_m, now) => ({ from: startOfLocalDay(now, 14), to: startOfLocalDay(now, 6) })],
  [/(?:^|\s)(?:هذا\s+الاسبوع|هالاسبوع|ه?الاسبوع\s+هذا)(?=\s|$)/u, (_m, now) => ({ from: startOfLocalDay(now, 6), to: now })],
  [/(?:^|\s)(?:الشهر)\s+(?:الماضي|الفايت|اللي\s+فات|السابق)(?=\s|$)/u, (_m, now) => {
    const local = new Date(now.getTime() + OFFSET);
    const from = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1) - OFFSET;
    const to = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - OFFSET;
    return { from: new Date(from), to: new Date(to) };
  }],
  [/(?:^|\s)(?:هذا\s+الشهر|هالشهر)(?=\s|$)/u, (_m, now) => {
    const local = new Date(now.getTime() + OFFSET);
    return { from: new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - OFFSET), to: now };
  }],
  [/(?:^|\s)(?:امس|امبارح|مبارح|البارح[ةه]|البارح)(?=\s|$)/u, (_m, now) => ({ from: startOfLocalDay(now, 1), to: startOfLocalDay(now, 0) })],
  [/(?:^|\s)(?:قبل\s+امس|اول\s+امس|اول\s+مبارح)(?=\s|$)/u, (_m, now) => ({ from: startOfLocalDay(now, 2), to: startOfLocalDay(now, 1) })],
  [/(?:^|\s)(?:اليوم|هاليوم|الصبح|اليوم\s+الصبح)(?=\s|$)/u, (_m, now) => ({ from: startOfLocalDay(now, 0), to: now })],
];

function tidy(command: string) {
  return command
    .replace(/\s+/g, " ")
    .replace(/(^|\s)(?:على|علي|عن|ل)\s*$/u, "")
    .replace(/(^|\s)(?:على|علي)\s+(?=لمد[ةه])/u, "$1")
    .replace(/(^|\s)سعر(?=\s+(?:الي|الى|ل|ب)\s*\d)/u, "$1السعر")
    .trim();
}

/**
 * Reads a time-and-description reference out of a folded message, or undefined when the message
 * names no listing that way. `now` is injectable for tests.
 */
export function extractListingReference(message: string, now = new Date()): ListingReference | undefined {
  const text = normalizeSearch(message).replace(/[؟?!.،,]+$/u, "").trim();
  // «اخر واحد رفعته», «آخر إعلان نزلته», «اول شي حطيته»: the newest or oldest of the seller's own.
  const edge = text.match(new RegExp(`(?:^|\\s)((?:(?:على|علي)\\s+)?(اخر|احدث|اول|اقدم)\\s+(?:واحد[ةه]?|اعلان|عرض|منتج|شي|شيء|قطع[ةه]|غرض)(?:\\s+${RELATIVE})?\\s+${POSTED})(?=\\s|$)`, "u"));
  if (edge) {
    const order = /^(?:اخر|احدث)$/u.test(edge[2]!) ? "NEWEST" : "OLDEST";
    return { command: tidy(text.replace(edge[1]!, " ")), order, phrase: edge[1]!.replace(/^(?:على|علي)\s+/u, "").trim() };
  }
  const clause = text.match(new RegExp(`(?:^|\\s)${RELATIVE}\\s+${POSTED}(?=\\s|$)`, "u"));
  if (!clause) return undefined;
  const clauseStart = clause.index! + (clause[0]!.startsWith(" ") ? 1 : 0);
  let clauseEnd = clause.index! + clause[0]!.length;
  // A time right after the clause belongs to it: «اللي رفعته قبل أسبوع».
  let window: ListingReference["window"];
  const rest = text.slice(clauseEnd);
  for (const [pattern, toWindow] of TIMES) {
    const match = rest.match(pattern);
    if (match && match.index !== undefined && rest.slice(0, match.index).trim() === "") {
      window = toWindow(match, now);
      clauseEnd += match.index + match[0].length;
      break;
    }
  }
  // The words just before the clause name the listing, up to a command or field word.
  const before = text.slice(0, clauseStart).trim().split(" ").filter(Boolean);
  const nameWords: string[] = [];
  while (before.length && nameWords.length < 4) {
    const word = before[before.length - 1]!;
    if (FIELD_OR_VERB.test(word) || /^\d/u.test(word)) break;
    nameWords.unshift(before.pop()!);
  }
  const named = nameWords.filter((word) => !GENERIC.test(word) && !/^(?:هذا|هذه|هذي|هاد|هذاك)$/u.test(word));
  let phraseStart = clauseStart;
  if (nameWords.length) phraseStart = text.lastIndexOf(nameWords[0]!, clauseStart);
  const phrase = text.slice(phraseStart, clauseEnd).trim();
  const command = tidy(`${text.slice(0, phraseStart)} ${text.slice(clauseEnd)}`);
  return { command, ...(named.length ? { name: named.join(" ") } : {}), ...(window ? { window } : {}), phrase };
}

/** Title words compared the way the seller's other references are (folded, «ال» dropped). */
function words(value: string) {
  return normalizeSearch(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.replace(/^ال/u, ""));
}

/**
 * Narrows the seller's own live listings by the reference. Returns the matches, newest first
 * (or the single newest/oldest for an edge reference).
 */
export function matchListingReference<T extends { id: string; title: string; createdAt: Date }>(reference: ListingReference, listings: T[]): T[] {
  let matches = listings;
  if (reference.name) {
    const wanted = words(reference.name).filter((token) => token.length >= 2);
    matches = matches.filter((listing) => {
      const title = words(listing.title);
      return wanted.length > 0 && wanted.every((token) => title.some((word) => word.includes(token) || token.includes(word) && word.length >= 3));
    });
  }
  if (reference.window) matches = matches.filter((listing) => listing.createdAt >= reference.window!.from && listing.createdAt < reference.window!.to);
  const sorted = [...matches].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id));
  if (reference.order === "NEWEST") return sorted.slice(0, 1);
  if (reference.order === "OLDEST") return sorted.slice(-1);
  return sorted;
}

const FIELDS = "(?:السعر|سعر|الكمي[ةه]|كمي[ةه]|العنوان|عنوان|اسم|الوصف|وصف|المدين[ةه]|مدين[ةه]|الموقع|موقع)";
const CANONICAL_FIELD: [RegExp, string][] = [
  [/^(?:ال)?سعر$/u, "السعر"],
  [/^(?:ال)?كمي[ةه]$/u, "الكمية"],
  [/^(?:ال)?عنوان$|^اسم$/u, "العنوان"],
  [/^(?:ال)?وصف$/u, "الوصف"],
  [/^(?:ال)?(?:مدين[ةه]|موقع)$/u, "المدينة"],
];
const NOT_A_NAME = new RegExp(
  "^(?:(?:هذه|هذا|هذي)\\s*)?(?:(?:ال)?(?:اعلان|عرض|منتج|قطع[ةه]))?\\s*(?:(?:ال)?(?:اول(?:ى|ي)?|ثاني(?:[ةه])?|ثالث(?:[ةه])?|رابع(?:[ةه])?|خامس(?:[ةه])?|اخير(?:[ةه])?)|رقم\\s*\\d{1,2}|\\d{1,2})?(?:\\s*(?:هذه|هذا|هذي))?$",
  "u",
);

/**
 * A listing named only by what it is, for any field or a timed offer:
 * «غير وصف الجاكيت إلى …», «غير عنوان الكنبة إلى …», «خصم 20% على الجاكيت لمدة يومين».
 * The price and quantity forms are already read by the seller-management module itself.
 */
export function extractNamedReference(message: string): ListingReference | undefined {
  const text = normalizeSearch(message).replace(/[؟?!.،,]+$/u, "").trim();
  const field = text.match(new RegExp(`^((?:غير|عدل|حدث|خلي|اجعل))\\s+(${FIELDS})\\s+(.{2,40}?)\\s+((?:الي|الى|ل)\\s+.+)$`, "u"));
  if (field) {
    const name = field[3]!.trim();
    if (NOT_A_NAME.test(name)) return undefined;
    const canonical = CANONICAL_FIELD.find(([pattern]) => pattern.test(field[2]!))?.[1] ?? field[2]!;
    // The value keeps the seller's own wording: it is re-read from the original message.
    const original = message.trim();
    const cut = original.search(/\s(?:إلى|الى|إلي|الي|ل)\s/u);
    const value = cut >= 0 ? original.slice(cut).trim() : field[4]!;
    return { command: `${field[1]} ${canonical} ${value}`, name, phrase: name };
  }
  const offer = text.match(/^(.*?(?:عرض|خصم).*?)\s+(?:على|علي)\s+(.{2,40}?)\s+(لمد[ةه]\s+.+)$/u);
  if (offer) {
    const name = offer[2]!.trim();
    if (NOT_A_NAME.test(name)) return undefined;
    return { command: `${offer[1]} ${offer[3]}`, name, phrase: name };
  }
  return undefined;
}
