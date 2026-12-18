/**
 * Jassim Ads — scenarios A, B and C through the real application: a seller names an already
 * published product by when they published it, and Jassim finds it without asking for it again.
 *
 * Disposable local PostgreSQL only (guard: BDINAR_DISPOSABLE_ACCEPTANCE_DB=1 + dinar_test_* name).
 * Every turn below goes through the same HTTP route the app uses, with a real signed-in seller,
 * real listings, the real catalog rows and the real task snapshot. No model key is used: the Ads
 * turn is deterministic, and the runner blocks model calls.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, messages, offers, pool, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
const run = randomUUID().slice(0, 5);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ad-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsConv ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function publish(seller: Actor, title: string, price: string) {
  // A real upload: publication requires a photo stored by Jassim (validation unchanged).
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} — بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: price,
      inventoryMode: "LIMITED",
      availableQuantity: 2,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
/** One turn through the real route; returns the stored assistant message and its block payload. */
async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  // The route streams: the stored turn is the event of type "complete".
  const raw = await response.text();
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5));
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

await seedApprovedAdCatalog({ marketCode: "JO" });
after(async () => {
  server.close();
  await pool.end();
});

const DAY = 24 * 60 * 60 * 1000;
/** Sets when a listing went public (the column migration 0100 added), as if published N days ago. */
async function publishedDaysAgo(listingId: string, days: number) {
  await db.update(offers).set({ publishedAt: new Date(Date.now() - days * DAY) }).where(eq(offers.id, listingId));
}

test("REF-DB-01: publishing a listing stamps its publication time once", async () => {
  const seller = await account("stamp");
  const id = await publish(seller, `كاميرا ${run}`, "90.000");
  const [row] = await db.select({ publishedAt: offers.publishedAt, createdAt: offers.createdAt, status: offers.status }).from(offers).where(eq(offers.id, id));
  assert.equal(row!.status, "PUBLISHED");
  assert.ok(row!.publishedAt instanceof Date, "the trigger filled published_at");
  const first = row!.publishedAt!.getTime();
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, id));
  await db.update(offers).set({ status: "PUBLISHED" }).where(eq(offers.id, id));
  const [again] = await db.select({ publishedAt: offers.publishedAt }).from(offers).where(eq(offers.id, id));
  assert.equal(again!.publishedAt!.getTime(), first, "a pause and a republish keep the first publication time");
});

test("REF-DB-02 (scenario A): «المنتج الذي نشرته قبل يومين» opens the campaign for that product without re-entry", async () => {
  const seller = await account("scenarioA");
  const other = await account("otherA");
  const today = await publish(seller, `دراجة ${run}`, "70.000");
  const twoDays = await publish(seller, `كنبة رمادية ${run}`, "250.000");
  const older = await publish(seller, `مصباح مكتب ${run}`, "15.000");
  const foreign = await publish(other, `كنبة جلد ${run}`, "300.000");
  await publishedDaysAgo(today, 0);
  await publishedDaysAgo(twoDays, 2);
  await publishedDaysAgo(older, 9);
  await publishedDaysAgo(foreign, 2);
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, "المنتج الذي نشرته قبل يومين نريد أن نروّجه");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card?.subject?.id, twoDays, reply.raw);
  assert.notEqual(reply.card?.subject?.id, foreign, "another seller's listing is never chosen");
  assert.ok(reply.body.includes(`كنبة رمادية ${run}`) || JSON.stringify(reply.card).includes(`كنبة رمادية ${run}`), "the product's own title, read from the database");
  assert.doesNotMatch(reply.body, /ارفع|أرسل صور|اكتب اسم المنتج/, "the seller is not asked to enter the product again");
  assert.notEqual(reply.card?.state, "ACTIVE");
  // «قبل يومين» named the product, not the campaign's length.
  assert.notEqual(reply.card?.days, 2);
});

