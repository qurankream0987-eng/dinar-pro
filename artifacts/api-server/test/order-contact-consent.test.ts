/**
 * P2.1b — contact details travel inside an order only with their owner's explicit, separate,
 * informed consent (owner decision 04/12). Privacy and access acceptance on the real API and the
 * real conversation runtime, disposable loopback database, no network, no SMS.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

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
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.52.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cache: response.headers.get("cache-control") ?? "", cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_150_000 + ((Date.now() + process.pid + 151) % 50_000);
let offset = 0;
type Actor = { id: string; cookie: string; phone: string; name: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Consent-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie, phone: `+965${phoneNumber}`, name };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const seller = await register("بائع الموافقة");
const buyer = await register("مشترية الموافقة");
const stranger = await register("طرف ثالث");

/** A listing whose draft/form chose a contact number — which alone is never consent. */
async function listing(extra: Record<string, unknown> = {}) {
  const res = await request("/listings", "POST", {
    title: `مصباح ${randomUUID().slice(0, 4)}`, description: "مصباح للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "12.000", inventoryMode: "LIMITED", availableQuantity: 20, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000777", ...extra,
  }, seller.cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}
async function acceptedOrder(listingId: string, payment?: string) {
  const created = await request("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `consent-${randomUUID()}` }, buyer.cookie);
  assert.equal(created.status, 201, created.raw);
  if (payment) {
    // Disposable test database only, as in contact-browser-microclosure: the buyer chose cash.
    const [row] = await db.select().from(orders).where(eq(orders.id, created.data.id));
    await db.update(orders).set({ data: { ...(row!.data as object), selectedPaymentMethod: payment } }).where(eq(orders.id, created.data.id));
  }
  assert.equal((await request(`/orders/${created.data.id}/accept`, "POST", {}, seller.cookie)).status, 200);
  return created.data.id as string;
}
const contact = (orderId: string, who: Actor) => request(`/orders/${orderId}/counterpart-contact`, "GET", undefined, who.cookie);
const share = (orderId: string, who: Actor, body: Record<string, unknown>) => request(`/orders/${orderId}/contact-sharing`, "PUT", body, who.cookie);
const plainListing = await listing();

test("OC-01 nothing implied: a draft number, placing the order and accepting it share no number either way", async () => {
  const id = await acceptedOrder(plainListing);
  const forSeller = await contact(id, seller);
  const forBuyer = await contact(id, buyer);
  assert.equal(forSeller.data.available, true);
  assert.equal(forSeller.data.counterpart.phone, null);
  assert.equal(forSeller.data.counterpart.whatsapp, null);
  assert.equal(forBuyer.data.counterpart.phone, null, "a number chosen in the listing draft is not consent");
  assert.ok(!forSeller.raw.includes(buyer.phone) && !forBuyer.raw.includes("+962790000777") && !forBuyer.raw.includes(seller.phone));
  assert.equal(forBuyer.data.myContactSharing.phone, false);
  assert.equal(forBuyer.data.myContactSharing.recipientRole, "SELLER");
  assert.equal(forBuyer.data.myContactSharing.recipientName, seller.name);
  assert.match(forBuyer.data.myContactSharing.preview, /في الطلب [0-9A-F]{8} فقط/);
  const [row] = await db.select().from(orders).where(eq(orders.id, id));
  assert.equal((row!.data as any).contactConsent, undefined, "nothing stored without a consent action");
});

test("OC-02 the buyer's explicit consent: confirmation required, shown to this seller only, withdrawable", async () => {
  const id = await acceptedOrder(plainListing);
  const unconfirmed = await share(id, buyer, { phone: true, whatsapp: false, confirmed: false });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.data.code, "CONSENT_CONFIRMATION_REQUIRED");
  assert.equal((await share(id, buyer, { phone: true, whatsapp: false, confirmed: true, extra: 1 })).status, 400, "strict body");
  const granted = await share(id, buyer, { phone: true, whatsapp: false, confirmed: true });
  assert.equal(granted.status, 200, granted.raw);
  assert.match(granted.cache, /no-store/);
  assert.equal(granted.data.myContactSharing.phone, true);
  assert.ok(granted.data.myContactSharing.grantedAt);
  const forSeller = await contact(id, seller);
  assert.equal(forSeller.data.counterpart.phone, buyer.phone);
  assert.equal(forSeller.data.counterpart.whatsapp, null, "only the channels consented to");
  assert.equal(forSeller.data.counterpart.phoneVerified, true, "the buyer's verified account number");
  assert.ok(forSeller.data.counterpart.consentedAt);
  assert.equal((await contact(id, buyer)).data.counterpart.phone, null, "the buyer's consent does not release the seller's number");
  assert.equal((await contact(id, stranger)).status, 404);
  assert.equal((await share(id, stranger, { phone: true, whatsapp: true, confirmed: true })).status, 404, "a stranger cannot consent for anyone");
  // Consent is per order: another order with the same seller shares nothing.
  const other = await acceptedOrder(plainListing);
  assert.equal((await contact(other, seller)).data.counterpart.phone, null);
  // WhatsApp added, then withdrawn.
  assert.equal((await share(id, buyer, { phone: true, whatsapp: true, confirmed: true })).data.myContactSharing.whatsapp, true);
  assert.equal((await contact(id, seller)).data.counterpart.whatsapp, buyer.phone);
  const withdrawn = await share(id, buyer, { phone: false, whatsapp: false, confirmed: false });
  assert.equal(withdrawn.status, 200, withdrawn.raw);
  const after = await contact(id, seller);
  assert.equal(after.data.counterpart.phone, null);
  assert.equal(after.data.counterpart.whatsapp, null);
  assert.ok(!after.raw.includes(buyer.phone));
});

test("OC-03 the seller side: only the seller's consent for this order; the product-card consent is separate (both ways)", async () => {
  // Contact-first release: every public listing carries its own card consent; capture it before the order.
  const cardBefore = await request(`/listings/${plainListing}`, "GET", undefined, buyer.cookie);
  const id = await acceptedOrder(plainListing, "CASH_DIRECT");
  assert.equal((await request(`/orders/${id}/contact`, "GET", undefined, buyer.cookie)).status, 404, "the draft number alone is not released");
  assert.equal((await share(id, seller, { phone: true, whatsapp: false, confirmed: true })).status, 200);
  const forBuyer = await contact(id, buyer);
  assert.equal(forBuyer.data.counterpart.phone, "+962790000777", "the listing's chosen number is the number shown");
  assert.equal(forBuyer.data.counterpart.phoneVerified, false);
  const release = await request(`/orders/${id}/contact`, "GET", undefined, buyer.cookie);
  assert.equal(release.status, 200, release.raw);
  assert.equal(release.data.contacts[0].phone, "+962790000777");
  assert.equal((await request(`/orders/${id}/contact`, "GET", undefined, seller.cookie)).status, 404);
  assert.equal((await request(`/orders/${id}/contact`, "GET", undefined, stranger.cookie)).status, 404);
  // Order consent does not change the product card: it shows only what the card's own consent shows.
  const card = await request(`/listings/${plainListing}`, "GET", undefined, buyer.cookie);
  assert.equal(card.status, 200, card.raw);
  assert.deepEqual(card.data.sellerContact, cardBefore.data.sellerContact, "order consent never changes the number on the listing");

  // Owner decision 2026-12-04: the product-card consent alone releases nothing inside an order.
  const consented = await listing({ contactSharing: { phone: true, whatsapp: true } });
  assert.ok((await request(`/listings/${consented}`, "GET", undefined, buyer.cookie)).data.sellerContact, "the product card shows it");
  const second = await acceptedOrder(consented, "CASH_DIRECT");
  const inOrder = await contact(second, buyer);
  assert.equal(inOrder.data.counterpart.phone, null, "product-card consent is not order consent");
  assert.equal(inOrder.data.counterpart.whatsapp, null);
  assert.equal((await request(`/orders/${second}/contact`, "GET", undefined, buyer.cookie)).status, 404, "the cash-order release path follows the same rule");
  const sellerView = await contact(second, seller);
  assert.equal(sellerView.data.myContactSharing.phone, false, "the seller sees their order consent as not given");
  // The seller grants it for this order, then withdraws it, independently of the listing.
  assert.equal((await share(second, seller, { phone: false, whatsapp: true, confirmed: true })).status, 200);
  assert.equal((await contact(second, buyer)).data.counterpart.whatsapp, "+962790000777");
  assert.equal((await share(second, seller, { phone: false, whatsapp: false, confirmed: false })).status, 200);
  assert.equal((await contact(second, buyer)).data.counterpart.whatsapp, null, "order consent withdrawn");
  assert.ok((await request(`/listings/${consented}`, "GET", undefined, buyer.cookie)).data.sellerContact, "the product-card consent is untouched");
});

test("OC-04 closed orders: no new consent, nothing shown after cancellation", async () => {
  const id = await acceptedOrder(plainListing);
  await share(id, buyer, { phone: true, whatsapp: false, confirmed: true });
  await db.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, id));
  const closed = await contact(id, seller);
  assert.equal(closed.data.available, false);
  assert.equal(closed.data.counterpart, null);
  assert.ok(!closed.raw.includes(buyer.phone));
  assert.equal((await share(id, buyer, { phone: true, whatsapp: true, confirmed: true })).data.code, "ORDER_CLOSED");
  assert.equal((await share(id, buyer, { phone: false, whatsapp: false, confirmed: false })).status, 200, "withdrawal is always allowed");
});

