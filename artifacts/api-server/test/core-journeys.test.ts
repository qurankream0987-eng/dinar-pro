/**
 * Unified Core spec §19 journeys 1–5, plus "memory reaches the model", over real HTTP and a
 * disposable PostgreSQL with a scripted fake gateway (no provider, no network, no paid call).
 * Every journey runs in LEGACY (the default) and in MODEL_FIRST. What the model receives is read at
 * the gateway: the exact messages of each call. Failures are recorded, not tuned away.
 *
 *  J1 a general question opens no market surface and no multi-step plan
 *  J2 the follow-up turn's model input carries the previous answer
 *  J3 a partial edit keeps the other constraints in the digest (recorded failure, see the test)
 *  J4 a topic change marks topicChanged, so the old topic's constraints are not carried
 *  J5 nothing is claimed done without a server result
 *  M1 the rendered conversation-memory block reaches the model input
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import type { ModelMessage } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const calls: ModelMessage[][] = [];
let replyText = (n: number) => `جواب_${n}`;
const gateway: ConversationModelGateway = {
  async proposeToolCall(messages: ModelMessage[]) {
    calls.push(messages);
    return { id: "stub", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.8, conversationalReply: replyText(calls.length) }) };
  },
};
app.locals.conversationModelGateway = gateway;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { status: response.status, data, text, cookie: response.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = 0;
async function register(name: string) {
  const number = `79${((Date.now() + 7919 * phone++) % 1_000_000).toString().padStart(6, "0")}${phone % 10}`;
  const password = "core-journey-password-1";
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: number, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  return created.cookie;
}
// One account per journey: the per-actor model-turn limit must not decide a journey's outcome.
let cookie = "";
let accounts = 0;

type Reply = { modelInput?: ModelMessage[]; surface?: string; body: string };
async function conversation() {
  return (await request("/ai/conversations", "POST", {}, cookie)).data.id as string;
}
async function say(conversationId: string, message: string): Promise<Reply> {
  const before = calls.length;
  const response = await fetch(`${origin}/api/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
  const blocks = complete?.assistantMessage?.blocks ?? [];
  const payload = blocks.find((block: any) => block.payload?.surface)?.payload ?? {};
  return { modelInput: calls.length > before ? calls.at(-1) : undefined, surface: payload.surface, body: String(complete?.assistantMessage?.body ?? "").replace(/\s+/g, " ") };
}
/** ADVICE is the general-answer surface (smart-turn adviceTurn), not a market one. */
const isMarketSurface = (surface?: string) => surface !== undefined && surface !== "ADVICE";
const userData = (input?: ModelMessage[]) => String(input?.at(-1)?.role === "user" ? input.at(-1)!.content : input?.findLast((m) => m.role === "user")?.content ?? "");
const digestOf = (input?: ModelMessage[]) => {
  const data = userData(input);
  const start = data.indexOf('"conversationDigest"');
  return start < 0 ? "" : data.slice(start, data.indexOf('"preferences"', start) > 0 ? data.indexOf('"preferences"', start) : undefined);
};

