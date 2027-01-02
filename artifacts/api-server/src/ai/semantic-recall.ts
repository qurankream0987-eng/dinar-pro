/**
 * Phase 2 — finding by meaning (DINAR_SEMANTIC_RECALL, off by default; needs semantic search on).
 *
 * The hybrid stage only reorders what the words matched. When no listing matches the buyer's words
 * at all, this finds the nearest published listings by meaning, from the vectors already stored in
 * listing_embeddings. The ids are only suggestions: the caller loads them through the ordinary
 * marketplace search (allowedIds), so market, status, seller, moderation, stock and every hard
 * filter apply unchanged, no paid placement is added, and the reply says they are close, not matches.
 *
 * Cost: at most one query embedding per zero-result search (cached); no new service. The index is an
 * in-memory int8 copy of the stored vectors (about 1 KB per listing at 1024 dimensions), topped up
 * from the database at most once a minute and bounded by DINAR_SEMANTIC_INDEX_MAX.
 */
import { and, asc, eq, gt, gte } from "drizzle-orm";
import { db, listingEmbeddings, offers } from "@workspace/db";
import { hybridSearchEnabled, hybridTimeoutMs } from "./hybrid-search";
import { logger } from "../lib/logger";
const NEAR_BEST = 0.08;

const PAGE = 500;
const REFRESH_MS = 60_000;
const REBUILD_MS = 6 * 60 * 60_000;
/** Rows committed slightly out of order are read again rather than missed. */
const OVERLAP_MS = 10_000;

const bounded = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = Number(raw);
  return raw?.trim() && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
};

export function semanticRecallEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_SEMANTIC_RECALL?.trim().toLowerCase() === "true" && hybridSearchEnabled(env);
}
/** Below this similarity nothing is suggested. Depends on the embeddings model: calibrate per model. */
export const semanticMinScore = (env: NodeJS.ProcessEnv = process.env) => bounded(env.DINAR_SEMANTIC_MIN_SCORE, 0.5, 0, 1);

/** Unit length scaled to int8: the dot product of two such vectors over 127² is their cosine. */
export function quantize(vector: readonly number[]): Int8Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  const scale = norm > 0 ? 127 / Math.sqrt(norm) : 0;
  return Int8Array.from(vector, (value) => Math.round(value * scale));
}

export type NearestListing = { listingId: string; score: number };

export function createSemanticIndex(input: { model: string; max?: number; now?: () => number }) {
  const max = input.max ?? bounded(process.env.DINAR_SEMANTIC_INDEX_MAX, 20_000, 100, 200_000);
  const now = input.now ?? Date.now;
  let entries = new Map<string, { marketId: string; vector: Int8Array }>();
  let since = new Date(0);
  let refreshedAt = -Infinity;
  let builtAt = -Infinity;
  let running: Promise<void> | undefined;

  const load = async () => {
    // A periodic rebuild drops listings that are gone or no longer published.
    const rebuild = now() - builtAt >= REBUILD_MS;
    const next = rebuild ? new Map<string, { marketId: string; vector: Int8Array }>() : entries;
    const from = rebuild ? new Date(0) : new Date(since.getTime() - OVERLAP_MS);
    let latest = rebuild ? 0 : since.getTime();
    let cursor = "";
    let full = false;
    while (!full) {
      const rows = await db
        .select({ id: listingEmbeddings.listingId, marketId: listingEmbeddings.marketId, embedding: listingEmbeddings.embedding, updatedAt: listingEmbeddings.updatedAt })
        .from(listingEmbeddings)
        .innerJoin(offers, eq(offers.id, listingEmbeddings.listingId))
        .where(and(eq(listingEmbeddings.model, input.model), eq(offers.status, "PUBLISHED"), gte(listingEmbeddings.updatedAt, from), gt(listingEmbeddings.listingId, cursor)))
        .orderBy(asc(listingEmbeddings.listingId))
        .limit(PAGE);
      for (const row of rows) {
        if (!next.has(row.id) && next.size >= max) { full = true; break; }
        next.set(row.id, { marketId: row.marketId, vector: quantize(row.embedding) });
        latest = Math.max(latest, row.updatedAt.getTime());
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length - 1]!.id;
    }
    if (full) logger.warn({ event: "semantic_index_full", max }, "semantic index is full; some listings are found by words only");
    entries = next;
    since = new Date(latest);
    refreshedAt = now();
    if (rebuild) builtAt = refreshedAt;
  };

  return {
    /** Loads new and changed vectors; concurrent callers share one read. */
    async refresh(force = false) {
      if (!force && now() - refreshedAt < REFRESH_MS) return;
      running ??= load().finally(() => { running = undefined; });
      await running;
    },
    nearest(marketId: string, query: readonly number[], options: { limit: number; minScore: number }): NearestListing[] {
      const target = quantize(query);
      const found: NearestListing[] = [];
      for (const [listingId, entry] of entries) {
        if (entry.marketId !== marketId || entry.vector.length !== target.length) continue;
        let dot = 0;
        for (let i = 0; i < target.length; i++) dot += target[i]! * entry.vector[i]!;
        const score = dot / 16_129;
        if (score >= options.minScore) found.push({ listingId, score });
      }
      // «لابتوب»: beside a laptop, a chair scores above the floor too. Only what is nearly as close as the best one counts,
      // even when the best one is then left out by a price or a place: the chair was never the answer.
      const best = found.reduce((top, item) => Math.max(top, item.score), 0);
      return found.filter((item) => item.score >= best - NEAR_BEST).sort((a, b) => b.score - a.score || a.listingId.localeCompare(b.listingId)).slice(0, options.limit);
    },
    size: () => entries.size,
  };
}
export type SemanticIndex = ReturnType<typeof createSemanticIndex>;

type Recall = { index: SemanticIndex; embedQuery(text: string): Promise<number[]> };
let recall: Recall | undefined;
export function setSemanticRecall(next: Recall | undefined): void {
  recall = next;
}

/** The nearest listing ids by meaning, best first; empty when off, slow, failed or nothing is close. */
export async function nearestByMeaning(marketId: string, query: string, options: { limit?: number; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string[]> {
  const active = recall;
  const text = query.trim();
  if (!active || !text || !semanticRecallEnabled(options.env)) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), options.timeoutMs ?? hybridTimeoutMs(options.env)); });
  const work = (async () => {
    const [vector] = await Promise.all([active.embedQuery(text), active.index.refresh()]);
    return active.index.nearest(marketId, vector, { limit: options.limit ?? 40, minScore: semanticMinScore(options.env) });
  })();
  // A result that arrives after the time budget is dropped, and so is its failure.
  work.catch(() => undefined);
  try {
    return ((await Promise.race([work, timeout])) ?? []).map((item) => item.listingId);
  } catch (error) {
    logger.warn({ event: "semantic_recall_failed", code: error instanceof Error ? error.message.slice(0, 40) : "UNKNOWN" }, "semantic recall failed");
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}
