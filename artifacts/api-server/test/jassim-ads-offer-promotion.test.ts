/**
 * PR-A7: a product promotion carries an offer the listing already holds (a wholesale price for a
 * quantity, or a time-limited discount). No new placement, no new price. Disposable local PostgreSQL
 * only; no model, no network, sandbox wallet only.
 *
 *  OF-01 the sentences: «روّج عرض الجملة …» asks for wholesale, «روّج الخصم …» for the discount.
 *  OF-02 an offer the listing does not hold is refused before any price; nothing is charged.
 *  OF-03 «روّج عرض الجملة على الأرز»: the quote card carries the wholesale price from the server and
 *        the catalog price is the ordinary product-promotion price; no sales promise.
 *  OF-04 the sponsored card shows the wholesale price saved on the server.
 *  OF-05 a discount shows while it runs and disappears from the ad when it ends.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { commercialLedger, db, listingPromotions, offers, pool, promotionProducts } from "@workspace/db";
import { account, conversation, publish, run, server, turn } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { listingPromotedOffer, promotedOfferIntent } from "../src/lib/ads/promoted-offer";
import { displayPlacementCards } from "../src/lib/welcome-ads";
import { marketFor } from "../src/lib/markets";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});
const DAY = 24 * 60 * 60 * 1000;
const offerRow = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!;
async function setTerms(id: string, terms: Record<string, unknown>) {
  const row = await offerRow(id);
  await db.update(offers).set({ data: { ...(row.data as Record<string, unknown>), ...terms } }).where(eq(offers.id, id));
}

const seller = await account("offer");
const riceTitle = `أرز بسمتي ${run}`;
const rice = await publish(seller, riceTitle, "4.000");
await setTerms(rice, { wholesaleTiers: [{ minQuantity: 10, unitPriceMinor: 3500 }, { minQuantity: 50, unitPriceMinor: 3200 }] });
const plainTitle = `زيت زيتون ${run}`;
const plain = await publish(seller, plainTitle, "9.000");

test("OF-01 the sentences name the offer", () => {
  assert.equal(promotedOfferIntent("روّج عرض الجملة على الأرز"), "WHOLESALE");
  assert.equal(promotedOfferIntent("اعمل اعلان لسعر الجملة"), "WHOLESALE");
  assert.equal(promotedOfferIntent("روّج الخصم على الحذاء"), "DISCOUNT");
  assert.equal(promotedOfferIntent("روّج منتجي الأرز"), null);
  assert.equal(promotedOfferIntent("كم الخصم؟"), null, "a question about a discount is not a promotion request");
});

test("OF-02 an offer the listing does not hold is refused before any price", async () => {
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, `روّج عرض الجملة على ${plainTitle}`);
  assert.equal(reply.status, 200, reply.raw);
  assert.match(reply.body, /لا يوجد سعر جملة محفوظ/);
  assert.match(reply.body, /لم يُخصم أي مبلغ/);
  assert.equal((await db.select().from(commercialLedger).where(eq(commercialLedger.userId, seller.id))).length, 0);
});

test("OF-03 the quote card carries the server's wholesale price at the ordinary catalog price", async () => {
  const conv = await conversation(seller);
  const reply = await turn(seller, conv, `روّج عرض الجملة على ${riceTitle}`);
  assert.equal(reply.status, 200, reply.raw);
  const find = (value: any): any => {
    if (!value || typeof value !== "object") return null;
    if (value.offer && value.slot && value.payment) return value;
    for (const child of Object.values(value)) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  };
  const card = find(reply.data);
  const offer = card?.offer ?? null;
  assert.ok(offer, `the card carries the offer: ${reply.body}`);
  assert.deepEqual([offer.kind, offer.minQuantity, offer.unitPriceMinor], ["WHOLESALE", 50, 3200], "the best tier, from the server");
  assert.match(reply.body, /سعر الجملة: 3\.200 د\.أ للقطعة عند شراء 50 فأكثر/);
  assert.doesNotMatch(reply.body, /مضمون|ستبيع|مبيعات أكثر/, "no sales promise");
  if (card?.price?.totalMinor != null) {
    const ids = (await db.select({ id: promotionProducts.id, price: promotionProducts.priceMinor }).from(promotionProducts).where(eq(promotionProducts.marketId, "JO"))).map((r) => r.price);
    assert.ok(ids.includes(card.price.totalMinor), "an existing catalog price, not a new one");
  }
});

test("OF-04 and OF-05: the sponsored card shows the server's offer, and a discount ends with its time", async () => {
  await db.update(listingPromotions).set({ status: "PAUSED" }).where(eq(listingPromotions.status, "ACTIVE"));
  const id = `of-tb-${run}`;
  await db.insert(listingPromotions).values({
    id, listingId: rice, sellerId: seller.id, marketId: "JO", productId: "dev-product_boost-7d-JO", productNameSnapshot: "OF fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 4_000, currencyCodeSnapshot: "JOD", placementSnapshot: "TOP_BAR",
    productTypeSnapshot: "TOP_BAR_AD", durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 6 * DAY),
  } as any);
  const viewer = await account("offer-viewer");
  const shown = await displayPlacementCards({ placement: "TOP_BAR", market, viewerId: viewer.id });
  const card = shown.cards.find((c) => c.listingId === rice);
  assert.ok(card, JSON.stringify(shown));
  assert.deepEqual([card!.offer?.kind, card!.offer && "unitPriceMinor" in card!.offer ? card!.offer.unitPriceMinor : null], ["WHOLESALE", 3200]);

  // A running discount on the same listing is shown first, and disappears when its time ends.
  const endsAt = new Date(Date.now() + 2 * DAY).toISOString();
  await setTerms(rice, { temporaryOffer: { priceMinor: 3000, endsAt } });
  const running = listingPromotedOffer(await offerRow(rice), market);
  assert.equal(running?.kind, "DISCOUNT");
  assert.equal(running?.kind === "DISCOUNT" && running.priceMinor, 3000);
  const later = listingPromotedOffer(await offerRow(rice), market, "DISCOUNT", new Date(Date.now() + 3 * DAY));
  assert.equal(later, null, "an ended discount is not shown");
  assert.equal(listingPromotedOffer(await offerRow(rice), market, null, new Date(Date.now() + 3 * DAY))?.kind, "WHOLESALE", "the ad goes back to the wholesale terms");
  const forged = listingPromotedOffer({ ...(await offerRow(rice)), data: { ...((await offerRow(rice)).data as any), temporaryOffer: { priceMinor: 5000, endsAt } } }, market, "DISCOUNT");
  assert.equal(forged, null, "a 'discount' above the live price is not an offer");
});
