/**
 * The home buttons open a card once; they never lock the chat (owner request 2026-12-24). After
 * «أريد أن أبيع شيئًا» ordinary talk is answered as talk, and the open draft still takes the next
 * real answer.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool } from "@workspace/db";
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



const isSell = (reply: { payloads: any[] }) => reply.payloads.some((p: any) => p?.surface === "SELL");
const newChat = async (cookie: string) => {
  const created = (await req("/ai/conversations", "POST", {}, cookie)).data;
  return (created.id ?? created.conversation?.id) as string;
};

test("SB-1 talk after the sell button is never answered with the sale card", async () => {
  const cookie = await seller("sell button");
  for (const start of ["أريد أن أبيع شيئًا", "أبيع لابتوب ديل مستعمل", "أبيع لابتوب ديل مستعمل بسعر 300 دينار"]) {
    const conv = await newChat(cookie);
    assert.ok(isSell(await turn(cookie, conv, start)), start);
    for (const say of ["كيف حالك", "كيفك", "شو أخبارك", "مرحبا", "شكرا", "أنا تعبان اليوم", "احكيلي نكتة", "مين أنت", "شو رأيك بالطقس", "تمام", "لا خلاص"])
      assert.ok(!isSell(await turn(cookie, conv, say)), `${start} ← ${say}`);
  }
});

test("SB-2 the draft waits: «كمل الإعلان» brings it back as it was, and no talk was written into it", async () => {
  const cookie = await seller("sell button two");
  const conv = await newChat(cookie);
  await turn(cookie, conv, "أريد أن أبيع شيئًا");
  const named = await turn(cookie, conv, "ايفون 13");
  assert.equal(named.payload.draft?.title, "ايفون 13");
  assert.equal(named.payload.draftStep, "description");
  await turn(cookie, conv, "شكرا يعطيك العافية");
  await turn(cookie, conv, "أنا تعبان اليوم كثير من الشغل");
  const resumed = await turn(cookie, conv, "كمل الإعلان");
  assert.equal(resumed.payload.draft?.title, "ايفون 13");
  assert.doesNotMatch(JSON.stringify(resumed.payload.draft), /تعبان|العافية/);
  const described = await turn(cookie, conv, "جهاز نظيف بطاريته 90 ومعه الشاحن الأصلي");
  assert.match(described.payload.draft?.description, /جهاز نظيف/);
});

test("SB-3 the buy and Connect buttons do not hold the chat either", async () => {
  const cookie = await seller("other buttons");
  for (const start of ["أريد أن أشتري شيئًا", "أريد جاسم كونكت"]) {
    const conv = await newChat(cookie);
    await turn(cookie, conv, start);
    for (const say of ["كيف حالك", "كيفك", "شكرا", "احكيلي نكتة", "أنا تعبان اليوم", "لا خلاص"]) {
      const reply = await turn(cookie, conv, say);
      assert.ok(reply.payloads.every((p: any) => p?.surface === "ADVICE"), `${start} ← ${say}`);
    }
  }
});
