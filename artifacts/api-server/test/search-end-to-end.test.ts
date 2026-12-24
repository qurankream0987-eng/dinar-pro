/**
 * Search from the owner's settings to the answer, with only the providers' HTTP replaced: Cloudflare
 * bge-m3 vectors are made, stored and used to find and order listings, and Brave web search runs
 * under its daily cap. No key, no paid call. The shapes follow the providers' public documentation;
 * the quality of real vectors still needs a run with the live model.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { and, count, eq } from "drizzle-orm";
import { db, embeddingUsageDaily, listingEmbeddings, offers, pool } from "@workspace/db";
import { setSemanticSearchAdapter } from "../src/ai/hybrid-search";
import { recentWebSearchUsage, withDailyLimit, withShortCache } from "../src/ai/search-providers";
import { databaseAllowance, WEB_SEARCH_USAGE } from "../src/lib/daily-allowance";
import { recentEmbeddingUsage, registerSemanticSearch } from "../src/ai/semantic-embeddings";
import { setSemanticRecall } from "../src/ai/semantic-recall";
import { aiToolRegistry, type ToolContext } from "../src/ai/tool-registry";
import { registerSearchProvider, runWebResearch } from "../src/ai/web-research";
import { marketFor } from "../src/lib/markets";
import { seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
await seedSearchFixture();
await db.delete(embeddingUsageDaily);
await db.delete(listingEmbeddings);
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const context = { market } as unknown as ToolContext;
const find = (query: string) => aiToolRegistry.searchListings!.execute({ query } as never, context);
const until = async (ready: () => Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ready()); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
};

const ACCOUNT = "a".repeat(32);
const CONCEPTS = [/أجلس|كنب/u, /تويوتا|toyota/iu];
const vector = (text: string) => {
  const hits = CONCEPTS.map((concept) => (concept.test(text) ? 1 : 0));
  const own = [...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 1_022, 7);
  return [...hits, ...Array.from({ length: 1_022 }, (_, i) => (!hits.some(Boolean) && i === own ? 1 : 0))];
};
const embedCalls: { url: string; auth: string | null; body: { model: string; input: string[]; encoding_format?: string } }[] = [];
const braveCalls: { url: URL; key: string | null }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init?.headers);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  if (url.hostname === "api.cloudflare.com") {
    const body = JSON.parse(String(init?.body));
    embedCalls.push({ url: url.href, auth: headers.get("authorization"), body });
    // Plain numbers whatever format is asked for, as Workers AI answers.
    return json({ object: "list", model: body.model, data: body.input.map((text: string, index: number) => ({ object: "embedding", index, embedding: vector(text) })), usage: { prompt_tokens: 5, total_tokens: 5 } });
  }
  if (url.hostname === "api.search.brave.com") {
    braveCalls.push({ url, key: headers.get("x-subscription-token") });
    return json({ web: { results: [] } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const SETTINGS = {
  DINAR_HYBRID_SEARCH: "true", DINAR_SEMANTIC_RECALL: "true", DINAR_SEMANTIC_MIN_SCORE: "0.6", DINAR_HYBRID_SEARCH_TIMEOUT_MS: "1000",
  DINAR_EMBEDDINGS_ENDPOINT: "CLOUDFLARE", DINAR_CLOUDFLARE_AI_API_TOKEN: "test-token", DINAR_CLOUDFLARE_AI_ACCOUNT_ID: ACCOUNT,
};

await test("SX-1 Cloudflare: from the settings alone, listings get vectors and are found by meaning", async () => {
  assert.equal((await find("شيء أجلس عليه بالصالون")).listings.length, 0, "off: words alone find nothing");
  delete process.env.BDINAR_BLOCK_MODEL_CALLS;
  delete process.env.DINAR_EMBEDDINGS_MODEL;
  Object.assign(process.env, SETTINGS);
  mock.timers.enable({ apis: ["setInterval"] });
  assert.equal(registerSemanticSearch(), true);
  const [{ total }] = await db.select({ total: count() }).from(offers).where(eq(offers.status, "PUBLISHED")) as [{ total: number }];
  const stored = async () => (await db.select({ n: count() }).from(listingEmbeddings))[0]!.n;
  for (let pass = 0; pass < 20 && (await stored()) < total; pass += 1) {
    const before = await stored();
    mock.timers.tick(60_000);
    await until(async () => (await stored()) > before);
  }
  mock.timers.reset();
  assert.equal(await stored(), total, "every published listing has a vector");
  assert.equal(embedCalls[0]!.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/embeddings`);
  assert.equal(embedCalls[0]!.auth, "Bearer test-token");
  assert.equal(embedCalls[0]!.body.model, "@cf/baai/bge-m3", "the default model");
  assert.equal(embedCalls[0]!.body.encoding_format, "float");
  const [row] = await db.select().from(listingEmbeddings).limit(1);
  assert.equal(row!.dimensions, 1_024, "the numbers are stored as sent, not decoded as base64");

  // The in-memory index was read at registration, before any vector existed; registering again is a restart.
  mock.timers.enable({ apis: ["setInterval"] });
  registerSemanticSearch();
  mock.timers.reset();
  let near = await find("شيء أجلس عليه بالصالون");
  for (let i = 0; i < 20 && !near.listings.length; i += 1) near = await find("شيء أجلس عليه بالصالون");
  assert.ok(near.listings.length > 0 && near.listings.every((item) => /كنب/u.test(item.title)));
  assert.equal(near.query.nearMeaning, true, "shown as close, not as matching");
  assert.ok((await find("تويوتا")).listings.every((item) => /تويوتا|toyota/iu.test(item.title)));
  const [usage] = await recentEmbeddingUsage(1);
  assert.deepEqual([usage!.endpoint, usage!.calls], ["CLOUDFLARE", embedCalls.length], "every call is counted");
});

await test("SX-2 Brave: Arabic, strict safe search, a repeated question is free, and the daily cap survives a restart", async () => {
  Object.assign(process.env, { DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "BRAVE", DINAR_BRAVE_SEARCH_API_KEY: "test-key", DINAR_WEB_SEARCH_DAILY_LIMIT: "2" });
  const previous = registerSearchProvider(undefined);
  const ask = (query: string) => runWebResearch({ query }, { actorId: "a", conversationId: "c", marketId: "JO", turnId: "t" } as never, Date.now() + 4_000);
  try {
    assert.equal((await ask("سعر الذهب اليوم")).status, "SUCCEEDED");
    assert.equal(braveCalls[0]!.key, "test-key");
    assert.deepEqual(["q", "search_lang", "safesearch"].map((name) => braveCalls[0]!.url.searchParams.get(name)), ["سعر الذهب اليوم", "ar", "strict"]);
    assert.equal((await ask("best phone 2026")).status, "SUCCEEDED");
    assert.equal(braveCalls[1]!.url.searchParams.get("search_lang"), null);
    // A changed setting rebuilds the provider with an empty in-process count, as a restart does.
    process.env.DINAR_DEPLOYMENT_ENV = "staging";
    assert.deepEqual(await ask("سعر الفضة اليوم"), { status: "FAILED", code: "SEARCH_FAILED" });
    assert.equal(braveCalls.length, 2, "nothing is sent past the cap");
    assert.deepEqual((await recentWebSearchUsage(1)).map(({ provider, searches, refused }) => ({ provider, searches, refused })), [{ provider: "BRAVE", searches: 2, refused: 1 }]);
    assert.ok((await recentEmbeddingUsage(1)).every((item) => item.endpoint !== WEB_SEARCH_USAGE), "web searches are not reported as embeddings");
  } finally {
    registerSearchProvider(previous);
  }
});

await test("SX-3 the cap: parallel requests cannot pass it; an unreadable count falls back to this process's own", async () => {
  const day = "2026-01-02";
  const taken = await Promise.all(Array.from({ length: 12 }, () => databaseAllowance("TEST", "RACE", 1, 5, day)));
  assert.equal(taken.filter(Boolean).length, 5);
  assert.equal(await databaseAllowance("TEST", "RACE", 1, 0, day), false);
  const [row] = await db.select().from(embeddingUsageDaily).where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.model, "RACE")));
  assert.deepEqual([row!.calls, row!.limitedCalls], [5, 7]);

  let calls = 0;
  const inner = { name: "X", search: async () => { calls += 1; return [{ url: "https://a.example", title: "a", snippet: "" }]; } };
  const signal = new AbortController().signal;
  const broken = withDailyLimit(inner, 1, undefined, async () => { throw new Error("db down"); });
  await broken.search("a", 1, signal);
  await assert.rejects(broken.search("b", 1, signal), /daily limit/);
  let clock = 0;
  const cached = withShortCache(inner, () => clock);
  calls = 0;
  await cached.search("Gold  price", 1, signal);
  await cached.search("gold price", 1, signal);
  assert.equal(calls, 1);
  clock = 11 * 60_000;
  await cached.search("gold price", 1, signal);
  assert.equal(calls, 2, "after ten minutes the question is asked again");
});

globalThis.fetch = realFetch;
setSemanticSearchAdapter(undefined);
setSemanticRecall(undefined);
await pool.end();
