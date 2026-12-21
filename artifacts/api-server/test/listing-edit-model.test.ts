/**
 * PR-9 (owner request 2026-12-21): an edit in the seller's own phrasing that no fixed parser reads
 * is proposed by the model as data. The server keeps only values written in the message, resolves
 * the listing among the seller's own live listings, and shows one review card for several fields;
 * a discount with no duration asks for it. No live model: the extractor is injected.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { looksLikeListingEdit, planListingEdit, type ListingEditExtractor } from "../src/ai/listing-edit-extraction";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.9.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  const payloads = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload);
  return { payload: payloads.find((p: any) => p?.managementPreview) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 5 + 7919 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}
const fields = (title: string, unitPrice = "20") => ({
  title,
  description: `${title} بحالة ممتازة ومناسبة للاستخدام اليومي`,
  category: "إلكترونيات",
  categoryId: "electronics",
  area: "خلدا",
  city: "عمان",
  attributes: { condition: "جديد", brand: "DINAR" },
  unitPrice,
  inventoryMode: "LIMITED",
  availableQuantity: 5,
  fulfilmentType: "PICKUP",
  pricingMode: "FIXED",
  imageUrl: "https://images.example.test/offer.png",
  imageUrls: [],
  contactSharing: { phone: true, whatsapp: false },
});
async function publish(cookie: string, title: string, unitPrice = "20") {
  const created = await req("/listings", "POST", { ...fields(title, unitPrice), clientRequestId: randomUUID() }, cookie);
  assert.equal(created.status, 201, created.text);
  return created.data.id as string;
}
const DAY = 86_400_000;
const row = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!;
const ageDays = async (id: string, days: number) => { await db.update(offers).set({ createdAt: new Date(Date.now() - days * DAY) }).where(eq(offers.id, id)); };

const calls: Array<{ message: string; listings: Array<{ position: number; title: string }> }> = [];
const proposals = new Map<string, unknown>();
app.locals.listingEditExtractor = (async (input) => {
  calls.push(input);
  return proposals.get(input.message) ?? null;
}) satisfies ListingEditExtractor;

test("LE-01 a proposal counts only when every value is in the seller's words", () => {
  assert.ok(looksLikeListingEdit("نزّل سعر الكنبة لـ 80 وخلي الكمية 3"));
  assert.ok(!looksLikeListingEdit("ابحث عن كنبة رمادية"));
  const message = "نزّل سعر الكنبة لـ 80 وخلي الكمية 3 وغيّر المدينة إلى إربد";
  const plan = planListingEdit({ listing: { title: "الكنبة" }, changes: [{ field: "price", value: "80" }, { field: "quantity", value: "3" }, { field: "city", value: "اربد" }] }, message);
  assert.equal(plan.kind, "CHANGES");
  assert.deepEqual(plan.kind === "CHANGES" && plan.commands, ["غير السعر الى 80", "غير الكمية الى 3", "غير المدينة الى إربد"], "the city keeps the seller's spelling");
  assert.equal(planListingEdit({ changes: [{ field: "price", value: "50" }] }, message).kind, "NONE", "a price the seller never said");
  assert.equal(planListingEdit({ changes: [{ field: "title", value: "كنبة فاخرة" }] }, message).kind, "NONE", "a title the seller never wrote");
  assert.equal(planListingEdit({ changes: [{ field: "price", value: "80" }], extra: true }, message).kind, "NONE", "unknown keys are refused");
  assert.equal(planListingEdit({ changes: [] }, message).kind, "NONE");
  assert.equal(planListingEdit("not json", message).kind, "NONE");
  assert.equal(planListingEdit({ changes: [{ field: "discount", percent: 15 }] }, "سو خصم 15% على الجاكيت").kind, "ASK_DURATION");
  assert.equal(planListingEdit({ changes: [{ field: "discount", percent: 15, durationValue: 3, durationUnit: "DAY" }] }, "سو خصم 15% على الجاكيت").kind, "ASK_DURATION", "a duration the seller never said");
  const offer = planListingEdit({ changes: [{ field: "discount", percent: 15, durationValue: 3, durationUnit: "DAY" }] }, "سو خصم 15% على الجاكيت لمدة 3 أيام");
  assert.deepEqual(offer.kind === "CHANGES" && offer.commands, ["خصم 15% لمدة 3 ايام"]);
  const titled = planListingEdit({ listing: { title: "جاكيت أزرق" }, changes: [{ field: "price", value: "80" }] }, message);
  assert.equal(titled.kind === "CHANGES" && titled.listing.title, undefined, "a listing name the seller never wrote is dropped");
});

test("LE-02 several fields in one message: one review card, nothing changed before «نعم»", async () => {
  const cookie = await seller("بائع التعديل بالنموذج");
  const sofa = await publish(cookie, "كنبة ثلاثية رمادية", "120");
  await publish(cookie, "مصباح مكتب", "10");
  const stranger = await seller("بائع آخر");
  await publish(stranger, "طاولة خشب بلوط", "60");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const message = "نزّل سعر الكنبة لـ 80 وخلي الكمية 3 لو سمحت";
  proposals.set(message, { listing: { title: "الكنبة" }, changes: [{ field: "price", value: "80" }, { field: "quantity", value: "3" }] });
  const review = await turn(cookie, conv, message);
  assert.equal(review.payload.managementPreview?.listingId, sofa, review.body);
  assert.equal(review.payload.managementPreview.fieldLabel, "السعر، الكمية");
  assert.match(review.payload.managementPreview.afterValue, /السعر: 80\.000 · الكمية: 3/u);
  assert.match(review.body + String(review.payload.prompt ?? ""), /معاينة فقط/u);
  const seen = calls.find((call) => call.message === message)!;
  assert.deepEqual(seen.listings.map((item) => item.title).sort(), ["كنبة ثلاثية رمادية", "مصباح مكتب"], "only the seller's own titles reach the model");
  assert.equal((await row(sofa)).unitPriceMinor, 120_000, "nothing changes before confirmation");
  assert.match((await turn(cookie, conv, "نعم")).body, /تم تنفيذ التغيير/u);
  const after = await row(sofa);
  assert.equal(after.unitPriceMinor, 80_000);
  assert.equal(after.availableQuantity, 3);
});

test("LE-03 ungrounded values, missing duration, several matches and foreign names never change anything", async () => {
  const cookie = await seller("بائع حالات التعديل");
  const brown = await publish(cookie, "جاكيت جلد بني", "20");
  await publish(cookie, "جاكيت شتوي أسود", "30");
  await publish(cookie, "مصباح مكتب", "10");
  const other = await seller("بائع غريب");
  await publish(other, "طاولة خشب بلوط", "60");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const vague = "عدّل سعر الجاكيت البني شوي لو تقدر";
  proposals.set(vague, { listing: { title: "الجاكيت البني" }, changes: [{ field: "price", value: "15" }] });
  const none = await turn(cookie, conv, vague);
  assert.equal(none.payload.managementPreview, undefined, none.body);
  const discount = "ابغى اسوي خصم 15% على الجاكيت البني";
  proposals.set(discount, { listing: { title: "الجاكيت البني" }, changes: [{ field: "discount", percent: 15 }] });
  const ask = await turn(cookie, conv, discount);
  assert.match(ask.body + String(ask.payload.prompt ?? ""), /لكم مدة تريد الخصم/u, ask.body);
  assert.equal(ask.payload.managementPreview, undefined);
  const both = "نزّل سعر الجاكيت لـ 12 لو سمحت";
  proposals.set(both, { listing: { title: "الجاكيت" }, changes: [{ field: "price", value: "12" }] });
  const pick = await turn(cookie, conv, both);
  assert.match(pick.body + String(pick.payload.prompt ?? ""), /لديك 2 إعلانات تطابق/u, pick.body);
  assert.equal(pick.payload.managementPreview, undefined);
  const foreign = "نزّل سعر الطاولة لـ 40 لو سمحت";
  proposals.set(foreign, { listing: { title: "الطاولة" }, changes: [{ field: "price", value: "40" }] });
  const strange = await turn(cookie, conv, foreign);
  assert.match(strange.body + String(strange.payload.prompt ?? ""), /لم أجد ضمن إعلاناتك/u, strange.body);
  assert.equal(strange.payload.managementPreview, undefined);
  const priced = "نزّل سعر الجاكيت البني لـ 15 وخلي الوصف جاكيت جلد طبيعي نظيف جدا";
  proposals.set(priced, { listing: { title: "الجاكيت البني" }, changes: [{ field: "price", value: "15" }, { field: "description", value: "جاكيت جلد طبيعي نظيف جدا" }] });
  const ok = await turn(cookie, conv, priced);
  assert.equal(ok.payload.managementPreview?.listingId, brown, ok.body);
  await turn(cookie, conv, "إلغاء");
  assert.equal((await row(brown)).unitPriceMinor, 20_000, "a cancelled review changes nothing");
  const before = calls.length;
  await turn(cookie, conv, "ابحث عن كنبة رمادية");
  assert.equal(calls.length, before, "a search is never sent to the extractor");
});
