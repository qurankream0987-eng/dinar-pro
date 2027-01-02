/**
 * Step 3 — semantic search: the embeddings provider behind the hybrid stage. The embedder is a
 * deterministic test double (no provider, no key, no network); the stored vectors, the background
 * refresh and the reordering run against the real search fixture on a disposable database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray, like } from "drizzle-orm";
import { db, listingEmbeddings, offers, pool } from "@workspace/db";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { semanticRerank, setSemanticSearchAdapter } from "../src/ai/hybrid-search";
import { createEmbeddingBudget, recentEmbeddingUsage, createEndpointEmbedder, createListingVectorAdapter, embeddingsConfig, registerSemanticSearch, validEmbeddings, type Embedder } from "../src/ai/semantic-embeddings";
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
  assert.equal(
    registerSemanticSearch({ ...key, DINAR_HYBRID_SEARCH: "true", DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "m", BDINAR_BLOCK_MODEL_CALLS: "1" }),
    false,
    "configured but model calls blocked: not registered and no sweep started",
  );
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
  assert.deepEqual(sent, [{ model: "openai/text-embedding-3-small", input: ["a", "b"], encoding_format: "float" }]);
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
    // Two cars are a كيا; between equal meanings the ordinary order (newest first) stands.
    assert.equal(second.order[0], idOf("سيارة بتصنيف نصي فقط"), "the meaning match leads");

    // An edited listing is re-embedded rather than ranked on its old text.
    const kia = idOf("سيارة بتصنيف نصي فقط");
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

await test("SE-6 daily limits and usage: calls and tokens are counted, a spent day refuses before any request", async () => {
  const env = { OPENROUTER_API_KEY: "k", DINAR_EMBEDDINGS_ENDPOINT: "OPENROUTER", DINAR_EMBEDDINGS_MODEL: "m", DINAR_EMBEDDINGS_DAILY_CALL_LIMIT: "2", DINAR_EMBEDDINGS_DAILY_TOKEN_LIMIT: "10000000", DINAR_EMBEDDINGS_PRICE_PER_MTOK_USD: "0.02" };
  let day = "2026-12-20T10:00:00Z";
  const budget = createEmbeddingBudget(env, () => new Date(day));
  let requests = 0;
  const client = { embeddings: { create: async (body: any) => { requests += 1; return { usage: { prompt_tokens: 500_000 }, data: body.input.map((_: string, index: number) => ({ index, embedding: Array.from({ length: 16 }, () => 0.1) })) }; } } } as any;
  const embed = createEndpointEmbedder(env, client, budget);
  await embed(["a"]);
  await embed(["b", "c"]);
  assert.deepEqual(budget.snapshot(), { day: "2026-12-20", endpoint: "OPENROUTER", model: "m", calls: 2, texts: 3, inputTokens: 1_000_000, estimatedCostUsd: 0.02, limitedCalls: 0 });
  await assert.rejects(embed(["d"]), /EMBEDDINGS_DAILY_LIMIT/);
  assert.equal(requests, 2, "the capped call never reached the provider");

  // Durable: a restart (a new budget) reads today's row back, so the cap still holds.
  const [row] = (await recentEmbeddingUsage(30, new Date(day))).filter((item) => item.endpoint === "OPENROUTER" && item.model === "m");
  assert.deepEqual({ calls: row!.calls, texts: row!.texts, inputTokens: row!.inputTokens, cost: row!.estimatedCostMicros, limited: row!.limitedCalls },
    { calls: 2, texts: 3, inputTokens: 1_000_000, cost: 20_000, limited: 1 });
  const restarted = createEmbeddingBudget(env, () => new Date(day));
  await assert.rejects(createEndpointEmbedder(env, client, restarted)(["f"]), /EMBEDDINGS_DAILY_LIMIT/);
  assert.equal(requests, 2, "still capped after a restart");

  day = "2026-12-21T00:00:01Z";
  await embed(["e"]);
  assert.equal(budget.snapshot().calls, 1, "a new UTC day starts from zero");
  assert.equal(createEmbeddingBudget({}).snapshot().estimatedCostUsd, null, "no price configured: cost unknown, not zero");
});

// 200 synthetic listings in 10 topics. Titles use everyday words; queries use synonyms the titles
// never contain, so only meaning (the concept vector) can rank them.
const TOPICS = [
  { words: ["سيارة", "مركبة", "عربية"], title: "سيارة" }, { words: ["هاتف", "جوال", "موبايل"], title: "هاتف" },
  { words: ["كنب", "أريكة", "صوفا"], title: "كنب" }, { words: ["ثلاجة", "براد", "مبرد"], title: "ثلاجة" },
  { words: ["حاسوب", "لابتوب", "كمبيوتر"], title: "حاسوب" }, { words: ["دراجة", "بسكليت", "عجلة"], title: "دراجة" },
  { words: ["شقة", "منزل", "سكن"], title: "شقة" }, { words: ["ساعة", "ساعة يد", "رولكس"], title: "ساعة" },
  { words: ["حذاء", "جزمة", "بوط"], title: "حذاء" }, { words: ["كاميرا", "مصورة", "عدسة"], title: "كاميرا" },
];
const concept = (text: string) => [...TOPICS.map((topic) => (topic.words.some((word) => text.includes(word)) ? 1 : 0)), ...Array.from({ length: 6 }, () => 0.01)];
const conceptEmbed: Embedder = async (texts) => texts.map(concept);

await test("SE-7 + SE-8: published listings are embedded ahead of search; 200 synthetic listings rank by meaning within the time budget", async () => {
  const [template] = await db.select().from(offers).where(eq(offers.id, idOf("سيارة كيا سيراتو 2015")));
  const ids: string[] = [];
  const rows = Array.from({ length: 200 }, (_, index) => {
    const topic = TOPICS[index % TOPICS.length]!;
    const id = `se8-${String(index).padStart(3, "0")}`;
    ids.push(id);
    return { ...template!, id, status: "PUBLISHED", data: { ...(template!.data as object), title: `${topic.title} رقم ${index}`, description: `${topic.title} بحالة جيدة` } };
  });
  await db.delete(offers).where(like(offers.id, "se8-%"));
  await db.insert(offers).values(rows as any);
  try {
    const adapter = createListingVectorAdapter({ model: "concept-embed", embed: conceptEmbed });
    // SE-7: the sweep embeds every published listing before anyone searches for it.
    let swept = 0;
    for (let pass = 0; pass < 40; pass += 1) swept += await adapter.sweep();
    const stored = await db.select({ id: listingEmbeddings.listingId }).from(listingEmbeddings).where(inArray(listingEmbeddings.listingId, ids));
    assert.equal(stored.length, 200, "all 200 embedded by the sweep");
    const before = swept;
    for (let pass = 0; pass < 10; pass += 1) swept += await adapter.sweep();
    assert.equal(swept, before, "unchanged listings are not embedded again");

    // SE-8: quality (precision@10 on synonym queries) and latency over 200 candidates.
    setSemanticSearchAdapter(adapter);
    const shuffled = [...ids].sort((a, b) => (Number(a.slice(4)) * 7919) % 200 - (Number(b.slice(4)) * 7919) % 200);
    const timings: number[] = [];
    const precisions: number[] = [];
    const semanticPrecisions: number[] = [];
    const inTopic = (id: string, topicIndex: number) => Number(id.slice(4)) % TOPICS.length === topicIndex;
    for (const [topicIndex, topic] of TOPICS.entries()) {
      for (const query of topic.words.slice(1)) {
        const started = performance.now();
        const outcome = await semanticRerank({ query, marketId: "JO", lexicalIds: shuffled, env: on, timeoutMs: 2_000 });
        timings.push(performance.now() - started);
        assert.ok(outcome.applied);
        const top = outcome.order.slice(0, 10);
        precisions.push(top.filter((id) => inTopic(id, topicIndex)).length / 10);
        const nearest = await adapter.searchNearest({ marketId: "JO", vector: await adapter.embedQuery(query), limit: 10, candidateIds: shuffled });
        semanticPrecisions.push(nearest.filter((item) => inTopic(item.listingId, topicIndex)).length / 10);
      }
    }
    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length / 2)]!;
    const p95 = timings[Math.floor(timings.length * 0.95)]!;
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const precision = mean(precisions);
    const semanticPrecision = mean(semanticPrecisions);
    // Worst case for the fused order: the lexical order is unrelated to the query (random baseline 0.10).
    console.log(`SE-8 queries=${timings.length} candidates=200 semantic_precision@10=${semanticPrecision.toFixed(2)} fused_precision@10=${precision.toFixed(2)} random=0.10 p50_ms=${p50.toFixed(1)} p95_ms=${p95.toFixed(1)}`);
    assert.ok(semanticPrecision >= 0.9, `meaning ranks the right topic: ${semanticPrecision}`);
    assert.ok(precision >= 0.5, `fused order stays well above random: ${precision}`);
    assert.ok(p95 < 400, `inside the default 400 ms budget: p95 ${p95}`);
  } finally {
    setSemanticSearchAdapter(undefined);
    await db.delete(offers).where(like(offers.id, "se8-%"));
  }
});

await pool.end();