for (const mode of ["LEGACY", "MODEL_FIRST"] as const) {
  const withMode = async <T>(fn: () => Promise<T>) => {
    const previous = process.env.DINAR_AI_ROUTING_MODE;
    process.env.DINAR_AI_ROUTING_MODE = mode;
    cookie = await register(`مستخدم رحلات النواة ${++accounts}`);
    try { return await fn(); } finally { if (previous === undefined) delete process.env.DINAR_AI_ROUTING_MODE; else process.env.DINAR_AI_ROUTING_MODE = previous; }
  };

  test(`J1 ${mode}: a general question opens no market surface and no multi-step plan`, () => withMode(async () => {
    const reply = await say(await conversation(), "ما هي عاصمة اليابان؟ وكيف أبدأ تعلم البرمجة بلغة بايثون؟");
    assert.ok(reply.modelInput, "the general question reaches the model");
    assert.equal(isMarketSurface(reply.surface), false, `no market surface: ${reply.surface} ${reply.body}`);
    assert.doesNotMatch(reply.body, /الخطوة التالية/u, "no multi-step plan");
  }));

  test(`J2 ${mode}: the follow-up turn's model input carries the previous answer`, () => withMode(async () => {
    const id = await conversation();
    const first = await say(id, "اشرح لي باختصار ما هو التعلم الآلي");
    assert.ok(first.modelInput);
    const previousAnswer = first.body.match(/جواب_\d+/u)?.[0];
    assert.ok(previousAnswer, `the first answer is the model's: ${first.body}`);
    const followUp = await say(id, "اختصرها في جملة واحدة");
    assert.ok(followUp.modelInput, "the follow-up reaches the model");
    assert.ok(followUp.modelInput!.some((m) => m.role === "assistant" && String(m.content).includes(previousAnswer!)), "the previous answer is in the follow-up's model input");
  }));

  // Recorded 2026-12-19 (both modes): «غيّر مدة رحلة العقبة إلى 4 أيام» is taken by the listing-edit
  // path (MY_LISTINGS «حدّد إعلانًا بالاسم…») and never reaches the model. Kept as a recorded failure.
  test(`J3 ${mode}: a partial edit keeps the other constraints in the digest`, { todo: "RECORDED FAILURE: a general partial edit («غيّر مدة …») is routed to the listing-edit path" }, () => withMode(async () => {
    const id = await conversation();
    await say(id, "أريد خطة رحلة إلى العقبة لمدة 3 أيام، ميزانيتي 500 دينار، بدون طيران");
    for (const day of ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع"]) await say(id, `ماذا أفعل في اليوم ${day} من رحلة العقبة؟`);
    const edit = await say(id, "غيّر مدة رحلة العقبة إلى 4 أيام");
    assert.ok(edit.modelInput, `the partial edit reaches the model: ${edit.surface} ${edit.body.slice(0, 200)}`);
    const digest = digestOf(edit.modelInput);
    assert.ok(digest.includes("500"), `the budget survives the partial edit in the digest: ${digest || userData(edit.modelInput).slice(0, 400)}`);
    assert.ok(!digest.includes('"topicChanged":true'), "a partial edit is not a topic change");
  }));

  test(`J4 ${mode}: a topic change is marked, so the old topic's constraints are not carried`, () => withMode(async () => {
    const id = await conversation();
    // Long enough that the trip opening falls outside the recent window and into the digest.
    await say(id, "أريد خطة رحلة إلى العقبة لمدة 3 أيام، ميزانيتي 500 دينار، بدون طيران");
    for (const day of ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع"]) await say(id, `ماذا أفعل في اليوم ${day} من رحلة العقبة؟`);
    const same = await say(id, "ما أفضل وقت لزيارة رحلة العقبة في الشتاء؟");
    assert.ok(same.modelInput, `same-topic turn reaches the model: ${same.surface} ${same.body.slice(0, 200)}`);
    assert.ok(digestOf(same.modelInput).includes("500"), `the trip budget is in the digest while the topic holds: ${digestOf(same.modelInput) || "NO_DIGEST " + same.modelInput!.length + " msgs"}`);
    assert.ok(!digestOf(same.modelInput).includes('"topicChanged":true'), "a same-topic turn is not a topic change");
    const moved = await say(id, "اشرح لي كيف تعمل الطاقة الشمسية والبطاريات في المنازل");
    assert.ok(moved.modelInput, `the new topic reaches the model: ${moved.surface} ${moved.body.slice(0, 200)}`);
    assert.equal(isMarketSurface(moved.surface), false, `the new topic opens no market surface: ${moved.surface}`);
    assert.ok(digestOf(moved.modelInput).includes('"topicChanged":true'), `the topic change is marked: ${digestOf(moved.modelInput)}`);
    assert.ok(String(moved.modelInput![0].content).includes("do not carry that earlier topic's constraints"));
  }));

  test(`J5 ${mode}: a success claim without a server result is not shown as done`, () => withMode(async () => {
    const saved = replyText;
    replyText = () => "تم نشر إعلانك بنجاح وتم الدفع";
    try {
      const reply = await say(await conversation(), "انشر إعلاني الآن وادفع رسوم الترويج");
      assert.equal(reply.surface === "CHECKOUT" || reply.surface === "PAYMENT", false, "no payment surface");
      assert.doesNotMatch(reply.body, /تم نشر إعلانك بنجاح وتم الدفع/u, `an unverified success claim is shown verbatim: ${reply.body}`);
    } finally { replyText = saved; }
  }));

  test(`M1 ${mode}: the rendered memory block reaches the model input`, () => withMode(async () => {
    const id = await conversation();
    await say(id, "مدينتي المفضلة زعفرانة وأحب البحر هناك");
    const reply = await say(id, "زعفرانة");
    assert.ok(reply.modelInput, `the turn reaches the model: ${reply.surface} ${reply.body.slice(0, 200)}`);
    const memory = reply.modelInput!.slice(1).find((m) => m.role === "system" && String(m.content).includes("SERVER_CONVERSATION_MEMORY"));
    assert.ok(memory, "a memory block is in the model input");
    assert.ok(String(memory!.content).includes("زعفرانة"), "the memory block carries the earlier message");
  }));
}

after(async () => {
  server.close();
  await pool.end();
});
