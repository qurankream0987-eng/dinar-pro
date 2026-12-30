/** Owner 2026-12-30: an empty search tries a learned rewrite and a spelling fix from the index before the model. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { learnedRewrite, rememberRewrite, rewritable, trigramSimilarity, spellingCorrection } from "../src/ai/zero-token-search";

after(() => pool.end());

test("trigram similarity matches pg_trgm on a misspelt Arabic word", () => {
  assert.ok(Math.abs(trigramSimilarity("لابتب", "لابتوب") - 0.4444) < 0.001, "same as pg_trgm similarity()");
  assert.ok(trigramSimilarity("ثلاجه", "لابتوب") < 0.2);
  assert.equal(trigramSimilarity("سماعه", "سماعه"), 1);
});

test("words with figures are never rewritten or learned", () => {
  assert.equal(rewritable("لابتوب تحت 300"), false);
  assert.equal(rewritable("لابتوب ب٣٠٠"), false);
  rememberRewrite("JO", "جوال تحت 200", "هاتف");
  assert.equal(learnedRewrite("JO", "جوال تحت 200"), undefined);
});

test("a rewrite the model found once is reused in the same market only", () => {
  rememberRewrite("JO", "بدي جزمه رياضه", "حذاء رياضي");
  assert.equal(learnedRewrite("JO", "بدي جزمه رياضه"), "حذاء رياضي");
  assert.equal(learnedRewrite("SA", "بدي جزمه رياضه"), undefined);
  rememberRewrite("JO", "كرسي", "كرسي");
  assert.equal(learnedRewrite("JO", "كرسي"), undefined, "a rewrite equal to the words is not kept");
});

test("an empty market gives no spelling fix", async () => {
  assert.equal(await spellingCorrection("ZZ-EMPTY", "بدي لابتب"), undefined);
});

test("a misspelt item word is corrected from the market's own published listings", async () => {
  const id = `ztest-${Date.now()}`;
  await pool.query(`insert into users (id, display_name, phone_country_code, phone_number, normalized_phone, account_country, active_market_id, password_hash) values ($1,'z','962',$1,$1,'JO','JO','x')`, [id]);
  await pool.query(`insert into offers (id, seller_id, market_id, status, inventory_mode, pricing_mode, unit_price_minor, data) values ($1,$1,'JO','PUBLISHED','UNLIMITED','FIXED',1000,'{}')`, [id]);
  await pool.query(`insert into offer_search_documents (offer_id, search_text, source_revision, text_version) values ($1,'لابتوب ديل مستعمل',1,1)`, [id]);
  try {
    assert.equal(await spellingCorrection("JO", "بدي لابتب"), "بدي لابتوب");
    assert.equal(await spellingCorrection("JO", "بدي لابتوب"), undefined, "a word the index holds is left as it is");
    assert.equal(await spellingCorrection("SA", "بدي لابتب"), undefined, "another market's listings are not read");
  } finally {
    await pool.query(`delete from offers where id = $1`, [id]);
    await pool.query(`delete from users where id = $1`, [id]);
  }
});
