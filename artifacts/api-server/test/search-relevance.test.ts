/**
 * Phase 1 — relevance order (DINAR_SEARCH_RELEVANCE). Pure: no database, no model.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderByRelevance, relevanceScore, searchRelevanceEnabled } from "../src/lib/search-relevance";
import { normalizeSearch } from "../src/ai/search-context";

const n = (text: string) => normalizeSearch(text);
const tokens = (text: string) => n(text).split(/\s+/u).filter(Boolean);

test("SR-1 off unless the flag says true", () => {
  assert.equal(searchRelevanceEnabled({}), false);
  assert.equal(searchRelevanceEnabled({ DINAR_SEARCH_RELEVANCE: "false" }), false);
  assert.equal(searchRelevanceEnabled({ DINAR_SEARCH_RELEVANCE: " TRUE " }), true);
});

test("SR-2 a title that names the item beats a newer one that only mentions it inside a word", () => {
  const rows = [
    { id: "newest", title: "حقيبة لابتوبات قديمة" },
    { id: "exact", title: "لابتوب ديل للبرمجة" },
  ];
  const ordered = orderByRelevance(rows, (row) => n(row.title), tokens("لابتوب برمجة"));
  assert.deepEqual(ordered.map((row) => row.id), ["exact", "newest"]);
});

test("SR-3 the asked words in the asked order score higher", () => {
  const asked = tokens("غسالة اوتوماتيك");
  assert.ok(relevanceScore(n("غسالة اوتوماتيك 8 كيلو"), asked) > relevanceScore(n("اوتوماتيك لكل شيء مع غسالة"), asked));
});

test("SR-4 equal scores keep the given newest-first order, and nothing is added or dropped", () => {
  const rows = [{ id: "a", title: "كنب" }, { id: "b", title: "كنب" }, { id: "c", title: "طاولة" }];
  const ordered = orderByRelevance(rows, (row) => n(row.title), tokens("كنب"));
  assert.deepEqual(ordered.map((row) => row.id), ["a", "b", "c"]);
  assert.equal(orderByRelevance([], (row: { title: string }) => row.title, tokens("كنب")).length, 0);
});

test("SR-5 no asked words: every score is zero, so the order is unchanged", () => {
  assert.equal(relevanceScore(n("ايفون 13"), []), 0);
});
