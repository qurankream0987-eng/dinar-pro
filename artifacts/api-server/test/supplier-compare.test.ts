/**
 * Wholesale network, step 4 (DINAR_SUPPLIER_COMPARE): one comparison across suppliers by barcode, at
 * the price the order charges. Loopback DB, no model.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, markets, offers, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_WHOLESALE_ORDERS = "true";
process.env.DINAR_BULK_COMPARE = "true";
process.env.DINAR_SUPPLIER_COMPARE = "true";
delete process.env.DINAR_TRADER_PRICES;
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
const { bulkCompare } = await import("../src/lib/bulk-compare");
const { bulkIntentOf, executeBulkCompareTurn } = await import("../src/ai/bulk-compare-turn");
const { resolveMarket } = await import("../src/lib/markets");
const [jo] = await db.select().from(markets).where(eq(markets.id, "JO"));
const market = await resolveMarket(jo!);
const WORD = `مشروبمقارن${randomUUID().slice(0, 4)}`;
const CODE = `62${String(Date.now()).slice(-11)}`;
const first = await publish(seller!, WORD, {}, CODE);
const other = await publish(second!, `اسم آخر ${randomUUID().slice(0, 4)}`, { inventoryMode: "UNLIMITED", availableQuantity: undefined, unitPrice: "3.600", wholesaleTiers: undefined, minOrderQuantity: undefined }, CODE);
const compare = (query: string, quantity = 50) => bulkCompare({ market, viewerId: buyer!.id, query, quantity });

await test("SC-01 what is said: unit words are not the product, suppliers by name, a barcode as it is", () => {
  assert.deepEqual(bulkIntentOf("قارن أسعار الجملة لـ 50 كرتونة ماء", true), { quantity: 50, query: "ماء" });
  assert.deepEqual(bulkIntentOf("قارن الموردين لـ ٢٠ كيس أرز", true), { quantity: 20, query: "ارز" });
  assert.deepEqual(bulkIntentOf("قارن 20 شاي بين الموزعين", true), { quantity: 20, query: "شاي" });
  assert.deepEqual(bulkIntentOf(`أرخص مورد لـ 20 ${CODE}`, true), { quantity: 20, query: CODE });
  assert.deepEqual(bulkIntentOf("أرخص مورد لـ 20 كيس", true), { quantity: 20, query: "كيس" }, "a unit alone is the product");
  assert.equal(bulkIntentOf("قارن 20 شاي بين الموزعين", false), null);
  assert.deepEqual(bulkIntentOf("قارن أسعار الجملة لـ 50 كرتونة ماء", false), { quantity: 50, query: "كرتونه ماء" }, "off, as before");
});

await test("SC-02 the same barcode brings the same product under another name; unstated stock is said", async () => {
  for (const query of [WORD, CODE]) {
    const { ranked } = await compare(query);
    assert.deepEqual(ranked.map((quote) => [quote.listingId, quote.unit, quote.total, quote.barcode, quote.stockUnstated]),
      [[first, "3.500", "175.000", CODE, undefined], [other, "3.600", "180.000", CODE, true]], query);
  }
  const shown = await executeBulkCompareTurn({ message: `قارن أسعار الجملة لـ 50 كرتونة ${WORD}`, market, actorId: buyer!.id });
  const text = JSON.stringify(shown!.result);
  assert.match(text, /المنتج نفسه عند الجميع بحسب الباركود/);
  assert.match(text, /لم يذكر المخزون/);
  assert.ok(text.includes("اسم آخر"), "each line names the product");
});

await test("SC-03 the compared price is the price the order charges", async () => {
  for (const quantity of [5, 10, 50]) {
    const quote = (await compare(WORD, quantity)).ranked.find((one) => one.listingId === first)!;
    const placed = await request("/direct-orders", "POST", { listingId: first, ref: randomUUID(), quantity, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: Math.round(Number(quote.total) * 1000), another: true }, buyer!.cookie);
    assert.equal(placed.status, 201, `${quantity}: ${placed.raw}`);
  }
});

await test("SC-04 an unpublished listing with the barcode stays out; a different product is not called the same; off, as before", async () => {
  const hidden = await publish(third!, `مخفي ${randomUUID().slice(0, 4)}`, { unitPrice: "1.000", wholesaleTiers: undefined }, CODE);
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, hidden));
  assert.ok(!(await compare(CODE)).ranked.some((quote) => quote.listingId === hidden));
  await publish(third!, `${WORD} عبوة أخرى`, { unitPrice: "2.000", wholesaleTiers: undefined });
  const mixed = JSON.stringify((await executeBulkCompareTurn({ message: `قارن أسعار الجملة لـ 50 ${WORD}`, market, actorId: buyer!.id }))!.result);
  assert.match(mixed, /قد تختلف التعبئة بين الموردين/);
  assert.ok(!mixed.includes("المنتج نفسه عند الجميع"));
  process.env.DINAR_SUPPLIER_COMPARE = "false";
  try {
    assert.ok(!(await compare(WORD)).ranked.some((quote) => quote.listingId === other));
  } finally {
    process.env.DINAR_SUPPLIER_COMPARE = "true";
  }
});

server.close();
await pool.end();
