/**
 * Deal thread PR-1/2 (DINAR_DEAL_THREAD): the buyer–seller inquiry thread as a temporary deal
 * conversation. Two real authenticated parties over real HTTP and the real conversation runtime on a
 * disposable loopback database. The model gateway only records calls: nothing here may need it.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, marketplaceInquiries, marketplaceInquiryEvents, negotiations, offers } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway, ModelMessage } from "../src/ai/model-gateway";
import { INQUIRY_INBOX_TITLE } from "../src/lib/inquiries";
import { DEAL_QUICK_ASKS, dealSuggestions, priceInText, sweepDealThreads } from "../src/lib/deal-thread";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_G2_ACCEPTANCE");
process.env.DINAR_DEAL_THREAD = "true";

const modelInputs: ModelMessage[][] = [];
const gateway: ConversationModelGateway = {
  async proposeToolCall(input: ModelMessage[]) {
    modelInputs.push(input);
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
app.locals.conversationModelGateway = gateway;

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
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

type Actor = { id: string; cookie: string };
const phoneBase = 51_560_000 + ((Date.now() + process.pid) % 90_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `DealThread-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DINAR deal ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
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
async function say(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: actor.cookie },
    body: JSON.stringify({ message }),
  });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
  return { body: complete.assistantMessage.body as string, blocks: (complete.assistantMessage.blocks ?? []) as any[] };
}
const inquiryOf = (turn: { blocks: any[] }) => turn.blocks.find((block) => block.payload?.inquiry)?.payload;
async function reload(actor: Actor, conversationId: string) {
  const loaded = await request(`/ai/conversations/${conversationId}`, "GET", undefined, actor.cookie);
  assert.equal(loaded.status, 200, loaded.raw);
  return loaded.data.messages as any[];
}
const inquiryBlocks = (rows: any[]) => rows.flatMap((row) => (row.blocks ?? []).map((block: any) => ({ body: row.body, payload: block.payload }))).filter((item) => item.payload?.inquiry);
async function publish(actor: Actor, title: string, quantity: number) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — وصف للاختبار ${runId}`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "30", inventoryMode: "LIMITED", availableQuantity: quantity, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, actor.cookie);
  assert.equal(created.status, 201, `${title}: ${created.raw}`);
  return created.data.id as string;
}
const closeEvents = async (id: string) =>
  (await db.select().from(marketplaceInquiryEvents).where(and(eq(marketplaceInquiryEvents.inquiryId, id), eq(marketplaceInquiryEvents.eventType, "INQUIRY_CLOSED")))).map((row) => row.detail);

let seller: Actor;
let buyer: Actor;
let stranger: Actor;
let lamp = "";
let chair = "";
let buyerConv = "";
let sellerInbox = "";
let inquiryId = "";

await test("DT-U suggestions never contradict the record, carry no price, and prices map to an offer", () => {
  const thread = [{ senderId: "b", body: "هل ما زال متوفر؟ وهل يوجد توصيل؟", createdAt: new Date() }];
  const inStock = dealSuggestions({ role: "SELLER", open: true, awaitingMe: true, thread, actorId: "s", availableQuantity: 5 }).map((s) => s.text);
  assert.ok(inStock.includes("نعم، ما زال متوفرًا."));
  assert.ok(inStock.includes("نعم، يتوفر توصيل ونتفق على تفاصيله."));
  const sold = dealSuggestions({ role: "SELLER", open: true, awaitingMe: true, thread, actorId: "s", availableQuantity: 0 }).map((s) => s.text);
  assert.ok(!sold.includes("نعم، ما زال متوفرًا."), "never «available» at zero recorded stock");
  assert.ok(sold.includes("للأسف لم يعد متوفرًا حاليًا."));
  assert.deepEqual(dealSuggestions({ role: "SELLER", open: true, awaitingMe: false, thread, actorId: "s", availableQuantity: 5 }), [], "nothing to suggest when not awaited");
  assert.deepEqual(dealSuggestions({ role: "BUYER", open: false, awaitingMe: false, thread: [], actorId: "b", availableQuantity: 5 }), [], "a closed thread offers nothing");
  const buyerAsks = dealSuggestions({ role: "BUYER", open: true, awaitingMe: false, thread: [{ senderId: "b", body: "هل ما زال متوفر؟", createdAt: new Date() }], actorId: "b", availableQuantity: 5 }).map((s) => s.text);
  assert.ok(!buyerAsks.includes(DEAL_QUICK_ASKS.AVAILABILITY), "an asked topic is not suggested again");
  for (const text of [...Object.values(DEAL_QUICK_ASKS), ...inStock, ...sold]) assert.ok(!/\d|https?:|@/u.test(text), `no number, link or address in «${text}»`);
  assert.equal(priceInText("أعطيك ٨٠ دينار"), 80);
  assert.equal(priceInText("بسعر 12.5"), 12.5);
  assert.equal(priceInText("خصم لو سمحت"), undefined);
  assert.equal(priceInText("هل تعطيني 50 قطعة بمبلغ 100؟"), 100, "the cued number, not the quantity");
  assert.equal(priceInText("أبغى 3 حبات وأعطيك 40"), 40);
  assert.equal(priceInText("أبغى 3 حبات ب 40"), undefined, "ambiguous without a price cue");
});

await test("setup: seller with two listings, buyer, stranger", async () => {
  [seller, buyer, stranger] = await Promise.all(["seller", "buyer", "stranger"].map(register));
  lamp = await publish(seller, `مصباح نحاس ${TOKEN}`, 3);
  chair = await publish(seller, `كرسي خشب ${TOKEN}`, 1);
});

await test("DT-1 the buyer's question opens a temporary deal thread: 14-day expiry, summary, remaining quick asks", async () => {
  buyerConv = await conversation(buyer);
  await say(buyer, buyerConv, `ابحث عن مصباح نحاس ${TOKEN}`);
  const draft = await say(buyer, buyerConv, "اسأل البائع هل ما زال متوفر");
  assert.equal(inquiryOf(draft)?.surface, "INQUIRY_DRAFT", draft.body);
  const sent = await say(buyer, buyerConv, "أرسل");
  const status = inquiryOf(sent);
  assert.equal(status?.surface, "INQUIRY_STATUS", sent.body);
  inquiryId = status.inquiry.inquiryId;
  const deal = status.inquiry.deal;
  assert.equal(deal.open, true);
  assert.equal(deal.daysLeft, 14);
  assert.match(deal.expiryLabel, /تُغلق تلقائيًا بعد 14 يومًا بلا رسائل/u);
  assert.equal(deal.closedReason, null);
  assert.ok(deal.summary.some((line: string) => /بانتظار رد البائع/u.test(line)), deal.summary.join(" | "));
  assert.ok(deal.summary.some((line: string) => /سأل المشتري عن: التوفر/u.test(line)));
  const asks = deal.suggestions.map((s: any) => s.text);
  assert.ok(!asks.includes(DEAL_QUICK_ASKS.AVAILABILITY) && asks.includes(DEAL_QUICK_ASKS.DELIVERY), asks.join(" | "));
  assert.match(deal.privacyNote, /الأرقام لا تظهر هنا/u);
  assert.equal(modelInputs.length, 0, "the deal thread never calls the model");
});

await test("DT-2 the seller gets reply suggestions that match the record; one is sent only after review, labelled as Jassim's draft", async () => {
  const listed = await request("/ai/conversations", "GET", undefined, seller.cookie);
  sellerInbox = (listed.data as any[]).find((row) => row.title === INQUIRY_INBOX_TITLE).id;
  const incoming = inquiryBlocks(await reload(seller, sellerInbox)).find((item) => item.payload.surface === "INQUIRY_INCOMING")!;
  const suggestions = incoming.payload.inquiry.deal.suggestions.map((s: any) => s.text);
  assert.ok(suggestions.includes("نعم، ما زال متوفرًا."), suggestions.join(" | "));
  const review = await say(seller, sellerInbox, "نعم، ما زال متوفرًا.");
  const draft = inquiryOf(review);
  assert.equal(draft?.surface, "INQUIRY_DRAFT", review.body);
  assert.equal(draft.inquiry.provenance, "DINAR_DRAFT_APPROVED");
  assert.match(review.body, /اقتراح من جاسم؛ سأرسله إلى المشتري بعد موافقتك/u);
  assert.equal((await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, inquiryId)))[0]!.status, "AWAITING_SELLER", "nothing sent before «أرسل»");
  const sent = await say(seller, sellerInbox, "أرسل");
  assert.match(sent.body, /أُرسلت رسالتك ووصلت إلى محادثة المشتري/u, sent.body);
  const view = inquiryOf(await say(buyer, buyerConv, "دينار ماذا رد البائع؟")).inquiry;
  assert.deepEqual(view.messages.map((m: any) => [m.authorRole, m.provenance, m.body]).at(-1), ["SELLER", "DINAR_DRAFT_APPROVED", "نعم، ما زال متوفرًا."]);
});

await test("DT-3 a buyer's quick ask is a Jassim draft; a typed price becomes a price-offer suggestion, never a message", async () => {
  const quick = await say(buyer, buyerConv, DEAL_QUICK_ASKS.DELIVERY);
  assert.equal(inquiryOf(quick)?.surface, "INQUIRY_DRAFT", quick.body);
  assert.equal(inquiryOf(quick).inquiry.provenance, "DINAR_DRAFT_APPROVED");
  await say(buyer, buyerConv, "إلغاء");
  const priced = await say(buyer, buyerConv, "رد عليه: أعطيك 25 دينار");
  const notice = inquiryOf(priced);
  assert.equal(notice?.surface, "INQUIRY_NOTICE", priced.body);
  assert.equal(notice.inquiry.failure, "PRICE_OFFER");
  assert.deepEqual(notice.inquiry.suggestions.map((s: any) => s.text), ["أعطيه 25"]);
  assert.match(priced.body, /لم يُرسل شيء/u);
  const offerReview = await say(buyer, buyerConv, "أعطيه 25");
  assert.ok(offerReview.blocks.some((block) => block.payload?.surface === "NEGOTIATION_REVIEW"), offerReview.body);
  assert.equal((await db.select().from(negotiations).where(eq(negotiations.buyerId, buyer.id))).length, 0, "the offer itself still waits for the buyer's confirmation");
});

await test("DT-4 privacy and ownership: no number in any deal view; a stranger cannot read or write the thread", async () => {
  const rows = await reload(seller, sellerInbox);
  const deals = inquiryBlocks(rows).map((item) => item.payload.inquiry.deal).filter(Boolean);
  assert.ok(deals.length > 0);
  assert.ok(!/\+?\d{7,}/u.test(JSON.stringify(deals)), "no phone-like number in deal views");
  const strangerConv = await conversation(stranger);
  const attempt = await say(stranger, strangerConv, "نعم، ما زال متوفرًا.");
  assert.notEqual(inquiryOf(attempt)?.surface, "INQUIRY_DRAFT", "a suggestion text means nothing outside the party's own thread");
});

await test("DT-8 spoken commands in a fresh conversation: show, summarize, send a message, send a price", async () => {
  const modelCallsBefore = modelInputs.length;
  const conv = await conversation(buyer);
  const shown = await say(buyer, conv, "جاسم أظهر لي المحادثة مع البائع");
  const card = inquiryOf(shown);
  assert.equal(card?.surface, "INQUIRY_STATUS", shown.body);
  assert.equal(card.inquiry.inquiryId, inquiryId, "the buyer's thread, generated inside this conversation");
  assert.ok(card.inquiry.deal, "the compact deal card");
  assert.match(shown.body, /محادثتك مع البائع/u);
  const summary = await say(buyer, conv, "لخص المحادثة");
  assert.match(summary.body, /ملخص محادثتك مع البائع:/u, summary.body);
  assert.match(summary.body, /رسالة منذ/u);
  const message = await say(buyer, conv, "أرسل له: هل يمكن الاستلام غدًا؟");
  assert.equal(inquiryOf(message)?.surface, "INQUIRY_DRAFT", message.body);
  assert.equal(inquiryOf(message).inquiry.body, "هل يمكن الاستلام غدًا؟");
  assert.equal(inquiryOf(message).inquiry.provenance, "BUYER_AUTHORED");
  await say(buyer, conv, "إلغاء");
  const noAmount = await say(buyer, conv, "أرسل له هذا السعر");
  assert.match(noAmount.body, /كم السعر الذي تريد إرساله إلى البائع/u, noAmount.body);
  const priced = await say(buyer, conv, "أرسل له هذا السعر 26");
  assert.ok(priced.blocks.some((block) => block.payload?.surface === "NEGOTIATION_REVIEW"), priced.body);
  assert.equal((await db.select().from(negotiations).where(eq(negotiations.buyerId, buyer.id))).length, 0, "a review only; nothing sent before confirmation");
  await say(buyer, conv, "إلغاء");
  const none = await say(stranger, await conversation(stranger), "جاسم أظهر لي المحادثة");
  assert.match(none.body, /لا توجد محادثة صفقة بعد/u, none.body);
  assert.equal(modelInputs.length, modelCallsBefore, "commands never call the model");
});

await test("DT-5 after 14 idle days the thread closes: labelled, recorded with its reason, refused for writing, and a new one can start", async () => {
  await db.update(marketplaceInquiries).set({ lastMessageAt: new Date(Date.now() - 15 * 86_400_000) }).where(eq(marketplaceInquiries.id, inquiryId));
  const status = inquiryOf(await say(buyer, buyerConv, "دينار ماذا رد البائع؟")).inquiry;
  assert.equal(status.deal.open, false);
  assert.equal(status.deal.closedReason, "IDLE_EXPIRED");
  assert.match(status.deal.closedLabel, /أُغلقت محادثة الصفقة تلقائيًا بعد 14 يومًا/u);
  assert.deepEqual(status.deal.suggestions, []);
  assert.deepEqual(await closeEvents(inquiryId), [{ reason: "IDLE_EXPIRED" }]);
  const late = await say(seller, sellerInbox, "رد عليه: ما زال متوفرًا");
  assert.doesNotMatch(late.body, /أُرسلت رسالتك/u, late.body);
  const fresh = await say(buyer, buyerConv, "اسأل البائع هل يمكن الاستلام مساءً");
  assert.equal(inquiryOf(fresh)?.surface, "INQUIRY_DRAFT", fresh.body);
  const sent = await say(buyer, buyerConv, "أرسل");
  const newId = inquiryOf(sent).inquiry.inquiryId;
  assert.notEqual(newId, inquiryId, "a new deal thread, the old one stays closed and readable");
  assert.equal(inquiryOf(sent).inquiry.deal.open, true);
});

await test("DT-6 a thread whose listing is no longer published is closed by the sweep with LISTING_ENDED", async () => {
  const conv = await conversation(buyer);
  await say(buyer, conv, `ابحث عن كرسي خشب ${TOKEN}`);
  await say(buyer, conv, "اسأل البائع هل الكرسي متين");
  const sent = await say(buyer, conv, "أرسل");
  const chairThread = inquiryOf(sent).inquiry.inquiryId;
  await db.update(offers).set({ status: "PAUSED" }).where(eq(offers.id, chair));
  assert.ok((await sweepDealThreads()) >= 1);
  const [row] = await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.id, chairThread));
  assert.equal(row!.status, "CLOSED");
  assert.deepEqual(await closeEvents(chairThread), [{ reason: "LISTING_ENDED" }]);
  assert.equal(await sweepDealThreads(), 0, "the sweep is idempotent");
});

await test("DT-7 closing by a party records PARTY_CLOSED; with the flag off the view carries no deal block", async () => {
  const [open] = await db.select().from(marketplaceInquiries).where(and(eq(marketplaceInquiries.listingId, lamp), eq(marketplaceInquiries.buyerId, buyer.id), eq(marketplaceInquiries.status, "AWAITING_SELLER")));
  process.env.DINAR_DEAL_THREAD = "false";
  const plain = inquiryOf(await say(buyer, buyerConv, "دينار ماذا رد البائع؟")).inquiry;
  assert.equal(plain.deal, undefined, "flag off: the G2 view is unchanged");
  process.env.DINAR_DEAL_THREAD = "true";
  const closed = await say(buyer, buyerConv, "اغلق هذا الاستفسار");
  assert.match(closed.body, /أُغلق الاستفسار/u, closed.body);
  assert.deepEqual(await closeEvents(open!.id), [{ reason: "PARTY_CLOSED" }]);
  assert.equal(inquiryOf(closed).inquiry.deal.closedReason, "PARTY_CLOSED");
});

server.close();
const { pool } = await import("@workspace/db");
await pool.end();
