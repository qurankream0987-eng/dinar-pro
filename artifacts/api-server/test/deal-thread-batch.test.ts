/**
 * Deal thread PR-3/4/5 (DINAR_DEAL_THREAD): one checked photo per party, the agreement card without
 * payment, the deal inbox, reminders and push. Real authenticated parties over real HTTP, the real
 * conversation runtime, the loopback object storage and a disposable loopback database. The model
 * gateway and the vision analyzer only record calls: nothing here may need them. OCR is a local
 * stand-in (the real engine is the image's local Tesseract; no outside service exists in the path).
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import zlib from "node:zlib";
import { and, eq } from "drizzle-orm";
import { db, marketplaceInquiries, marketplaceInquiryEvents, messages, offers, orders, pushTokens, saleReports } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway, ModelMessage } from "../src/ai/model-gateway";
import type { VisualAnalyzer } from "../src/ai/visual-search";
import { INQUIRY_INBOX_TITLE } from "../src/lib/inquiries";
import { setDealPhotoOcrForTests, stripImageMetadata, textHasContact } from "../src/lib/deal-photos";
import { setDealPushTransportForTests } from "../src/lib/deal-push";
import { sweepDealReminders } from "../src/lib/deal-reminders";
import { ObjectStorageService } from "../src/lib/objectStorage";
import { getPushPreferences, setPushPreferences, type PushMessage } from "../src/lib/push";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_G2_ACCEPTANCE");
process.env.DINAR_DEAL_THREAD = "true";
process.env.DINAR_PUSH = "true";

const modelInputs: ModelMessage[][] = [];
app.locals.conversationModelGateway = {
  async proposeToolCall(input: ModelMessage[]) {
    modelInputs.push(input);
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
} satisfies ConversationModelGateway;
let visionCalls = 0;
app.locals.visualAnalyzer = { async analyze() { visionCalls++; return { status: "BLOCKED_PROVIDER", reason: "NO_IMAGE_MODEL" }; } } satisfies VisualAnalyzer;

let ocrText = "";
setDealPhotoOcrForTests({ engine: "test/local-ocr", languages: ["ara", "eng"], async recognize() { return { page: 1, text: ocrText, words: [], meanConfidence: 0.9 }; } });
const pushes: { tokens: string[]; message: PushMessage }[] = [];
setDealPushTransportForTests({ async send(tokens, message) { pushes.push({ tokens, message }); return { sent: tokens.length, invalidTokens: [] }; } });

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const runId = randomUUID().slice(0, 6);
const TOKEN = [...runId].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)]).join("");
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.${Math.floor(ipSequence / 250)}.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "", headers: response.headers };
}

type Actor = { id: string; cookie: string };
const phoneBase = 51_660_000 + ((Date.now() + process.pid) % 90_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `DealBatch-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DINAR deal batch ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}
async function conversation(actor: Actor): Promise<string> {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id;
}
async function say(actor: Actor, conversationId: string, message: string, imageObjectPaths?: string[]) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: actor.cookie },
    body: JSON.stringify({ message, ...(imageObjectPaths ? { imageObjectPaths } : {}) }),
  });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
  return { body: complete.assistantMessage.body as string, blocks: (complete.assistantMessage.blocks ?? []) as any[] };
}
const inquiryOf = (turn: { blocks: any[] }) => turn.blocks.find((block) => block.payload?.inquiry)?.payload;
async function publish(actor: Actor, title: string, quantity: number) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — وصف للاختبار ${runId}`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "30", inventoryMode: "LIMITED", availableQuantity: quantity, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, actor.cookie);
  assert.equal(created.status, 201, `${title}: ${created.raw}`);
  return created.data.id as string;
}

// A JPEG with an EXIF segment carrying a GPS marker, then a table, the scan and the end marker.
const EXIF_MARKER = "GPSLatitude-31.95-Amman";
function jpegWithExif() {
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from(EXIF_MARKER, "latin1")]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(exif.length + 2) >> 8, (exif.length + 2) & 0xff]), exif]);
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb, 0x00, 0x05]), Buffer.from([0, 1, 2])]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, dqt, Buffer.from([0xff, 0xda, 0x00, 0x04, 9, 9]), Buffer.alloc(64, 0x33), Buffer.from([0xff, 0xd9])]);
}
async function uploadSearchPhoto(actor: Actor, bytes = jpegWithExif()) {
  const ticket = await request("/account/visual-search/upload-url", "POST", { contentType: "image/jpeg", size: bytes.length }, actor.cookie);
  assert.equal(ticket.status, 200, ticket.raw);
  const put = await fetch(ticket.data.uploadURL, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: bytes });
  assert.ok(put.ok);
  const done = await request("/account/visual-search/complete", "POST", { objectPath: ticket.data.objectPath }, actor.cookie);
  assert.equal(done.status, 200, done.raw);
  return done.data.objectPath as string;
}
const threadMessages = async (id: string) => {
  const [row] = await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, id));
  return db.select().from(messages).where(eq(messages.conversationId, row!.threadConversationId)).orderBy(messages.createdAt);
};

let seller: Actor;
let buyer: Actor;
let stranger: Actor;
let lamp = "";
let chair = "";
let buyerConv = "";
let sellerInbox = "";
let inquiryId = "";

await test("DB-U metadata is removed from JPEG, PNG and WebP; contact text in a photo is recognised", () => {
  const jpeg = jpegWithExif();
  const cleanJpeg = stripImageMetadata(jpeg, "image/jpeg");
  assert.ok(jpeg.includes(EXIF_MARKER) && !cleanJpeg.includes(EXIF_MARKER), "EXIF/GPS removed");
  assert.deepEqual([...cleanJpeg.subarray(0, 2)], [0xff, 0xd8]);
  assert.ok(cleanJpeg.includes(Buffer.from([0xff, 0xdb])) && cleanJpeg.includes(Buffer.from([0xff, 0xda])), "image segments kept");

  const pngChunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const image = [pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(Buffer.from([0, 255, 0, 0, 255]))), pngChunk("IEND", Buffer.alloc(0))];
  const png = Buffer.concat([signature, ...image]);
  const pngWithText = Buffer.concat([signature, image[0]!, pngChunk("tEXt", Buffer.from("Location\0Amman", "latin1")), pngChunk("eXIf", Buffer.from(EXIF_MARKER)), ...image.slice(1)]);
  const cleanPng = stripImageMetadata(pngWithText, "image/png");
  assert.ok(!cleanPng.includes(Buffer.from("tEXt")) && cleanPng.equals(png), "text chunk removed, image chunks unchanged");

  const chunk = (type: string, data: Buffer) => { const head = Buffer.alloc(8); head.write(type, 0, "ascii"); head.writeUInt32LE(data.length, 4); return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x0c;
  const body = Buffer.concat([chunk("VP8X", vp8x), chunk("VP8 ", Buffer.alloc(10, 1)), chunk("EXIF", Buffer.from(EXIF_MARKER)), chunk("XMP ", Buffer.from("<x/>"))]);
  const riff = Buffer.alloc(12); riff.write("RIFF", 0, "ascii"); riff.writeUInt32LE(body.length + 4, 4); riff.write("WEBP", 8, "ascii");
  const cleanWebp = stripImageMetadata(Buffer.concat([riff, body]), "image/webp");
  assert.ok(!cleanWebp.includes(EXIF_MARKER) && !cleanWebp.includes(Buffer.from("XMP ")), "EXIF/XMP chunks removed");
  assert.equal(cleanWebp.readUInt32LE(4), cleanWebp.length - 8, "RIFF size rewritten");
  assert.equal(cleanWebp[20]! & 0x0c, 0, "VP8X metadata flags cleared");

  for (const contact of ["اتصل 0795551234", "٠٧٩٥٥٥١٢٣٤", "+962 79 555 1234", "واتساب", "www.shop.example", "me@example.com"]) assert.ok(textHasContact(contact), contact);
  for (const clean of ["مصباح نحاس قديم", "موديل 2021", "SALE 50%"]) assert.ok(!textHasContact(clean), clean);
});

await test("setup: seller with two listings, buyer opens a deal thread", async () => {
  [seller, buyer, stranger] = await Promise.all(["seller", "buyer", "stranger"].map(register));
  lamp = await publish(seller, `مصباح نحاس ${TOKEN}`, 3);
  chair = await publish(seller, `كرسي خشب ${TOKEN}`, 1);
  // The seller's device for push; the transport is the recording stand-in.
  assert.equal((await request("/push/tokens", "POST", { token: `seller-device-${randomUUID()}`, platform: "WEB" }, seller.cookie)).status, 200);
  buyerConv = await conversation(buyer);
  await say(buyer, buyerConv, `ابحث عن مصباح نحاس ${TOKEN}`);
  await say(buyer, buyerConv, "اسأل البائع هل ما زال متوفر");
  const sent = inquiryOf(await say(buyer, buyerConv, "أرسل"));
  inquiryId = sent.inquiry.inquiryId;
  assert.equal(sent.inquiry.deal.photo.canSend, true);
  assert.match(sent.inquiry.deal.photo.hint, /أرسل له هذه الصورة/u);
  const listed = await request("/ai/conversations", "GET", undefined, seller.cookie);
  sellerInbox = (listed.data as any[]).find((row) => row.title === INQUIRY_INBOX_TITLE).id;
});

await test("DB-5a push: the seller's device gets a generic deal push with the inbox link, never the message", async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  const deal = pushes.filter((push) => push.message.category === "DEALS");
  assert.ok(deal.length >= 1, JSON.stringify(pushes));
  assert.equal(deal[0]!.message.body, "رسالة جديدة في محادثة صفقة");
  assert.match(deal[0]!.message.link, /^\/ai\?openSurface=deals&inquiryId=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(!JSON.stringify(deal).includes("متوفر"), "the message text never travels in a push");
  // DEALS is a stored opt-out category (migration 0117 widens the check); switch it off and back on.
  await setPushPreferences(seller.id, { DEALS: false });
  assert.equal((await getPushPreferences(seller.id)).DEALS, false);
  await setPushPreferences(seller.id, { DEALS: true });
  assert.equal((await getPushPreferences(seller.id)).DEALS, true);
});

await test("DB-3a a photo with a phone number in it is refused; with no OCR engine nothing is sent", async () => {
  ocrText = "للتواصل 0795551234";
  const refused = await say(buyer, buyerConv, "أرسل له هذه الصورة", [await uploadSearchPhoto(buyer)]);
  assert.equal(inquiryOf(refused)?.inquiry?.failure, "DEAL_PHOTO_CONTACT", refused.body);
  assert.match(refused.body, /رقم هاتف أو بريد أو رابط/u);
  setDealPhotoOcrForTests(null);
  ocrText = "";
  const unchecked = await say(buyer, buyerConv, "أرسل له هذه الصورة", [await uploadSearchPhoto(buyer)]);
  assert.equal(inquiryOf(unchecked)?.inquiry?.failure, "DEAL_PHOTO_UNCHECKED", unchecked.body);
  setDealPhotoOcrForTests({ engine: "test/local-ocr", languages: ["ara", "eng"], async recognize() { return { page: 1, text: ocrText, words: [], meanConfidence: 0.9 }; } });
  const none = await say(buyer, buyerConv, "أرسل له هذه الصورة");
  assert.equal(inquiryOf(none)?.inquiry?.failure, "DEAL_PHOTO_MISSING", none.body);
  assert.equal((await threadMessages(inquiryId)).length, 1, "nothing was added to the thread");
  assert.equal(visionCalls, 0, "a deal photo is never a photo search");
});

let photoUrl = "";
await test("DB-3b a clean photo: reviewed, sent once, metadata gone, served to the two parties only", async () => {
  ocrText = "مصباح نحاس";
  const review = await say(buyer, buyerConv, "أرسل له هذه الصورة: هذا الشكل المطلوب", [await uploadSearchPhoto(buyer)]);
  const draft = inquiryOf(review);
  assert.equal(draft?.surface, "INQUIRY_DRAFT", review.body);
  assert.equal(draft.inquiry.body, "هذا الشكل المطلوب");
  assert.ok(draft.inquiry.lines.some((line: string) => /صورة واحدة فُحصت محليًا/u.test(line)), draft.inquiry.lines.join(" | "));
  assert.equal((await threadMessages(inquiryId)).length, 1, "nothing before «أرسل»");
  const sent = inquiryOf(await say(buyer, buyerConv, "أرسل"));
  const message = sent.inquiry.messages.at(-1);
  assert.match(message.photoUrl, new RegExp(`^/api/inquiries/${inquiryId}/messages/inq-[0-9a-f-]{36}/photo$`));
  photoUrl = message.photoUrl;
  const stored = (await threadMessages(inquiryId)).at(-1)!;
  assert.match(String(stored.metadata.photoPath), new RegExp(`^/objects/deal-photos/${buyer.id}/inq-`));
  const [bytes] = await (await new ObjectStorageService().getObjectEntityFile(String(stored.metadata.photoPath))).download();
  assert.ok(!bytes.includes(EXIF_MARKER), "the sealed copy carries no EXIF/GPS");
  const path = photoUrl.replace(/^\/api/u, "");
  const asSeller = await request(path, "GET", undefined, seller.cookie);
  assert.equal(asSeller.status, 200);
  assert.equal(asSeller.headers.get("cache-control"), "private, no-store");
  assert.equal((await request(path, "GET", undefined, buyer.cookie)).status, 200);
  assert.equal((await request(path, "GET", undefined, stranger.cookie)).status, 404, "a stranger gets 404");
  assert.ok([401, 404].includes((await request(path, "GET")).status), "no session, no photo");
  const again = await say(buyer, buyerConv, "أرسل له هذه الصورة", [await uploadSearchPhoto(buyer)]);
  assert.equal(inquiryOf(again)?.inquiry?.failure, "DEAL_PHOTO_LIMIT", again.body);
  assert.equal(visionCalls, 0);
});

await test("DB-4a the agreement card: figures from the server, a review first, the proposer cannot confirm", async () => {
  // The seller answers first (three unanswered messages is the thread's limit).
  await say(seller, sellerInbox, "رد عليه: نعم متوفر");
  await say(seller, sellerInbox, "أرسل");
  const ask = await say(buyer, buyerConv, "جهز اتفاق");
  assert.equal(inquiryOf(ask)?.inquiry?.failure, "AGREEMENT_HANDOVER", ask.body);
  assert.deepEqual(inquiryOf(ask).inquiry.suggestions.map((s: any) => s.text), ["جهّز اتفاق استلام", "جهّز اتفاق توصيل"]);
  const review = await say(buyer, buyerConv, "جهّز اتفاق استلام 2 قطعة بسعر 5 دينار");
  const draft = inquiryOf(review);
  assert.equal(draft?.surface, "INQUIRY_DRAFT", review.body);
  assert.match(draft.inquiry.body, /الكمية: 2/u);
  assert.match(draft.inquiry.body, /سعر الوحدة: 30\.000 JOD \(السعر المسجل في الإعلان\)/u, "the listing's price, not the 5 typed in the message");
  assert.match(draft.inquiry.body, /الإجمالي: 60\.000 JOD/u);
  assert.match(draft.inquiry.body, /الدفع: نقدًا عند التسليم، خارج جاسم/u);
  const sent = inquiryOf(await say(buyer, buyerConv, "أرسل"));
  assert.equal(sent.inquiry.deal.agreement.status, "PROPOSED");
  assert.equal(sent.inquiry.deal.agreement.canConfirm, false);
  const own = await say(buyer, buyerConv, "أؤكد الاتفاق");
  assert.equal(inquiryOf(own)?.inquiry?.failure, "AGREEMENT_NOT_PENDING", own.body);
  assert.ok(pushes.some((push) => push.message.body === "اتفاق صفقة بانتظار تأكيدك"), "the seller is told an agreement waits");
});

await test("DB-4b a changed price refuses the confirmation; the confirmed agreement closes the thread and records the sale, no stock held", async () => {
  const [before] = await db.select().from(offers).where(eq(offers.id, lamp));
  const status = inquiryOf(await say(seller, sellerInbox, "ماذا رد المشتري؟"));
  assert.equal(status.inquiry.deal.agreement.canConfirm, true);
  assert.deepEqual(status.inquiry.deal.commands.map((c: any) => c.text), ["أؤكد الاتفاق"]);
  await say(seller, sellerInbox, "أؤكد الاتفاق");
  await db.update(offers).set({ unitPriceMinor: 31_000 }).where(eq(offers.id, lamp));
  const changed = await say(seller, sellerInbox, "أرسل");
  assert.match(changed.body, /تغيّر السعر أو الكمية أو المخزون منذ كتابة الاتفاق|راجع/u, changed.body);
  assert.equal((await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, inquiryId)))[0]!.status, "AWAITING_SELLER");
  await db.update(offers).set({ unitPriceMinor: before!.unitPriceMinor }).where(eq(offers.id, lamp));
  const review = await say(seller, sellerInbox, "أؤكد الاتفاق");
  assert.equal(inquiryOf(review)?.surface, "INQUIRY_DRAFT", review.body);
  assert.match(review.body, /ستؤكد الاتفاق: 2 × 30\.000 JOD = 60\.000 JOD/u);
  const done = await say(seller, sellerInbox, "أرسل");
  assert.match(done.body, /أكّدت الاتفاق/u, done.body);
  const [thread] = await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, inquiryId));
  assert.equal(thread!.status, "CLOSED");
  const closed = await db.select().from(marketplaceInquiryEvents).where(and(eq(marketplaceInquiryEvents.inquiryId, inquiryId), eq(marketplaceInquiryEvents.eventType, "INQUIRY_CLOSED")));
  assert.deepEqual(closed.map((row) => row.detail), [{ reason: "AGREED" }]);
  const [report] = await db.select().from(saleReports).where(and(eq(saleReports.listingId, lamp), eq(saleReports.buyerId, buyer.id)));
  assert.deepEqual([report!.source, report!.buyerAnswer, report!.sellerAnswer], ["INQUIRY", "YES", "YES"]);
  const [after] = await db.select().from(offers).where(eq(offers.id, lamp));
  assert.deepEqual([after!.availableQuantity, after!.reservedQuantity], [before!.availableQuantity, before!.reservedQuantity], "no stock held");
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0, "no order");
  const view = inquiryOf(await say(buyer, buyerConv, "دينار ماذا رد البائع؟")).inquiry.deal;
  assert.equal(view.closedReason, "AGREED");
  assert.equal(view.agreement.status, "CONFIRMED");
  assert.match(view.closedLabel, /اتفق الطرفان/u);
});

await test("DB-5b reminders: once per unanswered message after 24 h, and an expiry warning to both two days before closing", async () => {
  const conv = await conversation(buyer);
  await say(buyer, conv, `ابحث عن كرسي خشب ${TOKEN}`);
  await say(buyer, conv, "اسأل البائع هل الكرسي متين");
  const chairThread = inquiryOf(await say(buyer, conv, "أرسل")).inquiry.inquiryId;
  const pushesBefore = pushes.length;
  assert.equal(await sweepDealReminders(), 0, "nothing before 24 hours");
  await db.update(marketplaceInquiries).set({ lastMessageAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(marketplaceInquiries.id, chairThread));
  assert.equal(await sweepDealReminders(), 1, "one reply reminder to the seller");
  assert.equal(await sweepDealReminders(), 0, "never twice for the same message");
  const reminder = (await db.select().from(messages).where(eq(messages.conversationId, sellerInbox))).find((row) => row.metadata.dealReminder === "REPLY" && row.metadata.inquiryId === chairThread);
  assert.match(reminder!.body, /تذكير: مشترٍ بانتظار ردك/u);
  await db.update(marketplaceInquiries).set({ lastMessageAt: new Date(Date.now() - 12.5 * 86_400_000) }).where(eq(marketplaceInquiries.id, chairThread));
  assert.equal(await sweepDealReminders(), 3, "a reply reminder for this idle period and an expiry warning to each party");
  assert.equal(await sweepDealReminders(), 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sent = pushes.slice(pushesBefore).map((push) => push.message.body);
  assert.ok(sent.includes("محادثة صفقة بانتظار ردك") && sent.includes("محادثة صفقة ستُغلق قريبًا لعدم وجود رسائل"), sent.join(" | "));
});

await test("DB-5c the deal inbox: every thread with its state, the seller's own response time, nothing for a stranger", async () => {
  const sellerConv = await conversation(seller);
  const inbox = await say(seller, sellerConv, "اعرض صندوق الصفقات");
  const list = inquiryOf(inbox);
  assert.equal(list?.surface, "INQUIRY_LIST", inbox.body);
  assert.match(inbox.body, /صندوق الصفقات: \d+ محادثة/u);
  assert.match(inbox.body, /زمن ردك المعتاد: .+ يراه أنت فقط/u, inbox.body);
  assert.match(list.inquiry.responseTime, /زمن ردك المعتاد/u);
  assert.ok(list.inquiry.items.some((item: any) => item.deal?.agreementLabel === "أكّد الطرفان الاتفاق"), JSON.stringify(list.inquiry.items));
  const buyerList = inquiryOf(await say(buyer, await conversation(buyer), "صندوق الصفقات"));
  assert.equal(buyerList.inquiry.responseTime, undefined, "a buyer is not shown a seller's response time");
  const empty = await say(stranger, await conversation(stranger), "اعرض صندوق الصفقات");
  assert.match(empty.body, /صندوق الصفقات فارغ/u);
  assert.equal(modelInputs.length, 0, "the whole batch never calls the model");
});

await test("DB-flag with DINAR_DEAL_THREAD off the photo route is 404 and a photo is a normal photo search", async () => {
  process.env.DINAR_DEAL_THREAD = "false";
  try {
    assert.equal((await request(photoUrl.replace(/^\/api/u, ""), "GET", undefined, seller.cookie)).status, 404);
    const before = visionCalls;
    await say(buyer, await conversation(buyer), "أرسل له هذه الصورة", [await uploadSearchPhoto(buyer)]);
    assert.equal(visionCalls, before + 1, "flag off: the existing photo path, unchanged");
  } finally {
    process.env.DINAR_DEAL_THREAD = "true";
  }
  await db.delete(pushTokens).where(eq(pushTokens.userId, seller.id));
});

server.close();
const { pool } = await import("@workspace/db");
await pool.end();
