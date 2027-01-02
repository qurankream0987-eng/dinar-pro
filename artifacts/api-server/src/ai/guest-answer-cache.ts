/**
 * DINAR_GUEST_ANSWER_CACHE=on: the same general question, word for word, from another visitor in the same
 * market gets the answer already written, for six hours, with no model call and nothing taken from the
 * visitor's free replies.
 *
 * Kept only when nothing but the message shaped it: a first message, no results on screen, a plain
 * conversational answer with no action. Left out: anything personal (I, my, a number, an address) and
 * anything whose answer moves (today, now, prices, news). In memory, by hash: no visitor's text is kept as a key.
 */
import { createHash } from "node:crypto";

export const guestAnswerCacheOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_GUEST_ANSWER_CACHE === "on";

const TTL_MS = 6 * 60 * 60_000;
const MAX_ENTRIES = 500;
const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي");
const MOVES = /(?:^|\s)(?:و|ال|وال|بال|لل|ب|ل)?(?:يوم|اليوم|الان|هلق|هلا|هسا|الحين|حاليا|دلوقتي|بكرا|بكره|غدا|امبارح|امس|اسبوع|شهر|سنه|هالسنه|اخر|احدث|جديد|خبر|اخبار|سعر|اسعار|بكم|كم|قديش|طقس|ساعه|تاريخ|رمضان|عيد|today|now|latest|news|price|prices|cost|weather|time|date|tomorrow|yesterday|week|month|year)(?=\s|$|[؟?!.،,])/iu;
const PERSONAL = /(?:^|\s)(?:انا|اني|اسمي|عمري|عندي|معي|رقمي|ساكن|ساكنه|بيتي|حسابي|طلبي|ابني|بنتي|زوجي|زوجتي|امي|ابي|ابوي|اخي|اختي|مرضي|عنواني|ايميلي|راتبي)(?:\s|$)|@|https?:|\b(?:i|my|me|mine|i'm)\b/iu;

type Entry = { reply: string; until: number };
const entries = new Map<string, Entry>();
export const clearGuestAnswerCache = () => entries.clear();

/** Undefined: this message is never answered from the cache nor kept in it. */
export function guestAnswerKey(
  input: { message: string; marketId: string; firstMessage: boolean; effort?: string },
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const text = input.message.replace(/\s+/gu, " ").trim();
  const folded = fold(text);
  if (!guestAnswerCacheOn(env) || !input.firstMessage || text.length < 8 || text.length > 200 || /\p{N}/u.test(text) || MOVES.test(folded) || PERSONAL.test(folded)) return undefined;
  return createHash("sha256").update(JSON.stringify([input.marketId, input.effort ?? "", env.DINAR_AI_MODEL ?? "", text])).digest("base64url");
}

export function cachedGuestAnswer(key: string | undefined, now = Date.now()): string | undefined {
  const entry = key ? entries.get(key) : undefined;
  if (!entry) return undefined;
  if (entry.until > now) return entry.reply;
  entries.delete(key!);
  return undefined;
}

export function keepGuestAnswer(key: string | undefined, reply: string, now = Date.now()): void {
  if (!key || !reply.trim() || reply.length > 12_000) return;
  entries.delete(key);
  while (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  entries.set(key, { reply, until: now + TTL_MS });
}
