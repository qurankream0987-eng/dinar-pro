/**
 * PR-10 store theme by speech (owner request 2026-12-21): «غيّر ألوان متجري» shows the seven
 * presets on the store's own card; naming one saves it on the store server-side; the store's
 * smart cards carry it so StoreThemeScope paints them. Presentation only: no price, listing or
 * permission changes, and only someone who may manage the store's profile can change it.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { businessAuditEvents, businessOperatingProfiles, businessProfiles, db, markets, offers, pool, users } from "@workspace/db";
import { eq, ne } from "drizzle-orm";
import app from "../src/app";
import { normalizeBusinessText } from "../src/ai/business-turn";
import { storeThemeRequest } from "../src/lib/store-theme";
import { buildCardFromListings } from "../src/lib/smart-store-cards";
import { resolveMarket } from "../src/lib/markets";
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
  return { payload: payloads.find((p: any) => p?.business) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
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

const ask = (text: string) => storeThemeRequest(normalizeBusinessText(text));
const storeOf = async (name: string) => (await db.select().from(businessOperatingProfiles).where(eq(businessOperatingProfiles.displayName, name)))[0]!;

test("ST-01 the request is read from the owner's words", () => {
  assert.deepEqual(ask("غيّر ألوان متجري"), { kind: "PICK" });
  assert.deepEqual(ask("ابغى شكل جديد لمتجري"), { kind: "PICK" });
  assert.deepEqual(ask("ألوان متجري: تقني للإلكترونيات"), { kind: "SET", id: "TECH_SLATE" });
  assert.deepEqual(ask("خلي ألوان متجري كحلي وذهبي"), { kind: "SET", id: "NAVY_GOLD" });
  assert.deepEqual(ask("ألوان متجري: كلاسيكي جاسم (كحلي وذهبي)"), { kind: "SET", id: "NAVY_GOLD" });
  assert.deepEqual(ask("رجّع ألوان متجري الافتراضية"), { kind: "RESET" });
  assert.equal(ask("غير سعر الكنبة الى 80"), undefined);
  assert.equal(ask("ابحث عن قميص ألوان زاهية"), undefined);
});

test("ST-02 the owner picks, the store saves, a stranger changes nothing", async () => {
  const cookie = await seller("صاحب متجر الألوان");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const started = await turn(cookie, conv, "عندي متجر اسمه «متجر النسيم»");
  assert.equal(started.payload.business?.view, "SETUP", started.body);
  const pick = await turn(cookie, conv, "غيّر ألوان متجري");
  assert.equal(pick.payload.business?.themeOptions?.length, 7, pick.body);
  assert.equal(pick.payload.business.themeId, undefined);
  const before = await storeOf("متجر النسيم");
  const saved = await turn(cookie, conv, `ألوان متجري: ${pick.payload.business.themeOptions.find((o: any) => o.id === "TECH_SLATE").label}`);
  assert.equal(saved.payload.business?.themeId, "TECH_SLATE", saved.body);
  assert.match(saved.body + String(saved.payload.prompt ?? ""), /تقني للإلكترونيات/u);
  const after = await storeOf("متجر النسيم");
  assert.equal((after.profile as any).themeId, "TECH_SLATE");
  for (const [key, value] of Object.entries(before.profile as Record<string, unknown>)) assert.deepEqual((after.profile as any)[key], value, `setup state ${key} kept`);
  const audit = await db.select().from(businessAuditEvents).where(eq(businessAuditEvents.businessId, after.id));
  assert.ok(audit.some((row) => row.action === "STORE_THEME_SET" && (row.detail as any).themeId === "TECH_SLATE"));

  const stranger = await seller("زائر الألوان");
  const strangerConv = (await req("/ai/conversations", "POST", {}, stranger)).data.id;
  await turn(stranger, strangerConv, "ألوان متجري: دافئ للضيافة والمطاعم");
  assert.equal(((await storeOf("متجر النسيم")).profile as any).themeId, "TECH_SLATE", "a stranger has no store to change");

  const reset = await turn(cookie, conv, "رجّع ألوان متجري الافتراضية");
  assert.equal(reset.payload.business?.themeId, undefined, reset.body);
  assert.equal(((await storeOf("متجر النسيم")).profile as any).themeId, undefined);
});

test("ST-03 the store's smart cards carry the saved theme", async () => {
  const cookie = await seller("متجر البطاقات الملونة");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  await turn(cookie, conv, "عندي متجر اسمه «متجر الواحة»");
  await turn(cookie, conv, "ألوان متجري: طبيعي للأثاث والمنزل");
  const store = await storeOf("متجر الواحة");
  const listingId = await publish(cookie, "طاولة قهوة خشب", "45");
  const JO = await resolveMarket((await db.select().from(markets).where(eq(markets.id, "JO")))[0]!);
  const individual = await buildCardFromListings(JO, [listingId]);
  assert.equal(individual.store.themeId, undefined, "an unverified store is an individual seller: default colours");
  // A reviewer other than the owner verifies the business (business_profiles_verified_by_reviewer).
  const [reviewer] = await db.select({ id: users.id }).from(users).where(ne(users.id, (await row(listingId)).sellerId)).limit(1);
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: reviewer!.id }).where(eq(businessProfiles.id, store.d2BusinessId));
  const card = await buildCardFromListings(JO, [listingId]);
  assert.equal(card.store.kind, "BUSINESS");
  assert.equal(card.store.themeId, "ORGANIC_HOME");
});
