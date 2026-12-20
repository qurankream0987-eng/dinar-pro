/**
 * Step 3 (2026-12-20): the embeddings provider behind hybrid-search.ts. Embeddings come from the
 * owner's OpenRouter or Vercel gateway (DINAR_EMBEDDINGS_ENDPOINT + DINAR_EMBEDDINGS_MODEL, the same
 * key as that gateway): no new provider. It only reorders listings the lexical search already
 * admitted, so it can never surface an out-of-market, unpublished or paid item, and any failure
 * leaves the lexical order unchanged. Listing vectors are stored once per text and model
 * (listing_embeddings) and refreshed in the background; values and keys are never logged.
 */
import { createHash } from "node:crypto";
import OpenAI from "openai";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { db, listingEmbeddings, offers } from "@workspace/db";
import { cosineSimilarity, setSemanticSearchAdapter, type RankedCandidate, type VectorIndexAdapter } from "./hybrid-search";
import { endpointCredentials } from "./model-gateway";
import { redactListingContactText } from "../lib/listing-contact";
import { logger } from "../lib/logger";

/** Embeds texts in order; throws on any provider or shape problem. */
export type Embedder = (texts: string[]) => Promise<number[][]>;

const MODEL_ID = /^[A-Za-z0-9._:/@-]{1,120}$/;
const EMBEDDING_ENDPOINTS = new Set(["OPENROUTER", "VERCEL"]);

export function embeddingsConfig(env: NodeJS.ProcessEnv = process.env): { endpoint: string; model: string } | undefined {
  const endpoint = env.DINAR_EMBEDDINGS_ENDPOINT?.trim().toUpperCase() ?? "";
  const model = env.DINAR_EMBEDDINGS_MODEL?.trim() ?? "";
  if (!EMBEDDING_ENDPOINTS.has(endpoint) || !MODEL_ID.test(model) || !endpointCredentials(endpoint, env)) return undefined;
  return { endpoint, model };
}

/** Validated vectors: finite numbers, one length for the batch, 16–4096 dimensions. */
export function validEmbeddings(data: unknown, count: number): number[][] {
  if (!Array.isArray(data) || data.length !== count) throw new Error("EMBEDDINGS_SHAPE");
  const rows = [...data].sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0)).map((item) => item?.embedding);
  const size = Array.isArray(rows[0]) ? rows[0].length : 0;
  if (size < 16 || size > 4096) throw new Error("EMBEDDINGS_SHAPE");
  for (const row of rows)
    if (!Array.isArray(row) || row.length !== size || !row.every((value) => typeof value === "number" && Number.isFinite(value)))
      throw new Error("EMBEDDINGS_SHAPE");
  return rows as number[][];
}

const boundedInt = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

/** Today's embedding usage (UTC day, this process). Reported, never billed to a user. */
export type EmbeddingUsage = {
  day: string; endpoint: string; model: string; calls: number; texts: number; inputTokens: number;
  estimatedCostUsd: number | null; limitedCalls: number;
};

/**
 * Daily caps and a usage record for every embeddings call. A capped call throws before any request,
 * so search keeps its lexical order. DINAR_EMBEDDINGS_PRICE_PER_MTOK_USD (optional) turns tokens into
 * an estimated cost; without it the cost is reported as unknown, never as zero.
 */
