/**
 * Jassim Ads — D8: which of the pure Ads modules have a real caller.
 *
 * Pure and offline: it reads the server's own source text. It is not proof that a code path ran;
 * it proves only that the module is imported by a route of the Campaign layer and not only by a
 * test. The modules that still have no caller are listed here with their exact missing dependency,
 * so the deferral cannot be forgotten silently.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const TURN = source("../src/ai/task-session/ads-campaign-turn.ts");
const SERVICE = source("../src/ai/task-session/ads-campaign-service.ts");
const CAMPAIGNS = source("../src/lib/promotion-campaigns.ts");

test("ADS-WIRE-01 (D8): the payment contract card is built into the seller card, without money", () => {
  assert.match(TURN, /from "\.\.\/\.\.\/lib\/ads\/payment-contract\.ts"/);
  assert.match(TURN, /paymentCardFor\(/);
  assert.match(TURN, /payment: PaymentCard/);
  assert.match(SERVICE, /card\.payment\.message/);
});

test("ADS-WIRE-02 (D2): the placement rule has real callers in both quote paths", () => {
  assert.match(SERVICE, /from "\.\.\/\.\.\/lib\/ads\/placement-policy\.ts"/);
  assert.match(SERVICE, /subjectMayUsePlacement\(/);
  assert.match(CAMPAIGNS, /from "\.\/ads\/placement-policy"/);
  assert.match(CAMPAIGNS, /subjectMayUsePlacement\(/);
});

test("ADS-WIRE-03 (D7): the stop confirmation is read through its bound, expiring module", () => {
  assert.match(SERVICE, /from "\.\/ads-stop-confirmation\.ts"/);
  assert.match(SERVICE, /adsPendingStopFromMessages\(/);
  assert.match(SERVICE, /adsPendingStopFor\(/);
});

test("ADS-WIRE-05 (D2): the serving read refuses a store on TOP_BAR, so a legacy row is not shown", () => {
  assert.match(CAMPAIGNS, /storePlacementMayServe/);
  assert.match(CAMPAIGNS, /if \(!storePlacementMayServe\(placement\)\) return \[\];/);
  assert.match(CAMPAIGNS, /!storePlacementMayServe\(row\.placementSnapshot\)/);
});

test("ADS-WIRE-06 (D7): the stop answer stores the consumed confirmation through the one module", () => {
  assert.match(SERVICE, /adsPendingStopAfterStop\(/);
  assert.match(SERVICE, /STOP_CONFIRMATION_ALREADY_USED/);
});

test("ADS-WIRE-04 (D8): the deferred modules still have no caller, and the reason is named", () => {
  // Moderation needs a stored review record (a migration) and a destination URL, which the
  // conversation does not collect yet. It stays deferred, not pretended.
  assert.ok(!SERVICE.includes("applyAdReviewEvent") && !TURN.includes("applyAdReviewEvent"));
  assert.ok(!SERVICE.includes("mayServe") && !TURN.includes("mayServe"));
  // Invalid-click protection needs stored click facts; there is no click table in this release.
  assert.ok(!SERVICE.includes("evaluateAdClick") && !TURN.includes("classifyAdClicks"));
  // Campaign reporting needs per-day rows with a market time zone; the conversation has no such read.
  assert.ok(!SERVICE.includes("aggregateCampaignReport") && !TURN.includes("aggregateCampaignReport"));
});
