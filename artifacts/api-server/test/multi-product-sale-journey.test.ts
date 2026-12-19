/**
 * Several products in one message — through the real HTTP conversation (model calls blocked).
 * One message with three priced products opens the first draft and records the batch; cancelling
 * says how many remain; «المنتج التالي» opens the next product's own draft; the last one leaves
 * nothing pending.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.7.${ip++ % 250 + 1}` }, body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body) });
  const text = await r.text(); let data: any; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return {}; } }).find((e: any) => e.type === "complete");
  const sell = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload).find((p: any) => p?.surface === "SELL");
  return { sell, body: String(done?.assistantMessage?.body ?? "") };
}

test("one message with three products → three drafts, one after another", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() + 7919 * ip++) % 1_000_000).padStart(6, "0")}${ip % 10}`;
  const seller = await req("/auth/register", "POST", { displayName: "بائع الدفعة", phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(seller.status, 201, seller.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, seller.cookie);
  const conv = (await req("/ai/conversations", "POST", {}, seller.cookie)).data.id;

  const first = await turn(seller.cookie, conv, "أبي أبيع ساعة يد ب20، حقيبة جلد ب15، حذاء رياضي ب30");
  assert.ok(first.sell, first.body);
  assert.match(first.body, /3 منتجات/u, first.body);
  assert.match(String(first.sell.draft?.title ?? ""), /ساعة/u, JSON.stringify(first.sell.draft));
  assert.equal(first.sell.draft?.unitPrice, "20");

  const cancelled = await turn(seller.cookie, conv, "الغاء");
  assert.equal(cancelled.sell?.draftStep, "cancelled", cancelled.body);
  assert.match(cancelled.body, /بقي 2/u, cancelled.body);

  const second = await turn(seller.cookie, conv, "المنتج التالي");
  assert.match(String(second.sell?.draft?.title ?? ""), /حقيبة/u, second.body);
  assert.equal(second.sell?.draft?.unitPrice, "15");
  assert.match(second.body, /المنتج 2 من 3/u, second.body);
  assert.notEqual(second.sell?.draft?.draftId, first.sell.draft?.draftId);

  await turn(seller.cookie, conv, "الغاء");
  const third = await turn(seller.cookie, conv, "التالي");
  assert.match(String(third.sell?.draft?.title ?? ""), /حذاء/u, third.body);
  const last = await turn(seller.cookie, conv, "الغاء");
  assert.doesNotMatch(last.body, /بقي/u, last.body);
});