export function createEmbeddingBudget(env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()) {
  const callLimit = boundedInt(env.DINAR_EMBEDDINGS_DAILY_CALL_LIMIT, 2_000, 1, 1_000_000);
  const tokenLimit = boundedInt(env.DINAR_EMBEDDINGS_DAILY_TOKEN_LIMIT, 500_000, 1_000, 1_000_000_000);
  const price = Number(env.DINAR_EMBEDDINGS_PRICE_PER_MTOK_USD);
  const pricePerToken = Number.isFinite(price) && price >= 0 && price <= 100 ? price / 1_000_000 : null;
  const config = embeddingsConfig(env);
  const fresh = (day: string): EmbeddingUsage => ({
    day, endpoint: config?.endpoint ?? "NONE", model: config?.model ?? "NONE", calls: 0, texts: 0, inputTokens: 0,
    estimatedCostUsd: pricePerToken === null ? null : 0, limitedCalls: 0,
  });
  let usage = fresh(now().toISOString().slice(0, 10));
  const today = () => {
    const day = now().toISOString().slice(0, 10);
    if (usage.day !== day) usage = fresh(day);
    return usage;
  };
  return {
    limits: { callLimit, tokenLimit },
    /** Throws EMBEDDINGS_DAILY_LIMIT when today's calls or tokens are spent. */
    admit() {
      const current = today();
      if (current.calls >= callLimit || current.inputTokens >= tokenLimit) {
        current.limitedCalls += 1;
        if (current.limitedCalls === 1) logger.warn({ event: "embedding_daily_limit", ...current, callLimit, tokenLimit }, "embeddings daily limit reached");
        throw new Error("EMBEDDINGS_DAILY_LIMIT");
      }
    },
    record(texts: string[], reportedTokens: number | undefined) {
      const current = today();
      // Without a provider count, about one token per 3 characters (Arabic-heavy text) is assumed.
      const tokens = Number.isInteger(reportedTokens) && reportedTokens! >= 0
        ? reportedTokens!
        : texts.reduce((sum, text) => sum + Math.ceil(text.length / 3), 0);
      current.calls += 1;
      current.texts += texts.length;
      current.inputTokens += tokens;
      if (pricePerToken !== null) current.estimatedCostUsd = Number((current.inputTokens * pricePerToken).toFixed(6));
      logger.info({ event: "embedding_usage", endpoint: current.endpoint, model: current.model, texts: texts.length, inputTokens: tokens,
        tokensEstimated: reportedTokens === undefined, dayCalls: current.calls, dayInputTokens: current.inputTokens, dayEstimatedCostUsd: current.estimatedCostUsd },
        "embeddings call");
    },
    snapshot: (): EmbeddingUsage => ({ ...today() }),
  };
}

export type EmbeddingBudget = ReturnType<typeof createEmbeddingBudget>;
let activeBudget: EmbeddingBudget | undefined;
/** Today's usage and limits for operational reports; undefined while semantic search is off. */
export function embeddingUsageReport(): (EmbeddingUsage & EmbeddingBudget["limits"]) | undefined {
  return activeBudget && { ...activeBudget.snapshot(), ...activeBudget.limits };
}

export function createEndpointEmbedder(
  env: NodeJS.ProcessEnv = process.env,
  client?: Pick<OpenAI, "embeddings">,
  budget: EmbeddingBudget = createEmbeddingBudget(env),
): Embedder {
  return async (texts) => {
    if (env.BDINAR_BLOCK_MODEL_CALLS === "1") throw new Error("MODEL_CALLS_BLOCKED");
    const config = embeddingsConfig(env);
    const credentials = config && endpointCredentials(config.endpoint, env);
    if (!config || !credentials) throw new Error("EMBEDDINGS_NOT_CONFIGURED");
    budget.admit();
    const api = client ?? new OpenAI({ apiKey: credentials.apiKey, baseURL: credentials.baseURL });
    const result = await api.embeddings.create({ model: config.model, input: texts }, { timeout: 5_000, maxRetries: 0 });
    budget.record(texts, result.usage?.prompt_tokens);
    return validEmbeddings(result.data, texts.length);
  };
}

/** The text a listing is embedded from: title, category and the start of the description, contacts redacted. */
export function listingEmbeddingText(data: Record<string, unknown>, marketId: string): string {
  const part = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  return redactListingContactText([part(data.title, 160), part(data.category, 80), part(data.description, 300)].filter(Boolean).join("\n"), marketId);
}

export const embeddingSourceHash = (model: string, text: string) => createHash("sha256").update(`${model}\u0000${text}`).digest("hex");

const QUERY_CACHE_SIZE = 500;
const REFRESH_BATCH = 32;
const MAX_IN_FLIGHT = 64;
const SWEEP_PAGE = 200;

