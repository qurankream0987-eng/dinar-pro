/**
 * JassimAI 1.0 payment and contact policy (owner decision, final) over real HTTP, runtime and DB
 * (scripted model gateway, loopback object storage, no outbound).
 *
 *   - Jassim is a discovery/contact platform: no in-app buyer→seller payment, no collection, no
 *     order, no hold, no settlement, and no wording that implies Jassim received money.
 *   - The seller DECLARES accepted payment methods (provider-neutral); Jassim only displays them.
 *     An undeclared method is never invented («لم يحدد البائع طريقة الدفع — اتفق معه مباشرة»).
 *   - Contact-first drafts never offer or label «فيزا داخل جاسم».
 *   - Phone: the account number is reused without re-typing (with the seller's «نعم»); a newly
 *     typed number needs the seller's explicit business-contact confirmation; never «موثق»;
 *     publishing cannot bypass the phone requirement.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers, orders, pool } from "@workspace/db";
import { localObjectStorage } from "./local-object-storage";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";
import {
  acceptedPaymentsLabel,
  normalizeAcceptedPayments,
  parseSellerAcceptedPayments,
  NO_PAYMENT_DECLARED_TEXT,
} from "../src/lib/accepted-payments";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
assert.notEqual(process.env.BDINAR_COMMERCE_MODE, "CHECKOUT", "this suite proves the contact-first release");
const run = randomUUID().slice(0, 6);

let modelCalls = 0;
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/jassim-payment" },
  async proposeToolCall() {
    modelCalls++;
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل." }), usage: { inputTokens: 10, outputTokens: 5 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", Origin: new URL(base).origin, "X-Forwarded-For": `203.0.121.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 55_990_000 + ((Date.now() + process.pid) % 900);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pp-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `JP ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}
type Turn = { body: string; payload: any };
async function say(actor: Actor, conversationId: string, message: string, imageObjectPaths: string[] = []): Promise<Turn> {
  const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, Origin: new URL(base).origin }, body: JSON.stringify(imageObjectPaths.length ? { message, imageObjectPaths } : { message }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const block = (done.assistantMessage.blocks ?? [])[0] ?? {};
  return { body: String(done.assistantMessage.body), payload: block.payload ?? {} };
}
const conversation = async (actor: Actor) => (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
const IN_APP_PAYMENT = /فيزا داخل جاسم|ادفع (?:عبر|داخل) جاسم|تم الدفع|تم استلام (?:المبلغ|الدفع)|استلم جاسم|جاسم يضمن|مضمون(?:ة)? من جاسم/u;
const VERIFIED_NUMBER = /رقم (?:موثق|موثّق|متحقق منه)|(?<!غير )موثّق|نشاط موثّق/u;

const seller = await account("seller");
const buyer = await account("buyer");

async function listingBody(extra: Record<string, unknown> = {}) {
  const photo = await uploadListingPhoto(base, seller.cookie);
  return {
    title: `مكيف سبليت ${run} ${randomUUID().slice(0, 4)}`, description: "مكيف سبليت بحالة ممتازة للاختبار", category: "إلكترونيات", categoryId: "electronics",
    area: "خلدا", city: "عمان", attributes: { condition: "جديد" }, unitPrice: "150", inventoryMode: "LIMITED", availableQuantity: 1,
    fulfilmentType: "PICKUP", imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, ...extra,
  };
}

await test("JP-1 parser: the seller's own words declare provider-neutral methods; nothing is guessed", () => {
  assert.deepEqual(parseSellerAcceptedPayments("أقبل كليك")?.methods, ["CLIQ"]);
  assert.deepEqual(parseSellerAcceptedPayments("الدفع كاش عند الاستلام")?.methods, ["CASH"]);
  assert.deepEqual(parseSellerAcceptedPayments("تحويل بنكي", true)?.methods, ["BANK_TRANSFER"]);
  assert.deepEqual(parseSellerAcceptedPayments("زين كاش", true)?.methods, ["MOBILE_WALLET"]);
  assert.equal(parseSellerAcceptedPayments("كليك على الاسم ahmad.shop", true)?.note, "اسم كليك: ahmad.shop");
  assert.equal(parseSellerAcceptedPayments("ابي ابيع محفظة جلد بني"), undefined, "a wallet for sale is not a payment method");
  assert.equal(parseSellerAcceptedPayments("ايفون 13 نظيف"), undefined);
  assert.equal(normalizeAcceptedPayments({ methods: [] }), undefined);
  assert.equal(normalizeAcceptedPayments({ methods: ["CARD", "ESCROW"] }), undefined, "unknown methods are dropped");
  assert.equal(acceptedPaymentsLabel(undefined), NO_PAYMENT_DECLARED_TEXT);
});

await test("JP-2 a declared method is shown to buyers exactly as declared, with the seller-shared note; no in-app method appears", async () => {
  const created = await request("/listings", "POST", await listingBody({ acceptedPayments: { methods: ["CLIQ", "CASH"], note: "اسم كليك: AHMAD22‮" } }), seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const view = await request(`/listings/${created.data.id}`, "GET", undefined, buyer.cookie);
  assert.equal(view.status, 200, view.raw);
  assert.deepEqual(view.data.acceptedPayments, { methods: ["CASH", "CLIQ"], note: "اسم كليك: AHMAD22" }, "sanitized, canonical order");
  assert.deepEqual(view.data.paymentMethods, [], "the dormant checkout field never reaches a contact-first buyer");
  assert.doesNotMatch(view.raw, IN_APP_PAYMENT);
});

await test("JP-3 an undeclared method is never invented (no market fallback) and the contact card says to agree directly", async () => {
  const created = await request("/listings", "POST", await listingBody(), seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const view = await request(`/listings/${created.data.id}`, "GET", undefined, buyer.cookie);
  assert.equal(view.data.acceptedPayments, undefined);
  assert.deepEqual(view.data.paymentMethods, []);
  const contact = await request(`/listings/${created.data.id}/contact`, "POST", {}, buyer.cookie);
  assert.equal(contact.status, 200, contact.raw);
  assert.equal(contact.data.acceptedPayments, undefined);
  assert.ok(contact.data.phones.length >= 1, "the seller's approved number");
  // The conversation card for the same listing.
  const conv = await conversation(buyer);
  const search = await say(buyer, conv, `ابحث عن مكيف سبليت ${run}`);
  assert.ok(search.body.length > 0);
  const turn = await say(buyer, conv, "تواصل مع البائع");
  const text = JSON.stringify(turn);
  if (/contact-payment-methods/u.test(text)) assert.match(text, new RegExp(NO_PAYMENT_DECLARED_TEXT));
  assert.doesNotMatch(text, IN_APP_PAYMENT);
  assert.doesNotMatch(text, VERIFIED_NUMBER);
});

await test("JP-4 contacting the seller creates no order, no reservation and no payment; the edit can clear the declaration", async () => {
  const created = await request("/listings", "POST", await listingBody({ acceptedPayments: { methods: ["BANK_TRANSFER"] } }), seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const contact = await request(`/listings/${created.data.id}/contact`, "POST", {}, buyer.cookie);
  assert.equal(contact.status, 200, contact.raw);
  assert.deepEqual(contact.data.acceptedPayments, { methods: ["BANK_TRANSFER"] });
  assert.doesNotMatch(contact.raw, IN_APP_PAYMENT);
  assert.doesNotMatch(contact.raw, VERIFIED_NUMBER);
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0, "no order");
  const [row] = await db.select().from(offers).where(eq(offers.id, created.data.id));
  assert.equal(row!.reservedQuantity, 0, "no stock reserved");
  assert.equal((await request("/checkout", "POST", { idempotencyKey: randomUUID() }, buyer.cookie)).status, 409, "checkout stays closed (CONTACT_FIRST)");
  // The seller's own edit removes the declaration (null), it is never kept or defaulted.
  const current = (await request(`/listings/${created.data.id}`, "GET", undefined, seller.cookie)).data;
  const edit = await request(`/listings/${created.data.id}`, "PATCH", {
    title: current.title, description: current.description, category: current.category, categoryId: current.categoryId, area: current.area, city: current.city,
    attributes: current.attributes, unitPrice: current.unitPrice, inventoryMode: current.inventoryMode, availableQuantity: current.availableQuantity,
    fulfilmentType: current.fulfilmentType, imageUrl: current.imageUrl, acceptedPayments: null,
  }, seller.cookie);
  assert.equal(edit.status, 200, edit.raw);
  assert.equal(edit.data.acceptedPayments, undefined);
});

/** Drives a conversation draft; `answers` match the question the draft asks next. */
async function drive(conv: string, first: string, answers: [RegExp, string][], until: RegExp, seen: string[] = []) {
  let view = await say(seller, conv, first);
  seen.push(view.body);
  for (let step = 0; step < 14 && !until.test(view.body); step += 1) {
    const match = answers.find(([q]) => q.test(view.body));
    assert.ok(match, `unexpected draft question: ${view.body}`);
    view = await say(seller, conv, match[1]);
    seen.push(view.body);
  }
  return view;
}

