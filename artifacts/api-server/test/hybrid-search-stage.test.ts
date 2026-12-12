/**
 * H6 — hybrid ranking stage (AI-05 wired into marketplace search).
 *
 * HS-01..05 exercise the stage itself; HS-06..09 run the real SQL search on the shared search
 * fixture and prove that the stage only reorders what the lexical search admitted, never adds a
 * listing (foreign market, paused, suspended seller), and is a no-op unless switched on with an
 * adapter. No embedding provider is involved: the adapter is a deterministic test double.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { hybridSearchEnabled, semanticRerank, setSemanticSearchAdapter, type VectorIndexAdapter } from "../src/ai/hybrid-search";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
await seedSearchFixture();
const market = await marketFor({ actor: { activeMarketId: "JO" } });

const on = { DINAR_HYBRID_SEARCH: "true" } as NodeJS.ProcessEnv;
const fixed = (ids: string[]): VectorIndexAdapter => ({
  embedQuery: async () => [1, 0],
  searchNearest: async () => ids.map((listingId, index) => ({ listingId, rank: index + 1 })),
});

await test("HS-01 off by default: no switch or no adapter means no reordering", async () => {
  setSemanticSearchAdapter(undefined);
  assert.equal(hybridSearchEnabled(on), false);
  setSemanticSearchAdapter(fixed(["b", "a"]));
  assert.equal(hybridSearchEnabled({} as NodeJS.ProcessEnv), false);
  assert.deepEqual(await semanticRerank({ query: "x", marketId: "JO", lexicalIds: ["a", "b"], env: {} as NodeJS.ProcessEnv }), { applied: false, reason: "DISABLED" });
});

await test("HS-02 semantic agreement lifts a lower lexical hit, and out-of-set neighbours are dropped", async () => {
  setSemanticSearchAdapter(fixed(["foreign", "c", "b"]));
  const outcome = await semanticRerank({ query: "x", marketId: "JO", lexicalIds: ["a", "b", "c"], env: on });
  assert.ok(outcome.applied);
  assert.deepEqual([...outcome.order].sort(), ["a", "b", "c"], "same set, nothing added");
  assert.ok(outcome.order.indexOf("b") < outcome.order.indexOf("a"), "b is in both lists and outranks a lexical-only a");
});

await test("HS-03 an adapter error keeps the lexical order", async () => {
  setSemanticSearchAdapter({ embedQuery: async () => { throw new Error("down"); }, searchNearest: async () => [] });
  assert.deepEqual(await semanticRerank({ query: "x", marketId: "JO", lexicalIds: ["a", "b"], env: on }), { applied: false, reason: "ADAPTER_FAILED" });
});

await test("HS-04 a slow adapter times out instead of delaying search", async () => {
  setSemanticSearchAdapter({ embedQuery: () => new Promise(() => undefined), searchNearest: async () => [] });
  const started = Date.now();
  assert.deepEqual(await semanticRerank({ query: "x", marketId: "JO", lexicalIds: ["a", "b"], env: on, timeoutMs: 50 }), { applied: false, reason: "TIMEOUT" });
  assert.ok(Date.now() - started < 1000);
});

await test("HS-05 nothing to rank: an empty query or a single candidate is left alone", async () => {
  setSemanticSearchAdapter(fixed(["a"]));
  assert.equal((await semanticRerank({ query: "  ", marketId: "JO", lexicalIds: ["a", "b"], env: on })).applied, false);
  assert.equal((await semanticRerank({ query: "x", marketId: "JO", lexicalIds: ["a"], env: on })).applied, false);
});

const search = async () => (await searchMarketplaceListings(market, { search: "سيارة", conversational: true, sponsoredPlacement: false, limit: 50 })).map((row) => row.id);

await test("HS-06 search is unchanged while the stage is off", async () => {
  setSemanticSearchAdapter(fixed([]));
  delete process.env.DINAR_HYBRID_SEARCH;
  const first = await search();
  setSemanticSearchAdapter(undefined);
  assert.deepEqual(await search(), first);
  assert.ok(first.length >= 3, "the fixture query returns several cars");
});

await test("HS-07 switched on, the stage reorders the real lexical result set and keeps it intact", async () => {
  setSemanticSearchAdapter(undefined);
  const lexical = await search();
  setSemanticSearchAdapter(fixed([...lexical].reverse()));
  process.env.DINAR_HYBRID_SEARCH = "true";
  try {
    const hybrid = await search();
    assert.deepEqual([...hybrid].sort(), [...lexical].sort(), "no listing gained or lost");
    assert.notDeepEqual(hybrid, lexical, "the semantic order had an effect");
  } finally { delete process.env.DINAR_HYBRID_SEARCH; }
});

await test("HS-08 a vector neighbour that the lexical search excluded never appears", async () => {
  setSemanticSearchAdapter(undefined);
  const lexical = await search();
  const excluded = [idOf("سيارة كيا ريو موقوفة"), idOf("سيارة من بائع موقوف"), idOf("سيارة مخفية بالإشراف"), "listing-from-another-market"];
  for (const id of excluded) assert.ok(!lexical.includes(id));
  setSemanticSearchAdapter(fixed([...excluded, ...lexical]));
  process.env.DINAR_HYBRID_SEARCH = "true";
  try {
    const hybrid = await search();
    for (const id of excluded) assert.ok(!hybrid.includes(id), `${id} must stay excluded`);
  } finally { delete process.env.DINAR_HYBRID_SEARCH; }
});

await test("HS-09 an explicit sort is never overridden by the stage", async () => {
  setSemanticSearchAdapter(undefined);
  const byPrice = async () => (await searchMarketplaceListings(market, { search: "سيارة", conversational: true, sort: "PRICE_ASC" as any, sponsoredPlacement: false, limit: 50 })).map((row) => row.id);
  const lexical = await byPrice();
  setSemanticSearchAdapter(fixed([...lexical].reverse()));
  process.env.DINAR_HYBRID_SEARCH = "true";
  try { assert.deepEqual(await byPrice(), lexical); } finally { delete process.env.DINAR_HYBRID_SEARCH; }
});

setSemanticSearchAdapter(undefined);
await pool.end();
