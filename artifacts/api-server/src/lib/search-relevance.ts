/**
 * Phase 1 of the low-cost search study (owner, 2026-12-31: «ابدأ بالبند الاول»): results ordered by how closely
 * they match the words asked for, not by which listing is newest. Pure and model-free: no token is spent.
 *
 * DINAR_SEARCH_RELEVANCE=true (off by default). It only reorders listings the search already admitted, so it can
 * never surface an out-of-market, unpublished, filtered-out or paid item, and ties keep the newest-first order.
 * Paid placement is composed afterwards exactly as before, so money never changes the organic order.
 *
 * The score, per listing (higher first):
 *   3 for each asked word the title holds as a whole word (in any of its general forms);
 *   1 for each asked word found only elsewhere in the title (inside a longer word);
 *   2 when the title holds the asked words in the asked order;
 *   up to 1 for how alike the title is to the asked words (trigram similarity, as pg_trgm computes it).
 * Words found only in the description already passed the search and add nothing: the title is the seller's
 * own statement of what the listing is.
 */
import { tokenVariants } from "./arabic-search-terms";
import { trigramSimilarity } from "../ai/zero-token-search";

export const searchRelevanceEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_SEARCH_RELEVANCE?.trim().toLowerCase() === "true";

/** At most this many matching listings are read and ordered; beyond it the order stays newest first. */
export const RELEVANCE_POOL = 200;

/** `title` and `tokens` must already be normalized the way the search normalizes them (normalizeSearch). */
export function relevanceScore(title: string, tokens: readonly string[]): number {
  if (!tokens.length) return 0;
  const words = title.split(/\s+/u).filter(Boolean);
  const wordForms = words.map((word) => new Set(tokenVariants(word)));
  let score = 0;
  for (const token of tokens) {
    const forms = tokenVariants(token);
    if (words.includes(token) || wordForms.some((set) => forms.some((form) => set.has(form)))) score += 3;
    else if (title.includes(token)) score += 1;
  }
  if (tokens.length > 1 && title.includes(tokens.join(" "))) score += 2;
  return score + trigramSimilarity(tokens.join(" "), title);
}

/** The rows in relevance order; equal scores keep their given (newest-first) order. */
export function orderByRelevance<T>(rows: readonly T[], titleOf: (row: T) => string, tokens: readonly string[]): T[] {
  const scored = rows.map((row, index) => ({ row, index, score: relevanceScore(titleOf(row), tokens) }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((item) => item.row);
}
