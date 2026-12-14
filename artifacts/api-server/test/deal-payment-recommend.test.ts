/**
 * P2.4 — payment recommendations by product kind and country, among the methods the seller
 * accepts and the buyer can use. Jordan, Saudi Arabia and a cross-country deal; phones, cars, real
 * estate and furniture. Real API and conversation runtime, disposable loopback database, no
 * network, no money. A recommendation never agrees anything.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.DINAR_DEAL_PAYMENTS;

const { default: app } = await import("../src/app");
const { dealKindOf, recommendPayment } = await import("../src/lib/deal-payments/recommend");
const { declaredCode } = await import("../src/lib/deal-payments/catalog");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  const { pool } = await import("@workspace/db");
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.52.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_300_000 + ((Date.now() + process.pid + 73) % 50_000);
let offset = 0;
type Actor = { id: string; cookie: string };
/** `country` is the account's declared country (the only country source besides the market). */
async function register(name: string, market: "JO" | "SA", country: "JO" | "SA"): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Rec-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  const switched = await request("/account/market", "PATCH", { marketId: market }, registered.cookie);
  assert.equal(switched.status, 200, `${market}: ${switched.raw}`);
  // Disposable test database: set the declared country the test scenario needs.
  await db.update(users).set({ accountCountry: country }).where(eq(users.id, registered.data.user.id));
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
for (const id of ["JO", "SA"]) await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, id));

