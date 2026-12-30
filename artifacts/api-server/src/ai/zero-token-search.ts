/**
 * Zero-token search look (owner, 2026-12-30: «نريد الفلترة و الفهرسة الذكية التي لا تحتاج توكنز الا للحاجه»).
 *
 * When DINAR's own search finds nothing, the model used to be asked to restate the request (about 40k tokens on
 * Dec 29). Before that, two local steps run, with no model at all:
 *   1. a rewrite learned earlier in the same market: what the model restated once and that found listings is
 *      reused for the same words, so the model is asked for it only the first time;
 *   2. a spelling correction from the market's own search index (pg_trgm word similarity on the published
 *      listings' search text), so «لابتب» or «سماعه بلوتوت» find the listing words they meant.
 * Each rewrite runs through the same runtime as typed text, with the model disabled. Only words without figures
 * are rewritten, so a price bound the user wrote is never dropped. The model is asked only when both find nothing.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, offerSearchDocuments, offers } from "@workspace/db";
import { normalizeMarketplaceText } from "./arabic-normalization";
import { itemTokens } from "../lib/arabic-search-terms";

const LEARNED_TTL_MS = 7 * 24 * 60 * 60_000;
const LEARNED_MAX = 2_000;
/** Words this alike (trigram similarity, 0–1) are read as the same word misspelt. */
const SPELLING_SIMILARITY = 0.5;
/** Word against word the same measure is lower for short Arabic words («لابتب» ↔ «لابتوب» 0.44). */
const WORD_SIMILARITY = 0.4;
const MAX_TOKENS = 4;

const learned = new Map<string, { rewrite: string; at: number }>();
const keyOf = (marketId: string, message: string) => `${marketId}:${normalizeMarketplaceText(message)}`;

/** Words with figures carry the user's own bounds; they are never rewritten or learned. */
export const rewritable = (message: string) => !/[0-9٠-٩]/u.test(message) && message.trim().length <= 80;

export function rememberRewrite(marketId: string, message: string, rewrite: string): void {
  if (!rewritable(message) || !rewrite.trim() || normalizeMarketplaceText(rewrite) === normalizeMarketplaceText(message)) return;
  if (learned.size >= LEARNED_MAX) learned.delete(learned.keys().next().value!);
  learned.set(keyOf(marketId, message), { rewrite: rewrite.trim().slice(0, 160), at: Date.now() });
}

export function learnedRewrite(marketId: string, message: string): string | undefined {
  if (!rewritable(message)) return undefined;
  const hit = learned.get(keyOf(marketId, message));
  if (!hit) return undefined;
  if (Date.now() - hit.at > LEARNED_TTL_MS) { learned.delete(keyOf(marketId, message)); return undefined; }
  return hit.rewrite;
}

/** The trigram similarity PostgreSQL's pg_trgm uses, for one word against one word. */
export function trigramSimilarity(a: string, b: string): number {
  const grams = (word: string) => {
    const padded = `  ${word} `;
    const set = new Set<string>();
    const chars = [...padded];
    for (let i = 0; i + 3 <= chars.length; i++) set.add(chars.slice(i, i + 3).join(""));
    return set;
  };
  const x = grams(a);
  const y = grams(b);
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared += 1;
  const union = x.size + y.size - shared;
  return union ? shared / union : 0;
}

/** The message with each unknown item word replaced by the closest word of the market's published listings. */
export async function spellingCorrection(marketId: string, message: string): Promise<string | undefined> {
  if (!rewritable(message)) return undefined;
  const normalized = normalizeMarketplaceText(message);
  const words = normalized.split(/\s+/u).filter(Boolean);
  const tokens = itemTokens(words).filter((token) => [...token].length >= 3).slice(0, MAX_TOKENS);
  if (!tokens.length) return undefined;
  let changed = false;
  const replaced = new Map<string, string>();
  for (const token of tokens) {
    const rows: { text: string }[] = await db
      .select({ text: offerSearchDocuments.searchText })
      .from(offerSearchDocuments)
      .innerJoin(offers, eq(offers.id, offerSearchDocuments.offerId))
      .where(and(eq(offers.marketId, marketId), eq(offers.status, "PUBLISHED"), sql`word_similarity(${token}, ${offerSearchDocuments.searchText}) >= ${SPELLING_SIMILARITY}`))
      .orderBy(desc(sql`word_similarity(${token}, ${offerSearchDocuments.searchText})`))
      .limit(5);
    let best: { word: string; score: number } | undefined;
    let known = false;
    for (const row of rows)
      for (const word of normalizeMarketplaceText(row.text).split(/\s+/u)) {
        if ([...word].length < 3) continue;
        if (word === token) known = true;
        const score = trigramSimilarity(token, word);
        if (score >= WORD_SIMILARITY && (!best || score > best.score)) best = { word, score };
      }
    // A word the index already holds is spelt right: the search missed for another reason.
    if (best && !known) { replaced.set(token, best.word); changed = true; }
  }
  if (!changed) return undefined;
  return words.map((word) => replaced.get(word) ?? [...replaced.entries()].find(([token]) => word.endsWith(token))?.[1] ?? word).join(" ");
}
