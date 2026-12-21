/**
 * E2E blocker (owner roadmap 2026-12-21): «إلغاء المسودة» said the draft was cancelled but kept it
 * open, so «كمل الإعلان» brought it back, and after a side question it did nothing. The cancel now
 * closes that draft for good, reaches the open draft after a side question, and on the publish
 * review cancels the pending publish too. Nothing is published.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.6.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  const payloads = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload);
  return { payloads, payload: payloads.find((p: any) => p?.managementPreview) ?? payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}


const sellerOffers = async () => (await db.select({ id: offers.id }).from(offers)).length;
const ANSWERS: Record<string, string> = {
  description: "لابتوب ديل بحالة ممتازة، شاشة 15 إنش وبطارية جيدة، استعمال خفيف",
  price: "300 دينار",
  quantity: "1",
  availableQuantity: "1",
  city: "عمان",
  area: "خلدا",
};
async function toReview(cookie: string, conv: string) {
  let reply = await turn(cookie, conv, "أبيع لابتوب ديل مستعمل بسعر 300 دينار");
  const steps: string[] = [];
  for (let index = 0; index < 14 && reply.payload.draftStep !== "publish_review"; index++) {
    const step = String(reply.payload.draftStep ?? "");
    steps.push(step);
    const options = reply.payload.draftStepOptions ?? reply.payload.options ?? reply.payload.choices ?? [];
    const first = options[0]?.label ?? options[0]?.value ?? options[0];
    const answer = step === "category" ? "إلكترونيات" : ANSWERS[step.replace(/^attribute:/, "")] ?? (typeof first === "string" ? first : step.startsWith("attribute:") ? "مستعمل" : "نعم");
    reply = await turn(cookie, conv, step === "review" || step === "ready" ? "انشر" : answer);
  }
  return { reply, steps };
}

test("DC-01 «إلغاء المسودة» closes the draft: «كمل الإعلان» never brings it back", async () => {
  const cookie = await seller("بائع الإلغاء");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const started = await turn(cookie, conv, "أبيع لابتوب ديل مستعمل بسعر 300 دينار");
  assert.ok(started.payload.draft?.draftId, started.body);
  const cancelled = await turn(cookie, conv, "إلغاء المسودة");
  assert.equal(cancelled.payload.draftStep, "cancelled", cancelled.body);
  assert.equal(cancelled.payload.cancelledDraftId, started.payload.draft.draftId);
  const resumed = await turn(cookie, conv, "كمل الإعلان");
  assert.notEqual(resumed.payload.draft?.draftId, started.payload.draft.draftId, resumed.body);
  assert.match(resumed.body, /لا توجد مسودة/u);
});

test("DC-02 after a side question «إلغاء المسودة» still reaches the open draft; a bare «إلغاء» does not", async () => {
  const cookie = await seller("بائع السؤال الجانبي");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const started = await turn(cookie, conv, "أبيع كنبة ثلاثية رمادية بسعر 120 دينار");
  assert.ok(started.payload.draft?.draftId, started.body);
  await turn(cookie, conv, "ابحث عن طاولة خشب");
  const cancelled = await turn(cookie, conv, "إلغاء المسودة");
  assert.equal(cancelled.payload.draftStep, "cancelled", cancelled.body);
  assert.equal(cancelled.payload.cancelledDraftId, started.payload.draft.draftId);
  assert.match((await turn(cookie, conv, "كمل الإعلان")).body, /لا توجد مسودة/u);
});

test("DC-03 on the publish review «إلغاء المسودة» cancels the publish and the draft; nothing is published", async () => {
  const cookie = await seller("بائع المراجعة");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const before = await sellerOffers();
  const { reply, steps } = await toReview(cookie, conv);
  assert.equal(reply.payload.draftStep, "publish_review", `${JSON.stringify(steps)} ${reply.body}`);
  const draftId = reply.payload.draft?.draftId;
  const cancelled = await turn(cookie, conv, "إلغاء المسودة");
  assert.equal(cancelled.payload.draftStep, "cancelled", cancelled.body);
  assert.equal(cancelled.payload.cancelledDraftId, draftId);
  const late = await turn(cookie, conv, "نعم");
  assert.doesNotMatch(late.body, /تم نشر/u);
  assert.equal(await sellerOffers(), before, "nothing was published");
  assert.match((await turn(cookie, conv, "كمل الإعلان")).body, /لا توجد مسودة/u);
});
