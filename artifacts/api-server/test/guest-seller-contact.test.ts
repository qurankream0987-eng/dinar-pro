/**
 * Guest seller contact (owner option A, 2026-12-20), over real HTTP and a disposable loopback DB:
 *   GSC-1 off by default: a visitor's «تواصل مع البائع» still needs sign-in (401)
 *   GSC-2 a seller's earlier buyer consent never shows the number to visitors; the visitor gets the
 *         card without numbers and the way forward; nothing is recorded about the visitor
 *   GSC-3 the separate visitor consent shows the numbers; a signed-in buyer is unchanged
 *   GSC-4 consent rules: server-stamped, kept only while the channels stay the same, cleared by
 *         withdrawal; a stored flag without the server stamp never counts
 *   GSC-5 the silent limit: past 100 reveals an hour from one address the card hides numbers
 *         (no 429, same answer as a non-consenting seller); another address is unaffected
 *   GSC-6 the seller's own words in chat: «أظهر رقمي للزوار», «أخفِ رقمي عن الزوار»
 * No model is called.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, offers, pool, saleReports } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { contactSharingRequest } from "../src/ai/seller-management";
import { storedContactSharing, visitorConsentOf } from "../src/lib/listing-contact-consent";
import { GUEST_CONTACT_HIDDEN_NOTE } from "../src/lib/seller-contact";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.DINAR_GUEST_SELLER_CONTACT;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

let ipn = 1;
async function request(path: string, method = "GET", body?: unknown, cookie = "", ip = `203.0.121.${(ipn++ % 250) + 1}`) {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": ip, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_560_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Gc-${randomUUID().slice(0, 12)}!`;
  const created = await request("/auth/register", "POST", { displayName: `GSC ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id, cookie: created.cookie };
}
async function publish(seller: Actor, title: string, contactSharing: Record<string, boolean>) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة للاختبار`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "جديد" }, unitPrice: "120", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP",
    imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
const guestContact = (listingId: string, ip?: string) => request(`/listings/${listingId}/contact`, "POST", {}, "bdinar_guest_market=JO", ip);
const reports = async (listingId: string) => Number((await db.select({ n: sql<number>`count(*)` }).from(saleReports).where(eq(saleReports.listingId, listingId)))[0]!.n);

const seller = await account("seller");
const buyer = await account("buyer");
const buyersOnly = await publish(seller, "سماعة للمشترين فقط", { phone: true, whatsapp: false });
const withVisitors = await publish(seller, "سماعة للزوار أيضاً", { phone: true, whatsapp: true, visitors: true });

await test("GSC-1 off by default: a visitor still needs sign-in", async () => {
  const response = await guestContact(withVisitors);
  assert.equal(response.status, 401, response.raw);
  assert.equal(await reports(withVisitors), 0);
});

process.env.DINAR_GUEST_SELLER_CONTACT = "true";

await test("GSC-2 an earlier buyer consent never shows the number to visitors; nothing is recorded", async () => {
  const response = await guestContact(buyersOnly);
  assert.equal(response.status, 200, response.raw);
  assert.equal(response.data.numbersShown, false);
  assert.deepEqual(response.data.phones, []);
  assert.equal(response.data.whatsapp, null);
  assert.equal(response.data.canMessage, false);
  assert.equal(response.data.note, GUEST_CONTACT_HIDDEN_NOTE);
  assert.equal(response.data.listingId, buyersOnly, "the card still names the listing");
  assert.equal(response.data.saleReportId, undefined);
  assert.doesNotMatch(response.raw, /\+965/u, "no number anywhere in the answer");
  assert.equal(await reports(buyersOnly), 0, "no sale report for a visitor");
});

await test("GSC-3 the separate visitor consent shows the numbers; a signed-in buyer is unchanged", async () => {
  const visitor = await guestContact(withVisitors);
  assert.equal(visitor.status, 200, visitor.raw);
  assert.equal(visitor.data.numbersShown, true);
  assert.ok(visitor.data.phones.length >= 1);
  assert.ok(visitor.data.whatsapp, "WhatsApp, which the seller also shared");
  assert.equal(await reports(withVisitors), 0, "still nothing recorded for the visitor");

  const signedIn = await request(`/listings/${buyersOnly}/contact`, "POST", {}, buyer.cookie);
  assert.equal(signedIn.status, 200, signedIn.raw);
  assert.ok(signedIn.data.phones.length >= 1, "the buyer consent covers the signed-in buyer as before");
  assert.ok(signedIn.data.saleReportId);
  assert.equal(await reports(buyersOnly), 1);

  const own = await request(`/listings/${withVisitors}/contact`, "POST", {}, seller.cookie);
  assert.equal(own.status, 409, "the seller's own listing, as before");
});

await test("GSC-4 consent rules: server-stamped, kept only while the channels stay the same, cleared by withdrawal", async () => {
  const now = new Date("2026-12-20T10:00:00Z");
  const later = new Date("2026-12-21T10:00:00Z");
  const granted = storedContactSharing({ phone: true, whatsapp: false, visitors: true }, undefined, now);
  assert.equal(granted.visitors, true);
  assert.equal(granted.visitorsGrantedAt, now.toISOString());
  const kept = storedContactSharing({ phone: true, whatsapp: false }, granted, later);
  assert.equal(kept.visitors, true, "an edit that does not mention visitors keeps the same consent");
  assert.equal(kept.visitorsGrantedAt, now.toISOString(), "and its first timestamp");
  const widened = storedContactSharing({ phone: true, whatsapp: true }, granted, later);
  assert.equal(widened.visitors, undefined, "a newly shared channel is never shown to visitors without asking");
  const withdrawn = storedContactSharing({ phone: false, whatsapp: false, visitors: true }, granted, later);
  assert.equal(withdrawn.visitors, undefined, "a full withdrawal clears visitor consent");
  const revoked = storedContactSharing({ phone: true, whatsapp: false, visitors: false }, granted, later);
  assert.equal(revoked.visitors, undefined);
  assert.deepEqual(storedContactSharing({ phone: true, whatsapp: false }, undefined, now), { phone: true, whatsapp: false, grantedAt: now.toISOString() }, "the old shape is unchanged");

  assert.equal(visitorConsentOf({ contactSharing: { phone: true, whatsapp: false, grantedAt: now.toISOString() } }), false, "an older consent");
  assert.equal(visitorConsentOf({ contactSharing: { phone: true, whatsapp: false, grantedAt: now.toISOString(), visitors: true } }), false, "a flag without the server stamp");

  // The same through the API: a forged stamp-less flag written in storage is not consent.
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, buyersOnly));
  const data = row!.data as Record<string, any>;
  await db.update(offers).set({ data: { ...data, contactSharing: { ...data.contactSharing, visitors: true } } }).where(eq(offers.id, buyersOnly));
  const forged = await guestContact(buyersOnly);
  assert.equal(forged.data.numbersShown, false);
  await db.update(offers).set({ data }).where(eq(offers.id, buyersOnly));
});

await test("GSC-5 the silent hourly limit hides numbers past 100 reveals from one address; no 429", async () => {
  const ip = `198.18.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`;
  for (let index = 0; index < 100; index += 1) {
    const response = await guestContact(withVisitors, ip);
    assert.equal(response.data.numbersShown, true, `reveal ${index + 1}: ${response.raw.slice(0, 400)}`);
  }
  const past = await guestContact(withVisitors, ip);
  assert.equal(past.status, 200, "silent: never a 429");
  assert.equal(past.data.numbersShown, false);
  assert.equal(past.data.note, GUEST_CONTACT_HIDDEN_NOTE, "the same answer as a seller who did not consent");
  assert.doesNotMatch(past.raw, /\+965/u);
  const elsewhere = await guestContact(withVisitors);
  assert.equal(elsewhere.data.numbersShown, true, "another address is unaffected");
});

await test("GSC-6 the seller's own words in chat", () => {
  const fold = (text: string) => text.replace(/[أإآ]/gu, "ا").replace(/ى/gu, "ي");
  assert.deepEqual(contactSharingRequest(fold("أظهر رقمي للزوار")), { phone: true, whatsapp: false, visitors: true });
  assert.deepEqual(contactSharingRequest(fold("اسمح للزوار يشوفون رقمي وواتساب")), { phone: true, whatsapp: true, visitors: true });
  assert.deepEqual(contactSharingRequest(fold("اخف رقمي عن الزوار")), { phone: false, whatsapp: false, visitors: false, keepChannels: true });
  assert.deepEqual(contactSharingRequest(fold("أظهر رقمي للمشترين")), { phone: true, whatsapp: false }, "buyer consent alone, as before");
  assert.deepEqual(contactSharingRequest(fold("لا تظهر رقمي")), { phone: false, whatsapp: false });
});

server.close();
await pool.end();
