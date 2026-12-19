/**
 * Services request board (batch 1): a member posts a service need; providers in the market see it
 * without the requester's identity and answer once; only the requester reads every answer; a
 * provider cannot answer their own or a closed request; strangers get 404.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { register, req } = await import("./batch1-helpers");

test("services board: post, browse, answer once, read answers, close", async () => {
  const [requester, plumberA, plumberB, stranger] = await Promise.all(["طالب خدمة", "سباك أ", "سباك ب", "غريب"].map(register));
  const product = await req("/service-requests", "POST", { categoryId: "electronics", title: "أحتاج شاشة", details: "شاشة 24 إنش" }, requester.cookie);
  assert.equal(product.status, 400, "a product category is not a service");

  const created = await req("/service-requests", "POST", { categoryId: "services", title: "أحتاج سباك في خلدا", details: "تسريب تحت المغسلة، أفضّل اليوم", city: "عمان", area: "خلدا", budget: "25" }, requester.cookie);
  assert.equal(created.status, 201, created.text);
  const id = created.data.id;
  assert.equal(created.data.budget, "25.000");

  const board = await req("/service-requests?categoryId=services", "GET", undefined, plumberA.cookie);
  const shown = board.data.find((row: any) => row.id === id);
  assert.ok(shown, board.text);
  assert.deepEqual([shown.mine, shown.responded, shown.responses], [false, false, 0]);
  assert.ok(!JSON.stringify(shown).includes(requester.id), "the board never shows who asked");

  assert.equal((await req(`/service-requests/${id}/responses`, "POST", { message: "أستطيع اليوم" }, requester.cookie)).status, 409, "not your own request");
  const answer = await req(`/service-requests/${id}/responses`, "POST", { message: "أصل خلال ساعة", price: "20" }, plumberA.cookie);
  assert.equal(answer.status, 201, answer.text);
  assert.equal((await req(`/service-requests/${id}/responses`, "POST", { message: "مرة ثانية" }, plumberA.cookie)).status, 409, "one answer per provider");
  assert.equal((await req(`/service-requests/${id}/responses`, "POST", { message: "متاح غدًا صباحًا" }, plumberB.cookie)).status, 201);

  const replies = await req(`/service-requests/${id}/responses`, "GET", undefined, requester.cookie);
  assert.equal(replies.status, 200, replies.text);
  assert.deepEqual(replies.data.replies.map((row: any) => [row.providerName, row.price]), [["سباك أ", "20.000"], ["سباك ب", null]]);
  assert.equal((await req(`/service-requests/${id}/responses`, "GET", undefined, plumberA.cookie)).status, 404, "a provider cannot read the others' answers");
  assert.equal((await req(`/service-requests/${id}/responses`, "GET", undefined, stranger.cookie)).status, 404);
  assert.equal((await req(`/service-requests/${id}/close`, "POST", {}, stranger.cookie)).status, 404);

  const mine = await req("/service-requests/mine", "GET", undefined, requester.cookie);
  assert.equal(mine.data.find((row: any) => row.id === id)?.responses, 2);

  assert.equal((await req(`/service-requests/${id}/close`, "POST", {}, requester.cookie)).data.status, "CLOSED");
  const after = await req("/service-requests", "GET", undefined, stranger.cookie);
  assert.ok(!after.data.some((row: any) => row.id === id), "a closed request leaves the board");
  assert.equal((await req(`/service-requests/${id}/responses`, "POST", { message: "متأخر" }, stranger.cookie)).status, 409);
});