export function createListingVectorAdapter(input: { model: string; embed: Embedder }): VectorIndexAdapter & { idle(): Promise<void>; sweep(): Promise<number> } {
  const queries = new Map<string, number[]>();
  const inFlight = new Set<string>();
  let sweepCursor = "";
  let pending: Promise<void> = Promise.resolve();

  const refresh = (rows: { id: string; marketId: string; text: string; hash: string }[]) => {
    const batch = rows.filter((row) => !inFlight.has(row.id)).slice(0, Math.max(0, Math.min(REFRESH_BATCH, MAX_IN_FLIGHT - inFlight.size)));
    if (!batch.length) return;
    for (const row of batch) inFlight.add(row.id);
    pending = (async () => {
      try {
        const vectors = await input.embed(batch.map((row) => row.text));
        for (const [index, row] of batch.entries()) {
          const vector = vectors[index]!;
          const values = { listingId: row.id, marketId: row.marketId, model: input.model, dimensions: vector.length, embedding: vector, sourceHash: row.hash, updatedAt: new Date() };
          await db.insert(listingEmbeddings).values(values).onConflictDoUpdate({ target: listingEmbeddings.listingId, set: values });
        }
      } catch (error) {
        logger.warn({ event: "semantic_search_refresh_failed", count: batch.length, code: error instanceof Error ? error.message.slice(0, 40) : "UNKNOWN" }, "semantic search refresh failed");
      } finally {
        for (const row of batch) inFlight.delete(row.id);
      }
    })();
  };

  return {
    async embedQuery(text) {
      const key = text.trim().slice(0, 300);
      const cached = queries.get(key);
      if (cached) return cached;
      const [vector] = await input.embed([key]);
      if (queries.size >= QUERY_CACHE_SIZE) queries.delete(queries.keys().next().value!);
      queries.set(key, vector!);
      return vector!;
    },
    async searchNearest({ marketId, vector, limit, candidateIds }) {
      if (!candidateIds?.length) return [];
      const rows = await db
        .select({ id: offers.id, marketId: offers.marketId, data: offers.data, stored: listingEmbeddings })
        .from(offers)
        .leftJoin(listingEmbeddings, eq(listingEmbeddings.listingId, offers.id))
        .where(inArray(offers.id, candidateIds.slice(0, 200)));
      const scored: { listingId: string; score: number }[] = [];
      const stale: { id: string; marketId: string; text: string; hash: string }[] = [];
      for (const row of rows) {
        if (row.marketId !== marketId) continue;
        const text = listingEmbeddingText((row.data ?? {}) as Record<string, unknown>, marketId);
        const hash = embeddingSourceHash(input.model, text);
        if (row.stored && row.stored.sourceHash === hash && row.stored.model === input.model && row.stored.dimensions === vector.length)
          scored.push({ listingId: row.id, score: cosineSimilarity(vector, row.stored.embedding) });
        else if (text) stale.push({ id: row.id, marketId, text, hash });
      }
      // Missing or outdated vectors are embedded after this search; this search ranks what is ready.
      refresh(stale);
      return scored
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((item, index): RankedCandidate => ({ listingId: item.listingId, rank: index + 1, score: item.score }));
    },
    idle: () => pending,
    /**
     * Embeds published listings ahead of search: one page of 200 per call, in id order, wrapping
     * around. New and edited listings are picked up on the next pass; unchanged ones cost nothing.
     * Returns how many listings were sent for embedding.
     */
    async sweep() {
      const rows = await db
        .select({ id: offers.id, marketId: offers.marketId, data: offers.data, stored: listingEmbeddings })
        .from(offers)
        .leftJoin(listingEmbeddings, eq(listingEmbeddings.listingId, offers.id))
        .where(and(eq(offers.status, "PUBLISHED"), gt(offers.id, sweepCursor)))
        .orderBy(asc(offers.id))
        .limit(SWEEP_PAGE);
      sweepCursor = rows.length === SWEEP_PAGE ? rows[rows.length - 1]!.id : "";
      const stale: { id: string; marketId: string; text: string; hash: string }[] = [];
      for (const row of rows) {
        const text = listingEmbeddingText((row.data ?? {}) as Record<string, unknown>, row.marketId);
        const hash = embeddingSourceHash(input.model, text);
        if (text && (!row.stored || row.stored.sourceHash !== hash || row.stored.model !== input.model)) stale.push({ id: row.id, marketId: row.marketId, text, hash });
      }
      const before = inFlight.size;
      refresh(stale);
      const sent = inFlight.size - before;
      await pending;
      return sent;
    },
  };
}

/** Registers the adapter at startup when DINAR_HYBRID_SEARCH=true and the gateway is configured. */
export function registerSemanticSearch(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DINAR_HYBRID_SEARCH !== "true") return false;
  const config = embeddingsConfig(env);
  if (!config) {
    logger.warn({ event: "semantic_search_not_configured" }, "DINAR_HYBRID_SEARCH is on but no embeddings gateway is configured");
    return false;
  }
  const budget = createEmbeddingBudget(env);
  activeBudget = budget;
  const adapter = createListingVectorAdapter({ model: config.model, embed: createEndpointEmbedder(env, undefined, budget) });
  setSemanticSearchAdapter(adapter);
  // New and edited listings get their vector within about a minute, before anyone searches for them.
  const sweepMs = boundedInt(env.DINAR_EMBEDDINGS_SWEEP_SECONDS, 60, 15, 3_600) * 1_000;
  const timer = setInterval(() => {
    adapter.sweep().catch((error) => logger.warn({ event: "semantic_search_sweep_failed", code: error instanceof Error ? error.message.slice(0, 40) : "UNKNOWN" }, "embedding sweep failed"));
  }, sweepMs);
  timer.unref();
  logger.info({ event: "semantic_search_registered", endpoint: config.endpoint, model: config.model }, "semantic search registered");
  return true;
}
