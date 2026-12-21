/**
 * E2E blocker (owner roadmap 2026-12-21): «no published listings in Jordan search». Public search
 * shows only listings that meet the publication rule (a photo uploaded to Jassim, a phone the seller
 * agreed to show, a price); a listing published before that rule stays «منشور» but hidden. The
 * seller's «إعلاناتي» now says which listings buyers cannot see and what each still needs.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import app from "../src/app";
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
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.4.${(ip++ % 250) + 1}` },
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




const listingBody = (title: string) => ({
  title, description: `${title} بحالة ممتازة ومناسب للاستخدام اليومي`, category: "إلكترونيات", categoryId: "electronics",
  area: "خلدا", city: "عمان", attributes: { condition: "مستعمل", brand: "Dell" }, unitPrice: "300", inventoryMode: "LIMITED", availableQuantity: 1,
  fulfilmentType: "PICKUP", pricingMode: "FIXED", imageUrl: "https://images.example.test/offer.png", imageUrls: [], contactSharing: { phone: true, whatsapp: false }, clientRequestId: randomUUID(),
});

test("HP-01 a published listing without phone consent is hidden from buyers, and «إعلاناتي» says why", async () => {
  const cookie = await seller("بائع الإعلان المخفي");
  const visible = await req("/listings", "POST", listingBody("لابتوب ديل لاتيتيود"), cookie);
  const hidden = await req("/listings", "POST", listingBody("لابتوب لينوفو ثينكباد"), cookie);
  assert.equal(visible.status, 201, visible.text);
  assert.equal(hidden.status, 201, hidden.text);
  // A listing published before the phone-consent rule: no consent timestamp.
  await db.update(offers).set({ data: sql`${offers.data} #- '{contactSharing,grantedAt}'` }).where(eq(offers.id, hidden.data.id));
  const buyer = await seller("مشتري");
  const found = (await req("/listings?search=" + encodeURIComponent("لابتوب"), "GET", undefined, buyer)).data.map((item: any) => item.id);
  assert.ok(found.includes(visible.data.id));
  assert.ok(!found.includes(hidden.data.id), "the rule hides it from buyers");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const mine = await turn(cookie, conv, "إعلاناتي");
  assert.match(mine.body, /تنبيه: إعلان منشور لا يظهر للمشترين في البحث/u, mine.body);
  assert.match(mine.body, /«لابتوب لينوفو ثينكباد» \(ينقصه: رقم هاتف عام توافق على إظهاره للمشترين\)/u);
  assert.doesNotMatch(mine.body, /«لابتوب ديل لاتيتيود» \(ينقصه/u);
});

test("HP-02 no note when every published listing reaches buyers", async () => {
  const cookie = await seller("بائع مكتمل");
  assert.equal((await req("/listings", "POST", listingBody("شاشة سامسونج 27"), cookie)).status, 201);
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  assert.doesNotMatch((await turn(cookie, conv, "إعلاناتي")).body, /تنبيه/u);
});
