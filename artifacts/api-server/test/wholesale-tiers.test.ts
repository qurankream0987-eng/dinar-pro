/**
 * Wholesale tiers (plan item «أسعار الجملة بالشرائح»), contact-first release.
 *
 * A seller states tiers and a minimum order in the sell conversation or the listing API; each tier
 * needs a fixed unit price, is cheaper than it, and gets cheaper as quantity rises. Buyers see the
 * tiers on the listing; the listing's unit price is unchanged (no order or payment is created in
 * this release, and the dormant checkout does not read tiers).
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { applyWholesaleEdit, wholesaleEdit } from "../src/ai/draft-wholesale";
import { draftCreateBody } from "../src/ai/draft-actions";
import { wholesaleTermsProblem } from "../src/lib/offer-metadata";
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
  const sell = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload).find((p: any) => p?.surface === "SELL");
  return { sell, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() + 7919 * ip++) % 1_000_000).padStart(6, "0")}${ip % 10}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}
const listingBody = (extra: Record<string, unknown>) => ({
  title: "أكواب ورقية للمقاهي",
  description: "أكواب ورقية مقاس 8 أونصة، كرتونة 50 كوب",
  category: "إلكترونيات",
  categoryId: "electronics",
  area: "خلدا",
  city: "عمان",
  attributes: { condition: "جديد", brand: "DINAR" },
  unitPrice: "5",
  inventoryMode: "LIMITED",
  availableQuantity: 500,
  fulfilmentType: "PICKUP",
  pricingMode: "FIXED",
  imageUrl: "https://images.example.test/cups.png",
  imageUrls: [],
  contactSharing: { phone: true, whatsapp: false },
  clientRequestId: randomUUID(),
  ...extra,
});

test("the seller's wholesale sentence is read; a retail price before it is not a tier", () => {
  assert.deepEqual(wholesaleEdit("الجملة: 10 قطع بـ 4، 50 ب 3.5"), {
    field: "wholesale",
    tiers: [
      { minQuantity: 10, unitPrice: "4" },
      { minQuantity: 50, unitPrice: "3.5" },
    ],
  });
  assert.deepEqual(wholesaleEdit("سعر الجملة ٢٠ حبة ب ٣ والحد الأدنى للطلب ١٠"), { field: "wholesale", tiers: [{ minQuantity: 20, unitPrice: "3" }], minOrderQuantity: 10 });
  assert.deepEqual(wholesaleEdit("أقل كمية 5"), { field: "wholesale", minOrderQuantity: 5 });
  assert.deepEqual(wholesaleEdit("احذف أسعار الجملة"), { field: "wholesale", clear: true });
  assert.deepEqual(wholesaleEdit("القطعة ب 5 والجملة 10 ب 4")?.tiers, [{ minQuantity: 10, unitPrice: "4" }]);
  assert.equal(wholesaleEdit("خليه ب 5"), undefined);
  assert.equal(wholesaleEdit("الكمية 20"), undefined);
});

test("tiers need a fixed price, are cheaper than it, and fall as quantity rises", () => {
  const base = { pricingMode: "FIXED", unitPriceMinor: 5000, scale: 3 };
  assert.equal(wholesaleTermsProblem({ ...base, tiers: [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 50, unitPrice: "3.5" }] }), null);
  assert.match(wholesaleTermsProblem({ ...base, tiers: [{ minQuantity: 10, unitPrice: "5" }] })!, /أقل من سعر القطعة/u);
  assert.match(wholesaleTermsProblem({ ...base, tiers: [{ minQuantity: 10, unitPrice: "3" }, { minQuantity: 50, unitPrice: "4" }] })!, /أقل من سعر 10/u);
  assert.match(wholesaleTermsProblem({ ...base, tiers: [{ minQuantity: 10, unitPrice: "4" }, { minQuantity: 10, unitPrice: "3" }] })!, /مكررة/u);
  assert.match(wholesaleTermsProblem({ ...base, pricingMode: "OPEN_TO_OFFERS", unitPriceMinor: null, tiers: [{ minQuantity: 10, unitPrice: "4" }] })!, /سعرًا ثابتًا/u);
  assert.match(wholesaleTermsProblem({ ...base, tiers: [{ minQuantity: 10, unitPrice: "4.1234" }] })!, /غير صالحة/u, "more decimals than the market has");
  assert.match(wholesaleTermsProblem({ ...base, minOrderQuantity: 20, tiers: [{ minQuantity: 10, unitPrice: "4" }] })!, /الحد الأدنى/u);
  assert.match(wholesaleTermsProblem({ ...base, minOrderQuantity: 1 })!, /بين 2/u);

  const draft: Record<string, any> = { unitPrice: "5", pricingMode: "FIXED" };
  assert.equal(applyWholesaleEdit(draft, { field: "wholesale", tiers: [{ minQuantity: 10, unitPrice: "6" }] }).ok, false);
  assert.equal(draft.wholesaleTiers, undefined, "a refused edit changes nothing");
});

test("listing API: valid tiers are stored and shown; invalid ones are refused", async () => {
  const cookie = await seller("بائع الجملة");
  const refused = await req("/listings", "POST", listingBody({ wholesaleTiers: [{ minQuantity: 10, unitPrice: "6" }] }), cookie);
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.text, /أقل من سعر القطعة/u);

  const created = await req("/listings", "POST", listingBody({ wholesaleTiers: [{ minQuantity: 50, unitPrice: "3.5" }, { minQuantity: 10, unitPrice: "4" }], minOrderQuantity: 5 }), cookie);
  assert.equal(created.status, 201, created.text);
  const shown = await req(`/listings/${created.data.id}`, "GET", undefined, cookie);
  assert.equal(shown.status, 200, shown.text);
  const summary = shown.data.offerSummary ?? shown.data.listing?.offerSummary;
  assert.equal(summary?.classification, "WHOLESALE_PRICE", JSON.stringify(summary));
  assert.equal(summary.minOrderQuantity, 5);
  assert.deepEqual(summary.wholesaleTiers.map((tier: any) => [tier.minQuantity, tier.unitPriceMinor]), [
    [10, 4000],
    [50, 3500],
  ]);
  assert.equal(shown.data.unitPrice ?? shown.data.listing?.unitPrice, "5.000", "the unit price is unchanged");
});

test("conversation: a wholesale sentence edits the draft, shows in the review and goes to publish", async () => {
  const cookie = await seller("بائع جملة بالمحادثة");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const first = await turn(cookie, conv, "أبي أبيع أكواب ورقية ب 5");
  assert.equal(first.sell?.draft?.unitPrice, "5", first.body);

  const edited = await turn(cookie, conv, "الجملة: 10 قطع بـ 4، 50 بـ 3.5");
  assert.match(edited.body, /سجّلت شروط الجملة/u, edited.body);
  assert.deepEqual(edited.sell?.draft?.wholesaleTiers, [
    { minQuantity: 10, unitPrice: "4" },
    { minQuantity: 50, unitPrice: "3.5" },
  ]);
  assert.equal(edited.sell?.draft?.unitPrice, "5", "the unit price is unchanged");
  const body = draftCreateBody(edited.sell.draft);
  assert.deepEqual(body.wholesaleTiers, edited.sell.draft.wholesaleTiers);

  const tooHigh = await turn(cookie, conv, "الجملة 100 ب 6");
  assert.match(tooHigh.body, /لم يتغير شيء/u, tooHigh.body);
  assert.equal(tooHigh.sell?.draft?.wholesaleTiers?.length, 2);
});
