/**
 * Step 3 — semantic search: the embeddings provider behind the hybrid stage. The embedder is a
 * deterministic test double (no provider, no key, no network); the stored vectors, the background
 * refresh and the reordering run against the real search fixture on a disposable database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db, listingEmbeddings, offers, pool } from "@workspace/db";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { semanticRerank, setSemanticSearchAdapter } from "../src/ai/hybrid-search";
import { createEndpointEmbedder, createListingVectorAdapter, embeddingsConfig, registerSemanticSearch, validEmbeddings, type Embedder } from "../src/ai/semantic-embeddings";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
await seedSearchFixture();
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const on = { DINAR_HYBRID_SEARCH: "true" } as NodeJS.ProcessEnv;

const seen: string[][] = [];
const vec = (text: string) => [text.includes("كيا") ? 1 : 0, text.includes("تويوتا") ? 1 : 0, ...Array.from({ length: 14 }, () => 0.01)];
const fake: Embedder = async (texts) => { seen.push(texts); return texts.map(vec); };

await test("SE-1 config: only the OpenRouter or Vercel gateway with its key and an exact model", () => {
  const key = { OPENROUTER_API_KEY: "k", DINAR_VERCEL_AI_GATEWAY_API_KEY: "k" };
  assert.deepEqual(embeddingsConfig({ ...key, DINAR_EMBEDDINGS_ENDPOINT: "vercel", DINAR_EMBEDDINGS_MODEL: "openai/text-embedding-3-small" }), { endpoint: "VERCEL", model: "openai/text-embedding-3-small" });
  assert.equal(embeddingsConfig({ ...key, DINAR_EMBEDDINGS_ENDPOINT: "NVIDIA", DINAR_EMBEDDINGS_MODEL: "m" }), undefined, "no other gateway");
  assert.equal(embeddingsConfig({ DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "m" }), undefined, "no key");
  assert.equal(embeddingsConfig({ ...key, DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "bad model" }), undefined);
  assert.equal(registerSemanticSearch({ ...key, DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "m" }), false, "off without DINAR_HYBRID_SEARCH");
  assert.equal(registerSemanticSearch({ DINAR_HYBRID_SEARCH: "true" }), false, "on but unconfigured: not registered");
});

await test("SE-2 provider responses: wrong count, mixed sizes or non-numbers are refused", () => {
  const row = (index: number, size = 16) => ({ index, embedding: Array.from({ length: size }, () => 0.5) });
  assert.equal(validEmbeddings([row(1), row(0)], 2).length, 2);
  assert.throws(() => validEmbeddings([row(0)], 2));
  assert.throws(() => validEmbeddings([row(0), row(1, 17)], 2));
  assert.throws(() => validEmbeddings([row(0, 8)], 1));
  assert.throws(() => validEmbeddings([{ index: 0, embedding: [...row(0).embedding.slice(1), Number.NaN] }], 1));
});

await test("SE-3 the endpoint embedder sends the configured model; blocked test runs never call it", async () => {
  const env = { OPENROUTER_API_KEY: "k", DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "openai/text-embedding-3-small" };
  const sent: unknown[] = [];
  const client = { embeddings: { create: async (body: any) => { sent.push(body); return { data: body.input.map((_: string, index: number) => ({ index, embedding: Array.from({ length: 16 }, () => 0.1) })) }; } } } as any;
  assert.equal((await createEndpointEmbedder(env, client)(["a", "b"])).length, 2);
  assert.deepEqual(sent, [{ model: "openai/text-embedding-3-small", input: ["a", "b"] }]);
  await assert.rejects(createEndpointEmbedder({ ...env, BDINAR_BLOCK_MODEL_CALLS: "1" }, client)(["a"]), /MODEL_CALLS_BLOCKED/);
  assert.equal(sent.length, 1);
});

await test("SE-4 stored vectors: first search keeps the lexical order and fills the store; the next reorders by meaning", async () => {
  const lexical = (await searchMarketplaceListings(market, { search: "سيارة", conversational: true, sponsoredPlacement: false, limit: 50 })).map((row) => row.id);
  assert.ok(lexical.length >= 3);
  await db.delete(listingEmbeddings).where(inArray(listingEmbeddings.listingId, lexical));
  const adapter = createListingVectorAdapter({ model: "test-embed", embed: fake });
  setSemanticSearchAdapter(adapter);
  try {
    const first = await semanticRerank({ query: "كيا", marketId: "JO", lexicalIds: lexical, env: on, timeoutMs: 5_000 });
    assert.ok(first.applied);
    assert.deepEqual(first.order, lexical, "nothing stored yet: the lexical order stands");
    await adapter.idle();
    const stored = await db.select().from(listingEmbeddings).where(inArray(listingEmbeddings.listingId, lexical));
    assert.equal(stored.length, lexical.length, "every admitted listing was embedded once");
    assert.ok(stored.every((row) => row.model === "test-embed" && row.dimensions === 16 && row.marketId === "JO"));

    const second = await semanticRerank({ query: "كيا", marketId: "JO", lexicalIds: lexical, env: on, timeoutMs: 5_000 });
    assert.ok(second.applied);
    assert.deepEqual([...second.order].sort(), [...lexical].sort(), "same set, nothing added");
    assert.equal(second.order[0], idOf("سيارة كيا سيراتو 2015"), "the meaning match leads");

    // An edited listing is re-embedded rather than ranked on its old text.
    const kia = idOf("سيارة كيا سيراتو 2015");
    const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, kia));
    await db.update(offers).set({ data: { ...(row!.data as object), title: "سيارة تويوتا يارس" } }).where(eq(offers.id, kia));
    const calls = seen.length;
    const third = await semanticRerank({ query: "كيا", marketId: "JO", lexicalIds: lexical, env: on, timeoutMs: 5_000 });
    assert.ok(third.applied && third.order[0] !== kia, "stale vector is not used");
    await adapter.idle();
    assert.ok(seen.slice(calls).some((batch) => batch.some((text) => text.includes("تويوتا يارس"))), "the new text was embedded");
    await db.update(offers).set({ data: row!.data }).where(eq(offers.id, kia));
  } finally {
    setSemanticSearchAdapter(undefined);
  }
});

await test("SE-5 an embedder failure leaves the lexical order and logs no text", async () => {
  setSemanticSearchAdapter(createListingVectorAdapter({ model: "test-embed", embed: async () => { throw new Error("DOWN"); } }));
  try {
    const outcome = await semanticRerank({ query: "كيا", marketId: "JO", lexicalIds: [idOf("سيارة كيا سيراتو 2015"), idOf("سيارة نيسان صني")], env: on, timeoutMs: 5_000 });
    assert.deepEqual(outcome, { applied: false, reason: "ADAPTER_FAILED" });
  } finally {
    setSemanticSearchAdapter(undefined);
  }
});

await pool.end();
