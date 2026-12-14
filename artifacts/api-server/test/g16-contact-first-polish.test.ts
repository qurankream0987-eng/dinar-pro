/** G-16 contact-first polish over real HTTP, runtime and DB (scripted gateway, no outbound). */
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
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/g16" },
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
const phoneBase = 51_790_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Cc-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `G16 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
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
const { aiResultSets } = await import("@workspace/db");

async function reviewedDraft(conv: string, name: string) {
  let view = await say(seller, conv, `أبي أبيع ${name}`);
  const answers: [RegExp, string][] = [
    [/اختر تصنيف/u, "منزل"],
    [/صف العرض/u, "كنبة ثلاث مقاعد مستعملة بحالة نظيفة"],
    [/كيف تريد التسعير|السعر/u, "90"],
    [/الكمية/u, "1"],
    [/المنطقة/u, "خلدا"],
    [/تواصل/u, "استخدم رقم حسابي للتواصل"],
    [/دفع/u, "كاش"],
  ];
  for (let step = 0; step < 10 && !/راجع بيانات المسودة/u.test(view.body); step += 1) {
    const match = answers.find(([q]) => q.test(view.body));
    assert.ok(match, `unexpected draft question: ${view.body}`);
    view = await say(seller, conv, match[1]);
  }
  view = await say(seller, conv, "استخدم رقم حسابي للتواصل");
  const photo = `/objects/listing-photos/${seller.id}/${randomUUID()}.jpg`;
  const storage = new ObjectStorageService();
  assert.equal(await storage.saveObjectEntityFromBuffer(photo, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]), "image/jpeg"), true);
  await storage.trySetObjectEntityAclPolicy(photo, { owner: seller.id, visibility: "private" });
  view = await say(seller, conv, "هذه صورة الكنبة", [photo]);
  assert.ok(view.payload.draft?.imageUrl, view.body);
  const review = await say(seller, conv, "انشره");
  assert.equal(review.payload.draftStep, "publish_review", review.body);
  return review;
}

await test("G16-1 editing a reviewed draft answers with a fresh review; one «نعم» publishes the edited draft; the old review can never publish", async () => {
  const conv = await conversation(seller);
  const first = await reviewedDraft(conv, `كنبة مراجعة ${run}`);
  const newTitle = `كنبة معدلة ${run}`;
  const edited = await say(seller, conv, `غير العنوان الى ${newTitle}`);
  assert.equal(edited.payload.draftStep, "publish_review", `edit reply should carry a fresh review: ${edited.body}`);
  assert.match(edited.body, /مراجعة جديدة/u);
  assert.notEqual(edited.payload.resultSetId, first.payload.resultSetId, "a new review action");
  assert.match(edited.body, new RegExp(newTitle));
  // The pre-edit review was retired through the action authority.
  const [old] = await db.select().from(aiResultSets).where(eq(aiResultSets.id, first.payload.resultSetId));
  assert.notEqual((old!.query as any).status, "PENDING", "old review no longer pending");
  const published = await say(seller, conv, "نعم");
  assert.match(published.body, /تم نشر الإعلان/u, published.body);
  const rows = (await db.select().from(offers).where(eq(offers.sellerId, seller.id))).filter((o) => String((o.data as any).title).includes(run));
  assert.equal(rows.length, 1, "published exactly once");
  assert.equal(String((rows[0]!.data as any).title), newTitle, "the edited title, not the reviewed one");
  // Publishing again is refused (no double publish).
  assert.doesNotMatch((await say(seller, conv, "نعم")).body, /تم نشر الإعلان/u);
});

await test("G16-2 an edit with no open review keeps the normal edit reply (no review is invented)", async () => {
  const conv = await conversation(seller);
  let view = await say(seller, conv, `أبي أبيع طاولة ${run}`);
  view = await say(seller, conv, `غير العنوان الى طاولة خشب ${run}`);
  assert.notEqual(view.payload.draftStep, "publish_review", view.body);
});

await test("G16-2b uniform phone format: local, 00-prefixed and Arabic-digit numbers all show as one E.164 form on the offer page", async () => {
  const created = await request("/listings", "POST", {
    title: `ثلاجة أرقام ${run}`, description: "ثلاجة بحالة ممتازة للاختبار", category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "جديد" }, unitPrice: "100", inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP",
    imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: true },
    contactPhone: "079 123 4567", extraContactPhones: ["00962 79 765 4321", "٠٧٨١١١٢٢٢٣"], paymentMethods: ["CASH_DIRECT"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const contact = (await request(`/listings/${created.data.id}`, "GET", undefined, buyer.cookie)).data.sellerContact;
  assert.equal(contact?.phone, "+962791234567", JSON.stringify(contact));
  assert.equal(contact?.whatsapp, "+962791234567");
  assert.deepEqual(contact?.additionalPhones, ["+962797654321", "+962781112223"]);
  // The account number (already E.164) keeps the same form.
  const { displayPhone } = await import("../src/lib/listing-contact-consent");
  assert.equal(displayPhone("+962791234567", "JO"), "+962791234567");
  assert.equal(displayPhone("not a phone", "JO"), "not a phone");
});

after(async () => { server.close(); await pool.end(); await localObjectStorage?.close(); });