async function listing(owner: Actor, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: "إعلان للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "المنطقة", city: "المدينة",
    attributes: {}, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, owner.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
async function order(listingId: string, who: Actor) {
  const created = await request("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `rec-${randomUUID()}` }, who.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
const card = async (orderId: string, who: Actor) => {
  const r = await request(`/orders/${orderId}/deal-card`, "GET", undefined, who.cookie);
  assert.equal(r.status, 200, r.raw);
  return r.data.card ?? r.data;
};
async function ask(who: Actor, message: string) {
  const created = await request("/ai/conversations", "POST", {}, who.cookie);
  const id = created.data.conversation?.id ?? created.data.id;
  const r = await fetch(`${base}/ai/conversations/${id}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
  const raw = await r.text();
  const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(complete, `${message}: ${raw.slice(0, 300)}`);
  return { body: complete.assistantMessage.body as string, deal: complete.assistantMessage.blocks[0]?.payload?.dealCard };
}
const ref = (orderId: string) => orderId.replace(/-/g, "").slice(0, 8);
const NUMBERS_INVENTED = /\d+(?:[.,]\d+)?\s*(?:%|٪|دينار|ريال|د\.أ|ر\.س)|سعر الصرف\s*\d/u;

// Jordan: the seller accepts CliQ, cash in person and a bank transfer.
const joSeller = await register("بائع أردني", "JO", "JO");
assert.equal((await request("/deal-payments/seller-methods", "PUT", { methods: [{ code: "CLIQ" }, { code: "CASH_IN_PERSON" }, { code: "BANK_TRANSFER" }], replace: true }, joSeller.cookie)).status, 200);
const joBuyer = await register("مشتري أردني", "JO", "JO");
const saBuyerInJo = await register("مشتري من السعودية", "JO", "SA");

test("PR-01 the kind comes from the listing itself: category first, words refine it; never asked of the seller", () => {
  assert.equal(dealKindOf([{ title: "آيفون 13 برو", categoryId: "electronics" }]).kind, "PHONE");
  assert.equal(dealKindOf([{ title: "لابتوب ديل", categoryId: "electronics" }]).kind, "ELECTRONICS");
  assert.equal(dealKindOf([{ title: "تويوتا كامري موديل 2018", categoryId: "other" }]).kind, "VEHICLE");
  assert.equal(dealKindOf([{ title: "للبيع", categoryId: "cars" }]).kind, "VEHICLE");
  assert.equal(dealKindOf([{ title: "شقة 150 متر في عبدون", categoryId: "property" }]).kind, "REAL_ESTATE");
  assert.equal(dealKindOf([{ title: "كنبة جلد", categoryId: "home" }]).kind, "FURNITURE");
  assert.equal(dealKindOf([{ title: "غرض متنوع" }]).kind, "GENERAL");
  // A car among small items makes it a car deal.
  assert.equal(dealKindOf([{ title: "سماعة" }, { title: "سيارة كيا سيراتو" }]).kind, "VEHICLE");
});

test("PR-02 only usable, reviewed methods are suggested; declared ones are listed, never suggested; no fees invented", () => {
  const accepted = [
    { code: declaredCode("مدى")!, label: "مدى", kind: "DIRECT", available: true, standing: "USER_DECLARED_METHOD" },
    { code: "COD", label: "الدفع نقدًا عند الاستلام", kind: "COD", available: false, standing: "VERIFIED_METHOD" },
  ];
  const r = recommendPayment({ items: [{ title: "هاتف" }], accepted, orderCountry: "SA", orderCountryName: "السعودية", buyerCountry: "SA", buyerCountryName: "السعودية" });
  assert.equal(r.suggested, null, "a declared method is never recommended");
  assert.deepEqual(r.usable.map((m) => m.code), [declaredCode("مدى")]);
  assert.match(r.usable[0]!.caveat!, /لم يتحقق جاسم من توفرها/);
  assert.deepEqual(r.excluded.map((m) => m.code), ["COD"]);
  const none = recommendPayment({ items: [{ title: "هاتف" }], accepted: [], orderCountry: "JO", orderCountryName: "الأردن", buyerCountry: "JO", buyerCountryName: "الأردن" });
  assert.match(none.text, /البائع لم يحدد طرق الدفع بعد/);
  for (const text of [r.text, none.text]) assert.doesNotMatch(text, NUMBERS_INVENTED);
});

test("PR-03 Jordan, phone: «ما أفضل طريقة للدفع؟» → the seller's methods, CliQ suggested if available to the buyer; nothing agreed", async () => {
  const id = await order(await listing(joSeller, `هاتف سامسونج جالكسي ${randomUUID().slice(0, 4)}`, "250.000"), joBuyer);
  const answer = await ask(joBuyer, `ما أفضل طريقة للدفع ${ref(id)}؟`);
  assert.match(answer.body, /البائع يقبل .*كليك/u, answer.body);
  assert.match(answer.body, /للهاتف أقترح كليك \(CliQ\).*بشرط أن يكون متاحًا لديك/u);
  assert.match(answer.body, /جاسم لا يستلم الأموال/);
  assert.equal(answer.deal.recommendation.suggested.code, "CLIQ");
  assert.equal(answer.deal.agreedMethod, null, "a recommendation agrees nothing");
  assert.equal(answer.deal.status, (await card(id, joBuyer)).status);
  assert.equal((await card(id, joSeller)).recommendation, null, "the seller's card carries no buyer recommendation");
  assert.doesNotMatch(answer.body, NUMBERS_INVENTED);
});

test("PR-04 Jordan, car: a documented transfer is suggested, with ownership and handover advice", async () => {
  const id = await order(await listing(joSeller, `سيارة هيونداي النترا ${randomUUID().slice(0, 4)}`, "9000.000"), joBuyer);
  const c = await card(id, joBuyer);
  assert.equal(c.recommendation.kind, "VEHICLE");
  assert.equal(c.recommendation.suggested.code, "BANK_TRANSFER");
  assert.match(c.recommendation.text, /للسيارة أقترح تحويل بنكي/);
  assert.match(c.recommendation.text, /ملكية السيارة.*نقل الملكية/u);
});

test("PR-05 Jordan, real estate: bank transfer suggested; ownership and legal checks before paying", async () => {
  const id = await order(await listing(joSeller, `شقة للبيع في خلدا ${randomUUID().slice(0, 4)}`, "90000.000"), joBuyer);
  const c = await card(id, joBuyer);
  assert.equal(c.recommendation.kind, "REAL_ESTATE");
  assert.equal(c.recommendation.suggested.code, "BANK_TRANSFER");
  assert.match(c.recommendation.text, /التحقق من الملكية|تحققًا من الملكية/u);
  assert.match(c.recommendation.text, /محامٍ/);
  assert.match(c.recommendation.text, /لا يضمن التحويل/);
});

test("PR-06 Jordan, furniture: pay in person after seeing the piece", async () => {
  const id = await order(await listing(joSeller, `كنبة زاوية رمادية ${randomUUID().slice(0, 4)}`, "180.000"), joBuyer);
  const c = await card(id, joBuyer);
  assert.equal(c.recommendation.kind, "FURNITURE");
  assert.equal(c.recommendation.suggested.code, "CASH_IN_PERSON");
  assert.match(c.recommendation.text, /بعد معاينة/);
});

test("PR-07 Saudi Arabia: unreviewed local names are not offered; a declared «مدى» is listed but not suggested", async () => {
  const saSeller = await register("بائع سعودي", "SA", "SA");
  const set = await request("/deal-payments/seller-methods", "PUT", { methods: [{ code: "BANK_TRANSFER" }, { code: "CASH_IN_PERSON" }, { code: declaredCode("مدى"), customLabel: "مدى" }], replace: true }, saSeller.cookie);
  assert.equal(set.status, 200, set.raw);
  const saBuyer = await register("مشتري سعودي", "SA", "SA");
  const id = await order(await listing(saSeller, `جوال آيفون 14 ${randomUUID().slice(0, 4)}`, "3000.00"), saBuyer);
  const c = await card(id, saBuyer);
  assert.equal(c.countryCode, "SA");
  assert.equal(c.recommendation.kind, "PHONE");
  assert.equal(c.recommendation.crossCountry, false);
  assert.equal(c.recommendation.suggested.code, "CASH_IN_PERSON", "no reviewed local instant method in SA yet");
  const mada = c.recommendation.usable.find((m: any) => m.label === "مدى");
  assert.ok(mada, "the seller's own declared method is still shown");
  assert.match(mada.caveat, /لم يتحقق جاسم/);
  assert.doesNotMatch(c.recommendation.text, /كليك|CliQ/u);
  assert.doesNotMatch(c.recommendation.text, NUMBERS_INVENTED);
});

test("PR-08 buyer in Saudi Arabia, deal in Jordan: CliQ not presented as usable; transfer unknowns stated, none invented", async () => {
  const id = await order(await listing(joSeller, `هاتف ايفون 12 ${randomUUID().slice(0, 4)}`, "300.000"), saBuyerInJo);
  const c = await card(id, saBuyerInJo);
  const r = c.recommendation;
  assert.equal(r.crossCountry, true);
  assert.equal(r.buyerCountry, "SA");
  assert.ok(r.excluded.some((m: any) => m.code === "CLIQ" && /نظام محلي في الأردن/.test(m.reason)), JSON.stringify(r.excluded));
  assert.ok(!r.usable.some((m: any) => m.code === "CLIQ"));
  assert.notEqual(r.suggested?.code, "CLIQ");
  assert.match(r.usable.find((m: any) => m.code === "BANK_TRANSFER").caveat, /الرسوم وسعر الصرف ومدة الوصول غير معروفة/);
  assert.match(r.usable.find((m: any) => m.code === "CASH_IN_PERSON").caveat, /داخل الأردن/);
  assert.match(r.text, /أنت في السعودية والصفقة في الأردن؛ لذلك لم أقترح كليك/u);
  assert.doesNotMatch(r.text, NUMBERS_INVENTED);
  // The chat says the same, and still agrees nothing.
  const answer = await ask(saBuyerInJo, `شو تنصحني ادفع ${ref(id)}`);
  assert.match(answer.body, /لم أقترح كليك/u, answer.body);
  assert.equal(answer.deal.agreedMethod, null);
});

test("PR-09 once a method is agreed, the question answers with the agreement instead of re-recommending", async () => {
  const id = await order(await listing(joSeller, `سماعة لاسلكية ${randomUUID().slice(0, 4)}`, "40.000"), joBuyer);
  const chosen = await request(`/orders/${id}/deal-card/actions`, "POST", { action: { type: "CHOOSE", method: "CASH_IN_PERSON" } }, joBuyer.cookie);
  assert.equal(chosen.status, 200, chosen.raw);
  assert.equal((await card(id, joBuyer)).recommendation, null);
  const answer = await ask(joBuyer, `ما أفضل طريقة للدفع ${ref(id)}`);
  assert.match(answer.body, /اتفقتما على كاش عند التسليم يدًا بيد/u, answer.body);
});
