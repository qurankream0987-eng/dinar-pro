/**
 * Full Jassim control from the conversation, batch 2 (owner request 2026-12-30, DINAR_CHAT_FULL_CONTROL):
 * order steps by typing, each behind a confirmation, through real HTTP turns on a disposable database.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, orders, pool } from "@workspace/db";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
import app from "../src/app";
import { orderStepRequest } from "../src/ai/order-control-turn";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

process.env.DINAR_CHAT_FULL_CONTROL = "true";
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = ""): Promise<{ status: number; data: any; text: string; cookie: string }> {
  body = await resolveUploadedPhotos(body, (p: string, b: unknown) => req(p, "POST", b, cookie), cookie);
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.8.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function say(cookie: string, conv: string, message: string) {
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
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const control = (done.assistantMessage?.blocks ?? []).map((x: any) => x.payload?.control).find(Boolean);
  return { control, body: String(done.assistantMessage?.body ?? "") };
}
async function account(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  const conv = (await req("/ai/conversations", "POST", {}, created.cookie)).data;
  return { cookie: created.cookie, id: created.data.user.id as string, conv: (conv.id ?? conv.conversation?.id) as string };
}


async function listing(seller: { cookie: string }, title: string) {
  const made = await req("/listings", "POST", { title, description: `${title} — وصف اختبار للمحادثة`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "3", inventoryMode: "LIMITED", availableQuantity: 9, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false } }, seller.cookie);
  assert.equal(made.status, 201, made.text);
  return made.data.id as string;
}
async function placed(buyer: { cookie: string }, listingId: string) {
  const r = await req("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `cfc-${randomUUID()}` }, buyer.cookie);
  assert.equal(r.status, 201, r.text);
  return r.data.id as string;
}
const statusOf = async (id: string) => (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status;

test("phrases", () => {
  assert.deepEqual(orderStepRequest("اقبل الطلب"), { step: "ACCEPT" });
  assert.deepEqual(orderStepRequest("اقبل الطلب #1a2b3c4d"), { step: "ACCEPT", ref: "1a2b3c4d" });
  assert.deepEqual(orderStepRequest("رمز التسليم 1234"), { step: "HANDOVER_CODE", code: "1234" });
  assert.equal(orderStepRequest("استلمت الطلب"), undefined, "a driver's pickup stays with the driver adapter");
  assert.equal(orderStepRequest("الغ الطلب"), undefined, "a purchase review's «الغ الطلب» stays with the buyer adapter");
  assert.equal(orderStepRequest("استلمت المبلغ"), undefined);
  assert.deepEqual(orderStepRequest("شارك رقمي مع البائع"), { step: "SHARE_PHONE" });
  assert.deepEqual(orderStepRequest("شارك رقمي و واتسابي"), { step: "SHARE_WHATSAPP" });
  assert.deepEqual(orderStepRequest("اوقف مشاركه رقمي"), { step: "STOP_SHARING" });
  assert.deepEqual(orderStepRequest("اقترح اجره التوصيل 3 دنانير"), { step: "FARE_PROPOSE", amount: "3" });
  assert.deepEqual(orderStepRequest("اقبل الاجره"), { step: "FARE_ACCEPT" });
});

test("contact sharing is confirmed first and stops by a word; a fare waits for an assigned courier", async () => {
  const seller = await account("بائع الرقم");
  const buyer = await account("مشتري الرقم");
  const id = await placed(buyer, await listing(seller, "مصباح تحكم"));
  // The buyer's own recorded consent for this order (what the seller may see follows the order's rules).
  const contact = async () => ((await req(`/orders/${id}/counterpart-contact`, "GET", undefined, buyer.cookie)).data?.myContactSharing?.phone ? "SHARED" : null);
  assert.equal(await contact(), null);
  let turn = await say(buyer.cookie, buyer.conv, "شارك رقمي مع البائع");
  assert.match(turn.control.title, /مشاركة رقمك/, JSON.stringify(turn.control));
  assert.equal(await contact(), null, "nothing is shared before the confirmation");
  turn = await say(buyer.cookie, buyer.conv, "نعم");
  assert.match(turn.control.title, /تم مشاركة رقمك/, JSON.stringify(turn.control));
  assert.equal(await contact(), "SHARED", "the buyer's consent is recorded for this order");
  await say(buyer.cookie, buyer.conv, "أوقف مشاركة رقمي");
  await say(buyer.cookie, buyer.conv, "نعم");
  assert.equal(await contact(), null);

  turn = await say(buyer.cookie, buyer.conv, "اقترح أجرة التوصيل 3");
  assert.match(turn.control.title, /أجرة التوصيل/);
  turn = await say(buyer.cookie, buyer.conv, "نعم");
  assert.equal(turn.control.tone, "REFUSED", "no courier is assigned to a pickup order");
});

test("seller accepts by typing after a confirmation; buyer confirms receipt; seller closes with the code", async () => {
  const seller = await account("بائع المحادثة");
  const buyer = await account("مشتري المحادثة");
  const id = await placed(buyer, await listing(seller, "كرسي تحكم"));

  let turn = await say(seller.cookie, seller.conv, "جاسم اقبل الطلب");
  assert.equal(turn.control?.view, "CONTROL_NOTICE", turn.body);
  assert.match(turn.control.title, /قبول الطلب/);
  assert.equal(await statusOf(id), "CREATED", "nothing changes before the confirmation");
  turn = await say(seller.cookie, seller.conv, "نعم");
  assert.match(turn.control.title, /تم قبول الطلب/, JSON.stringify(turn.control));
  assert.equal(await statusOf(id), "ACCEPTED");

  // A stranger's «اقبل الطلب #id» never reaches someone else's order.
  const stranger = await account("غريب المحادثة");
  turn = await say(stranger.cookie, stranger.conv, `اقبل الطلب #${id.slice(0, 8)}`);
  assert.equal(turn.control?.tone, "REFUSED");

  turn = await say(buyer.cookie, buyer.conv, "استلمت طلبي");
  assert.match(turn.control.title, /تأكيد الاستلام/);
  turn = await say(buyer.cookie, buyer.conv, "نعم");
  assert.match(turn.control.title, /تم تأكيد الاستلام/, JSON.stringify(turn.control));

  const code = (await req(`/orders/${id}/closure`, "GET", undefined, buyer.cookie)).data.handoverCode as string;
  assert.match(code, /^\d{4}$/);
  turn = await say(seller.cookie, seller.conv, `رمز التسليم ${code}`);
  assert.match(turn.control.title, /رمز التسليم/);
  turn = await say(seller.cookie, seller.conv, "نعم");
  assert.match(turn.control.title, /تم تسجيل البيع/, JSON.stringify(turn.control));
  assert.equal(await statusOf(id), "COMPLETED");
});

test("decline and cancel are confirmed and can be called off", async () => {
  const seller = await account("بائع الرفض");
  const buyer = await account("مشتري الإلغاء");
  const item = await listing(seller, "طاولة تحكم");
  const first = await placed(buyer, item);
  let turn = await say(seller.cookie, seller.conv, "ارفض الطلب");
  turn = await say(seller.cookie, seller.conv, "إلغاء");
  assert.match(turn.control.title, /أُلغي رفض الطلب/);
  assert.equal(await statusOf(first), "CREATED");
  turn = await say(seller.cookie, seller.conv, "ارفض الطلب");
  turn = await say(seller.cookie, seller.conv, "نعم");
  assert.equal(await statusOf(first), "CANCELLED", JSON.stringify(turn.control));

  const second = await placed(buyer, item);
  const third = await placed(buyer, item);
  turn = await say(buyer.cookie, buyer.conv, "ألغِ طلبي");
  assert.match(turn.control.title, /أي طلب تقصد/, "two orders wait: the person picks one");
  turn = await say(buyer.cookie, buyer.conv, `ألغِ طلبي #${second.slice(0, 8)}`);
  turn = await say(buyer.cookie, buyer.conv, "نعم");
  assert.equal(await statusOf(second), "CANCELLED", JSON.stringify(turn.control));
  assert.equal(await statusOf(third), "CREATED");
});
