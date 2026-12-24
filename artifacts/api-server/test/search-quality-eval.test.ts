/**
 * Phase 2 — search quality: a growing Arabic and dialect set scored on the real search tool, plus
 * finding by meaning (DINAR_SEMANTIC_RECALL) and synonyms for connected stores.
 *
 * Add a case to CASES whenever a real request finds the wrong thing. The embedder here is a
 * deterministic double: these tests prove the rules around meaning search (filters, stock, honesty,
 * limits), not the quality of a real embeddings model — that needs a run with the live provider.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, listingEmbeddings, offers, pool } from "@workspace/db";
import { aiToolRegistry, type ToolContext } from "../src/ai/tool-registry";
import { runBuyerSearch } from "../src/ai/buyer-turn";
import { setSemanticSearchAdapter } from "../src/ai/hybrid-search";
import { createListingVectorAdapter, embeddingsConfig, type Embedder } from "../src/ai/semantic-embeddings";
import { createSemanticIndex, nearestByMeaning, quantize, setSemanticRecall } from "../src/ai/semantic-recall";
import { foldSearchText, matchesTokenForms, searchTokenForms } from "../src/connect/partners";
import { marketFor } from "../src/lib/markets";
import { idOf, LISTINGS, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
await seedSearchFixture();
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const context = { market } as unknown as ToolContext;
const find = (query: string, extra: Record<string, unknown> = {}) => aiToolRegistry.searchListings!.execute({ query, ...extra } as never, context);

/** query → a word every relevant title carries, or null when nothing relevant is for sale. */
const CASES: [query: string, relevant: RegExp | null, dialect: string][] = [
  ["سيارة كيا", /كيا/u, "MSA"], ["عربية كيا", /كيا/u, "EG"], ["بدي سيارة تويوتا", /تويوتا|toyota/iu, "LEV"], ["toyota", /تويوتا|toyota/iu, "EN"],
  ["كورولا", /corolla/iu, "MSA"], ["ابي لابتوب", /لابتوب/u, "GULF"], ["محمول للجامعة", /لابتوب/u, "EG"], ["لابتوب ديل", /ديل/u, "MSA"],
  ["ايفون", /[اآ]يفون/u, "MSA"], ["آيفون مستعمل", /[اآ]يفون/u, "MSA"], ["بدي ايفون ١٣", /يفون 13/u, "LEV"], ["جالكسي", /جالكسي|galaxy/iu, "MSA"],
  ["سماعات بلوتوث", /سماعات بلوتوث/u, "MSA"], ["كنبة", /كنب/u, "LEV"], ["ابغى كنب رمادي", /كنب.*رمادي/u, "GULF"], ["صوفا", /كنب/u, "LEV"],
  ["غسالة ملابس", /غسالة/u, "MSA"], ["غسالة صحون", null, "MSA"], ["عايز غساله اوتوماتيك", /غسالة/u, "EG"], ["فستان احمر", /فستان/u, "MSA"], ["قميص اطفال", /قميص أطفال/u, "MSA"],
  ["شقة للايجار", /شقة.*للإيجار/u, "MSA"], ["بيت مع حديقة", /بيت/u, "MSA"], ["فني تكييف", /مكيفات/u, "MSA"], ["محتاج حد ينضف الشقة", /تنظيف/u, "EG"],
  ["ابي سباك", /سباك/u, "GULF"], ["مترجم انجليزي", /مترجمة/u, "MSA"], ["بدي حد ينظفلي البيت", /تنظيف/u, "LEV"], ["مصباح", /مصباح/u, "MSA"],
  ["دراجة هوائية", null, "MSA"], ["طيارة خاصة", null, "MSA"], ["بيانو", null, "MSA"], ["قطة شيرازي", null, "MSA"],
];
const titleOf = (id: string) => LISTINGS[Number(id.slice(3)) - 1]?.title ?? "";

await test("SQ-1 the Arabic set: right results first, honest empties, within the time budget", async () => {
  await find("سيارة"); // warm-up: the first search also builds the search documents
  const timings: number[] = [];
  const misses: string[] = [];
  let reciprocal = 0;
  let precision = 0;
  let withAnswer = 0;
  for (const [query, relevant, dialect] of CASES) {
    const started = performance.now();
    const top = (await find(query)).listings.filter((item) => !item.isSponsored).slice(0, 5).map((item) => item.title);
    timings.push(performance.now() - started);
    if (!relevant) {
      if (top.length) misses.push(`${dialect} «${query}» should be empty, got ${top[0]}`);
      continue;
    }
    withAnswer += 1;
    const rank = top.findIndex((title) => relevant.test(title));
    if (rank < 0) misses.push(`${dialect} «${query}» → ${top[0] ?? "nothing"}`);
    else reciprocal += 1 / (rank + 1);
    precision += top.length ? top.filter((title) => relevant.test(title)).length / top.length : 0;
  }
  timings.sort((a, b) => a - b);
  const at = (share: number) => Math.round(timings[Math.min(timings.length - 1, Math.floor(timings.length * share))]!);
  const report = { cases: CASES.length, hitRate: Number(((CASES.length - misses.length) / CASES.length).toFixed(3)), mrr: Number((reciprocal / withAnswer).toFixed(3)), precisionAt5: Number((precision / withAnswer).toFixed(3)), p50Ms: at(0.5), p95Ms: at(0.95), misses };
  console.log(`SEARCH_QUALITY ${JSON.stringify(report)}`);
  assert.ok(report.hitRate >= 0.95, JSON.stringify(report));
  assert.ok(report.mrr >= 0.9, JSON.stringify(report));
  assert.ok(report.precisionAt5 >= 0.85, JSON.stringify(report));
  assert.ok(report.p95Ms < 1_000, JSON.stringify(report));
});

