/**
 * A seller names their own listing by when they posted it and what it is (owner request
 * 2026-12-21): «غير سعر الجاكيت اللي رفعته قبل أسبوع إلى 8», «خصم 20% لمدة يومين على اللي نزلته
 * أمس», «وقف آخر واحد حطيته». The reference resolves only against the seller's own live listings
 * by the server's createdAt; several matches are a pick list, never a guess; a question that is not
 * a command is left alone. Every change still goes through the review card and «نعم».
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { extractListingReference, extractNamedReference } from "../src/ai/listing-reference";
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

test("LR-01 the reference is read out of the sentence; the command is what is left", () => {
  const now = new Date("2026-12-21T09:00:00Z");
  const week = extractListingReference("غيّر سعر الجاكيت اللي رفعته قبل أسبوع إلى 8", now)!;
  assert.equal(week.name, "الجاكيت");
  assert.match(week.command, /^غير السعر (?:الى|الي) 8$/u);
  assert.ok(week.window!.from < new Date(now.getTime() - 7 * DAY) && week.window!.to > new Date(now.getTime() - 7 * DAY));
  const yesterday = extractListingReference("خصم 20% لمدة يومين على اللي نزلته أمس", now)!;
  assert.equal(yesterday.name, undefined);
  assert.match(yesterday.command, /^خصم 20% لمد[ةه] يومين$/u);
  assert.equal(yesterday.window!.to.toISOString(), "2026-12-20T21:00:00.000Z", "midnight in UTC+3");
  assert.equal(extractListingReference("وقف آخر واحد حطيته", now)!.order, "NEWEST");
  assert.equal(extractListingReference("وقف آخر واحد حطيته", now)!.command, "وقف");
  assert.equal(extractListingReference("افتح الإعلان اللي نشرته الشهر الماضي", now)!.window!.from.toISOString(), "2026-10-31T21:00:00.000Z");
  const sofa = extractListingReference("الكنبة اللي حطيتها من أسبوعين", now)!;
  assert.match(sofa.name ?? "", /^الكنب[ةه]$/u);
  assert.ok(sofa.window!.from < new Date(now.getTime() - 14 * DAY) && sofa.window!.to > new Date(now.getTime() - 14 * DAY));
  assert.equal(extractListingReference("وين الجوال؟", now), undefined);
  assert.equal(extractListingReference("غير السعر الى 8", now), undefined);
  const named = extractNamedReference("غير وصف الجاكيت إلى جاكيت جلد طبيعي بحالة ممتازة")!;
  assert.equal(named.name, "الجاكيت");
  assert.equal(named.command, "غير الوصف إلى جاكيت جلد طبيعي بحالة ممتازة");
  const offer = extractNamedReference("خصم 20% على الجاكيت لمدة يومين")!;
  assert.equal(offer.name, "الجاكيت");
  assert.match(offer.command, /^خصم 20% لمد[ةه] يومين$/u);
  assert.equal(extractNamedReference("غير العنوان الثاني إلى كنبة"), undefined, "an ordinal is not a name");
  assert.equal(extractNamedReference("غير الوصف الى شيء"), undefined);
});

test("LR-02 conversation: time, description, newest; a review card each time, nothing changed before «نعم»", async () => {
  const cookie = await seller("بائع المراجع الزمنية");
  const jacketWeek = await publish(cookie, "جاكيت جلد بني", "20");
  const sofaYesterday = await publish(cookie, "كنبة ثلاثية رمادية", "120");
  const jacketMonth = await publish(cookie, "جاكيت شتوي أسود", "30");
  const lamp = await publish(cookie, "مصباح مكتب", "10");
  await ageDays(jacketWeek, 7);
  // Noon yesterday by the UTC+3 calendar the words use; a fixed number of hours is two days ago just after midnight.
  const startOfToday = Math.floor((Date.now() + 3 * 3_600_000) / DAY) * DAY - 3 * 3_600_000;
  await ageDays(sofaYesterday, (Date.now() - startOfToday + DAY / 2) / DAY);
  await ageDays(jacketMonth, 35);
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;

  const price = await turn(cookie, conv, "غيّر سعر الجاكيت اللي رفعته قبل أسبوع إلى 8");
  assert.equal(price.payload.managementPreview?.listingId, jacketWeek, price.body);
  assert.equal((await row(jacketWeek)).unitPriceMinor, 20_000, "nothing changes before confirmation");
  assert.match((await turn(cookie, conv, "نعم")).body, /تم تنفيذ التغيير/u);
  assert.equal((await row(jacketWeek)).unitPriceMinor, 8_000);

  const offer = await turn(cookie, conv, "خصم 20% لمدة يومين على اللي نزلته أمس");
  assert.equal(offer.payload.managementPreview?.listingId, sofaYesterday, offer.body);
  assert.match(offer.payload.managementPreview.afterValue, /خصم 20%/u);
  await turn(cookie, conv, "إلغاء");
  assert.equal((await row(sofaYesterday)).data.temporaryOffer ?? null, null);

  const pause = await turn(cookie, conv, "وقف آخر واحد حطيته");
  assert.equal(pause.payload.managementPreview?.listingId, lamp, pause.body);
  await turn(cookie, conv, "إلغاء");

  const named = await turn(cookie, conv, "غير وصف الكنبة إلى كنبة ثلاثية رمادية نظيفة جدا مع وسائد");
  assert.equal(named.payload.managementPreview?.listingId, sofaYesterday, named.body);
  await turn(cookie, conv, "إلغاء");
});

test("LR-03 two matches are a pick list; none is said plainly; a question is not taken over", async () => {
  const cookie = await seller("بائع المطابقات");
  const a = await publish(cookie, "جاكيت جينز أزرق", "20");
  const b = await publish(cookie, "جاكيت رياضي", "25");
  await ageDays(a, 3);
  await ageDays(b, 4);
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;

  const two = await turn(cookie, conv, "غير سعر الجاكيت اللي رفعته إلى 9");
  assert.match(two.body, /لديك 2 إعلانات تطابق/u, two.body);
  assert.equal(two.payload.managementPreview, undefined, "no guess");
  assert.equal((await row(a)).unitPriceMinor, 20_000);
  assert.equal((await row(b)).unitPriceMinor, 25_000);

  const none = await turn(cookie, conv, "غير سعر الساعة اللي رفعتها أمس إلى 5");
  assert.match(none.body, /لم أجد ضمن إعلاناتك/u, none.body);

  const question = await turn(cookie, conv, "الجوال اللي نزلته أمس شو مواصفاته؟");
  assert.doesNotMatch(question.body, /لم أجد ضمن إعلاناتك|لديك \d+ إعلانات تطابق/u, question.body);

  // A stranger's listing is never found by its description.
  const stranger = await seller("بائع آخر");
  const strangerConv = (await req("/ai/conversations", "POST", {}, stranger)).data.id;
  const foreign = await turn(stranger, strangerConv, "غير سعر الجاكيت اللي رفعته إلى 1");
  assert.match(foreign.body, /لم أجد ضمن إعلاناتك/u, foreign.body);
  assert.equal((await row(a)).unitPriceMinor, 20_000);
});