async function conversation(who: Actor) {
  const res = await request("/ai/conversations", "POST", {}, who.cookie);
  assert.equal(res.status, 201, res.raw);
  const conversationId = res.data.conversation?.id ?? res.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
    return { body: complete.assistantMessage.body as string, payload: complete.assistantMessage.blocks[0]?.payload ?? {}, raw };
  };
}

test("OC-05 conversation: a request only previews (what, to whom); the party's own confirmation shares; withdrawal stops it", async () => {
  const id = await acceptedOrder(plainListing);
  const reference = id.replace(/-/g, "").slice(0, 8);
  const b = await conversation(buyer);
  const previewed = await b(`شارك رقمي مع البائع ${reference}`);
  assert.match(previewed.body, /سيظهر رقمك للاتصال/, previewed.body);
  assert.match(previewed.body, new RegExp(`للبائع «${seller.name}»|لـالبائع «${seller.name}»`));
  assert.match(previewed.body, /لم أشارك شيئًا بعد/);
  assert.equal((await contact(id, seller)).data.counterpart.phone, null, "a preview shares nothing");
  const wrongSide = await b(`أوافق على مشاركة رقمي مع المشتري ${reference}`);
  assert.match(wrongSide.body, /أنت المشتري في هذا الطلب/);
  const agreed = await b(`أوافق على مشاركة رقمي وواتساب مع البائع ${reference}`);
  assert.match(agreed.body, /تمت المشاركة بموافقتك/, agreed.body);
  const shown = await contact(id, seller);
  assert.equal(shown.data.counterpart.phone, buyer.phone);
  assert.equal(shown.data.counterpart.whatsapp, buyer.phone);
  const stopped = await b(`أوقف مشاركة رقمي ${reference}`);
  assert.match(stopped.body, /أوقفت مشاركة رقمك/);
  assert.equal((await contact(id, seller)).data.counterpart.phone, null);
  // A stranger naming the order reference reaches nothing.
  const s = await conversation(stranger);
  const probe = await s(`أوافق على مشاركة رقمي مع البائع ${reference}`);
  assert.match(probe.body, /أي طلب تقصد/);
  assert.ok(!probe.raw.includes(buyer.phone) && !probe.raw.includes(seller.phone));
});
