/**
 * Product performance (plan item «أداء المنتج»), contact-first release: «كيف أداء عروضي؟» counts
 * each listing's buyer inquiries, contact reveals, price offers (accepted ones apart) and sales both
 * parties reported, from the seller's own records, most interest first. No new table; nothing is
 * estimated; another seller's records never appear.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool, saleReports } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import app from "../src/app";
import { submitInquiryMessage } from "../src/lib/inquiries";
import { openNegotiation } from "../src/lib/negotiations";
import { answerSaleReport, revealSellerContact } from "../src/lib/seller-contact";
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
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.6.${(ip++ % 250) + 1}` },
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
  return { insight: payloads.find((p: any) => p?.sellerInsight)?.sellerInsight, body: String(done?.assistantMessage?.body ?? "") };
}
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7919 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return { id: created.data.user.id, cookie: created.cookie };
}
async function publish(actor: Actor, title: string) {
  const created = await req(
    "/listings",
    "POST",
    {
      title,
      description: `${title} بحالة ممتازة ومناسبة للاستخدام اليومي`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد", brand: "DINAR" },
      unitPrice: "20",
      inventoryMode: "LIMITED",
      availableQuantity: 5,
      fulfilmentType: "PICKUP",
      pricingMode: "FIXED",
      imageUrl: "https://images.example.test/perf.png",
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      clientRequestId: randomUUID(),
    },
    actor.cookie,
  );
  assert.equal(created.status, 201, created.text);
  return created.data.id as string;
}

test("performance counts each listing's own inquiries, contacts, offers and reported sales, most interest first", async () => {
  const [seller, other, buyerA, buyerB] = await Promise.all(["بائع الأداء", "بائع آخر", "مشتري أ", "مشتري ب"].map(register));
  const quiet = await publish(seller, "مصباح مكتب هادئ");
  const busy = await publish(seller, "سماعة رأس مطلوبة");
  const foreign = await publish(other, "سماعة رأس لبائع آخر");
  const [market] = await db.select().from(markets).where(eq(markets.id, "JO"));

  const ask = async (buyer: Actor, listingId: string) =>
    submitInquiryMessage({ actionId: randomUUID(), actorId: buyer.id, market: market!, target: { kind: "LISTING", listingId }, body: "هل اللون الأسود متوفر؟", provenance: "BUYER_AUTHORED", originConversationId: (await req("/ai/conversations", "POST", {}, buyer.cookie)).data.id });
  await ask(buyerA, busy);
  await ask(buyerB, busy);
  await ask(buyerA, foreign);
  await revealSellerContact({ listingId: busy, buyerId: buyerA.id, market: market as any });
  await revealSellerContact({ listingId: foreign, buyerId: buyerB.id, market: market as any });
  await openNegotiation({ buyerId: buyerB.id, listingId: busy, amountMinor: 18_000, type: "BUYER_PRICE_OFFER", quantity: 1, market: market as any });
  const [report] = await db.select().from(saleReports).where(and(eq(saleReports.listingId, busy), eq(saleReports.buyerId, buyerA.id)));
  await answerSaleReport({ reportId: report!.id, actorId: buyerA.id, marketId: "JO", answer: "YES" });
  await answerSaleReport({ reportId: report!.id, actorId: seller.id, marketId: "JO", answer: "YES" });

  const conv = (await req("/ai/conversations", "POST", {}, seller.cookie)).data.id;
  const shown = await turn(seller.cookie, conv, "كيف أداء عروضي؟");
  assert.equal(shown.insight?.topic, "PERFORMANCE", shown.body);
  const rows = shown.insight.metrics;
  assert.deepEqual(rows.map((row: any) => row.listingId), [busy, quiet], "most interest first; another seller's listing is absent");
  const top = rows[0];
  assert.deepEqual(
    [top.inquiries, top.contactReveals, top.priceOffers, top.acceptedOffers, top.reportedSales],
    [2, 1, 1, 0, 1],
    JSON.stringify(top),
  );
  assert.deepEqual([rows[1].inquiries, rows[1].contactReveals, rows[1].priceOffers], [0, 0, 0]);
  assert.match(shown.body, /«سماعة رأس مطلوبة» — مشاهدات 0، استفسارات 2، طلبات تواصل 1، عروض أسعار 1، بيع أكّده الطرفان 1/u, shown.body);
  assert.match(shown.body, /1 من إعلاناتك لم يصلها اهتمام بعد/u);
  assert.doesNotMatch(shown.body, /طلبات شراء/u, "no order counts while checkout is off and none exist");
  assert.doesNotMatch(JSON.stringify(shown.insight), new RegExp(foreign));
});
