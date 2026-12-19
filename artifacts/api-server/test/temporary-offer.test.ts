/**
 * Temporary offer (plan item «العرض المؤقت»): an offer price with an end time, separate from a
 * price change and from paid promotion. The listing's unit price never changes; the offer lapses
 * by itself at endsAt; ending or refusing it changes nothing else. Promotion eligibility does not
 * read it.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { temporaryOfferRequest } from "../src/ai/seller-management";
import { activeTemporaryOffer, computeServerOfferSummary, temporaryOfferProblem } from "../src/lib/offer-metadata";
import { listingPromotionEligibility } from "../src/lib/promotions";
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
  return { payload: payloads.find((p: any) => p?.managementPreview) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `78${String((Date.now() + 7919 * ip++) % 1_000_000).padStart(6, "0")}${ip % 10}`;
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
const row = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!;
const summaryOf = async (id: string, cookie: string) => {
  const shown = await req(`/listings/${id}`, "GET", undefined, cookie);
  assert.equal(shown.status, 200, shown.text);
  return shown.data.offerSummary ?? shown.data.listing?.offerSummary;
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test("the seller's offer sentence is read; a plain price change or chat is not an offer", () => {
  assert.deepEqual(temporaryOfferRequest("سوي خصم 20% لمدة يومين"), { field: "temporaryOffer", percent: 20, durationMs: 2 * DAY });
  assert.deepEqual(temporaryOfferRequest("عرض بـ15 لمدة 3 أيام"), { field: "temporaryOffer", price: "15", durationMs: 3 * DAY });
  assert.deepEqual(temporaryOfferRequest("اعمل عرض مؤقت بسعر ١٢ لمدة أسبوع"), { field: "temporaryOffer", price: "12", durationMs: 7 * DAY });
  assert.deepEqual(temporaryOfferRequest("خصم 10 بالمية لمدة ساعتين"), { field: "temporaryOffer", percent: 10, durationMs: 2 * HOUR });
  assert.deepEqual(temporaryOfferRequest("ألغِ العرض المؤقت"), { field: "temporaryOffer", clear: true });
  assert.equal(temporaryOfferRequest("خصم 20%"), undefined, "no end time, no offer");
  assert.equal(temporaryOfferRequest("غير السعر إلى 15"), undefined);
  assert.equal(temporaryOfferRequest("في عرض على الجوالات؟"), undefined);
});

test("rules: fixed price, 1–95% below it, one hour to 30 days; it lapses at its end", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const base = { now, pricingMode: "FIXED", unitPriceMinor: 20_000 };
  assert.equal(temporaryOfferProblem({ ...base, priceMinor: 15_000, endsAt: new Date(now.getTime() + 3 * DAY) }), null);
  assert.match(temporaryOfferProblem({ ...base, priceMinor: 20_000, endsAt: new Date(now.getTime() + DAY) })!, /أقل من سعر الإعلان/u);
  assert.match(temporaryOfferProblem({ ...base, priceMinor: 500, endsAt: new Date(now.getTime() + DAY) })!, /بين 1% و95%/u);
  assert.match(temporaryOfferProblem({ ...base, priceMinor: 15_000, endsAt: new Date(now.getTime() + 30 * 60_000) })!, /بين ساعة و30 يومًا/u);
  assert.match(temporaryOfferProblem({ ...base, priceMinor: 15_000, endsAt: new Date(now.getTime() + 31 * DAY) })!, /بين ساعة و30 يومًا/u);
  assert.match(temporaryOfferProblem({ ...base, pricingMode: "OPEN_TO_OFFERS", unitPriceMinor: null, priceMinor: 15_000, endsAt: new Date(now.getTime() + DAY) })!, /سعرًا ثابتًا/u);

  const data = { temporaryOffer: { priceMinor: 15_000, endsAt: new Date(now.getTime() + DAY).toISOString(), startedAt: now.toISOString() } };
  const running = computeServerOfferSummary({ unitPriceMinor: 20_000, pricingMode: "FIXED", data, minorUnitScale: 3, now });
  assert.equal(running.classification, "VERIFIED_DISCOUNT");
  assert.deepEqual([running.temporaryOffer?.price, running.temporaryOffer?.percent, running.verifiedReferencePrice], ["15.000", 25, "20.000"]);
  const lapsed = computeServerOfferSummary({ unitPriceMinor: 20_000, pricingMode: "FIXED", data, minorUnitScale: 3, now: new Date(now.getTime() + DAY + 1) });
  assert.equal(lapsed.temporaryOffer, null, "it lapses by itself");
  assert.equal(lapsed.classification, "STANDARD");
  assert.equal(activeTemporaryOffer(data, 14_000, "FIXED", now), null, "a later price cut below the offer ends it");
});

test("listing API: an offer is stored without touching the price, refused when invalid, and ended by null", async () => {
  const cookie = await seller("بائع العرض المؤقت");
  const id = await publish(cookie, "سماعة لاسلكية للعرض");
  const edit = (extra: Record<string, unknown>) => ({ ...fields("سماعة لاسلكية للعرض"), ...extra });
  const endsAt = new Date(Date.now() + 2 * DAY).toISOString();

  const refused = await req(`/listings/${id}`, "PATCH", edit({ temporaryOffer: { unitPrice: "25", endsAt } }), cookie);
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.text, /أقل من سعر الإعلان/u);
  assert.equal((await row(id)).data.temporaryOffer ?? null, null, "a refused offer stores nothing");

  const stranger = await seller("غريب");
  const foreign = await req(`/listings/${id}`, "PATCH", edit({ temporaryOffer: { unitPrice: "15", endsAt } }), stranger);
  assert.equal(foreign.status, 404, foreign.text);

  const set = await req(`/listings/${id}`, "PATCH", edit({ temporaryOffer: { unitPrice: "15", endsAt } }), cookie);
  assert.equal(set.status, 200, set.text);
  const stored = await row(id);
  assert.equal(stored.unitPriceMinor, 20_000, "the listing price is unchanged");
  assert.equal((stored.data.temporaryOffer as any)?.priceMinor, 15_000);
  const summary = await summaryOf(id, cookie);
  assert.deepEqual([summary.temporaryOffer?.price, summary.temporaryOffer?.percent], ["15.000", 25], JSON.stringify(summary));

  // An unrelated edit keeps the running offer.
  const titled = await req(`/listings/${id}`, "PATCH", edit({ description: "سماعة لاسلكية بحالة ممتازة مع العلبة الأصلية" }), cookie);
  assert.equal(titled.status, 200, titled.text);
  assert.equal(((await row(id)).data.temporaryOffer as any)?.priceMinor, 15_000);

  // Promotion eligibility is not affected by the offer.
  const [marketRow] = await db.select().from(markets).where(eq(markets.id, "JO"));
  const eligibility = await listingPromotionEligibility((await row(id)) as any, "ACTIVE", await resolveMarket(marketRow!));
  assert.equal(eligibility.ok, true, JSON.stringify(eligibility));

  const ended = await req(`/listings/${id}`, "PATCH", edit({ temporaryOffer: null }), cookie);
  assert.equal(ended.status, 200, ended.text);
  assert.equal((await row(id)).data.temporaryOffer ?? null, null);
  assert.equal((await summaryOf(id, cookie)).temporaryOffer ?? null, null);
});

test("conversation: the offer is previewed, changes nothing before «نعم», then runs; «ألغِ العرض المؤقت» ends it", async () => {
  const cookie = await seller("بائع عرض بالمحادثة");
  const id = await publish(cookie, "مكواة بخار للعرض");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const listed = await turn(cookie, conv, "اعرض لي إعلاناتي");
  assert.equal(listed.payload.surface, "MY_LISTINGS", listed.body);
  await turn(cookie, conv, "الأول");

  const preview = await turn(cookie, conv, "سوي خصم 25% لمدة 3 أيام");
  const management = preview.payload.managementPreview;
  assert.ok(management, preview.body);
  assert.equal(management.listingId, id);
  assert.equal(management.beforeValue, "لا يوجد");
  assert.match(management.afterValue, /15\.000 بدل 20\.000 \(خصم 25%\)/u);
  assert.equal((await row(id)).data.temporaryOffer ?? null, null, "nothing changes before confirmation");

  const done = await turn(cookie, conv, "نعم");
  assert.match(done.body, /تم تنفيذ التغيير/u, done.body);
  const stored = await row(id);
  assert.equal(stored.unitPriceMinor, 20_000, "the listing price is unchanged");
  const offer = stored.data.temporaryOffer as any;
  assert.equal(offer?.priceMinor, 15_000);
  const left = Date.parse(offer.endsAt) - Date.now();
  assert.ok(left > 3 * DAY - 10 * 60_000 && left <= 3 * DAY, `ends in about 3 days, got ${left}`);

  const tooDeep = await turn(cookie, conv, "خصم 99% لمدة يوم");
  assert.match(tooDeep.body, /بين 1% و95%/u, tooDeep.body);
  assert.equal(((await row(id)).data.temporaryOffer as any)?.priceMinor, 15_000, "a refused offer leaves the running one");

  const cancel = await turn(cookie, conv, "ألغِ العرض المؤقت");
  assert.ok(cancel.payload.managementPreview, cancel.body);
  await turn(cookie, conv, "نعم");
  assert.equal((await row(id)).data.temporaryOffer ?? null, null);
  assert.equal((await row(id)).unitPriceMinor, 20_000);
});