const REVIEW = /راجع بيانات المسودة/u;
const requiredAnswers = (description: string, price: string): [RegExp, string][] => [
  [/اختر تصنيف|صف المنتج/u, "منزل"],
  [/صف العرض/u, description],
  [/كيف تريد التسعير|السعر/u, price],
  [/الكمية|كم وحدة/u, "1"],
  [/المنطقة/u, "خلدا"],
  [/كيف يحصل المشتري/u, "استلام"],
];

await test("JP-5 conversation draft: a typed number needs business-contact confirmation (publishing cannot bypass it); «أقبل كليك» is stored as declared; never «فيزا داخل جاسم»", async () => {
  const conv = await conversation(seller);
  const seen: string[] = [];
  const name = `كنبة كليك ${run}`;
  let view = await drive(conv, `أبي أبيع ${name}`, requiredAnswers("كنبة ثلاث مقاعد مستعملة بحالة نظيفة", "90"), REVIEW, seen);
  assert.equal(view.payload.draftStep, "review", view.body);
  assert.match(view.body, /سؤال اختياري: كيف تقبل أن يدفع لك المشتري مباشرة/u, "the optional payment question, once");
  view = await say(seller, conv, "رقمي 0791234567"); seen.push(view.body);
  assert.equal(view.payload.draftStep, "contact_number_confirmation", view.body);
  assert.match(view.body, /رقم التواصل لعملك/u);
  assert.doesNotMatch(view.body, /سؤال اختياري/u, "the payment question is not repeated");
  // Publishing before the confirmation is refused; nothing is created.
  const early = await say(seller, conv, "انشره"); seen.push(early.body);
  assert.notEqual(early.payload.draftStep, "publish_review", early.body);
  assert.equal((await db.select().from(offers).where(eq(offers.sellerId, seller.id))).filter((o) => String((o.data as any).title).includes(name)).length, 0, "no listing before confirmation");
  view = await say(seller, conv, "نعم"); seen.push(view.body);
  assert.equal(view.payload.draft?.contactPhoneConfirmed, true, view.body);
  view = await say(seller, conv, "أقبل كليك وكاش، كليك على الاسم ahmad.shop"); seen.push(view.body);
  assert.deepEqual(view.payload.draft?.acceptedPayments?.methods, ["CASH", "CLIQ"], `${view.body} ${JSON.stringify(view.payload.draft ?? view.payload).slice(0, 600)}`);
  assert.equal(view.payload.draft?.acceptedPayments?.note, "اسم كليك: ahmad.shop");
  assert.equal(view.payload.draft?.paymentMethods, undefined, "no dormant checkout method is defaulted in contact-first");
  const photo = await uploadListingPhoto(base, seller.cookie);
  view = await say(seller, conv, "هذه صورة الكنبة", [photo]); seen.push(view.body);
  const review = await say(seller, conv, "انشره"); seen.push(review.body);
  assert.equal(review.payload.draftStep, "publish_review", review.body);
  assert.match(review.body, /سيظهر للمشترين الرقم/u, "the publish review names the number buyers will see");
  assert.match(review.body, /كليك/u);
  const published = await say(seller, conv, "نعم"); seen.push(published.body);
  assert.match(published.body, /تم نشر الإعلان/u, published.body);
  const [row] = (await db.select().from(offers).where(eq(offers.sellerId, seller.id))).filter((o) => String((o.data as any).title).includes(name));
  assert.ok(row, "published");
  assert.deepEqual((row!.data as any).acceptedPayments, { methods: ["CASH", "CLIQ"], note: "اسم كليك: ahmad.shop" });
  assert.match(String((row!.data as any).contactPhone), /791234567$/u);
  assert.ok((row!.data as any).contactSharing?.phone, "consented");
  for (const body of seen) {
    assert.doesNotMatch(body, IN_APP_PAYMENT, body);
    assert.doesNotMatch(body, VERIFIED_NUMBER, body);
  }
});

