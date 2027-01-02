/**
 * Joining Jassim in everyday words (DINAR_JOURNEY_WORDS). Loopback DB; the model is a stub that always fails.
 *  JW-01 off: nothing is rewritten and no card is added.
 *  JW-02 everyday sentences reach the commands that exist; near ones are left alone.
 *  JW-03 short answers complete the question Jassim asked, and «لا» is never read as a yes.
 *  JW-04 a supplier, a driver, a delivery company, a business and an employer finish with no model call.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, markets, offers, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_WHOLESALE_ORDERS = "true";
process.env.DINAR_BULK_COMPARE = "true";
process.env.DINAR_SUPPLIER_COMPARE = "true";
delete process.env.DINAR_TRADER_PRICES;
process.env.DINAR_COMBINED_ORDER = "true";
process.env.DINAR_JOURNEY_WORDS = "true";
process.env.DINAR_MY_PLACE = "true";
process.env.DINAR_DRIVER_WORK = "true";
process.env.DINAR_SHEET_TEMPLATE = "true";
process.env.DINAR_SHEET_IMPORT = "true";
process.env.DINAR_CATALOG_IMPORT = "true";
process.env.DINAR_CHAT_FULL_CONTROL = "true";
process.env.DINAR_QUICK_BUY = "true";
process.env.DINAR_QUICK_OFFER = "true";
process.env.DINAR_QUICK_PROMOTE = "true";
process.env.DINAR_QUICK_SELL = "true";
process.env.DINAR_DELIVERY_CHAT = "true";
process.env.DINAR_DELIVERY_CARD = "true";
process.env.DINAR_DELIVERY_STANDARD = "true";
process.env.DINAR_DELIVERY_FARE = "true";
process.env.DINAR_DELIVERY_OWN = "true";
process.env.DINAR_DELIVERY_PROBLEMS = "true";
process.env.DINAR_COMPOUND_TASKS = "true";
process.env.DINAR_HYBRID_SEARCH = "true";
process.env.DINAR_LEAN_PROMPT = "true";
process.env.DINAR_RICH_ANSWERS = "true";
process.env.DINAR_ANSWER_FORM = "true";
process.env.DINAR_EXPLAIN_DRAWINGS = "true";
process.env.DINAR_DIALECT_STYLE = "true";
process.env.DINAR_MY_PLACE = "true";
process.env.DINAR_DEAL_THREAD = "true";
process.env.DINAR_DRIVER_WORK = "true";
process.env.DINAR_DRIVER_STEPS = "true";
process.env.DINAR_KEEP_WRITTEN_ANSWER = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_LEAN_GREETING="on";process.env.DINAR_LEAN_TOOLS="on";process.env.DINAR_AI_ROUTING_MODE="HYBRID";
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.48.5.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_001 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Whole-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));

const calls: string[] = [];
(app as any).locals.conversationModelGateway = { async proposeToolCall() { calls.push("model"); throw new Error("no model"); } };
const { businessPaperwork, executeSupplierStartTurn, journeyAnswer, journeyCommand, platformFactTurn } = await import("../src/ai/journey-words");

await test("JW-01 off: nothing changes", () => {
  process.env.DINAR_JOURNEY_WORDS = "false";
  assert.equal(journeyCommand("بدي أوظف محاسب في عمان"), "بدي أوظف محاسب في عمان");
  assert.equal(executeSupplierStartTurn("أنا مورد"), null);
  assert.equal(businessPaperwork("أبي أرفع السجل التجاري"), false);
  process.env.DINAR_JOURNEY_WORDS = "true";
});

await test("JW-02 everyday sentences reach the command that exists", () => {
  for (const [said, command] of [
    ["بدي أرفع قائمة منتجاتي", "قالب excel للمنتجات"],
    ["أعطني نموذج القائمة", "قالب excel للمنتجات"],
    ["وين وصل ربط متجري؟", "حاله متجري"],
    ["مناطقي خلدا والجبيهة", "مناطق عملي: خلدا والجبيهة"],
    ["كم سعر الإعلان المميز؟", "انواع الاعلانات"],
    ["بدي إعلان ع الطير", "انشئ حمله جاسم الطائر لمنتجي"],
    ["بدي حملة إعلانية لمتجري", "روج لمتجري"],
    ["بدي أوظف موظفة استقبال في عمان", "انشر وظيفة موظفة استقبال في عمان"],
    ["مين قدم على وظيفتي؟", "المتقدمين"],
    ["بكم إعلان الواجهة", "ما فائدة الإعلان الرئيسي"],
    ["كم سعر الإعلان الجانبي؟", "ما فائدة الإعلان الجانبي"],
    ["عندي شركة توصيل وبدي أنضم", "سجل شركة توصيل"],
    ["بدي ألغي طلبي", "الغ طلبي"],
    ["شو في طلبات توصيل؟", "اعرض لي طلبات توصيل"],
    ["ورجيني طلبات التوصيل", "اعرض لي طلبات توصيل"],
    ["بدي أشتكي على بائع", "افتح لي شكوى على الطلب"],
    ["شو وضع طلبي كسائق", "حالة تسجيلي كسائق"],
  ] as const) assert.equal(journeyCommand(said), command, said);
  for (const said of ["بدي سيارة في عمان", "كم سعر الطاولة؟", "بدي طير كناري", "بدي أبيع قالب كيك", "وين وصل طلبي؟", "بدي أتوظف محاسب", "كم سعر واجهة زجاج؟", "بدي شركة توصيل لطرد"])
    assert.equal(journeyCommand(said), said);
  for (const said of ["أنا مورد", "أنا مورد وبدي أبيع جملة على جاسم", "كيف أسجل كمورد؟", "سجلني كموزع"]) assert.ok(executeSupplierStartTurn(said), said);
  for (const said of ["بدي مورد أجهزة", "أنا مورد مشروبات كرتونة 5 دنانير"]) assert.equal(executeSupplierStartTurn(said), null, said);
  assert.match(JSON.stringify(executeSupplierStartTurn("أنا مورد")), /نموذج قائمة المنتجات/u);
  delete process.env.DINAR_SHEET_TEMPLATE;
  assert.doesNotMatch(JSON.stringify(executeSupplierStartTurn("أنا مورد")), /نموذج قائمة المنتجات/u, "no button for a file that is switched off");
  process.env.DINAR_SHEET_TEMPLATE = "true";
});

await test("JW-02b what Jassim charges, holds and deletes is answered the same way every time", () => {
  for (const [said, title] of [["كم عمولة جاسم", "لا عمولة"], ["هل جاسم بياخذ نسبة؟", "لا عمولة"], ["هل جاسم يمسك فلوسي", "لا يمسك مالك"], ["كيف أدفع؟", "كيف تدفع"], ["احذف حسابي", "حذف الحساب"], ["بدي أحذف حسابي", "حذف الحساب"]] as const)
    assert.match(JSON.stringify(platformFactTurn(said)), new RegExp(title, "u"), said);
  for (const said of ["كيف أدفع للبائع عند الاستلام اليوم", "احذف إعلاني", "كم نسبة الخصم", "حذف حساب الموظف"]) assert.equal(platformFactTurn(said), null, said);
});

await test("JW-03 a short answer completes the question that was asked", () => {
  const papers = "هل تملك رخصة؟ إن كان نعم اكتب «أملك الرخصة والتأمين».";
  for (const said of ["نعم", "معي رخصة وتأمين ساريين", "أيوه معي"]) assert.equal(journeyAnswer(said, papers), "أملك الرخصة والتأمين", said);
  for (const said of ["لا", "ما معي تأمين", "معي رخصة", "معي رخصة بس التأمين منتهي"]) assert.equal(journeyAnswer(said, papers), undefined, said);
  assert.equal(journeyAnswer("نعم", "هل تريد نشر الإعلان؟"), undefined);
});

const talk = async (name: string) => {
  const who = await register(name);
  const id = (await request("/ai/conversations", "POST", {}, who.cookie)).data.id as string;
  return async (message: string) => {
    const said = await request(`/ai/conversations/${id}/turns`, "POST", { message }, who.cookie);
    assert.equal(said.status, 200, said.raw);
    return said.raw;
  };
};

await test("JW-04 five journeys in everyday words, no model", async () => {
  const supplier = await talk("مورد الكلام");
  assert.match(await supplier("أنا مورد وبدي أبيع جملة على جاسم"), /أهلًا بك موردًا/u);
  assert.match(await supplier("بدي أرفع قائمة منتجاتي"), /ملف Excel جاهز/u);

  process.env.DINAR_CHAT_FULL_CONTROL = "true";
  assert.match(await supplier("بدي ألغي طلبي"), /لا يوجد طلب يمكن إلغاؤه الآن/u);
  delete process.env.DINAR_CHAT_FULL_CONTROL;

  const driver = await talk("سائق الكلام");
  for (const said of ["بدي أشتغل سائق توصيل", "سيارة", "عمان"]) await driver(said);
  assert.match(await driver("معي رخصة وتأمين ساريين"), /سجّلت إقرارك/u);
  assert.match(await driver("نعم"), /DRIVER_ONBOARDING_REVIEW/u);
  assert.match(await driver("نعم"), /DRIVER_STATUS/u);
  // Sent before approval by code was on: decided when the driver asks.
  assert.match(await driver("شو وضع طلبي كسائق"), /بانتظار التحقق/u);
  process.env.DINAR_AUTO_REVIEW = "on";
  assert.match(await driver("شو وضع طلبي كسائق"), /حالة تسجيلك كسائق: معتمد/u);
  delete process.env.DINAR_AUTO_REVIEW;

  const company = await talk("شركة الكلام");
  assert.match(await company("عندي شركة توصيل وبدي أنضم"), /ما اسم الشركة/u);
  await company("اسمها شركة السهم");
  await company("رقم الترخيص 12345");
  const review = await company("عمان");
  assert.match(review, /DRIVER_ONBOARDING_REVIEW/u);
  assert.match(review, /السهم/u);

  const advertiser = await talk("معلن الكلام");
  assert.match(await advertiser("بكم إعلان الواجهة"), /ADS_SHELF|الإعلان الرئيسي/u);

  const business = await talk("نشاط الكلام");
  assert.match(await business("بدي أوثق نشاطي التجاري"), /ما الاسم التجاري/u);
  await business(`مطعم الياسمين ${randomUUID().slice(0, 4)}`);
  assert.match(await business("مطعم"), /وصفًا قصيرًا/u);
  const upload = await business("أبي أرفع السجل التجاري");
  assert.match(upload, /ارفع المستند/u, "the paper is not saved as the description");
  assert.match(await business("الاسم القانوني مؤسسة الياسمين، رقم السجل 987654، المدينة عمان"), /حدّثت بيانات/u);

  const employer = await talk("صاحب عمل");
  await employer("بدي أوظف محاسب في عمان");
  assert.match(await employer("انشر الوظيفة"), /ننشرها بعد هذا السؤال\. ما المهارات/u);
  for (const said of ["excel", "بدون خبرة"]) await employer(said);
  assert.match(await employer("دوام كامل"), /وأين يكون العمل/u);
  await employer("في المكتب");
  assert.match(await employer("500 دينار"), /راجع إعلان الوظيفة/u);
  assert.match(await employer("نعم"), /نُشر|نشرت/u);
  assert.match(await employer("مين قدم على وظيفتي؟"), /متقدم|تقدم/u);
  assert.deepEqual(calls, []);
});

server.close();
await pool.end();
