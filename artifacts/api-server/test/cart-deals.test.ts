/**
 * Commerce v2 cart (DINAR_COMMERCE_V2, owner decision 21/12): the existing cart opens in the
 * contact-first release and its checkout opens ONE deal thread per seller, cash on handover. No
 * order, no payment, no price in the message. Real HTTP, two sellers, disposable loopback DB.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, marketplaceInquiries, messages, orders } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { isCartDealsRequest } from "../src/lib/cart-deals";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_G2_ACCEPTANCE");
process.env.DINAR_DEAL_THREAD = "true";
delete process.env.BDINAR_COMMERCE_MODE;

const gateway: ConversationModelGateway = {
  async proposeToolCall() {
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
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.52.${Math.floor(ipSequence / 250)}.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_660_000 + ((Date.now() + process.pid) % 90_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CartDeals-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DINAR cart ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}
async function publish(actor: Actor, title: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} — وصف للاختبار ${runId}`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "30", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, actor.cookie);
  assert.equal(created.status, 201, `${title}: ${created.raw}`);
  return created.data.id as string;
}
async function say(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: actor.cookie }, body: JSON.stringify({ message }),
  });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
  return complete.assistantMessage.body as string;
}

let sellerA: Actor, sellerB: Actor, buyer: Actor;
const ids: string[] = [];

await test("CD-00 request phrases", () => {
  for (const text of ["اكمل الطلب", "ابي اكمل الطلب", "اتمام الطلب", "ارسل السله", "كمل الطلب الحين"]) assert.ok(isCartDealsRequest(text), text);
  for (const text of ["اكمل", "الطلب", "اكمل الدفع", "وين طلبي"]) assert.ok(!isCartDealsRequest(text), text);
});

await test("CD-01 flag off: the cart stays dormant (contact-first) and the deals route does not exist", async () => {
  delete process.env.DINAR_COMMERCE_V2;
  [sellerA, sellerB, buyer] = await Promise.all(["sellerA", "sellerB", "buyer"].map(register));
  ids.push(await publish(sellerA, `فانوس نحاس ${TOKEN}`), await publish(sellerA, `سجادة صلاة ${TOKEN}`), await publish(sellerB, `إبريق فخار ${TOKEN}`));
  const put = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: ids[0], quantity: 1 }] }, buyer.cookie);
  assert.equal(put.status, 409, put.raw);
  assert.equal(put.data.code, "CONTACT_FIRST");
  assert.equal((await request("/cart/deals", "POST", {}, buyer.cookie)).status, 404);
});

await test("CD-02 flag on: one deal thread per seller, no price, no order, cart emptied, repeat is idempotent", async () => {
  process.env.DINAR_COMMERCE_V2 = "true";
  const put = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: ids[0], quantity: 2 }, { listingId: ids[1], quantity: 1 }, { listingId: ids[2], quantity: 1 }] }, buyer.cookie);
  assert.equal(put.status, 200, put.raw);
  const opened = await request("/cart/deals", "POST", {}, buyer.cookie);
  assert.equal(opened.status, 200, opened.raw);
  assert.equal(opened.data.status, "OPENED");
  assert.equal(opened.data.deals.length, 2, "one thread per seller");
  assert.deepEqual(opened.data.deals.map((deal: any) => deal.items).sort(), [1, 2]);
  assert.match(opened.data.message, /الدفع عند الاستلام/u);
  assert.match(opened.data.message, /لم يُنشأ طلب ولم يُدفع أي شيء/u);
  assert.deepEqual(opened.data.items, [], "the opened sellers' lines leave the cart");
  const threads = await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.buyerId, buyer.id));
  assert.equal(threads.length, 2);
  assert.deepEqual(new Set(threads.map((row) => row.sellerId)), new Set([sellerA.id, sellerB.id]));
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0, "no order is created");
  const sent = await db.select({ body: messages.body }).from(messages).where(eq(messages.senderId, buyer.id));
  assert.equal(sent.length, 2, "one message per seller");
  for (const row of sent) {
    assert.match(row.body, /الدفع عند الاستلام/u);
    assert.ok(!/\b30\b|دينار|JOD/u.test(row.body), `no price in «${row.body}»`);
  }
  assert.ok(sent.some((row) => row.body.includes(`فانوس نحاس ${TOKEN}`) && row.body.includes(`سجادة صلاة ${TOKEN}`) && row.body.includes("× 2")), "seller A's thread names both items");
  assert.equal((await request("/cart/deals", "POST", {}, buyer.cookie)).data.status, "EMPTY");
  assert.equal((await db.select().from(marketplaceInquiries).where(eq(marketplaceInquiries.buyerId, buyer.id))).length, 2, "no duplicate thread");
});

await test("CD-03 chat: «أكمل الطلب» opens the deals; «ادفع» never pays", async () => {
  const created = await request("/ai/conversations", "POST", {}, buyer.cookie);
  const conversationId = created.data.id as string;
  assert.match(await say(buyer, conversationId, "أكمل الطلب"), /سلتك فارغة/u);
  assert.equal((await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: ids[2], quantity: 3 }] }, buyer.cookie)).status, 200);
  const reply = await say(buyer, conversationId, "أكمل الطلب");
  assert.match(reply, /محادثة صفقة/u);
  assert.match(reply, /لم يُنشأ طلب/u);
  assert.match(await say(buyer, conversationId, "ادفع"), /أكمل الطلب/u);
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0);
});

server.close();
const { pool } = await import("@workspace/db");
await pool.end();
