/**
 * Listing views (batch 1): one count per listing, day and viewer; the owner's views are not
 * counted; no account id or address is stored; the seller sees views in «كيف أداء عروضي؟».
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, listingViewDays } from "@workspace/db";
import { eq } from "drizzle-orm";
import { viewerKey } from "../src/lib/listing-views";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { publish, register, req, turn } = await import("./batch1-helpers");

test("the viewer key is a daily salted hash, never the account id", () => {
  const a = viewerKey({ actorId: "user-1", day: "2026-12-19" })!;
  assert.equal(a.length, 40);
  assert.ok(!a.includes("user-1"));
  assert.equal(viewerKey({ actorId: "user-1", day: "2026-12-19" }), a, "stable within a day");
  assert.notEqual(viewerKey({ actorId: "user-1", day: "2026-12-20" }), a, "changes every day");
  assert.notEqual(viewerKey({ address: "user-1", day: "2026-12-19" }), a, "an address never collides with an account");
  assert.equal(viewerKey({ day: "2026-12-19" }), null);
});

test("views: distinct viewers per day, owner excluded, shown in the seller's performance", async () => {
  const [seller, buyerA, buyerB] = await Promise.all(["بائع المشاهدات", "زائر أ", "زائر ب"].map(register));
  const listing = await publish(seller, "ساعة يد للمشاهدات");
  const view = async (cookie = "", address?: string) => assert.equal((await req(`/listings/${listing}`, "GET", undefined, cookie, address)).status, 200);

  await view(seller.cookie);
  await view(buyerA.cookie);
  await view(buyerA.cookie, "203.0.113.9");
  await view(buyerB.cookie);
  await view("bdinar_guest_market=JO", "203.0.113.50");
  await view("bdinar_guest_market=JO", "203.0.113.50");

  const rows = await db.select().from(listingViewDays).where(eq(listingViewDays.listingId, listing));
  assert.equal(rows.length, 3, "buyer A once, buyer B once, one guest; the owner not at all");
  for (const row of rows) for (const secret of [seller.id, buyerA.id, buyerB.id, "203.0.113.50"]) assert.ok(!row.viewerKey.includes(secret));

  const shown = await turn(seller.cookie, "كيف أداء عروضي؟");
  assert.equal(shown.insight?.metrics?.[0]?.views, 3, shown.body);
  assert.match(shown.body, /«ساعة يد للمشاهدات» — مشاهدات 3/u, shown.body);
  assert.doesNotMatch(shown.body, /لا يسجّل جاسم مشاهدات/u);
});
