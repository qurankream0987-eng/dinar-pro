/**
 * P2 seller contact consent (owner phone policy 04/12), over real HTTP, runtime and database:
 *   - no consent → no number anywhere a buyer can see (product page, search), whatever the listing holds;
 *   - consent only through the seller's own confirmed review in the conversation; nothing changes before «أكد»;
 *   - consented details only for a signed-in buyer on the product page; never for a guest, never in search;
 *   - the number is labelled verified only when it is the verified account number;
 *   - an unverified account number may be published, labelled unverified. Contact-first release
 *     (05/12): the draft's explicit number choice is the card consent; a listing is not published
 *     without it, and a legacy listing without consent is hidden from buyers until completed.
 * Scripted model gateway (no provider, no outbound); contact never needs the model.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers, orders, pool } from "@workspace/db";
import { localObjectStorage } from "./local-object-storage";
import { ObjectStorageService } from "../src/lib/objectStorage";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { contactSharingRequest } from "../src/ai/seller-management";
import { users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = randomUUID().slice(0, 6);

type Plan = (last: string) => Record<string, unknown> | undefined;
let plan: Plan = () => undefined;
let modelCalls = 0;
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/contact-consent" },
  async proposeToolCall(messages) {
    modelCalls++;
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    const extra = plan(last) ?? {};
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل.", ...extra }), usage: { inputTokens: 100, outputTokens: 20 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.120.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_690_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cc-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `Consent ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
type Turn = { body: string; type: string; payload: any; modelCalls: number };
async function say(actor: Actor, conversationId: string, message: string, imageObjectPaths: string[] = []): Promise<Turn> {
  const before = modelCalls;
  const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify(imageObjectPaths.length ? { message, imageObjectPaths } : { message }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const block = (done.assistantMessage.blocks ?? [])[0] ?? {};
  return { body: String(done.assistantMessage.body), type: String(block.type ?? "TEXT"), payload: block.payload ?? {}, modelCalls: modelCalls - before };
}
const conversation = async (actor: Actor) => (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
async function publish(seller: Actor, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة للاختبار`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "جديد" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: false }, paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}

const seller = await account("seller");
const buyer = await account("buyer");
const sellerRow = async () => (await db.select().from(users).where(eq(users.id, seller.id)))[0]!;
const title = `ثلاجة موافقة ${run}`;
const listingId = await publish(seller, title, "120");
// Contact-first release: a new listing cannot be published without consent. CC-01/02 start from a
// record published before the rule (consent removed in the database, as a legacy row would be).
{
  const [row] = await db.select().from(offers).where(eq(offers.id, listingId));
  const { contactSharing: _consent, ...legacy } = row!.data as Record<string, unknown>;
  await db.update(offers).set({ data: legacy }).where(eq(offers.id, listingId));
}
const detail = (cookie = "") => request(`/listings/${listingId}`, "GET", undefined, cookie);

await test("CC-01 without consent no buyer sees a number", async () => {
  const asBuyer = await detail(buyer.cookie);
  // A legacy listing without consent is hidden from buyers until its seller completes it.
  assert.equal(asBuyer.status, 404, asBuyer.raw);
  assert.equal(asBuyer.data?.sellerContact, undefined);
  assert.equal(asBuyer.raw.includes("+965"), false, "no number anywhere");
  assert.equal((await detail(seller.cookie)).status, 200, "the seller still sees and can fix its own listing");
});

await test("CC-02 consent is a reviewed change: nothing before «أكد», shown after", async () => {
  const conv = await conversation(seller);
  const opened = await say(seller, conv, `افتح اعلان ${title}`);
  assert.equal(opened.payload.surface, "MY_LISTINGS", opened.body);
  const review = await say(seller, conv, "أظهر رقمي وواتساب للمشترين");
  assert.equal(review.payload.managementPreview?.fieldLabel, "إظهار التواصل للمشترين", JSON.stringify(review.payload).slice(0, 400));
  assert.match(JSON.stringify(review.payload.managementPreview), /لا تعني أن الرقم متحقق منه/u);
  assert.equal((await detail(buyer.cookie)).data?.sellerContact, undefined, "nothing changes before confirmation");
  assert.equal(review.modelCalls, 0);

  const done = await say(seller, conv, "أكد");
  assert.match(done.body, /تم تنفيذ التغيير بعد تأكيدك/u, done.body);
  const shown = (await detail(buyer.cookie)).data.sellerContact;
  const account = await sellerRow();
  assert.deepEqual({ phone: shown.phone, whatsapp: shown.whatsapp }, { phone: account.normalizedPhone, whatsapp: account.normalizedPhone });
  assert.equal(shown.phoneVerified, account.phoneVerified, "verified only as the account's verification says");
  assert.ok(Date.parse(shown.consentedAt) > Date.now() - 120_000);

  const own = await detail(seller.cookie);
  assert.deepEqual({ phone: own.data.contactSharing.phone, whatsapp: own.data.contactSharing.whatsapp }, { phone: true, whatsapp: true });
  assert.equal(own.data.sellerContact, undefined, "the seller is not shown their own contact as a buyer");
});

await test("CC-03 never for a guest, never in search results", async () => {
  const guest = await detail("bdinar_guest_market=JO");
  assert.equal(guest.status, 200, guest.raw);
  assert.equal(guest.data.sellerContact, undefined);
  const search = await request(`/listings?q=${encodeURIComponent(title)}`, "GET", undefined, buyer.cookie);
  assert.equal(search.status, 200, search.raw);
  const account = await sellerRow();
  assert.ok(!search.raw.includes(account.normalizedPhone), "search carries no number");
  assert.ok(!search.raw.includes("sellerContact"));
});

await test("CC-04 a listing-specific number is always shown as unverified", async () => {
  const conv = await conversation(seller);
  await say(seller, conv, `افتح اعلان ${title}`);
  const change = await say(seller, conv, "غير رقم التواصل لهذا الإعلان إلى 0791234567");
  assert.ok(change.payload.managementPreview, change.body);
  await say(seller, conv, "أكد");
  const shown = (await detail(buyer.cookie)).data.sellerContact;
  assert.ok(shown?.phone && shown.phone !== (await sellerRow()).normalizedPhone, JSON.stringify(shown));
  assert.equal(shown.phoneVerified, false);
});

await test("CC-05 withdrawal: «أخفِ رقمي» confirmed → nothing shown", async () => {
  const conv = await conversation(seller);
  await say(seller, conv, `افتح اعلان ${title}`);
  const review = await say(seller, conv, "أخفِ رقمي");
  assert.equal(review.payload.managementPreview?.fieldLabel, "إظهار التواصل للمشترين", review.body);
  await say(seller, conv, "أكد");
  assert.equal((await detail(buyer.cookie)).data.sellerContact, undefined);
  assert.equal((await detail(seller.cookie)).data.contactSharing.grantedAt, null);
});

await test("CC-06 the server timestamps consent; a client cannot backdate or force it for another seller", async () => {
  const own = await detail(seller.cookie);
  const body = { title: own.data.title, description: own.data.description, category: own.data.category, categoryId: own.data.categoryId, area: own.data.area, city: own.data.city, unitPrice: own.data.unitPrice, inventoryMode: own.data.inventoryMode, availableQuantity: own.data.availableQuantity, fulfilmentType: own.data.fulfilmentType, imageUrl: own.data.imageUrl, imageUrls: own.data.imageUrls, attributes: own.data.attributes, contactSharing: { phone: true, whatsapp: false, grantedAt: "2000-01-01T00:00:00.000Z" } };
  const forged = await request(`/listings/${listingId}`, "PATCH", body, buyer.cookie);
  assert.notEqual(forged.status, 200, "another account cannot set a seller's consent");
  const saved = await request(`/listings/${listingId}`, "PATCH", body, seller.cookie);
  assert.equal(saved.status, 200, saved.raw);
  assert.notEqual(saved.data.contactSharing.grantedAt, "2000-01-01T00:00:00.000Z");
});

await test("CC-07 phrases: consent needs a show verb and a contact word; long sentences are never consent", () => {
  const fold = (text: string) => text.replace(/[أإآ]/gu, "ا").replace(/ى/gu, "ي");
  assert.deepEqual(contactSharingRequest(fold("اسمح للمشترين يشوفون رقمي")), { phone: true, whatsapp: false });
  assert.deepEqual(contactSharingRequest(fold("شارك واتسابي")), { phone: false, whatsapp: true });
  assert.deepEqual(contactSharingRequest(fold("لا تظهر رقمي")), { phone: false, whatsapp: false });
  assert.equal(contactSharingRequest(fold("رقمي هو نفس رقم الحساب")), undefined);
  assert.equal(contactSharingRequest(fold("اظهر الاعلان")), undefined);
  assert.equal(contactSharingRequest(fold("اظهر رقمي " + "و".repeat(100))), undefined);
});

await test("CC-08 an unverified account number can be published with consent, shown as unverified", async () => {
  await db.update(users).set({ phoneVerified: false }).where(eq(users.id, seller.id));
  try {
    const conv = await conversation(seller);
    let view = await say(seller, conv, `أبي أبيع كنبة موافقة ${run}`);
    const answers: [RegExp, string][] = [
      [/اختر تصنيف/u, "منزل"],
      [/صف العرض/u, "كنبة ثلاث مقاعد مستعملة بحالة نظيفة"],
      [/كيف تريد التسعير|السعر/u, "90"],
      [/الكمية/u, "1"],
      [/المنطقة/u, "خلدا"],
      [/تواصل/u, "استخدم رقم حسابي للتواصل"],
      [/دفع/u, "كاش"],
    ];
    const seen: string[] = [];
    for (let step = 0; step < 10 && !/راجع بيانات المسودة/u.test(view.body); step += 1) {
      const match = answers.find(([question]) => question.test(view.body));
      assert.ok(match, `unexpected draft question: ${view.body}`);
      assert.ok(!seen.includes(match[1]), `asked again after «${match[1]}»: ${view.body}`);
      seen.push(match[1]);
      view = await say(seller, conv, match[1]);
    }
    // JassimAI 1.0 owner rule: the account number is reused without re-typing; it is named as the
    // number buyers will see only after the seller confirms publication.
    assert.match(JSON.stringify(view.payload.draftReview?.fields ?? []), /رقم حسابك المسجل — يظهر للمشترين بعد تأكيدك للنشر/u);
    view = await say(seller, conv, "استخدم رقم حسابي للتواصل");
    assert.match(JSON.stringify(view.payload.draftReview?.fields ?? []), /رقم الحساب — موافقة صريحة/u, view.body);
    // Contact-first release: a public listing needs a real photo (stored through the real object storage).
    const photo = `/objects/listing-photos/${seller.id}/${randomUUID()}.jpg`;
    const storage = new ObjectStorageService();
    assert.equal(await storage.saveObjectEntityFromBuffer(photo, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]), "image/jpeg"), true);
    await storage.trySetObjectEntityAclPolicy(photo, { owner: seller.id, visibility: "private" });
    view = await say(seller, conv, "هذه صورة الكنبة", [photo]);
    assert.ok(view.payload.draft?.imageUrl, view.body);
    const review = await say(seller, conv, "انشره");
    const published = await say(seller, conv, "نعم");
    assert.match(published.body, /تم نشر الإعلان/u, JSON.stringify({ review: review.body, published: published.body }));
    const created = (await db.select().from(offers).where(eq(offers.sellerId, seller.id))).find((offer) => String((offer.data as any).title).includes("كنبة"));
    assert.ok(created);
    // Contact-first release: choosing «رقم حسابي» in the draft IS the seller's consent for the card.
    const direct = (await request(`/listings/${created!.id}`, "GET", undefined, buyer.cookie)).data.sellerContact;
    assert.equal(direct?.phone, (await sellerRow()).normalizedPhone, "the draft's explicit number choice shows on the card");
    assert.equal(direct?.phoneVerified, false, "shown as unverified");
    const manage = await conversation(seller);
    const opened = await say(seller, manage, `افتح اعلان ${String((created!.data as any).title)}`);
    assert.equal(opened.payload.surface, "MY_LISTINGS", opened.body);
    await say(seller, manage, "أظهر رقمي للمشترين");
    await say(seller, manage, "أكد");
    const shown = (await request(`/listings/${created!.id}`, "GET", undefined, buyer.cookie)).data.sellerContact;
    assert.equal(shown?.phone, (await sellerRow()).normalizedPhone);
    assert.equal(shown?.phoneVerified, false, "an unverified account number is labelled unverified");
  } finally {
    await db.update(users).set({ phoneVerified: true }).where(eq(users.id, seller.id));
  }
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0);
});

after(async () => { server.close(); await pool.end(); await localObjectStorage?.close(); });
