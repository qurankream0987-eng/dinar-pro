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
import { eq, inArray } from "drizzle-orm";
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

export function createEndpointEmbedder(env: NodeJS.ProcessEnv = process.env, client?: Pick<OpenAI, "embeddings">): Embedder {
  return async (texts) => {
    if (env.BDINAR_BLOCK_MODEL_CALLS === "1") throw new Error("MODEL_CALLS_BLOCKED");
    const config = embeddingsConfig(env);
    const credentials = config && endpointCredentials(config.endpoint, env);
    if (!config || !credentials) throw new Error("EMBEDDINGS_NOT_CONFIGURED");
    const api = client ?? new OpenAI({ apiKey: credentials.apiKey, baseURL: credentials.baseURL });
    const result = await api.embeddings.create({ model: config.model, input: texts }, { timeout: 5_000, maxRetries: 0 });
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

export function createListingVectorAdapter(input: { model: string; embed: Embedder }): VectorIndexAdapter & { idle(): Promise<void> } {
  const queries = new Map<string, number[]>();
  const inFlight = new Set<string>();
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
  setSemanticSearchAdapter(createListingVectorAdapter({ model: config.model, embed: createEndpointEmbedder(env) }));
  logger.info({ event: "semantic_search_registered", endpoint: config.endpoint, model: config.model }, "semantic search registered");
  return true;
}
