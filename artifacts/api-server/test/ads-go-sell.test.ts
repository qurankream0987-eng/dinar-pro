/**
 * Jassim Ads — «جاسم روح بيع لي» in the conversation (directive §10).
 *
 * It proves the engine's scoring is used as-is, that demand below the privacy threshold is never
 * shown, and that the prompt promises no sale. The database path itself needs PostgreSQL and is not
 * covered here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { goSellPrompt, type GoSellPlan } from "../src/lib/ads/go-sell.ts";
import { DEMAND_PRIVACY_THRESHOLD, scoreGoSellOpportunities, SellerMarketingMandateSchema } from "../src/ai/jassim-go-sell-engine.ts";

const mandate = SellerMarketingMandateSchema.parse({
  mandateId: "m-1234",
  sellerId: "seller-1",
  marketId: "JO",
  currencyCode: "JOD",
  allowedListingIds: ["L1", "L2"],
  allowedPlacements: ["DEMAND_MATCH", "SPONSORED_SEARCH", "FEATURED_LISTING"],
  maxBudgetMinor: 1000,
  durationDays: 7,
  requireConfirmationForNewSpend: true,
});

test("GOS-01: a demand cohort at the threshold picks the demand placement", () => {
  const [best] = scoreGoSellOpportunities(
    [{ listingId: "L1", title: "كرسي", category: "furniture", stockQuantity: 3, unitPriceMinor: 25000, recentViews: 0, recentOrders: 0, matchedDemandCount: DEMAND_PRIVACY_THRESHOLD }],
    mandate,
  );
  assert.equal(best!.recommendedPlacement, "DEMAND_MATCH");
  assert.ok(best!.rationaleAr.includes("طلب"));
});

test("GOS-02: a cohort below the threshold is not used as evidence", () => {
  const [item] = scoreGoSellOpportunities(
    [{ listingId: "L1", title: "كرسي", category: "furniture", stockQuantity: 3, unitPriceMinor: 25000, recentViews: 0, recentOrders: 0, matchedDemandCount: DEMAND_PRIVACY_THRESHOLD - 1 }],
    mandate,
  );
  assert.notEqual(item!.recommendedPlacement, "DEMAND_MATCH");
  assert.equal(item!.aggregatedDemandBadge, null);
});

test("GOS-03: a listing outside the mandate is never scored", () => {
  const items = scoreGoSellOpportunities(
    [{ listingId: "L9", title: "خارج التفويض", category: "x", stockQuantity: 1, unitPriceMinor: 1000, recentViews: 99, recentOrders: 9, matchedDemandCount: 99 }],
    mandate,
  );
  assert.deepEqual(items, []);
});

test("GOS-04: the prompt says there are no listings when there are none", () => {
  const plan: GoSellPlan = { threshold: DEMAND_PRIVACY_THRESHOLD, items: [], reason: "NO_LISTINGS" };
  assert.ok(goSellPrompt(plan).includes("انشر منتجك"));
});

test("GOS-05: no cohort above the threshold is stated plainly, without numbers or a charge", () => {
  const plan: GoSellPlan = { threshold: DEMAND_PRIVACY_THRESHOLD, items: [], reason: "NO_DEMAND_COHORT" };
  const text = goSellPrompt(plan);
  assert.ok(text.includes(String(DEMAND_PRIVACY_THRESHOLD)));
  assert.ok(text.includes("لم يتغير أي شيء"));
});

test("GOS-06: the plan lists the service prices and promises no sale", () => {
  const plan: GoSellPlan = {
    threshold: DEMAND_PRIVACY_THRESHOLD,
    reason: null,
    items: [
      { listingId: "L1", title: "كرسي", score: 65, recommendedPlacement: "DEMAND_MATCH", rationaleAr: "يتطابق مع طلب.", aggregatedDemandBadge: "طلب مرتفع في السوق (+10 مهتم)", waitingBuyers: 12 },
    ],
  };
  const text = goSellPrompt(plan, [{ days: 7, label: "4.000 JOD" }, { days: 30, label: "12.000 JOD" }]);
  assert.ok(text.includes("كرسي"));
  assert.ok(text.includes("7 أيام 4.000 JOD، 30 يومًا 12.000 JOD"), "the market's own prices");
  assert.doesNotMatch(goSellPrompt(plan), /JOD|د\.أ/u, "no price is quoted when the market sells none");
  assert.ok(text.includes("لا أضمن مبيعات"));
});
