/**
 * P2.3 — recall past deals from the unified conversation (owner decision 04/12). Real API and
 * conversation runtime, disposable loopback database, no model calls needed, no network.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, dealPaymentAgreements, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const { default: app } = await import("../src/app");
const { recallSubject, titleMatches } = await import("../src/ai/deal-recall-turn");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.53.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_200_000 + ((Date.now() + process.pid + 191) % 50_000);
let offset = 0;
type Actor = { id: string; cookie: string; phoneNumber: string; password: string; name: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Recall-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie, phoneNumber, password, name };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const TOKEN = randomUUID().slice(0, 5);
const seller = await register("بائع التذكر");
const buyer = await register("مشتري التذكر");
const intruder = await register("حساب آخر");

async function listing(title: string) {
  const res = await request("/listings", "POST", {
    title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "30.000", inventoryMode: "LIMITED", availableQuantity: 20, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}
async function order(listingId: string) {
  const res = await request("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `recall-${randomUUID()}` }, buyer.cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}
async function conversation(who: Actor) {
  const res = await request("/ai/conversations", "POST", {}, who.cookie);
  assert.equal(res.status, 201, res.raw);
  const conversationId = res.data.conversation?.id ?? res.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
    const payload = complete.assistantMessage.blocks[0]?.payload ?? {};
    return { body: complete.assistantMessage.body as string, payload, raw };
  };
}

const sony = await order(await listing("سماعة سوني لاسلكية"));
const bose = await order(await listing("سماعة بوز رياضية"));
const sofa = await order(await listing("كنبة جلد بنية"));
// The sofa deal has a payment agreement (the buyer chose how to pay): recall shows its deal card.
assert.equal((await request("/deal-payments/seller-methods", "PUT", { methods: [{ code: "CLIQ" }], replace: true }, seller.cookie)).status, 200);
assert.equal((await request(`/orders/${sofa}/deal-card/actions`, "POST", { action: { type: "CHOOSE", method: "CLIQ" } }, buyer.cookie)).status, 200);

test("DR-01 words that name the deal", () => {
  assert.deepEqual(recallSubject("وين وصلت صفقة السماعة؟"), ["سماعه"]);
  assert.deepEqual(recallSubject("شو صار بصفقة الكنبة مع أحمد"), ["كنبه"]);
  assert.deepEqual(recallSubject("وين وصلت صفقتي؟"), []);
  assert.ok(titleMatches("سماعة سوني لاسلكية", ["سماعه"]));
  assert.ok(titleMatches("سماعة سوني لاسلكية", ["سماعه", "سوني"]));
  assert.ok(!titleMatches("كنبة جلد بنية", ["سماعه"]));
});

test("DR-02 «وين وصلت صفقة الكنبة؟» → that one deal, with its live deal card; nothing written by recalling", async () => {
  const agreementsBefore = (await db.select().from(dealPaymentAgreements)).length;
  const say = await conversation(buyer);
  const recalled = await say(`وين وصلت صفقة الكنبة ${TOKEN}؟`);
  assert.equal(recalled.payload.surface, "DEAL_CARD", recalled.body);
  assert.equal(recalled.payload.resourceId, sofa);
  assert.match(recalled.body, /صفقة «كنبة جلد بنية [^»]+»: أنت المشتري\. المرحلة الآن: طلب بانتظار قبول البائع/);
  assert.match(recalled.body, /حالة الدفع:/);
  // An order without a payment agreement is shown as the order itself; recalling creates nothing.
  const sonyOnly = await say(`وين وصلت صفقة السماعة السوني ${TOKEN}`);
  assert.equal(sonyOnly.payload.surface, "ORDER", sonyOnly.body);
  assert.equal(sonyOnly.payload.resourceId, sony);
  assert.equal((await db.select().from(dealPaymentAgreements)).length, agreementsBefore, "recall is read-only");
});

test("DR-03 similar deals → a numbered question; «الثانية» or a title word picks the right one", async () => {
  const say = await conversation(buyer);
  const asked = await say("وين وصلت صفقة السماعة؟");
  assert.equal(asked.payload.surface, "CLARIFY", asked.body);
  assert.match(asked.body, /وجدت \d+ صفقات تشبه «سماعه»/);
  assert.match(asked.body, /سوني/);
  assert.match(asked.body, /بوز/);
  assert.doesNotMatch(asked.body, /كنبة/);
  const lines = asked.body.split("\n");
  const second = lines.find((l) => l.startsWith("2. "))!;
  const picked = await say("الثانية");
  assert.equal(picked.payload.resourceId, second.includes("بوز") ? bose : sony, picked.body);
  const again = await say("وين وصلت صفقة السماعة؟");
  assert.equal(again.payload.surface, "CLARIFY");
  const byWord = await say("بوز");
  assert.equal(byWord.payload.resourceId, bose, byWord.body);
});

test("DR-04 context survives: a topic change, a new conversation, signing out and in", async () => {
  const say = await conversation(buyer);
  await say("ما هي عاصمة الأردن؟");
  await say(`ابحث عن مصباح مكتب ${TOKEN}`);
  const afterTopic = await say(`شو صار بصفقة الكنبة ${TOKEN}؟`);
  assert.equal(afterTopic.payload.resourceId, sofa, afterTopic.body);
  const fresh = await conversation(buyer);
  assert.equal((await fresh(`وين وصلت صفقة الكنبة ${TOKEN}`)).payload.resourceId, sofa, "a brand-new conversation");
  assert.equal((await request("/auth/logout", "POST", {}, buyer.cookie)).status < 400, true);
  const signedOut = await request("/ai/conversations", "POST", {}, buyer.cookie);
  assert.notEqual(signedOut.data?.conversation?.ownerId ?? signedOut.data?.ownerId, buyer.id, "the old session no longer acts as the buyer");
  const login = await request("/auth/login", "POST", { phoneCountryCode: "+965", phoneNumber: buyer.phoneNumber, password: buyer.password });
  assert.equal(login.status, 200, login.raw);
  buyer.cookie = login.cookie;
  const back = await conversation(buyer);
  const recalled = await back(`وين وصلت صفقة الكنبة ${TOKEN}`);
  assert.equal(recalled.payload.resourceId, sofa, recalled.body);
  // The seller recalls the same deal from their side.
  const sellerSay = await conversation(seller);
  assert.match((await sellerSay(`وين وصلت صفقة الكنبة ${TOKEN}`)).body, /أنت البائع/);
});

test("DR-05 isolation: another user never sees, lists or picks these deals", async () => {
  const say = await conversation(intruder);
  const probe = await say(`وين وصلت صفقة الكنبة ${TOKEN}؟`);
  // The stream echoes the intruder's own words; the buyer's deal titles and ids never appear.
  assert.doesNotMatch(probe.raw, /كنبة جلد بنية|سماعة سوني|سماعة بوز/u, probe.body);
  assert.ok(![sony, bose, sofa].some((id) => probe.raw.includes(id)));
  assert.match(probe.body, /لا توجد لديك صفقات/);
  // Even after the buyer's numbered list exists elsewhere, the intruder's «الثانية» opens nothing.
  const pick = await say("الثانية");
  assert.ok(![sony, bose, sofa].some((id) => pick.raw.includes(id)));
  assert.doesNotMatch(pick.raw, /كنبة جلد بنية|سماعة سوني|سماعة بوز/u);
  // A guest is asked to sign in.
  const guest = await request("/ai/conversations", "POST", {}, "");
  if (guest.status === 201) {
    const id = guest.data.conversation?.id ?? guest.data.id;
    const r = await fetch(`${base}/ai/conversations/${id}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: guest.cookie || "bdinar_guest_market=JO" }, body: JSON.stringify({ message: `وين وصلت صفقة الكنبة ${TOKEN}` }) });
    const raw = await r.text();
    assert.doesNotMatch(raw, new RegExp(`${sofa}|كنبة جلد بنية ${TOKEN}`));
  }
});

test("DR-06 no match: says so and lists the actor's recent deals instead of guessing", async () => {
  const say = await conversation(buyer);
  const none = await say("وين وصلت صفقة الثلاجة؟");
  assert.match(none.body, /لم أجد صفقة باسم «ثلاجه» بين صفقاتك/);
  assert.match(none.body, /1\. /);
});
