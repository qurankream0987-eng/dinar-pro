/**
 * E2E blocker (owner roadmap 2026-12-21): «450 ألف دينار» was read as 450. A digit amount keeps its
 * multiplier wherever a price, an offer or a quantity is read: a new sale, the price question, a
 * draft price edit, a published listing's price, a temporary offer and a buyer's proposal.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { expandAmountMultipliers } from "../src/ai/arabic-normalization";
import { priceEdit } from "../src/ai/context-intent";
import { priceProposal } from "../src/ai/price-proposal";
import { createInitialSaleDraft } from "../src/ai/listing-draft";
import { temporaryOfferRequest } from "../src/ai/seller-management";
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
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.7.${(ip++ % 250) + 1}` },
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
  return { payloads, payload: payloads.find((p: any) => p?.managementPreview) ?? payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}

test("AM-01 every price reader keeps the multiplier; a bare «ألف» and other words are untouched", () => {
  assert.equal(expandAmountMultipliers("450 ألف"), "450000");
  assert.equal(expandAmountMultipliers("1.5 مليون دينار"), "1500000 دينار");
  assert.equal(expandAmountMultipliers("1,500 ألف"), "1500000");
  assert.equal(expandAmountMultipliers("20k"), "20000");
  assert.equal(expandAmountMultipliers("5 kg ألف"), "5 kg ألف");
  assert.equal(expandAmountMultipliers("ألفين"), "ألفين");
  assert.deepEqual(priceEdit("غير السعر الى 450 ألف"), { amount: 450_000 });
  assert.deepEqual(priceEdit("خليه 15"), { amount: 15 });
  assert.deepEqual(priceProposal("أعرض 400 ألف بدل 450 ألف"), { amount: 400_000, replaces: 450_000 });
  const offer = temporaryOfferRequest("سوي عرض بسعر 400 ألف لمدة 3 أيام");
  assert.equal(offer && "price" in offer ? offer.price : undefined, "400000");

  const cases: Array<[string, string | undefined, number | undefined]> = [
    ["أبيع شقة في عمان بـ450 ألف دينار", "450000", undefined],
    ["أبيع أرض بسعر 1.5 مليون دينار", "1500000", undefined],
    ["أبيع شقة 450 ألف دينار", "450000", undefined],
    ["أبيع سيارة موديل 2021 ماشية 70 ألف بسعر 9000 دينار", "9000", undefined],
    ["عندي 3 آلاف قطعة قمصان بسعر 5 دنانير", "5", 3000],
    ["أبيع ايفون 15 ب 450", "450", undefined],
  ];
  for (const [message, price, quantity] of cases) {
    const { draft } = createInitialSaleDraft(message);
    assert.equal(draft.unitPrice, price, message);
    if (quantity !== undefined) assert.equal(String(draft.availableQuantity), String(quantity), message);
  }
});

test("AM-02 in the chat: a new sale, the price answer and a published listing's price keep «ألف»", async () => {
  const cookie = await seller("بائع الشقق");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const sale = await turn(cookie, conv, "أبيع شقة في عمان بـ450 ألف دينار");
  assert.equal(sale.payload.draft?.unitPrice, "450000", sale.body);

  const second = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  let asked = await turn(cookie, second, "أبيع شقة في عمان");
  const steps: string[] = [];
  for (let index = 0; index < 8 && asked.payload.draftStep !== "price"; index++) {
    steps.push(String(asked.payload.draftStep));
    const options = asked.payload.draftStepOptions ?? asked.payload.options ?? [];
    const first = options[0]?.label ?? options[0]?.value ?? options[0];
    asked = await turn(cookie, second, typeof first === "string" ? first : "شقة طابق ثاني مساحتها 150 متر قريبة من الخدمات");
  }
  assert.equal(asked.payload.draftStep, "price", asked.body);
  const answered = await turn(cookie, second, "450 ألف");
  assert.equal(answered.payload.draft?.unitPrice, "450000", answered.body);

  const created = await req("/listings", "POST", {
    title: "شقة طابق ثاني",
    description: "شقة طابق ثاني بحالة ممتازة قريبة من الخدمات",
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "جديد", brand: "DINAR" },
    unitPrice: "300000",
    inventoryMode: "LIMITED",
    availableQuantity: 1,
    fulfilmentType: "PICKUP",
    pricingMode: "FIXED",
    imageUrl: "https://images.example.test/offer.png",
    imageUrls: [],
    contactSharing: { phone: true, whatsapp: false },
    clientRequestId: randomUUID(),
  }, cookie);
  assert.equal(created.status, 201, created.text);
  const third = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  await turn(cookie, third, "عروضي");
  const review = await turn(cookie, third, "غير سعر الإعلان الأول إلى 450 ألف");
  assert.equal(review.payload.managementPreview?.listingId, created.data.id, review.body);
  assert.match(String(review.payload.managementPreview.afterValue), /450[,٬]?000/u);
  assert.match((await turn(cookie, third, "نعم")).body, /تم تنفيذ التغيير/u);
  const [row] = await db.select().from(offers).where(eq(offers.id, created.data.id));
  assert.equal(row!.unitPriceMinor, 450_000_000);
});
