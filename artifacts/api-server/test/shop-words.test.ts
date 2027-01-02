/**
 * DINAR_SHOP_WORDS: how a shop owner talks about the order being prepared, read by code. Real HTTP,
 * loopback DB; a model call fails the test.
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
process.env.DINAR_SHOP_WORDS = "true";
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
const [seller, second, third, buyer] = await Promise.all(["مورد أول", "مورد ثان", "مورد ثالث", "محل تجريبي"].map(register));
const TIERS = [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 50, unitPrice: "3.5" }];
async function publish(who: { cookie: string }, title: string, extra: object = {}, barcode?: string) {
  const made = await request("/listings", "POST", { title: `${title} ${randomUUID().slice(0, 5)}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "5.000", inventoryMode: "LIMITED", availableQuantity: 200, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", wholesaleTiers: TIERS, minOrderQuantity: 5, ...extra }, who.cookie);
  assert.equal(made.status, 201, made.raw);
  if (barcode) await db.update(offers).set({ data: sql`${offers.data} || ${JSON.stringify({ catalogImport: { barcode } })}::jsonb` }).where(eq(offers.id, made.data.id));
  return made.data.id as string;
}


const calls: string[] = [];
(app as any).locals.conversationModelGateway = { async proposeToolCall() { calls.push("model"); throw new Error("no model"); } };
const { shopCommand, shopWordsOf } = await import("../src/ai/shop-words-turn");
const tag = randomUUID().slice(0, 4);
const DRINK = `مشروبكلام${tag}`;
const cheap = await publish(seller!, DRINK);
const dear = await publish(second!, DRINK, { unitPrice: "6.000", wholesaleTiers: undefined, minOrderQuantity: undefined });
const tea = await publish(third!, `شايكلام${tag}`, { unitPrice: "3.000", wholesaleTiers: undefined, minOrderQuantity: undefined });
const talk = async (who = buyer!) => {
  const id = (await request("/ai/conversations", "POST", {}, who.cookie)).data.id as string;
  return async (message: string) => {
    const said = await request(`/ai/conversations/${id}/turns`, "POST", { message }, who.cookie);
    assert.equal(said.status, 200, said.raw);
    const plan = /"supplyOrder":"([0-9a-f-]{36})"/.exec(said.raw)?.[1];
    const lines = plan ? (await request(`/supply-orders/${plan}`, "GET", undefined, who.cookie)).data.lines : undefined;
    return { raw: said.raw, lines, counts: lines?.map((line: any) => line.quantity) };
  };
};
const order = (who: { cookie: string }, line: any, subtotal: number) =>
  request("/direct-orders", "POST", { listingId: line.choices[0].listingId, ref: line.ref, quantity: line.quantity, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: subtotal, another: true, address: { city: "عمان", area: "خلدا", details: "شارع تجريبي 1" } }, who.cookie);

await test("SW-01 the whole sentence is understood, or it is left alone", () => {
  assert.deepEqual(shopWordsOf("جاسم، بدي 10 كراتين مونتك"), { kind: "ONE", item: { quantity: 10, name: "مونتك" } });
  assert.deepEqual(shopWordsOf("الأول، ضيفلي ١٠ كراتين"), { kind: "ADD", quantity: 10, ordinal: 1 });
  assert.deepEqual(shopWordsOf("زيدلي كمان خمسة"), { kind: "ADD", quantity: 5 });
  assert.deepEqual(shopWordsOf("لا، رجّعهم 10"), { kind: "SET", quantity: 10 });
  assert.deepEqual(shopWordsOf("ضيف 5 كراتين شاي"), { kind: "ADD", quantity: 5, name: "شاي", pack: true });
  assert.deepEqual(shopWordsOf("بدي أطلب لمحلّي مشروبات وسناكس ومواد تنظيف"), { kind: "LIST_WITHOUT_COUNTS", names: ["مشروبات", "سناكس", "مواد تنظيف"] });
  assert.equal(shopWordsOf("جهزلي طلبي المعتاد")?.kind, "USUAL");
  assert.deepEqual(shopWordsOf("بدي أطلب نفس طلبية الأسبوع الماضي، بس هالمرة بدي أوفر شوي"), { kind: "LAST_WEEK", cheaper: true });
  for (const other of ["هاتلي المشروب اللي حكينا عنه قبل شوي، بس مش العادي", "الطلب وصلني ناقص، ومش أول مرة بصير معي", "بدي 2 كرسي", "بدي شقة 3 غرف", "وين طلبيتي", "طلباتي", "خلي السعر 10", "ضيف صورة للإعلان", "حط خصم 10 بالمية", "زيد السعر 5 دنانير", "اشتري الأول", "نفس طلبية الأسبوع الماضي بس بدون الشاي", "ابحث عن مونتك"])
    assert.ok(!["ONE", "SET", "SHOW", "LAST_WEEK", "USUAL"].includes(shopWordsOf(other)?.kind ?? "") && !shopWordsOf(other)?.hasOwnProperty("quantity"), `${other}: ${JSON.stringify(shopWordsOf(other))}`);
  assert.equal(shopCommand("شوفلي مين أرخص واحد ببيع مونتك"), "أرخص مونتك");
  assert.equal(shopCommand("بدي أبعت طرد من عمّان للزرقاء"), "ابي توصيل طرد من عمان الى الزرقاء");
  assert.equal(shopCommand("مين ببيع سيارات"), "مين ببيع سيارات");
  for (const said of ["بدي أشتري بضاعة جملة", "عندي بقالة وبدي أشتري بضاعة جملة", "بدي أشتري بالجملة", "بدي أطلب بضاعة لمحلي"]) assert.equal(shopCommand(said), "طلبية:", said);
  for (const said of ["عندي بقالة وبدي أسجلها", "بدي أشتري طاولة", "بدي أبيع بضاعة جملة"]) assert.equal(shopCommand(said), said, said);
});

await test("SW-02 a list grows, changes and is shown by talking; nothing is ordered", async () => {
  const say = await talk();
  assert.deepEqual((await say(`بدي 10 كراتين ${DRINK}`)).lines[0].choices.map((choice: any) => choice.listingId), [cheap, dear]);
  const second = await say("الثاني، ضيفلي 10 كراتين");
  assert.deepEqual([second.counts, second.lines[0].choices[0].listingId], [[10], dear], "the second supplier, the count said");
  assert.equal((await say("اختار الأرخص")).lines[0].choices[0].listingId, cheap);
  assert.deepEqual((await say("زيدلي كمان 5")).counts, [15]);
  assert.deepEqual((await say("لا، رجّعهم 10")).counts, [10]);
  assert.deepEqual((await say(`ضيف 4 كراتين شايكلام${tag}`)).counts, [10, 4]);
  assert.deepEqual((await say("ورجيني طلبيتي")).counts, [10, 4]);
  assert.match((await say("زيد المشروبات")).raw, /كم أزيد من «مشروبات»/u);
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).length, 0);
});

await test("SW-03 a line sent from an earlier card is one order, and its count no longer changes", async () => {
  const say = await talk();
  const first = await say(`بدي 10 كراتين ${DRINK}`);
  const changed = await say("زيدلي كمان 5");
  assert.equal(changed.lines[0].ref, first.lines[0].ref);
  const sent = await order(buyer!, first.lines[0], 40_000);
  assert.equal(sent.status, 201, sent.raw);
  const again = await order(buyer!, changed.lines[0], 60_000);
  assert.equal(again.data.orderId, sent.data.orderId, "the same line is never a second order");
  assert.match((await say("رجعهم 3")).raw, /هذا الطلب أُرسل إلى المورد/u);
  const more = await say("زيدلي كمان 12");
  assert.deepEqual(more.lines.map((line: any) => [line.state, line.quantity]), [["SENT", 10], ["READY", 12]], "what was ordered, and more of it as a new line");
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer!.id))).length, 1);
});

await test("SW-04 a shown offer joins the list; the usual order and last week's come from the buyer's own orders", async () => {
  const say = await talk();
  await say(`ابحث عن شايكلام${tag}`);
  const added = await say("ضيف الأول للسلة");
  assert.deepEqual([added.lines.length, added.lines[0].choices[0].listingId], [1, tea]);
  const usual = await (await talk())("جهزلي طلبي المعتاد");
  assert.deepEqual([usual.counts, usual.lines[0].choices[0].listingId], [[10], cheap]);
  await db.update(orders).set({ createdAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(orders.buyerId, buyer!.id));
  assert.deepEqual((await (await talk())("بدي أطلب نفس طلبية الأسبوع الماضي، بس هالمرة بدي أوفر شوي")).counts, [10]);
  assert.match((await (await talk(third!))("جهزلي طلبي المعتاد")).raw, /لا أجد طلبات سابقة/u, "another account's orders are never read");
});

await test("SW-05 a visitor gets the sign-up card; off, nothing is claimed; no model was asked", async () => {
  const { guestWholesaleAsk } = await import("../src/lib/guest-asks");
  assert.equal(guestWholesaleAsk("بدي 10 كراتين مونتك"), true);
  assert.deepEqual(calls, []);
  process.env.DINAR_SHOP_WORDS = "false";
  assert.equal(guestWholesaleAsk("بدي 10 كراتين مونتك"), false);
  assert.equal(shopCommand("شوفلي مين أرخص واحد ببيع مونتك"), "شوفلي مين أرخص واحد ببيع مونتك");
  const { executeShopWordsTurn } = await import("../src/ai/shop-words-turn");
  assert.equal(await executeShopWordsTurn({ conversationId: "x", message: "زيدلي كمان 5", market: {} as never, actorId: buyer!.id }), null);
});

server.close();
await pool.end();
