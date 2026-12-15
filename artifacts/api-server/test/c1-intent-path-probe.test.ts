/**
 * C1 intent-path probe (diagnostic, LEGACY only). Which path claims each message before the model?
 * Scripted gateway; records model calls and the answer kind per message in a fresh conversation.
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
import { localObjectStorage } from "./local-object-storage";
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
const MESSAGES: Array<[string, string]> = [
  ["hungry", "أشعر بالجوع"], ["hungry-dialect", "جوعان"],
  ["battery-problem", "بطارية هاتفي تنفد بسرعة"], ["battery-dialect", "بطارية تلفوني بتخلص بسرعة"],
  ["laptop-problem", "شاشة اللابتوب ترمش"], ["car-problem", "سيارتي تصدر صوتا عند الفرامل"],
  ["running-shoes", "أريد حذاءً مريحًا للركض"], ["gift", "أريد هدية لأخي"],
  ["home-office", "أريد تجهيز مكتبي للعمل من المنزل"], ["stock-low", "المخزون عندي بدأ ينفد"],
  ["phone-budget", "أريد هاتفًا جيدًا بسعر 200 دينار"], ["phone-dialect", "بدي تلفون منيح ب200"],
  ["grow-sales", "أريد زيادة مبيعات متجري"], ["wholesale", "ارني تجار الجملة المناسبين لمطعمي"],
  ["explain", "اشرح لي الذكاء الاصطناعي"], ["math", "كم 15% من 240"],
  ["write", "اكتب لي رسالة اعتذار لصديقي"], ["fact", "ما هي عاصمة اليابان"],
  ["cook", "بدي أطبخ عشا سريع"], ["code", "كيف أكتب حلقة for في بايثون"],
  ["show-me-battery", "ورني بطاريات"], ["need-charger", "محتاج شاحن"],
  // Regression guards for the two C1 fixes (legitimate commerce and memory must still work).
  ["food-search", "بدي برجر"], ["hungry-plus-item", "انا جوعان بدي برجر"],
  ["sell", "أبي أبيع لابتوب ديل مستعمل بسعر 200 دينار"], ["my-listings", "اعرض اعلاناتي"],
  ["memory-remember", "تذكر أني أحب التخييم"], ["memory-third-party", "كنت أبحث عن التخييم لصديقي، ليس لي"],
  ["gift-for-friend-search", "ابحث عن ساعة هدية لصديقي"],
];
const seller = await account("seller");
await publish(seller, "بطارية خارجية 20000 ملي أمبير", "20");
await publish(seller, "حذاء ركض رياضي خفيف", "35");
await publish(seller, "هاتف سامسونج A55 مستعمل", "190");
await publish(seller, "برجر لحم مشوي وجبة", "4");
await publish(seller, "ساعة يد رجالية هدية", "30");
const buyer = await account("buyer");
const rows: any[] = [];
await test("C1 intent path per message (LEGACY)", async () => {
  process.env.DINAR_AI_ROUTING_MODE = "LEGACY";
  for (const [id, text] of MESSAGES) {
    const conv = await conversation(buyer);
    const turn = await say(buyer, conv, text);
    rows.push({ id, text, kind: String(turn.payload.surface ?? turn.type), modelCalls: turn.modelCalls, body: turn.body.slice(0, 90).replace(/\s+/g, " ") });
  }
  const out = process.env.C1_PROBE_OUT;
  if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(rows, null, 2)); }
  for (const r of rows) console.log(`${r.modelCalls ? "MODEL " : "LEGACY"} ${r.kind.padEnd(22)} ${r.id.padEnd(16)} ${r.body}`);
});
after(async () => { server.close(); await pool.end(); localObjectStorage?.unref(); });
