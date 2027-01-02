/**
 * G-09 — provider-swappable web search (MOCK transport only: every provider is a fake fetch; no
 * network, no key, no paid call). Proves selection, request shape, parsing, secret hygiene, the
 * production approval gate and the daily hard stop. Provider response shapes follow each provider's
 * public documentation as known at authoring time; a live call is needed to confirm them (G-AI2).
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, embeddingUsageDaily, pool } from "@workspace/db";
import {
  braveSearchProvider, googleCseSearchProvider, searchConfigurationFromEnv, searxngSearchProvider,
  tavilySearchProvider, withBackupSearch, withDailyLimit,
} from "../src/ai/search-providers";
import { WEB_SEARCH_USAGE } from "../src/lib/daily-allowance";
import { registerSearchProvider, runWebResearch, webSearchEnabled } from "../src/ai/web-research";

after(() => pool.end());
type Call = { url: string; init: RequestInit };
const fake = (body: unknown, status = 200) => {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, impl };
};
const signal = new AbortController().signal;
const SECRET = "sk-test-SECRET-123";

test("G09-1 BRAVE: header key, query, HTML stripped, non-http dropped, limit respected", async () => {
  const { calls, impl } = fake({ web: { results: [
    { url: "https://a.example/x", title: "<strong>جوال</strong> A", description: "وصف &amp; <b>مهم</b>" },
    { url: "javascript:alert(1)", title: "bad", description: "" },
    { url: "https://b.example/y", title: "B", description: "b" },
    { url: "https://c.example/z", title: "C", description: "c" },
  ] } });
  const result = await braveSearchProvider(SECRET, impl).search("أسعار الذهب اليوم", 2, signal);
  assert.deepEqual(result, [{ url: "https://a.example/x", title: "جوال A", snippet: "وصف & مهم" }, { url: "https://b.example/y", title: "B", snippet: "b" }]);
  assert.match(calls[0]!.url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?/);
  assert.equal(new URL(calls[0]!.url).searchParams.get("q"), "أسعار الذهب اليوم");
  assert.equal((calls[0]!.init.headers as Record<string, string>)["X-Subscription-Token"], SECRET);
  assert.ok(!calls[0]!.url.includes(SECRET), "the key is a header, not in the URL");
});

test("G09-2 TAVILY: bearer header, JSON body, results mapped", async () => {
  const { calls, impl } = fake({ results: [{ url: "https://t.example", title: "T", content: "body" }] });
  const result = await tavilySearchProvider(SECRET, impl).search("solar panels cost", 5, signal);
  assert.deepEqual(result, [{ url: "https://t.example", title: "T", snippet: "body" }]);
  assert.equal(calls[0]!.url, "https://api.tavily.com/search");
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, `Bearer ${SECRET}`);
  const sent = JSON.parse(String(calls[0]!.init.body));
  assert.deepEqual([sent.query, sent.max_results, sent.search_depth], ["solar panels cost", 5, "basic"]);
  assert.ok(!String(calls[0]!.init.body).includes(SECRET), "the key is not in the body");
});

test("G09-3 SEARXNG (self-hosted, key-free) and GOOGLE_CSE mapped", async () => {
  const s = fake({ results: [{ url: "https://s.example", title: "S", content: "sx" }] });
  assert.deepEqual(await searxngSearchProvider("https://search.internal.example/", s.impl).search("q x", 3, signal), [{ url: "https://s.example", title: "S", snippet: "sx" }]);
  assert.equal(s.calls[0]!.url, "https://search.internal.example/search?q=q+x&format=json");
  const g = fake({ items: [{ link: "https://g.example", title: "G", snippet: "gs" }] });
  assert.deepEqual(await googleCseSearchProvider(SECRET, "cx1", g.impl).search("q", 20, signal), [{ url: "https://g.example", title: "G", snippet: "gs" }]);
  assert.equal(new URL(g.calls[0]!.url).searchParams.get("num"), "10", "CSE maximum");
});

test("G09-4 errors never carry the URL, key or response body", async () => {
  const bodies: [string, number][] = [[`{"error":"bad key ${SECRET}"}`, 401], ["not json", 200]];
  for (const [body, status] of bodies) {
    const { impl } = fake(body, status);
    const error = await googleCseSearchProvider(SECRET, "cx1", impl).search("q", 3, signal).then(() => undefined, (e: Error) => e);
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /SECRET|googleapis|bad key/);
  }
  const thrown = (async () => { throw new Error(`connect failed https://x/?key=${SECRET}`); }) as unknown as typeof fetch;
  const error = await braveSearchProvider(SECRET, thrown).search("q", 3, signal).then(() => undefined, (e: Error) => e);
  assert.equal(error?.message, "BRAVE search request failed");
});

test("G09-5 selection: OFF by default; each switch, credential and the production approval are required", () => {
  const reason = (env: NodeJS.ProcessEnv) => { const c = searchConfigurationFromEnv(env); return c.status === "READY" ? `READY:${c.provider.name}:${c.dailyLimit}` : c.reason; };
  assert.equal(reason({}), "FLAG_OFF");
  assert.equal(reason({ DINAR_WEB_SEARCH_PROVIDER: "BRAVE", DINAR_BRAVE_SEARCH_API_KEY: SECRET }), "FLAG_OFF");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true" }), "NO_PROVIDER");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "bing" }), "UNKNOWN_PROVIDER");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "BRAVE" }), "MISSING_CREDENTIAL");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "google_cse", DINAR_GOOGLE_CSE_API_KEY: SECRET }), "MISSING_CREDENTIAL", "CSE needs the engine id too");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "tavily", DINAR_TAVILY_API_KEY: SECRET }), "READY:TAVILY:100");
  assert.equal(reason({ DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "BRAVE", DINAR_BRAVE_SEARCH_API_KEY: SECRET, DINAR_WEB_SEARCH_DAILY_LIMIT: "25" }), "READY:BRAVE:25");
  // Production needs the Owner's explicit approval (G-AI2), whatever else is set.
  const prod = { DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "BRAVE", DINAR_BRAVE_SEARCH_API_KEY: SECRET, DINAR_DEPLOYMENT_ENV: "production" };
  assert.equal(reason(prod), "PRODUCTION_NOT_APPROVED");
  assert.equal(reason({ ...prod, DINAR_DEPLOYMENT_ENV: undefined, NODE_ENV: "production" }), "PRODUCTION_NOT_APPROVED");
  assert.equal(reason({ ...prod, DINAR_WEB_SEARCH_PRODUCTION_APPROVED: "true" }), "READY:BRAVE:100");
  // SEARXNG: https anywhere; plain http only for a private instance outside production.
  const sx = { DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "SEARXNG" };
  assert.equal(reason({ ...sx, DINAR_SEARXNG_URL: "http://searx.local:8080" }), "READY:SEARXNG:100");
  assert.equal(reason({ ...sx, DINAR_SEARXNG_URL: "http://searx.local:8080", DINAR_DEPLOYMENT_ENV: "production", DINAR_WEB_SEARCH_PRODUCTION_APPROVED: "true" }), "INVALID_ENDPOINT");
  assert.equal(reason({ ...sx, DINAR_SEARXNG_URL: "not a url" }), "INVALID_ENDPOINT");
  assert.equal(reason({ ...sx, DINAR_SEARXNG_URL: "ftp://x" }), "INVALID_ENDPOINT");
});

test("G09-6 daily hard stop: refuses beyond the limit, resets on the next UTC day, 0 disables", async () => {
  let calls = 0;
  let clock = new Date("2026-12-06T23:59:00Z");
  const inner = { name: "X", search: async () => { calls += 1; return []; } };
  const limited = withDailyLimit(inner, 2, () => clock);
  await limited.search("a", 1, signal);
  await limited.search("b", 1, signal);
  await assert.rejects(limited.search("c", 1, signal), /daily limit/);
  assert.equal(calls, 2, "the provider is not called past the limit");
  clock = new Date("2026-12-07T00:00:01Z");
  await limited.search("d", 1, signal);
  assert.equal(calls, 3);
  await assert.rejects(withDailyLimit(inner, 0).search("e", 1, signal), /daily limit/);
});

test("G09-7 the configured provider is used by runWebResearch only when enabled, and a hard stop answers honestly", async () => {
  const saved = { ...process.env };
  const previous = registerSearchProvider(undefined);
  const realFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = (async (url: string) => {
    if (String(url).startsWith("https://search.test.example/")) { providerCalls += 1; return new Response(JSON.stringify({ results: [] }), { status: 200 }); }
    throw new Error("no other network in this test");
  }) as unknown as typeof fetch;
  await db.delete(embeddingUsageDaily).where(eq(embeddingUsageDaily.endpoint, WEB_SEARCH_USAGE));
  try {
    for (const name of Object.keys(process.env)) if (name.startsWith("DINAR_WEB_SEARCH") || name === "DINAR_SEARXNG_URL") delete process.env[name];
    assert.equal(webSearchEnabled(), false, "OFF by default");
    assert.deepEqual(await runWebResearch({ query: "سعر الذهب" }, { actorId: "a", conversationId: "c", marketId: "JO", turnId: "t" } as any, Date.now() + 2000), { status: "REJECTED", code: "SEARCH_DISABLED" });
    Object.assign(process.env, { DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "SEARXNG", DINAR_SEARXNG_URL: "https://search.test.example", DINAR_WEB_SEARCH_DAILY_LIMIT: "1" });
    assert.equal(webSearchEnabled(), true);
    const first = await runWebResearch({ query: "سعر الذهب" }, { actorId: "a", conversationId: "c", marketId: "JO", turnId: "t" } as any, Date.now() + 2000);
    assert.equal(first.status, "SUCCEEDED");
    const second = await runWebResearch({ query: "سعر الفضة" }, { actorId: "a", conversationId: "c", marketId: "JO", turnId: "t" } as any, Date.now() + 2000);
    assert.deepEqual(second, { status: "FAILED", code: "SEARCH_FAILED" }, "over the daily limit: an honest failure, no provider call");
    assert.equal(providerCalls, 1);
  } finally {
    globalThis.fetch = realFetch;
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    registerSearchProvider(previous);
  }
});

test("G09 CLOUDFLARE: the documented request, results mapped, and the chat's own account, token and gateway", async () => {
  const id = "0123456789abcdef0123456789abcdef";
  const { calls, impl } = fake({ items: [{ url: "https://c.example/a", title: "أ", description: "وصف" }, { url: "ftp://x", title: "no" }], metadata: { latencyMs: 5 } });
  const chat = { DINAR_WEB_SEARCH_ENABLED: "true", DINAR_WEB_SEARCH_PROVIDER: "CLOUDFLARE", DINAR_AI_API_KEY: SECRET, DINAR_AI_GATEWAY_ID: "g1", DINAR_AI_BASE_URL: `https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1` } as NodeJS.ProcessEnv;
  const ready = searchConfigurationFromEnv(chat, impl);
  assert.ok(ready.status === "READY" && ready.provider.name === "CLOUDFLARE");
  assert.deepEqual(await ready.provider.search("أسعار الذهب", 50, signal), [{ url: "https://c.example/a", title: "أ", snippet: "وصف" }]);
  assert.equal(calls[0]!.url, `https://api.cloudflare.com/client/v4/accounts/${id}/ai/websearch/`);
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, `Bearer ${SECRET}`);
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { query: "أسعار الذهب", provider: "linkup", limit: 10, options: { gateway: { id: "g1" } } });
  for (const missing of [{ DINAR_CLOUDFLARE_SEARCH_ENGINE: "other" }, { DINAR_AI_GATEWAY_ID: "" }, { DINAR_AI_API_KEY: "" }, { DINAR_AI_BASE_URL: `https://evil.example/client/v4/accounts/${id}/ai/v1` }])
    assert.deepEqual(searchConfigurationFromEnv({ ...chat, ...missing }, impl), { status: "DISABLED", reason: "MISSING_CREDENTIAL" });
});

test("G09 backup search: asked only when the first fails, is empty or is silent; a cancelled search is not repeated", async () => {
  const hit = (url: string) => [{ url, title: "t", snippet: "" }];
  let second = 0;
  const backup = { name: "B", search: async () => { second += 1; return hit("https://b.example"); } };
  const first = (search: (signal: AbortSignal) => Promise<ReturnType<typeof hit>>) => withBackupSearch({ name: "A", search: (_q, _l, s) => search(s) }, backup, 20);
  const silent = (s: AbortSignal) => new Promise<never>((_, reject) => { const stop = () => reject(new Error("aborted")); if (s.aborted) stop(); else s.addEventListener("abort", stop); });
  const keepAlive = setTimeout(() => undefined, 5_000);
  assert.equal((await first(async () => hit("https://a.example")).search("q", 3, signal))[0]!.url, "https://a.example");
  assert.equal(second, 0);
  for (const way of [async () => { throw new Error("HTTP 403"); }, async () => [], silent])
    assert.equal((await first(way).search("q", 3, signal))[0]!.url, "https://b.example");
  assert.equal(second, 3);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(first(silent).search("q", 3, cancelled.signal));
  clearTimeout(keepAlive);
  assert.equal(second, 3);
});
