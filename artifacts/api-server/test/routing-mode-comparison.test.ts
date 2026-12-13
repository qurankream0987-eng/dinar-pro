/**
 * Routing comparison harness (owner decision 04/12: compare LEGACY with the model-led modes before
 * any switch). Plays one fixed Arabic corpus through the real runtime twice, as LEGACY and as
 * MODEL_FIRST, on a disposable database, and records per turn: the answer kind, the model calls,
 * and the wall time. SHADOW is LEGACY for the user (routing-mode.ts), so its user-facing numbers
 * are LEGACY's; MODEL_FIRST is what SHADOW is meant to preview.
 *
 * Scripted gateway (no provider, no outbound): it answers as a competent model would (a canonical
 * request for the platform's own tasks), with a fixed simulated latency. So the numbers here are
 * the ORCHESTRATION cost of each mode — how many model calls a mode makes and which turns it sends
 * to the model — not language quality or real Gemma latency, which need a live run.
 * DINAR_ROUTING_REPORT_OUT: optional JSON report path (outside the repository).
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers, orders, pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = randomUUID().slice(0, 6);

type Plan = (last: string) => Record<string, unknown> | undefined;
let plan: Plan = () => undefined;
let modelCalls = 0;
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/routing-comparison" },
  async proposeToolCall(messages) {
    modelCalls++;
    await new Promise((resolve) => setTimeout(resolve, SIMULATED_MODEL_LATENCY_MS));
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    const extra = plan(last) ?? {};
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل.", ...extra }), usage: { inputTokens: 100, outputTokens: 20 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.119.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_680_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Rc-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `Route ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
type Turn = { body: string; type: string; payload: any; modelCalls: number };
async function say(actor: Actor, conversationId: string, message: string): Promise<Turn> {
  const before = modelCalls;
  const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ message }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const block = (done.assistantMessage.blocks ?? [])[0] ?? {};
  return { body: String(done.assistantMessage.body), type: String(block.type ?? "TEXT"), payload: block.payload ?? {}, modelCalls: modelCalls - before };
}
const conversation = async (actor: Actor) => (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
async function publish(seller: Actor, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة للاختبار`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "جديد" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

const SIMULATED_MODEL_LATENCY_MS = 0;
type Case = { id: string; text: string; expect: string; model?: Record<string, unknown> };
const CORPUS: Case[] = [
  { id: "search-plain", text: `ابحث عن سماعة روت ${run}`, expect: "SEARCH" },
  { id: "search-dialect", text: `دورلي على سماعة روت ${run} رخيصة`, expect: "SEARCH", model: { canonicalRequest: `ابحث عن سماعة روت ${run}` } },
  { id: "search-goal", text: `بدي شي أسمع فيه أغاني وأنا ماشي ${run}`, expect: "SEARCH", model: { canonicalRequest: `ابحث عن سماعة روت ${run}` } },
  { id: "compare", text: "قارن الأول بالثاني", expect: "SEARCH|COMPARE", model: { canonicalRequest: "قارن الأول بالثاني" } },
  { id: "price-of-second", text: "الثاني كم سعره؟", expect: "SEARCH|RESOURCE", model: { canonicalRequest: "الثاني كم سعره؟" } },
  { id: "sell-draft", text: "أبي أبيع لابتوب ديل مستعمل بسعر 200 دينار", expect: "SELL" },
  { id: "sell-dialect", text: "عندي غسالة قديمة بدي أتخلص منها بـ 50", expect: "SELL", model: { canonicalRequest: "أبي أبيع غسالة مستعملة بسعر 50 دينار" } },
  { id: "general", text: "ما هي عاصمة الأردن؟", expect: "ADVICE" },
  { id: "general-advice", text: "كيف أعرف إذا الجوال المستعمل أصلي؟", expect: "ADVICE" },
  { id: "usage", text: "كم بقي من استخدامي؟", expect: "USAGE|ADVICE" },
  { id: "orders", text: "وين وصل طلبي؟", expect: "ORDER|ADVICE" },
  { id: "deal-recall", text: "وين وصلت صفقة السماعة؟", expect: "ADVICE|INQUIRY" },
  { id: "calc", text: "كم المجموع: إيجار 250 وكهرباء 40", expect: "ADVICE", model: { calculation: { title: "مجموع", lines: [{ label: "إيجار", amount: 250 }, { label: "كهرباء", amount: 40 }] } } },
  { id: "plan", text: "كيف أبدأ مشروع حلويات من البيت؟", expect: "ADVICE", model: { planCard: { title: "حلويات", steps: [{ title: "حدد الأصناف" }, { title: "احسب الكلفة" }] } } },
  { id: "decision-yes", text: "نعم", expect: "ANY" },
  { id: "decision-cancel", text: "إلغاء", expect: "ANY" },
  { id: "plans", text: "اعرض الباقات", expect: "PLANS|ADVICE" },
  { id: "thanks", text: "شكرًا جاسم", expect: "ADVICE" },
];
const byText = new Map(CORPUS.map((item) => [item.text, item]));
plan = (last) => byText.get(last)?.model;

type Row = { mode: string; id: string; kind: string; modelCalls: number; ms: number };
async function runMode(mode: "LEGACY" | "MODEL_FIRST"): Promise<Row[]> {
  const previous = process.env.DINAR_AI_ROUTING_MODE;
  process.env.DINAR_AI_ROUTING_MODE = mode;
  try {
    const actor = await account(mode.toLowerCase());
    const conv = await conversation(actor);
    const rows: Row[] = [];
    for (const item of CORPUS) {
      const started = performance.now();
      const turn = await say(actor, conv, item.text);
      rows.push({ mode, id: item.id, kind: String(turn.payload.surface ?? turn.type), modelCalls: turn.modelCalls, ms: Math.round(performance.now() - started) });
    }
    return rows;
  } finally {
    if (previous === undefined) delete process.env.DINAR_AI_ROUTING_MODE; else process.env.DINAR_AI_ROUTING_MODE = previous;
  }
}

const seller = await account("seller");
await publish(seller, `سماعة روت ${run} أولى`, "40");
await publish(seller, `سماعة روت ${run} ثانية`, "25");

let legacy: Row[] = [];
let modelFirst: Row[] = [];
await test("RC-01 both modes answer every case of the corpus", async () => {
  legacy = await runMode("LEGACY");
  modelFirst = await runMode("MODEL_FIRST");
  assert.equal(legacy.length, CORPUS.length);
  assert.equal(modelFirst.length, CORPUS.length);
});

await test("RC-02 decision words get no model-first read: MODEL_FIRST makes exactly LEGACY's calls for them", () => {
  // With no review open, «نعم» alone is ordinary conversation in both modes (the LEGACY fallback);
  // MODEL_FIRST adds no read before DINAR's decision handlers (conversation-runtime.ts).
  for (const id of ["decision-yes", "decision-cancel"])
    assert.equal(modelFirst.find((row) => row.id === id)!.modelCalls, legacy.find((row) => row.id === id)!.modelCalls, id);
});

await test("RC-03 MODEL_FIRST makes at least as many model calls; report written", () => {
  const sum = (rows: Row[]) => rows.reduce((total, row) => total + row.modelCalls, 0);
  const report = {
    generatedAt: new Date().toISOString(),
    gateway: "SCRIPTED (no provider, no outbound)",
    simulatedModelLatencyMs: SIMULATED_MODEL_LATENCY_MS,
    corpus: CORPUS.length,
    totals: {
      LEGACY: { modelCalls: sum(legacy), turnsReachingModel: legacy.filter((row) => row.modelCalls > 0).length },
      MODEL_FIRST: { modelCalls: sum(modelFirst), turnsReachingModel: modelFirst.filter((row) => row.modelCalls > 0).length },
    },
    perCase: CORPUS.map((item) => {
      const a = legacy.find((row) => row.id === item.id)!;
      const b = modelFirst.find((row) => row.id === item.id)!;
      return { id: item.id, expect: item.expect, legacy: { kind: a.kind, calls: a.modelCalls, ms: a.ms }, modelFirst: { kind: b.kind, calls: b.modelCalls, ms: b.ms }, sameKind: a.kind === b.kind };
    }),
  };
  console.log("ROUTING_COMPARISON " + JSON.stringify(report));
  const out = process.env.DINAR_ROUTING_REPORT_OUT;
  if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(report, null, 2)); }
  assert.ok(report.totals.MODEL_FIRST.modelCalls >= report.totals.LEGACY.modelCalls);
});

after(async () => { server.close(); await pool.end(); });
