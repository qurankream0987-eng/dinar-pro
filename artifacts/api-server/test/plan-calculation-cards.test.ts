/**
 * P1 plan and calculation cards. Through the one conversation runtime with a scripted model:
 *   - a plan toward the user's own goal becomes an actionless timeline where no step has happened;
 *   - a calculation is drawn only from numbers the user wrote, and the server computes the total
 *     (the model's own total, if any, is never used; an invented number drops the card whole);
 *   - neither card appears in a commercial turn, and neither offers any button or verified total.
 *
 * Real: API, runtime, card contract, database. Scripted: the model gateway (no provider), so this
 * proves contracts and authority, not language quality.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers, orders, pool } from "@workspace/db";
import { ComposedSurfaceSchema } from "@workspace/api-zod/surface-composition";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { calculationSurface, numbersInText, planSurface } from "../src/ai/card-presentation";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = randomUUID().slice(0, 6);

type Plan = (last: string) => Record<string, unknown> | undefined;
let plan: Plan = () => undefined;
let modelCalls = 0;
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/plan-calculation" },
  async proposeToolCall(messages) {
    modelCalls++;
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
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.118.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_670_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pc-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `PlanCalc ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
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
    attributes: { condition: "جديد" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

const user = await account("user");
const say1 = async (message: string) => say(user, await conversation(user), message);
const noButtons = (surface: any) => surface.sections.every((section: any) => section.type !== "actions" && section.type !== "options");

await test("PC-01 calculation: server sums the user's own numbers and splits them", async () => {
  plan = () => ({ calculation: { title: "مصاريف الشقة الشهرية", unit: "دينار", lines: [{ label: "إيجار", amount: 250 }, { label: "كهرباء", amount: 40 }, { label: "إنترنت", amount: 25 }], divideBy: 3, divideLabel: "على كل شخص" } });
  try {
    const turn = await say1("كم المجموع: إيجار 250 وكهرباء 40 وإنترنت 25، وقسمها على 3 أشخاص");
    assert.ok(turn.payload.displaySurface, JSON.stringify(turn.payload).slice(0, 400));
    const surface = ComposedSurfaceSchema.parse(turn.payload.displaySurface);
    assert.equal(surface.testId, "calculation-card");
    const money = surface.sections.find((section) => section.type === "money") as any;
    assert.equal(money.total.value, "315 دينار");
    assert.equal(money.total.verified, false, "the user's figures are never a verified total");
    assert.equal(money.lines.find((line: any) => line.testId === "calculation-share").value, "105 دينار");
    assert.match(money.disclosure, /ليس سعرًا من جاسم ولا فاتورة/u);
    assert.ok(noButtons(surface));
    assert.equal(surface.illustrative, undefined, "a calculation is not an example ad");
  } finally { plan = () => undefined; }
});

await test("PC-02 calculation: Arabic digits, separators and quantities; an invented number drops the card", async () => {
  const fromArabic = calculationSurface({ title: "مشتريات", lines: [{ label: "كراسي", amount: 12.5, quantity: 4 }, { label: "طاولة", amount: 1250 }] }, "٤ كراسي بسعر ١٢٫٥ وطاولة بـ 1,250");
  assert.ok(fromArabic);
  assert.equal(fromArabic.total, 1300);
  assert.deepEqual(numbersInText("١٬٠٠٠ و 2,500.75 و ٣"), [1000, 2500.75, 3]);
  // 999 is not in the user's words: the whole card is refused, not repaired.
  assert.equal(calculationSurface({ title: "x", lines: [{ label: "a", amount: 250 }, { label: "b", amount: 999 }] }, "إيجار 250 وكهرباء 40"), undefined);
  assert.equal(calculationSurface({ title: "x", lines: [{ label: "a", amount: 250 }], divideBy: 4 }, "إيجار 250 على 3"), undefined, "an invented divisor");
  assert.equal(calculationSurface({ title: "x", lines: [{ label: "a", amount: 250 }], total: 1 }, "250"), undefined, "a model total is not accepted");
  assert.equal(calculationSurface({ title: "x", lines: [{ label: "a", amount: -5 }] }, "-5"), undefined);

  plan = () => ({ calculation: { title: "مصاريف", lines: [{ label: "إيجار", amount: 250 }, { label: "صيانة", amount: 80 }] } });
  try {
    const turn = await say1("كم مجموع إيجار 250 وكهرباء 40؟");
    assert.equal(turn.payload.displaySurface, undefined, "a number the user did not write never reaches a card");
  } finally { plan = () => undefined; }
});

await test("PC-03 plan: actionless timeline, every step pending", async () => {
  plan = () => ({ planCard: { title: "مشروع حلويات من البيت", goal: "أول بيع خلال شهر", steps: [{ title: "حدد ثلاثة أصناف تتقنها" }, { title: "احسب كلفة كل صنف", detail: "المواد والتغليف والتوصيل" }, { title: "جرّب البيع للمعارف" }] } });
  try {
    const turn = await say1("كيف أبدأ مشروع حلويات من البيت؟ أبي خطة");
    assert.ok(turn.payload.displaySurface, JSON.stringify(turn.payload).slice(0, 400));
    const surface = ComposedSurfaceSchema.parse(turn.payload.displaySurface);
    assert.equal(surface.testId, "plan-card");
    const timeline = surface.sections.find((section) => section.type === "timeline") as any;
    assert.equal(timeline.steps.length, 3);
    assert.ok(timeline.steps.every((step: any) => step.state === "PENDING"), "no step is shown as done");
    assert.ok(noButtons(surface));
    assert.match(JSON.stringify(surface), /لم يُنفَّذ أي خطوة/u);
  } finally { plan = () => undefined; }
  assert.equal(planSurface({ title: "x", steps: [{ title: "a" }] }), undefined, "a plan has at least two steps");
  assert.equal(planSurface({ title: "x", steps: [{ title: "a", state: "DONE" }, { title: "b" }] }), undefined, "the model cannot mark a step done");
  assert.equal(planSurface({ title: "x", steps: [{ title: "a" }, { title: "b" }], actions: [{ kind: "SEND", label: "نفذ" }] }), undefined);
});

await test("PC-04 neither card in a commercial turn; nothing created", async () => {
  plan = () => ({ goal: "BUY", planCard: { title: "شراء", steps: [{ title: "اختر" }, { title: "ادفع" }] }, calculation: { title: "سعر", lines: [{ label: "جوال", amount: 300 }] } });
  try {
    const turn = await say1("أبي أشتري جوال بـ 300 دينار");
    assert.equal(turn.payload.displaySurface, undefined, JSON.stringify(turn.payload).slice(0, 300));
  } finally { plan = () => undefined; }
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, user.id))).length, 0);
  assert.equal((await db.select().from(offers).where(eq(offers.sellerId, user.id))).length, 0);
});

after(async () => { server.close(); await pool.end(); });