await test("JP-6 conversation draft: the account number is reused without re-typing and shown only after the publish confirmation; no payment declared means none is invented", async () => {
  const conv = await conversation(seller);
  const name = `طاولة حساب ${run}`;
  let view = await drive(conv, `أبي أبيع ${name}`, requiredAnswers("طاولة خشب صلبة بحالة جيدة", "40"), REVIEW);
  assert.equal(view.payload.draft?.contactPreference, "ACCOUNT_PHONE", view.body);
  assert.match(view.body, /سؤال اختياري/u);
  const photo = await uploadListingPhoto(base, seller.cookie);
  view = await say(seller, conv, "صورة الطاولة", [photo]);
  assert.doesNotMatch(view.body, /سؤال اختياري/u, "asked once");
  assert.equal(view.payload.draft?.acceptedPayments, undefined);
  const review = await say(seller, conv, "انشره");
  assert.equal(review.payload.draftStep, "publish_review", review.body);
  assert.match(review.body, /سيظهر للمشترين رقم حسابك المسجل/u, "consent is asked with the number named");
  assert.match(review.body, /لم تحدد طريقة دفع/u);
  assert.doesNotMatch(review.body, VERIFIED_NUMBER);
  // Nothing is public before the seller's «نعم».
  assert.equal((await db.select().from(offers).where(eq(offers.sellerId, seller.id))).filter((o) => String((o.data as any).title).includes(name)).length, 0);
  assert.match((await say(seller, conv, "نعم")).body, /تم نشر الإعلان/u);
  const [row] = (await db.select().from(offers).where(eq(offers.sellerId, seller.id))).filter((o) => String((o.data as any).title).includes(name));
  assert.ok(row);
  assert.equal((row!.data as any).acceptedPayments ?? undefined, undefined, "no method invented");
  assert.equal((row!.data as any).paymentMethods, undefined, "no dormant checkout default written");
  const view2 = await request(`/listings/${row!.id}`, "GET", undefined, buyer.cookie);
  assert.equal(view2.status, 200, view2.raw);
  assert.equal(view2.data.sellerContact?.phone, seller.phone, "the account number, consented at publish");
  assert.equal(view2.data.acceptedPayments, undefined);
});

await test("JP-7 the create authority refuses a listing without a consented phone (no bypass)", async () => {
  const body = await listingBody({ acceptedPayments: { methods: ["CASH"] } });
  delete (body as Record<string, unknown>).contactSharing;
  const refused = await request("/listings", "POST", body, seller.cookie);
  assert.equal(refused.status, 409, refused.raw);
  assert.equal(refused.data.code, "PUBLICATION_REQUIREMENTS");
});

await test("JP-8 dormant payout and checkout endpoints stay closed in contact-first, whatever the Whop keys", async () => {
  assert.equal((await request("/whop/seller/onboarding", "POST", { email: "seller@example.test", title: "متجر" }, seller.cookie)).status, 409);
  assert.equal((await request("/whop/seller/payouts-link", "POST", {}, seller.cookie)).status, 409);
  assert.equal((await request("/whop/checkout", "POST", { orderId: randomUUID() }, buyer.cookie)).status, 409);
  const account = await request("/whop/seller/account", "GET", undefined, seller.cookie);
  assert.equal(account.status, 200);
  assert.equal(account.data.enabled, false);
});

after(async () => { server.close(); await pool.end(); await localObjectStorage?.close(); });
