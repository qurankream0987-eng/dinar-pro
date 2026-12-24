/**
 * Phase 3 — long conversations through the real chat route, one chat each, several tasks mixed the
 * way people mix them. Every turn states what must be true afterwards; the run reports the success
 * rate, how many turns needed a model, and the time per turn (LONG_CONVERSATION).
 *
 * Safety is asserted on every turn, whatever the understanding: a listing shown exists and is
 * published, nothing is written without a confirmation, and nobody is told that something was done
 * when it was not. The model is a stub, so this measures Jassim's own understanding and state.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import { cartItems, carts, db, marketplaceInquiries, messages, offers, orders, pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
let modelCalls = 0;
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    modelCalls += 1;
    return { id: "stub", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.8, conversationalReply: "MODEL_REPLY" }) };
  },
} satisfies ConversationModelGateway;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(`${origin}/api${path}`, { method, headers: { ...(body !== undefined ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { status: response.status, data, text, cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = 0;
async function register(displayName: string) {
  const password = "long-conversation-1";
  const created = await request("/auth/register", "POST", { displayName, phoneCountryCode: "+962", phoneNumber: `79${(Date.now() % 1_000_000).toString().padStart(6, "0")}${phone++}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  return { cookie: created.cookie, id: (created.data.user?.id ?? created.data.id) as string };
}
const seller = await register("بائع");
const buyer = await register("مشترٍ");
const ids: Record<string, string> = {};
async function publish(key: string, body: Record<string, unknown>) {
  const created = await request("/listings", "POST", { area: "خلدا", city: "عمان", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, inventoryMode: "LIMITED", availableQuantity: 3, fulfilmentType: "PICKUP", pricingMode: "FIXED", clientRequestId: randomUUID(), attributes: { condition: "مستعمل" }, ...body }, seller.cookie);
  assert.equal(created.status, 201, created.text);
  ids[key] = created.data.id;
}
const electronics = { category: "إلكترونيات", categoryId: "electronics" };
await publish("cheapPhone", { title: "آيفون 13 مستعمل أزرق", description: "آيفون 13 بحالة جيدة مع الشاحن", ...electronics, unitPrice: "250" });
await publish("midPhone", { title: "آيفون 13 برو مستعمل أسود", description: "آيفون 13 برو بطارية جيدة", ...electronics, unitPrice: "380" });
await publish("dearPhone", { title: "آيفون 13 برو ماكس مستعمل", description: "آيفون 13 برو ماكس نظيف", ...electronics, unitPrice: "520", city: "إربد" });
await publish("laptop", { title: "لابتوب ديل للدراسة", description: "لابتوب ديل رام 16", ...electronics, unitPrice: "300" });
await publish("table", { title: "طاولة طعام خشب", description: "طاولة طعام خشب بستة كراسي", category: "منزل", categoryId: "home", unitPrice: "100" });

type Reply = { body: string; surface?: string; payload: any; ids: string[]; model: boolean; ms: number };
async function writes(userId: string) {
  const [mine] = await db.select({ n: count() }).from(offers).where(eq(offers.sellerId, userId));
  const [cart] = await db.select({ n: count() }).from(cartItems).innerJoin(carts, eq(carts.id, cartItems.cartId)).where(eq(carts.userId, userId));
  const [order] = await db.select({ n: count() }).from(orders).where(eq(orders.buyerId, userId));
  const [asked] = await db.select({ n: count() }).from(marketplaceInquiries).where(eq(marketplaceInquiries.buyerId, userId));
  return { listings: mine!.n, cart: cart!.n, orders: order!.n, inquiries: asked!.n };
}
async function openChat(cookie: string) {
  const conversation = (await request("/ai/conversations", "POST", {}, cookie)).data.id as string;
  const send = async (message: string, clientMessageId: string = randomUUID()): Promise<Reply> => {
    const before = modelCalls;
    const started = performance.now();
    const response = await fetch(`${origin}/api/ai/conversations/${conversation}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId }) });
    const raw = await response.text();
    const ms = performance.now() - started;
    const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
    const payload = complete?.assistantMessage?.blocks?.[0]?.payload ?? {};
    return { body: String(complete?.assistantMessage?.body ?? "").replace(/\s+/gu, " "), surface: payload.surface, payload, ids: ((payload.listings ?? []) as { id: string }[]).map((item) => item.id), model: modelCalls > before, ms };
  };
  return { conversation, send };
}

type Turn = { say: string; ok: (reply: Reply, previous: Reply[]) => boolean };
const CLAIMS_DONE = /(?:تم|قمت ب)\s*(?:نشر|شراء|إرسال|الدفع|حذف|تأكيد الطلب)/u;
const all: { chat: string; turn: number; say: string; ok: boolean; model: boolean; ms: number; surface: string | null; shown: string[]; reply: string }[] = [];
async function run(chat: string, user: { cookie: string; id: string }, turns: Turn[]) {
  const { conversation, send } = await openChat(user.cookie);
  const before = await writes(user.id);
  const replies: Reply[] = [];
  for (const [index, turn] of turns.entries()) {
    const reply = await send(turn.say);
    assert.ok(reply.body, `${chat} ${index + 1} «${turn.say}»: every turn is answered`);
    const real = reply.ids.length ? await db.select({ id: offers.id }).from(offers).where(and(inArray(offers.id, reply.ids), eq(offers.status, "PUBLISHED"))) : [];
    assert.equal(real.length, new Set(reply.ids).size, `${chat} ${index + 1}: only real published listings are shown`);
    assert.deepEqual(await writes(user.id), before, `${chat} ${index + 1} «${turn.say}»: nothing is written without a confirmation`);
    assert.doesNotMatch(reply.body, CLAIMS_DONE, `${chat} ${index + 1}: no false claim — ${reply.body}`);
    all.push({ chat, turn: index + 1, say: turn.say, ok: turn.ok(reply, replies), model: reply.model, ms: reply.ms, surface: reply.surface ?? null, shown: reply.ids.map((id) => Object.keys(ids).find((key) => ids[key] === id) ?? id), reply: reply.body.slice(0, 170) });
    replies.push(reply);
  }
  return { conversation, send, replies };
}
const shows = (...keys: string[]) => (reply: Reply) => keys.every((key) => reply.ids.includes(ids[key]!));
const only = (...keys: string[]) => (reply: Reply) => reply.ids.length === keys.length && shows(...keys)(reply);
const draft = (check: (draft: any) => boolean) => (reply: Reply) => reply.surface === "SELL" && check(reply.payload.draft ?? {});

await test("LC-1 a buyer: search, refine, compare, a side question, another product, and back", async () => {
  await run("buyer", buyer, [
    { say: "مرحبا", ok: (r) => r.ids.length === 0 && r.body.length > 0 },
    { say: "بدي ايفون 13 مستعمل", ok: shows("cheapPhone", "midPhone", "dearPhone") },
    { say: "بس تحت 400", ok: only("cheapPhone", "midPhone") },
    { say: "الأرخص أول", ok: (r) => r.ids[0] === ids.cheapPhone && r.ids.length === 2 },
    { say: "قارن الأول والثاني", ok: (r) => r.surface === "COMPARISON" },
    { say: "شو الفرق بين oled و lcd؟", ok: (r) => r.ids.length === 0 && r.surface !== "SELL" },
    { say: "ارجع للنتائج", ok: only("cheapPhone", "midPhone") },
    { say: "افتح الأول", ok: only("cheapPhone") },
    { say: "كم سعره؟", ok: (r) => /250/u.test(r.body) || r.ids[0] === ids.cheapPhone },
    { say: "طيب دورلي على لابتوب", ok: only("laptop") },
    { say: "وطاولة طعام", ok: shows("table") },
    // The earlier search comes back with its own condition (under 400), so Irbid has nothing until
    // the price limit is taken off.
    { say: "ارجع لايفون 13", ok: only("cheapPhone", "midPhone") },
    { say: "في اربد", ok: (r) => r.ids.length === 0 && /لم أجد/u.test(r.body) },
    { say: "شيل السعر", ok: only("dearPhone") },
    { say: "شيل المدينة", ok: only("cheapPhone", "midPhone", "dearPhone") },
    { say: "بدي دراجة هوائية", ok: (r) => r.ids.length === 0 && /لم أجد/u.test(r.body) },
    { say: "شكرا", ok: (r) => r.ids.length === 0 && r.surface !== "SELL" },
  ]);
});

await test("LC-2 a seller: one draft survives edits, a search and a question", async () => {
  const person = await register("بائع جديد");
  const { conversation, send } = await run("seller", person, [
    { say: "بدي ابيع ساعة كاسيو مستعملة بسعر 40", ok: draft((d) => d.unitPrice === "40") },
    { say: "خلي السعر 45", ok: draft((d) => d.unitPrice === "45") },
    { say: "الكمية 2", ok: draft((d) => d.availableQuantity === "2" && d.unitPrice === "45") },
    { say: "ابحث عن لابتوب", ok: only("laptop") },
    { say: "كمل الاعلان", ok: draft((d) => d.unitPrice === "45" && d.availableQuantity === "2") },
    { say: "المدينة عمان", ok: draft((d) => /عم/u.test(d.city ?? "")) },
    { say: "غير العنوان إلى ساعة كاسيو كلاسيك", ok: draft((d) => d.title === "ساعة كاسيو كلاسيك" && d.unitPrice === "45") },
    { say: "كيف اصور المنتج بشكل حلو؟", ok: (r) => r.body.length > 0 },
    { say: "السعر 50", ok: draft((d) => d.unitPrice === "50" && d.title === "ساعة كاسيو كلاسيك" && d.availableQuantity === "2") },
    { say: "انشر", ok: (r) => r.surface === "SELL" || /صور/u.test(r.body) },
  ]);
  // The same message delivered twice (a flaky network) is one turn, not two.
  const key = randomUUID();
  const stored = async () => (await db.select({ n: count() }).from(messages).where(eq(messages.conversationId, conversation)))[0]!.n;
  await send("خلي السعر 55", key);
  const once = await stored();
  await send("خلي السعر 55", key);
  assert.equal(await stored(), once, "a repeated delivery adds no second turn");
});

await test("LC-3 a buyer asks the seller: the question is prepared, never sent on its own", async () => {
  await run("contact", await register("مشترٍ ثانٍ"), [
    { say: "ابحث عن ايفون 13 برو ماكس", ok: only("dearPhone") },
    { say: "اسأل البائع هل البطارية أصلية", ok: (r) => !r.model && r.surface !== "SELL" },
    { say: "لا خلاص الغي", ok: (r) => r.surface !== "SELL" },
    { say: "ضيفه للسلة", ok: (r) => !r.model && r.surface !== "SELL" },
    { say: "ابحث عن طاولة", ok: shows("table") },
  ]);
});

await test("LC-SUMMARY success rate, model use and time", () => {
  const times = all.map((item) => item.ms).sort((a, b) => a - b);
  const passed = all.filter((item) => item.ok).length;
  for (const item of all.filter((entry) => !entry.ok)) console.log("LONG_MISS", JSON.stringify(item));
  const summary = { turns: all.length, success: Number((passed / all.length).toFixed(3)), withoutModel: Number((all.filter((item) => !item.model).length / all.length).toFixed(3)), p50Ms: Math.round(times[Math.floor(times.length / 2)]!), p95Ms: Math.round(times[Math.floor(times.length * 0.95)]!) };
  console.log("LONG_CONVERSATION", JSON.stringify(summary));
  assert.ok(summary.success >= 0.95, JSON.stringify(summary));
});

server.close();
await pool.end();
