/**
 * The memory model call never holds a reply back (owner request 2026-12-24): the reply is sent, and what the
 * model reads from the message is saved after it. The provider is a stub; nothing leaves the machine.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, personalMemories, pool } from "@workspace/db";
import { eq } from "drizzle-orm";

import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

Object.assign(process.env, {
  NODE_ENV: "development",
  // The provider below is a stub on this machine, so the local blocker is off for this suite only.
  BDINAR_BLOCK_MODEL_CALLS: "0",
  DINAR_AI_MODEL_FALLBACK: "true",
  DINAR_AI_PROVIDER: "OPENAI_COMPATIBLE",
  DINAR_AI_BASE_URL: "https://models.example.test/v1",
  DINAR_AI_API_KEY: "test-only",
  DINAR_AI_MODEL: "google/gemma-4-26b-a4b-it",
});
const SLOW_MS = 2500;
let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith("https://models.example.test/")) return realFetch(input, init);
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (!body.tools?.some((tool: any) => tool.function?.name === "personalMemoryCandidates")) return new Response("{}", { status: 503 });
  calls += 1;
  await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
  return Response.json({ id: "x", model: body.model, choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "personalMemoryCandidates", arguments: JSON.stringify({ candidates: [{ kind: "INFERRED_INTERESTS", topic: "كاميرا", evidence: "كاميرا" }] }) } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
}) as typeof fetch;
const { default: app } = await import("../src/app");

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



const conversation = async (cookie: string) => {
  const created = (await req("/ai/conversations", "POST", {}, cookie)).data;
  return (created.id ?? created.conversation?.id) as string;
};
const remembered = async (cookie: string) => {
  const me = (await req("/auth/me", "GET", undefined, cookie)).data.user;
  return db.select().from(personalMemories).where(eq(personalMemories.userId, me.id));
};

test("MA-1 the reply does not wait for the memory call, and the interest is saved after it", async () => {
  const cookie = await seller("memory after reply");
  const conv = await conversation(cookie);
  const started = Date.now();
  const reply = await turn(cookie, conv, "أريد أن أبيع كاميرا");
  const took = Date.now() - started;
  assert.equal(reply.payload.surface, "SELL");
  assert.ok(took < 1400, `reply took ${took} ms`);
  assert.equal((await remembered(cookie)).length, 0);
  await new Promise((resolve) => setTimeout(resolve, SLOW_MS + 700));
  assert.equal(calls, 1);
  assert.ok((await remembered(cookie)).length >= 1, "saved after the reply");
});

test("MA-2 what the fixed rules read needs no model call and is saved before the reply", async () => {
  const cookie = await seller("memory rules");
  const before = calls;
  await turn(cookie, await conversation(cookie), "أحب التصوير");
  assert.ok((await remembered(cookie)).length >= 1);
  assert.equal(calls, before);
});
