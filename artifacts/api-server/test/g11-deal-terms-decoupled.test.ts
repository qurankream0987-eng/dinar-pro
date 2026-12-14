import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, dealPaymentAgreements, dealTermsVersions, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
// G-11: payments OFF, the non-financial record ON (production-like split).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT"; // orders exist only in the dormant checkout module (contact-first is the 1.0 default)
process.env.DINAR_DEAL_PAYMENTS = "false";
process.env.DINAR_DEAL_TERMS = "true";
const { default: app } = await import("../src/app");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cache: response.headers.get("cache-control") ?? "", cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 157) % 150_000);
let offset = 0;
type Actor = { id: string; cookie: string; name: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `G11-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie, name };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const seller = await register("بائع الاتفاق");
const buyer = await register("مشتري الاتفاق");
const stranger = await register("طرف غريب");

const created = await request("/listings", "POST", {
  title: `كرسي مكتب ${randomUUID().slice(0, 4)}`, description: "منتج للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "40.000", inventoryMode: "LIMITED", availableQuantity: 20, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
}, seller.cookie);
assert.equal(created.status, 201, created.raw);
const listingId = created.data.id as string;
async function order() {
  const res = await request("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `g11-${randomUUID()}` }, buyer.cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}
const card = (orderId: string, who: Actor) => request(`/orders/${orderId}/deal-card`, "GET", undefined, who.cookie);
const terms = (orderId: string, who: Actor, body: Record<string, unknown>) => request(`/orders/${orderId}/deal-card/terms`, "POST", body, who.cookie);
const versions = (orderId: string) => db.select().from(dealTermsVersions).where(eq(dealTermsVersions.orderId, orderId)).orderBy(dealTermsVersions.version);
const paymentRows = async (orderId: string) => (await db.select({ id: dealPaymentAgreements.id }).from(dealPaymentAgreements).where(eq(dealPaymentAgreements.orderId, orderId))).length;
async function conversation(who: Actor) {
  const res = await request("/ai/conversations", "POST", {}, who.cookie);
  assert.equal(res.status, 201, res.raw);
  const conversationId = res.data.conversation?.id ?? res.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
    const payload = complete.assistantMessage.blocks[0]?.payload ?? {};
    return { body: complete.assistantMessage.body as string, payload, deal: payload.dealCard };
  };
}

test("G11-1 payments OFF: terms-only card; propose without a payment method; both approve → AGREED; 0 payment agreement rows", async () => {
  const id = await order();
  const first = await card(id, buyer);
  assert.equal(first.status, 200, first.raw);
  assert.equal(first.data.termsOnly, true);
  assert.deepEqual(first.data.acceptedMethods, []);
  assert.deepEqual(first.data.actions, [], "no payment actions");
  assert.equal(first.data.agreedMethod, null);
  assert.match(first.data.notice, /غير ملزم/);
  assert.match(first.data.notice, /ليس عقد دفع/);
  assert.deepEqual(first.data.terms.actions, ["PROPOSE_TERMS"]);
  const proposed = await terms(id, buyer, { type: "PROPOSE", place: "دوار الداخلية، عمّان", time: "الخميس 5 مساءً" });
  assert.equal(proposed.status, 200, proposed.raw);
  assert.equal(proposed.data.card.termsOnly, true);
  assert.equal(proposed.data.card.terms.current.status, "PROPOSED");
  assert.equal((await terms(id, buyer, { type: "APPROVE", version: 1 })).data.card.terms.current.status, "PROPOSED", "one party never finalizes");
  const done = await terms(id, seller, { type: "APPROVE", version: 1 });
  assert.equal(done.status, 200, done.raw);
  assert.equal(done.data.card.terms.current.status, "AGREED");
  assert.equal(done.data.card.status, "TERMS_AGREED");
  assert.equal(await paymentRows(id), 0, "no deal_payment_agreements row is ever written");
  assert.equal((await versions(id))[0]!.terms.paymentMethod ?? null, null);
});

test("G11-2 a material change supersedes: old version SUPERSEDED, approvals reset on the new one", async () => {
  const id = await order();
  await terms(id, buyer, { type: "PROPOSE", place: "خلدا", time: "السبت" });
  await terms(id, buyer, { type: "APPROVE", version: 1 });
  await terms(id, seller, { type: "APPROVE", version: 1 });
  const changed = await terms(id, seller, { type: "PROPOSE", place: "الصويفية" });
  assert.equal(changed.status, 200, changed.raw);
  const view = changed.data.card.terms;
  assert.equal(view.current.version, 2);
  assert.equal(view.current.status, "PROPOSED");
  assert.deepEqual(view.current.approvals, { buyer: false, seller: false });
  assert.ok(view.changes.some((c: any) => c.after === "الصويفية"));
  const rows = await versions(id);
  assert.deepEqual(rows.map((r) => r.status), ["SUPERSEDED", "PROPOSED"]);
  assert.equal((await terms(id, buyer, { type: "APPROVE", version: 1 })).status, 409, "stale version refused");
  assert.equal(await paymentRows(id), 0);
});

test("G11-3 payment surfaces stay OFF; strangers and guests refused", async () => {
  const id = await order();
  assert.equal((await request(`/orders/${id}/deal-card/actions`, "POST", { action: { type: "CHOOSE", method: "CLIQ" } }, buyer.cookie)).status, 404);
  assert.equal((await request(`/orders/${id}/deal-card/instructions`, "GET", undefined, buyer.cookie)).status, 404);
  assert.equal((await request("/deal-payments/seller-methods", "GET", undefined, seller.cookie)).status, 404);
  assert.equal((await card(id, stranger)).status, 404);
  assert.equal((await terms(id, stranger, { type: "PROPOSE" })).status, 404);
  assert.equal((await terms(id, { id: "", cookie: "", name: "" }, { type: "PROPOSE" })).status, 401);
  assert.equal(await paymentRows(id), 0);
});

test("G11-4 contact consent stays separate: works with payments OFF and writes no terms or payment rows", async () => {
  const id = await order();
  const res = await request(`/orders/${id}/contact-sharing`, "PUT", { phone: true, whatsapp: false, confirmed: true }, buyer.cookie);
  assert.ok(res.status < 300, res.raw);
  assert.equal((await versions(id)).length, 0);
  assert.equal(await paymentRows(id), 0);
});

test("G11-5 conversation: prepare and approve in words with payments OFF", async () => {
  const id = await order();
  const reference = id.replace(/-/g, "").slice(0, 8);
  const b = await conversation(buyer);
  const prepared = await b(`جهز الاتفاق النهائي مكان التسليم دوار الداخلية وموعد التسليم الخميس 5 مساءً ${reference}`);
  assert.equal(prepared.payload.surface, "DEAL_CARD", prepared.body);
  assert.equal(prepared.deal.termsOnly, true);
  await b("أوافق على الاتفاق");
  const approved = await (await conversation(seller))(`أوافق على الاتفاق ${reference}`);
  assert.equal(approved.deal.terms.current.status, "AGREED", approved.body);
  const pay = await b(`ادفع كليك ${reference}`);
  assert.notEqual(pay.payload.surface, "DEAL_CARD", "payment words are not handled with payments OFF");
  assert.equal(await paymentRows(id), 0);
});

test("G11-6 DINAR_DEAL_TERMS=false: card and terms 404; nothing recorded (rollback)", async () => {
  process.env.DINAR_DEAL_TERMS = "false";
  try {
    const id = await order();
    assert.equal((await card(id, buyer)).status, 404);
    assert.equal((await terms(id, buyer, { type: "PROPOSE" })).status, 404);
    assert.equal((await versions(id)).length, 0);
  } finally {
    process.env.DINAR_DEAL_TERMS = "true";
  }
});

test("G11-7 recalling the deal in words opens the terms record (payments OFF), never a payment row", async () => {
  const token = randomUUID().slice(0, 4);
  const lamp = await request("/listings", "POST", {
    title: `ثريا نحاسية ${token}`, description: "منتج للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "90.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(lamp.status, 201, lamp.raw);
  const placed = await request("/orders", "POST", { listingId: lamp.data.id, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `g11r-${randomUUID()}` }, buyer.cookie);
  assert.equal(placed.status, 201, placed.raw);
  assert.equal((await terms(placed.data.id, seller, { type: "PROPOSE", place: "الشميساني" })).status, 200);
  const recalled = await (await conversation(buyer))(`وين وصلت صفقة الثريا النحاسية ${token}؟`);
  assert.equal(recalled.payload.surface, "DEAL_CARD", recalled.body);
  assert.equal(recalled.deal.termsOnly, true);
  assert.match(recalled.body, /سجل الاتفاق/);
  assert.match(recalled.body, /بانتظار موافقتك/);
  assert.equal(await paymentRows(placed.data.id), 0);
});
