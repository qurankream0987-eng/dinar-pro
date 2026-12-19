/**
 * Requests for quotes (batch 1): a buyer sends one request to at most five sellers; each seller
 * quotes once or declines; the buyer sees the quotes cheapest first; strangers get 404; no order or
 * payment is created.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, orders } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { publish, register, req } = await import("./batch1-helpers");

test("RFQ: at most five suppliers, one answer each, quotes compared cheapest first", async () => {
  const actors = await Promise.all(["مشتري الجملة", "مورد 1", "مورد 2", "مورد 3", "مورد 4", "مورد 5", "مورد 6", "غريب"].map(register));
  const [buyer, s1, s2, s3, s4, s5, s6, stranger] = actors as [any, any, any, any, any, any, any, any];
  const listings = await Promise.all([s1, s2, s3, s4, s5, s6].map((seller, index) => publish(seller, `كراتين تغليف مورد ${index + 1}`, "2")));
  const extraFromS1 = await publish(s1, "كراتين تغليف كبيرة", "3");
  const request = { title: "كراتين تغليف 40×30", details: "أحتاج 500 كرتونة مقوى، توصيل إلى عمان", quantity: 500 };

  const six = await req("/rfqs", "POST", { ...request, listingIds: listings }, buyer.cookie);
  assert.equal(six.status, 400, six.text);
  const own = await req("/rfqs", "POST", { ...request, listingIds: [listings[0]] }, s1.cookie);
  assert.equal(own.status, 409, own.text);
  assert.match(own.text, /إعلاناتك أنت/u);

  const created = await req("/rfqs", "POST", { ...request, listingIds: [listings[0], extraFromS1, listings[1], listings[2]] }, buyer.cookie);
  assert.equal(created.status, 201, created.text);
  const rfqId = created.data.id;
  assert.equal(created.data.suppliers.length, 3, "two listings of one seller are one supplier");

  const inbox = await req("/rfqs/inbox", "GET", undefined, s2.cookie);
  assert.equal(inbox.data[0]?.id, rfqId, inbox.text);
  assert.deepEqual([inbox.data[0].status, inbox.data[0].response.status], ["OPEN", "PENDING"]);
  assert.ok(!JSON.stringify(inbox.data).includes(buyer.id), "a seller never sees the buyer's account");

  assert.equal((await req(`/rfqs/${rfqId}/quote`, "POST", { unitPrice: "1.9" }, s1.cookie)).status, 200);
  const q2 = await req(`/rfqs/${rfqId}/quote`, "POST", { unitPrice: "1.75", quantity: 500, note: "التوصيل خلال 3 أيام", validDays: 5 }, s2.cookie);
  assert.equal(q2.status, 200, q2.text);
  assert.equal((await req(`/rfqs/${rfqId}/decline`, "POST", {}, s3.cookie)).status, 200);
  const again = await req(`/rfqs/${rfqId}/quote`, "POST", { unitPrice: "1.5" }, s2.cookie);
  assert.equal(again.status, 409, "one answer per seller");
  const outsider = await req(`/rfqs/${rfqId}/quote`, "POST", { unitPrice: "1.5" }, s4.cookie);
  assert.equal(outsider.status, 404, "a seller not addressed cannot quote");

  const view = await req(`/rfqs/${rfqId}`, "GET", undefined, buyer.cookie);
  assert.equal(view.status, 200, view.text);
  assert.deepEqual(view.data.suppliers.map((row: any) => [row.status, row.quote?.unitPrice ?? null]), [
    ["QUOTED", "1.750"],
    ["QUOTED", "1.900"],
    ["DECLINED", null],
  ]);
  assert.equal(view.data.suppliers[0].quote.total, "875.000", "the total is computed by the server");
  assert.equal(view.data.suppliers[0].quote.note, "التوصيل خلال 3 أيام");

  assert.equal((await req(`/rfqs/${rfqId}`, "GET", undefined, stranger.cookie)).status, 404);
  assert.equal((await req(`/rfqs/${rfqId}`, "GET", undefined, s1.cookie)).status, 404, "a supplier cannot read the buyer's comparison");
  assert.equal((await req(`/rfqs/${rfqId}/close`, "POST", {}, stranger.cookie)).status, 404);

  assert.equal((await req(`/rfqs/${rfqId}/close`, "POST", {}, buyer.cookie)).data.status, "CLOSED");
  const late = await req(`/rfqs/${rfqId}/decline`, "POST", {}, s1.cookie);
  assert.equal(late.status, 409, late.text);

  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0, "no order comes from an RFQ");
});