// ─── Finding by meaning ─────────────────────────────────────────────────────────────────────────────
// Everyday descriptions that share no word with any title; the double maps both to one concept.
const CONCEPTS = [/أجلس|كنب/u, /أنير|مصباح/u, /ورد|مزهرية/u, /أغسل|غسالة/u];
const embed: Embedder = async (texts) => texts.map((text) => {
  const hits = CONCEPTS.map((concept) => (concept.test(text) ? 1 : 0));
  // Any other text gets a direction of its own (by hash), so it is far from everything else.
  const own = [...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 1_009, 7);
  return [...hits, ...Array.from({ length: 1_009 }, (_, i) => (!hits.some(Boolean) && i === own ? 1 : 0))];
});
const recallEnv = { DINAR_HYBRID_SEARCH: "true", DINAR_SEMANTIC_RECALL: "true", DINAR_SEMANTIC_MIN_SCORE: "0.6" };
let embedded = 0;
async function withRecall(run: () => Promise<void>) {
  const adapter = createListingVectorAdapter({ model: "eval-embed", embed: async (texts) => { embedded += texts.length; return embed(texts); } });
  for (let pass = 0; pass < 20; pass += 1) await adapter.sweep();
  const index = createSemanticIndex({ model: "eval-embed" });
  await index.refresh(true);
  const saved = Object.fromEntries(Object.keys(recallEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, recallEnv);
  setSemanticSearchAdapter(adapter);
  setSemanticRecall({ index, embedQuery: (text) => adapter.embedQuery(text) });
  try {
    await run();
  } finally {
    setSemanticSearchAdapter(undefined);
    setSemanticRecall(undefined);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

await test("SQ-2 meaning: off changes nothing; on, a described item is found and called close, not matching", async () => {
  const query = "شيء أجلس عليه بالصالون";
  assert.equal((await find(query)).listings.length, 0, "words alone find nothing");
  await withRecall(async () => {
    const near = await find(query);
    assert.ok(near.listings.length > 0 && near.listings.every((item) => /كنب/u.test(item.title)), near.listings.map((item) => item.title).join("، "));
    assert.equal(near.query.nearMeaning, true);
    assert.ok(near.listings.every((item) => !item.isSponsored), "no paid placement is added");
    // Words that match keep the ordinary result; nothing by meaning is mixed in.
    const exact = await find("غسالة");
    assert.equal(exact.query.nearMeaning, undefined);
    assert.ok(exact.listings.every((item) => /غسالة/u.test(item.title)));
    // Nothing close in meaning: still an honest empty result.
    assert.equal((await find("طيارة خاصة")).listings.length, 0);
    const before = embedded;
    await find(query);
    assert.equal(embedded, before, "a repeated question costs no new embedding");
  });
});

await test("SQ-3 meaning never passes a hard filter, stock, status or market", async () => {
  await withRecall(async () => {
    const query = "شيء أجلس عليه بالصالون";
    const cheap = await find(query, { filters: [{ field: "price", operator: "lte", value: 200 }] });
    assert.deepEqual(cheap.listings.map((item) => item.title), ["كنبة زرقاء ثلاث مقاعد"], "the price limit holds");
    assert.equal((await find(query, { filters: [{ field: "price", operator: "lte", value: 50 }] })).listings.length, 0);
    const refined = await runBuyerSearch(market, { search: query, filters: [], maxPrice: 200, ranking: "DEFAULT" });
    assert.deepEqual(refined.listings.map((item) => item.title), ["كنبة زرقاء ثلاث مقاعد"], "a refinement in the next message keeps the search");
    assert.match(String((refined.query as { buyer?: { message?: string } }).buyer?.message), /أقرب النتائج في المعنى/u);

    const grey = idOf("كنب زاوية رمادي");
    const blue = idOf("كنبة زرقاء ثلاث مقاعد");
    const saved = await db.select().from(offers).where(inArray(offers.id, [grey, blue]));
    try {
      await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, grey));
      await db.update(offers).set({ inventoryMode: "LIMITED", availableQuantity: 1, reservedQuantity: 1 }).where(eq(offers.id, blue));
      const left = (await find(query)).listings.map((item) => item.id);
      assert.ok(!left.includes(grey) && !left.includes(blue), "a paused or fully reserved listing is not suggested");
    } finally {
      for (const row of saved) await db.update(offers).set({ status: row.status, inventoryMode: row.inventoryMode, availableQuantity: row.availableQuantity, reservedQuantity: row.reservedQuantity }).where(eq(offers.id, row.id));
    }
    assert.deepEqual(await nearestByMeaning("KW", query), [], "another market sees nothing");
  });
});

await test("SQ-4 a slow or failing provider leaves the honest empty result", async () => {
  await withRecall(async () => {
    const index = createSemanticIndex({ model: "eval-embed" });
    setSemanticRecall({ index, embedQuery: async () => { throw new Error("DOWN"); } });
    assert.equal((await find("شيء أجلس عليه بالصالون")).listings.length, 0);
    setSemanticRecall({ index, embedQuery: () => new Promise(() => undefined) });
    const started = performance.now();
    assert.deepEqual(await nearestByMeaning("JO", "شيء أجلس عليه", { timeoutMs: 100 }), []);
    assert.ok(performance.now() - started < 1_000);
  });
});

await test("SQ-5 the index: changed vectors are picked up, the size is bounded, 20,000 listings scan fast", async () => {
  const [row] = await db.select().from(listingEmbeddings).where(and(eq(listingEmbeddings.model, "eval-embed"), eq(listingEmbeddings.marketId, "JO"))).limit(1);
  const index = createSemanticIndex({ model: "eval-embed" });
  await index.refresh(true);
  assert.ok(index.size() > 0);
  const flipped = row!.embedding.map((value, position) => (position === 3 || position === 5 ? 5 : value * 0.001));
  await db.update(listingEmbeddings).set({ embedding: flipped, updatedAt: new Date() }).where(eq(listingEmbeddings.listingId, row!.listingId));
  await index.refresh(true);
  assert.equal(index.nearest("JO", flipped, { limit: 1, minScore: 0.9 })[0]?.listingId, row!.listingId);
  const small = createSemanticIndex({ model: "eval-embed", max: 3 });
  await small.refresh(true);
  assert.equal(small.size(), 3);

  // The scan alone, at the default ceiling and 1024 dimensions.
  const vectors = Array.from({ length: 200 }, (_, seed) => quantize(Array.from({ length: 1024 }, (_, i) => Math.sin(seed * 31 + i))));
  const rows = Array.from({ length: 20_000 }, (_, i) => vectors[i % 200]!.slice());
  const target = vectors[7]!;
  const started = performance.now();
  let best = -1;
  for (let i = 0; i < 20_000; i += 1) { const vector = rows[i]!; let dot = 0; for (let k = 0; k < 1024; k += 1) dot += vector[k]! * target[k]!; if (dot > best) best = dot; }
  const scanMs = Math.round(performance.now() - started);
  console.log(`SEMANTIC_SCAN ${JSON.stringify({ listings: 20_000, dimensions: 1024, scanMs, memoryMb: Math.round((20_000 * 1024) / 1_048_576) })}`);
  assert.ok(scanMs < 400, `${scanMs}ms`);
});

await test("SQ-6 Cloudflare is an accepted embeddings gateway, only with its own account and token", () => {
  const env = { DINAR_EMBEDDINGS_ENDPOINT: "CLOUDFLARE", DINAR_EMBEDDINGS_MODEL: "@cf/baai/bge-m3" };
  assert.equal(embeddingsConfig(env), undefined);
  assert.deepEqual(embeddingsConfig({ ...env, DINAR_CLOUDFLARE_AI_API_TOKEN: "t", DINAR_CLOUDFLARE_AI_ACCOUNT_ID: "a".repeat(32) }), { endpoint: "CLOUDFLARE", model: "@cf/baai/bge-m3" });
});

await test("SQ-7 connected stores: synonyms match whole words, the same in JavaScript and PostgreSQL", async () => {
  const cases: [query: string, text: string, expected: boolean][] = [
    ["موبايل", "هاتف سامسونج جديد", true], ["كنبة", "طقم كنب مودرن", true], ["لوجو", "تصميم شعار", true], ["الطاولات", "طاولة خشب", true],
    ["موبايل", "طاولة خشب", false], ["ساعة", "مساعد شخصي", false], ["ايفون 15", "ايفون 13", false],
  ];
  for (const [query, text, expected] of cases) {
    const forms = searchTokenForms(query, true);
    assert.equal(matchesTokenForms(foldSearchText(text), forms), expected, `${query} / ${text}`);
    for (const { stem, pattern } of forms) {
      if (pattern === null) continue;
      const inJs = new RegExp(pattern, "u").test(foldSearchText(text));
      const result = await db.execute(sql`select ${foldSearchText(text)}::text ~ ${pattern}::text as hit`);
      assert.equal((result.rows[0] as { hit: boolean }).hit, inJs, `${stem} / ${text}`);
    }
  }
  assert.deepEqual(searchTokenForms("موبايل", false), [{ stem: "موبايل", pattern: null }], "off: exactly as before");
});

await pool.end();
