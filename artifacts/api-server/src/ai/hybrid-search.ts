/**
 * AI-05 — Hybrid Semantic + Lexical Search & Reciprocal Rank Fusion (RRF) Reranker.
 * Designed to fuse existing PostgreSQL lexical/trigram search with pgvector semantic embeddings
 * without changing organic vs paid boundaries or leaking out-of-market items.
 */

export interface SearchCandidate {
  listingId: string;
  marketId: string;
  title: string;
  unitPriceMinor?: number | null;
  inStock: boolean;
  verifiedMerchant?: boolean;
  rating?: number | null;
}

export interface RankedCandidate {
  listingId: string;
  rank: number;
  score?: number;
}

export interface FusedResult {
  listingId: string;
  rrfScore: number;
  lexicalRank?: number;
  semanticRank?: number;
}

export interface VectorIndexAdapter {
  embedQuery(text: string): Promise<number[]>;
  /** candidateIds: the lexical candidates; an adapter may rank only those. */
  searchNearest(input: { marketId: string; vector: number[]; limit: number; candidateIds?: readonly string[] }): Promise<RankedCandidate[]>;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function reciprocalRankFusion(
  lexical: readonly RankedCandidate[],
  semantic: readonly RankedCandidate[],
  options: { k?: number; lexicalWeight?: number; semanticWeight?: number } = {},
): FusedResult[] {
  const k = Math.max(1, options.k ?? 60);
  const wLex = options.lexicalWeight ?? 0.45;
  const wSem = options.semanticWeight ?? 0.55;

  const map = new Map<string, FusedResult>();
  for (const item of lexical) {
    const existing = map.get(item.listingId) ?? { listingId: item.listingId, rrfScore: 0 };
    existing.lexicalRank = item.rank;
    existing.rrfScore += wLex / (k + item.rank);
    map.set(item.listingId, existing);
  }
  for (const item of semantic) {
    const existing = map.get(item.listingId) ?? { listingId: item.listingId, rrfScore: 0 };
    existing.semanticRank = item.rank;
    existing.rrfScore += wSem / (k + item.rank);
    map.set(item.listingId, existing);
  }

  return [...map.values()].sort((a, b) => b.rrfScore - a.rrfScore || a.listingId.localeCompare(b.listingId));
}

export function rerankHybridCandidates(input: {
  fused: readonly FusedResult[];
  metadata: ReadonlyMap<string, SearchCandidate>;
  marketId: string;
  maxBudgetMinor?: number;
}): (FusedResult & { candidate: SearchCandidate; finalScore: number })[] {
  const out: (FusedResult & { candidate: SearchCandidate; finalScore: number })[] = [];
  for (const item of input.fused) {
    const candidate = input.metadata.get(item.listingId);
    if (!candidate) continue;
    if (candidate.marketId !== input.marketId) continue;
    if (
      input.maxBudgetMinor !== undefined &&
      candidate.unitPriceMinor != null &&
      candidate.unitPriceMinor > input.maxBudgetMinor
    ) {
      continue;
    }
    let multiplier = 1.0;
    if (!candidate.inStock) multiplier *= 0.35;
    if (candidate.verifiedMerchant) multiplier *= 1.08;
    if (candidate.rating != null && candidate.rating >= 4.5) multiplier *= 1.05;
    out.push({ ...item, candidate, finalScore: item.rrfScore * multiplier });
  }
  return out.sort((a, b) => b.finalScore - a.finalScore);
}

/**
 * H6 — the hybrid ranking stage inside marketplace search.
 *
 * Rules that keep it safe to ship switched off:
 *   - Off unless DINAR_HYBRID_SEARCH=true AND a semantic adapter has been registered. No adapter
 *     ships with the app: embeddings are a separate, owner-approved decision (cost/provider).
 *   - It only REORDERS the lexical candidates the SQL search already admitted. A semantic hit
 *     outside that set is dropped, so market, eligibility, filters, own-listing and contact-first
 *     rules can never be bypassed by a vector neighbour.
 *   - Any adapter error or timeout leaves the lexical order untouched.
 */
let semanticAdapter: VectorIndexAdapter | undefined;

export function setSemanticSearchAdapter(adapter: VectorIndexAdapter | undefined): void {
  semanticAdapter = adapter;
}

export function hybridSearchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_HYBRID_SEARCH === "true" && semanticAdapter !== undefined;
}

/** DINAR_HYBRID_SEARCH_TIMEOUT_MS (100–2000, default 400): the most the stage may add to a search. */
export function hybridTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.DINAR_HYBRID_SEARCH_TIMEOUT_MS);
  return Number.isInteger(value) && value >= 100 && value <= 2000 ? value : 400;
}

export type HybridStageOutcome =
  | { applied: true; order: string[] }
  | { applied: false; reason: "DISABLED" | "NO_QUERY" | "NO_CANDIDATES" | "ADAPTER_FAILED" | "TIMEOUT" };

export async function semanticRerank(input: {
  query: string;
  marketId: string;
  lexicalIds: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<HybridStageOutcome> {
  const adapter = semanticAdapter;
  if (!hybridSearchEnabled(input.env) || !adapter) return { applied: false, reason: "DISABLED" };
  const query = input.query.trim();
  if (!query) return { applied: false, reason: "NO_QUERY" };
  if (input.lexicalIds.length < 2) return { applied: false, reason: "NO_CANDIDATES" };
  const allowed = new Set(input.lexicalIds);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"TIMEOUT">((resolve) => { timer = setTimeout(() => resolve("TIMEOUT"), input.timeoutMs ?? hybridTimeoutMs(input.env)); });
  try {
    const work = (async () => {
      const vector = await adapter.embedQuery(query);
      return adapter.searchNearest({ marketId: input.marketId, vector, limit: Math.min(200, input.lexicalIds.length * 2), candidateIds: input.lexicalIds });
    })();
    const nearest = await Promise.race([work, timeout]);
    if (nearest === "TIMEOUT") return { applied: false, reason: "TIMEOUT" };
    const semantic = nearest
      .filter((item) => allowed.has(item.listingId))
      .map((item, index) => ({ listingId: item.listingId, rank: index + 1 }));
    const lexical = input.lexicalIds.map((listingId, index) => ({ listingId, rank: index + 1 }));
    const order = reciprocalRankFusion(lexical, semantic).map((item) => item.listingId);
    return { applied: true, order };
  } catch {
    return { applied: false, reason: "ADAPTER_FAILED" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
