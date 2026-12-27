/**
 * Delivery in a listing draft: an individual seller offers it in their own words, its fee never becomes
 * the item's price, and the draft card's buttons reach the draft even after another reply.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, offers, pool } from "@workspace/db";
import app from "../src/app";
import { takeDelivery } from "../src/ai/draft-field-edit";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, { DINAR_DIRECT_ORDERS: "true", DINAR_QUICK_SELL: "true" });

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { "content-type": "application/json", origin, cookie, "X-Forwarded-For": `198.51.7.${(ip++ % 250) + 1}` }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await r.text();
  let data: any;
  try { data = JSON.parse(text); } catch { /* an event stream */ }
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function account(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const phoneNumber = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const made = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(made.status, 201, made.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, made.cookie);
  const chat = (await req("/ai/conversations", "POST", {}, made.cookie)).data;
  const conv = chat.id ?? chat.conversation?.id;
  const say = async (message: string, imageObjectPaths?: string[]) => {
    const r = await req(`/ai/conversations/${conv}/turns`, "POST", { message, clientMessageId: randomUUID(), ...(imageObjectPaths ? { imageObjectPaths } : {}) }, made.cookie);
    const done = r.text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return {}; } }).find((e: any) => e.type === "complete");
    const payloads = (done?.assistantMessage?.blocks ?? []).map((b: any) => b.payload);
    return { body: String(done?.assistantMessage?.body ?? ""), payload: payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, raw: r.text };
  };
  return { cookie: made.cookie, say };
}

test("DD-01 the delivery words leave the sentence, with their own area and fee", () => {
  const cases: [string, string, string | undefined][] = [
    ["التوصيل متاح داخل عمان بـ 3 دنانير", "", "داخل عمان بـ 3 دنانير"],
    ["مع توصيل", "", undefined],
    ["أوصلها لباب البيت", "", "لباب البيت"],
    ["بوصلها داخل عمان مجانا", "", "داخل عمان مجانا"],
    ["بدي أبيع طاولة خشب بـ 60 دينار مع توصيل داخل عمان بـ 3 دنانير", "بدي أبيع طاولة خشب بـ 60 دينار", "داخل عمان بـ 3 دنانير"],
    ["كرسي مكتب، التوصيل بـ 2.5 دينار، السعر 45 دينار", "كرسي مكتب، السعر 45 دينار", "بـ 2.5 دينار"],
    ["طاولة بـ 60 دينار شامل التوصيل", "طاولة بـ 60 دينار", "مشمول بالسعر"],
    ["طاولة مع توصيل بـ 3 دنانير والسعر 60 دينار", "طاولة والسعر 60 دينار", "بـ 3 دنانير"],
  ];
  for (const [said, rest, note] of cases) {
    const taken = takeDelivery(said);
    assert.deepEqual([taken.rest, taken.delivery?.offered, taken.delivery?.note], [rest, true, note], said);
  }
  for (const said of ["بدون توصيل", "التوصيل غير متاح", "ما في توصيل", "استلام فقط"]) assert.deepEqual(takeDelivery(said).delivery, { offered: false }, said);
  for (const said of ["في توصيل؟", "بدي أبيع دراجة توصيل طلبات بـ 200 دينار", "بوصلة قديمة للبيع بـ 10 دنانير", "أقدم خدمة توصيل داخل عمان", "طاولة بـ 60 دينار"]) assert.equal(takeDelivery(said).delivery, undefined, said);
});

test("DD-02 an individual seller offers delivery; the item keeps its price and the buyer sees the terms", async () => {
  const seller = await account("بائع يوصل");
  const photo = await uploadListingPhoto(`${origin}/api`, seller.cookie);
  const card = await seller.say("بدي أبيع طاولة خشب مستعملة بـ 60 دينار", [photo]);
  assert.equal(card.payload.draft?.unitPrice, "60", `${card.body} | ${card.raw.slice(-900)}`);
  if (!card.payload.draft.category) await seller.say("أثاث");
  const told = await seller.say("التوصيل متاح داخل عمان بـ 3 دنانير");
  assert.deepEqual([told.payload.draft?.unitPrice, told.payload.draft?.fulfilmentType, told.payload.draft?.deliveryNote], ["60", "DELIVERY", "داخل عمان بـ 3 دنانير"], told.body);
  assert.match(told.body, /سعر المنتج كما هو: 60/u);
  assert.ok(told.payload.draftReview.fields.some((field: any) => /داخل عمان بـ 3/u.test(String(field.value))), JSON.stringify(told.payload.draftReview.fields));
  assert.equal((await seller.say("بدون توصيل")).payload.draft?.fulfilmentType, "PICKUP");
  assert.equal((await seller.say("بوصلها داخل عمان بـ 3 دنانير")).payload.draft?.fulfilmentType, "DELIVERY");
  for (const answer of ["المنطقة خلدا", "الكمية 1"]) await seller.say(answer);
  // «رقمي» is the seller's phone: the category, the price and the delivery stay as they were.
  const phone = await seller.say("استخدم رقمي");
  assert.deepEqual([phone.payload.draft?.categoryId, phone.payload.draft?.unitPrice, phone.payload.draft?.fulfilmentType], [told.payload.draft.categoryId, "60", "DELIVERY"], phone.body);

  // The card's own button, then another reply in between, then «نشر العرض».
  const edit = await seller.say("أبي أعدل المسودة");
  assert.match(edit.body, /ماذا تريد أن تغيّر/u);
  assert.equal(edit.payload.draft?.unitPrice, "60", JSON.stringify(edit.payload).slice(0, 700));
  await seller.say("شو طلباتي؟");
  const review = await seller.say("انشر العرض");
  assert.equal(review.payload.draftStep, "publish_review", `${review.body} ${JSON.stringify(review.payload).slice(0, 500)}`);
  assert.match((await seller.say("أبي أعدل المسودة")).body, /ماذا تريد أن تغيّر/u);
  await seller.say("انشر العرض");
  const published = await seller.say("نعم");
  assert.equal(published.payload.draftStep, "published", published.body);
  const [offer] = await db.select().from(offers).where(eq(offers.id, published.payload.resourceId));
  assert.equal((offer!.data as any).fulfilmentType, "DELIVERY");
  const buyer = await account("مشتري");
  const form = await req(`/direct-orders/form?listingId=${offer!.id}&ref=${randomUUID()}`, "GET", undefined, buyer.cookie);
  assert.equal(form.data.listing?.fulfilment, "DELIVERY", form.text);
  assert.equal(form.data.listing.deliveryNote, "داخل عمان بـ 3 دنانير");
  assert.equal(form.data.listing.unitPriceMinor, 60_000);
});

test("DD-03 one sentence: the table is 60 and the delivery is 3", async () => {
  const seller = await account("بائع بجملة");
  const card = await seller.say("بدي أبيع طاولة خشب بـ 60 دينار مع توصيل داخل عمان بـ 3 دنانير");
  assert.deepEqual([card.payload.draft?.unitPrice, card.payload.draft?.fulfilmentType], ["60", "DELIVERY"], card.body);
  assert.doesNotMatch(String(card.payload.draft?.title), /توصيل/u);
  assert.doesNotMatch(String(card.payload.draft?.description ?? ""), /توصيل/u);
});