test("REF-DB-03 (scenario B): two products last week are listed, and «الثاني» chooses the second", async () => {
  const seller = await account("scenarioB");
  const a = await publish(seller, `ساعة يد ${run}`, "40.000");
  const b = await publish(seller, `حقيبة ظهر ${run}`, "25.000");
  const c = await publish(seller, `سماعة ${run}`, "30.000");
  await publishedDaysAgo(a, 8);
  await publishedDaysAgo(b, 10);
  await publishedDaysAgo(c, 1);
  const conv = await conversation(seller);
  const asked = await turn(seller, conv, "بدي اروج المنتجات اللي نزلتها الاسبوع الماضي");
  assert.equal(asked.status, 200, asked.raw);
  assert.equal(asked.card, null, "nothing is guessed");
  const offered = (asked.payload.resourceIds ?? []) as string[];
  assert.deepEqual([...offered].sort(), [a, b].sort(), asked.raw);
  assert.ok(!asked.body.includes(`سماعة ${run}`), "a product from yesterday is not in last week's list");
  const chosen = await turn(seller, conv, "الثاني");
  assert.equal(chosen.status, 200, chosen.raw);
  assert.equal(chosen.card?.subject?.id, offered[1], chosen.raw);
});

test("REF-DB-04 (scenario C): two products published the same day are never guessed", async () => {
  const seller = await account("scenarioC");
  const a = await publish(seller, `طاولة ${run}`, "60.000");
  const b = await publish(seller, `كرسي ${run}`, "20.000");
  await publishedDaysAgo(a, 2);
  await publishedDaysAgo(b, 2);
  const conv = await conversation(seller);
  const asked = await turn(seller, conv, "روج المنتج اللي نشرته قبل يومين");
  assert.equal(asked.status, 200, asked.raw);
  assert.equal(asked.card, null, asked.raw);
  assert.match(asked.body, /لن أختار عنك/);
  assert.match(asked.body, /أي منتج تقصد/);
  // A product name settles it.
  const named = await turn(seller, conv, "الكرسي");
  assert.equal(named.card?.subject?.id, b, named.raw);
});

test("REF-DB-05: no product in the window is explained, with the seller's other products", async () => {
  const seller = await account("nomatch");
  const a = await publish(seller, `مكنسة ${run}`, "45.000");
  const b = await publish(seller, `خلاط ${run}`, "35.000");
  await publishedDaysAgo(a, 20);
  await publishedDaysAgo(b, 30);
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, "روج المنتج اللي نشرته امس");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card, null);
  assert.match(reply.body, /لم أجد منتجًا منشورًا نشرته في ذلك الوقت/);
  assert.ok(reply.body.includes(`مكنسة ${run}`) && reply.body.includes(`خلاط ${run}`), reply.body);
});

test("REF-DB-06: a paused product is explained and not promoted", async () => {
  const seller = await account("paused");
  const live = await publish(seller, `غسالة ${run}`, "200.000");
  const paused = await publish(seller, `ثلاجة ${run}`, "300.000");
  await publishedDaysAgo(live, 15);
  await publishedDaysAgo(paused, 1);
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, paused));
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, "روج المنتج اللي نزلته امس");
  assert.equal(reply.status, 200, reply.raw);
  assert.equal(reply.card, null, "no campaign for a paused product");
  assert.match(reply.body, new RegExp(`ثلاجة ${run}.*موقوف مؤقتًا`));
});

test("REF-DB-07: «المنتج الأخير» is the newest published product", async () => {
  const seller = await account("latest");
  const a = await publish(seller, `شاحن ${run}`, "8.000");
  const b = await publish(seller, `كيبورد ${run}`, "22.000");
  await publishedDaysAgo(a, 4);
  await publishedDaysAgo(b, 1);
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, "روّج المنتج الأخير");
  assert.equal(reply.card?.subject?.id, b, reply.raw);
});

test("REF-DB-08: a seller with more than 60 published products can still name an older one", async () => {
  const seller = await account("many");
  const old = await publish(seller, `مكتبة خشب ${run}`, "120.000");
  await publishedDaysAgo(old, 100);
  // Sixty newer products, published yesterday: copies of a real published row with their own ids.
  const [row] = await db.select().from(offers).where(eq(offers.id, old));
  const newer = Array.from({ length: 60 }, (_, n) => ({
    ...row!,
    id: randomUUID(),
    data: { ...(row!.data as Record<string, unknown>), title: `منتج حديث ${n} ${run}` },
    publishedAt: new Date(Date.now() - DAY),
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  await db.insert(offers).values(newer as any);
  const conv = await conversation(seller);
  const byTime = await turn(seller, conv, "روج المنتج اللي نشرته 100 days ago");
  assert.equal(byTime.status, 200, byTime.raw);
  assert.equal(byTime.card?.subject?.id, old, byTime.body || byTime.raw);
});
