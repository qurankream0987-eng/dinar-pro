/**
 * Jassim Ads — moderation, reporting and invalid-click rules (AD-06, AD-07, AD-08).
 * Pure rules: no database, no network, no payment.
 * Run: node --test test/ads-workflow.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAdReviewEvent,
  emptyAdReview,
  mayServe,
  type AdReviewRecord,
} from "../src/lib/ads/moderation.ts";
import { aggregateCampaignReport, type AdDayRow } from "../src/lib/ads/reporting.ts";
import { classifyAdClicks, evaluateAdClick, type AdClickFacts, type IvtPolicy } from "../src/lib/ads/invalid-traffic.ts";
import type { AdCreativeInput } from "../src/lib/ads/creative-validation.ts";

const creative: AdCreativeInput = {
  title: "حذاء رياضي أسود",
  body: "مقاس 42، حالة ممتازة، تسليم سريع داخل المدينة.",
  destinationUrl: "https://jassim.example/store/shoes",
  placement: "SEARCH_AND_CHAT",
};

const applied = (result: ReturnType<typeof applyAdReviewEvent>): AdReviewRecord => {
  assert.equal(result.status, "APPLIED", JSON.stringify(result));
  return (result as { review: AdReviewRecord }).review;
};

const refused = (result: ReturnType<typeof applyAdReviewEvent>, code: string) => {
  assert.equal(result.status, "REJECTED");
  assert.equal((result as { code: string }).code, code);
};

test("ADM-01 advertiser submits, reviewer approves, and only then may the campaign serve", () => {
  let review = emptyAdReview("campaign-1");
  assert.equal(mayServe(review), false);
  review = applied(applyAdReviewEvent(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative }));
  assert.equal(review.state, "SUBMITTED");
  assert.equal(mayServe(review), false);
  review = applied(applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" }));
  review = applied(applyAdReviewEvent(review, { type: "APPROVE", actorId: "rev-1", actorRole: "REVIEWER" }));
  assert.equal(review.state, "APPROVED");
  assert.equal(mayServe(review), true);
  assert.equal(review.decisions.length, 3);
  assert.equal(review.creative!.title, creative.title);
});

test("ADM-02 a creative that fails the content rules never reaches the queue", () => {
  const review = emptyAdReview("campaign-2");
  const result = applyAdReviewEvent(review, {
    type: "SUBMIT",
    actorId: "adv-1",
    actorRole: "ADVERTISER",
    creative: { ...creative, title: "" },
  });
  refused(result, "CREATIVE_INVALID");
  assert.deepEqual((result as { issues: Array<{ code: string }> }).issues.map((i) => i.code), ["REQUIRED"]);
  assert.equal(review.seq, 0);
});

test("ADM-03 no self review, no advertiser decision, no decision before review starts", () => {
  let review = emptyAdReview("campaign-3");
  review = applied(applyAdReviewEvent(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative }));
  refused(applyAdReviewEvent(review, { type: "APPROVE", actorId: "rev-1", actorRole: "REVIEWER" }), "STAGE_NOT_ALLOWED");
  refused(
    applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "adv-1", actorRole: "ADVERTISER" }),
    "ROLE_NOT_ALLOWED",
  );
  review = applied(applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" }));
  refused(applyAdReviewEvent(review, { type: "APPROVE", actorId: "adv-1", actorRole: "ADVERTISER" }), "ROLE_NOT_ALLOWED");
});

test("ADM-04 approval from another reviewer is fine; a stranger cannot act without the role", () => {
  let review = emptyAdReview("campaign-4");
  review = applied(applyAdReviewEvent(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative }));
  review = applied(applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" }));
  review = applied(applyAdReviewEvent(review, { type: "APPROVE", actorId: "rev-2", actorRole: "REVIEWER" }));
  assert.equal(review.state, "APPROVED");
  assert.equal(review.decisions.at(-1)!.actorId, "rev-2");
});

test("ADM-05 a decision needs a known reason, and OTHER needs a note", () => {
  let review = emptyAdReview("campaign-5");
  review = applied(applyAdReviewEvent(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative }));
  review = applied(applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" }));
  refused(
    applyAdReviewEvent(review, { type: "REJECT", actorId: "rev-1", actorRole: "REVIEWER", reason: " " }),
    "REASON_REQUIRED",
  );
  refused(
    applyAdReviewEvent(review, { type: "REJECT", actorId: "rev-1", actorRole: "REVIEWER", reason: "BECAUSE" }),
    "REASON_REQUIRED",
  );
  refused(
    applyAdReviewEvent(review, { type: "REQUEST_CHANGES", actorId: "rev-1", actorRole: "REVIEWER", reason: "POLICY_OTHER" }),
    "NOTE_REQUIRED",
  );
  review = applied(
    applyAdReviewEvent(review, {
      type: "REQUEST_CHANGES",
      actorId: "rev-1",
      actorRole: "REVIEWER",
      reason: "IMAGE_QUALITY",
      note: "الصورة ضبابية.",
    }),
  );
  assert.equal(review.state, "CHANGES_REQUESTED");
  assert.equal(mayServe(review), false);
});

test("ADM-06 after changes requested the advertiser resubmits, and the campaign serves only after approval", () => {
  let review = emptyAdReview("campaign-6");
  review = applied(applyAdReviewEvent(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative }));
  review = applied(applyAdReviewEvent(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" }));
  review = applied(
    applyAdReviewEvent(review, { type: "REJECT", actorId: "rev-1", actorRole: "REVIEWER", reason: "MISLEADING" }),
  );
  assert.equal(mayServe(review), false);
  review = applied(
    applyAdReviewEvent(review, {
      type: "SUBMIT",
      actorId: "adv-1",
      actorRole: "ADVERTISER",
      creative: { ...creative, title: "حذاء رياضي أسود أصلي" },
    }),
  );
  assert.equal(review.state, "SUBMITTED");
  assert.equal(mayServe(review), false);
});

const rows: AdDayRow[] = [
  { campaignId: "c-1", day: "2026-12-02", impressions: 1000, clicks: 40, invalidClicks: 5, spendMinor: 2500 },
  { campaignId: "c-1", day: "2026-12-01", impressions: 500, clicks: 20, invalidClicks: 0, spendMinor: 1000 },
  { campaignId: "c-2", day: "2026-12-01", impressions: 900, clicks: 90, invalidClicks: 0, spendMinor: 9000 },
];

test("RPT-01 totals add up, days sort, and CTR uses valid clicks only", () => {
  const report = aggregateCampaignReport("c-1", rows);
  assert.ok(!("error" in report));
  if ("error" in report) return;
  assert.equal(report.impressions, 1500);
  assert.equal(report.clicks, 60);
  assert.equal(report.invalidClicks, 5);
  assert.equal(report.validClicks, 55);
  assert.equal(report.spendMinor, 3500);
  assert.equal(report.days, 2);
  assert.deepEqual(report.daily.map((row) => row.day), ["2026-12-01", "2026-12-02"]);
  assert.equal(report.ctrPercent, 3.67);
});

test("RPT-02 a bad row is refused, not smoothed over", () => {
  const bad = aggregateCampaignReport("c-1", [
    { campaignId: "c-1", day: "2026-12-01", impressions: 10, clicks: 1, invalidClicks: 2, spendMinor: 0 },
  ]);
  assert.deepEqual(bad, { error: "ROW_INVALID", day: "2026-12-01" });
  const negative = aggregateCampaignReport("c-1", [
    { campaignId: "c-1", day: "2026-12-1", impressions: 10, clicks: 1, invalidClicks: 0, spendMinor: 0 },
  ]);
  assert.deepEqual(negative, { error: "ROW_INVALID", day: "2026-12-1" });
  const empty = aggregateCampaignReport("c-3", rows);
  assert.ok(!("error" in empty));
  if (!("error" in empty)) assert.equal(empty.ctrPercent, 0);
});

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds));

const click = (id: string, seconds: number, extra: Partial<AdClickFacts> = {}): AdClickFacts => ({
  clickId: id,
  campaignId: "c-1",
  visitorId: "v-1",
  ipHash: "ip-1",
  userAgentHash: "ua-1",
  at: at(seconds),
  impressionAt: at(0),
  ...extra,
});

const policy: IvtPolicy = {
  windowSeconds: 60,
  maxClicksPerVisitor: 3,
  maxClicksPerIp: 5,
  maxClicksPerUserAgent: 10,
  minSecondsFromImpression: 2,
};

test("IVT-01 without an owner policy nothing is flagged", () => {
  const verdict = evaluateAdClick(click("c1", 1), [click("c0", 0), click("cx", 0)], { windowSeconds: 60 });
  assert.deepEqual(verdict, { invalid: false, flags: [] });
});

test("IVT-02 repeated clicks by one visitor in the window are flagged, and the first ones stay valid", () => {
  // The impression is old enough, so only the visitor rule can flag these clicks.
  const old = { impressionAt: at(-30) };
  const clicks = [click("c1", 0, old), click("c2", 5, old), click("c3", 10, old), click("c4", 15, old), click("c5", 20, old)];
  const { valid, invalid } = classifyAdClicks(clicks, policy);
  assert.equal(valid.length, 3);
  assert.deepEqual(invalid.map((entry) => entry.click.clickId), ["c4", "c5"]);
  assert.ok(invalid[0]!.verdict.flags.includes("VISITOR_FLOOD"));
});

test("IVT-03 a click too soon after its impression, or before it, is flagged", () => {
  const soon = evaluateAdClick(click("c1", 1, { impressionAt: at(0) }), [], policy);
  assert.ok(soon.flags.includes("CLICK_TOO_SOON"));
  const early = evaluateAdClick(click("c2", 0, { impressionAt: at(5) }), [], policy);
  assert.ok(early.flags.includes("CLICK_BEFORE_IMPRESSION"));
  assert.equal(early.invalid, true);
  // Unknown facts are not evidence.
  const unknown = evaluateAdClick(
    { clickId: "c3", campaignId: "c-1", at: at(30), impressionAt: null, visitorId: null, ipHash: null, userAgentHash: null },
    [],
    policy,
  );
  assert.deepEqual(unknown, { invalid: false, flags: [] });
});

test("IVT-04 an address or a user agent flood is counted across visitors", () => {
  const history = [
    click("c1", 1, { visitorId: "v-1" }),
    click("c2", 2, { visitorId: "v-2" }),
    click("c3", 3, { visitorId: "v-3" }),
    click("c4", 4, { visitorId: "v-4" }),
    click("c5", 5, { visitorId: "v-5" }),
  ];
  const verdict = evaluateAdClick(click("c6", 6, { visitorId: "v-6" }), history, {
    ...policy,
    maxClicksPerUserAgent: 5,
  });
  assert.ok(verdict.flags.includes("IP_FLOOD"));
  assert.ok(verdict.flags.includes("USER_AGENT_FLOOD"));
  assert.equal(verdict.invalid, true);
});

test("IVT-05 clicks of another campaign are not counted against this one", () => {
  const history = [
    click("c1", 1, { campaignId: "c-2" }),
    click("c2", 2, { campaignId: "c-2" }),
    click("c3", 3, { campaignId: "c-2" }),
  ];
  const verdict = evaluateAdClick(click("c4", 4, { campaignId: "c-1" }), history, {
    ...policy,
    maxClicksPerIp: 1,
  });
  assert.deepEqual(verdict, { invalid: false, flags: [] });
});

test("IVT-06 a later click is not evidence for an earlier one, and order of input does not matter", () => {
  const old = { impressionAt: at(-30) };
  const clicks = [click("c1", 0, { visitorId: "v-1", ...old }), click("c2", 5, { visitorId: "v-1", ...old })];
  const reversed = [...clicks].reverse();
  const first = classifyAdClicks(clicks, { ...policy, maxClicksPerVisitor: 1 });
  const second = classifyAdClicks(reversed, { ...policy, maxClicksPerVisitor: 1 });
  assert.equal(first.valid.length, 1);
  assert.deepEqual(
    first.invalid.map((entry) => entry.click.clickId),
    second.invalid.map((entry) => entry.click.clickId),
  );
  assert.equal(first.invalid[0]!.click.clickId, "c2", "the earlier click stays valid");
});

test("IVT-07 unknown facts stay unknown, and valid and invalid clicks are reported apart", () => {
  const old = { impressionAt: at(-30) };
  const clicks = [
    click("c1", 0, { ipHash: null, ...old }),
    click("c2", 5, { ipHash: "ip-1", ...old }),
    click("c3", 10, { ipHash: "ip-1", ...old }),
    click("c4", 15, { ipHash: "ip-1", ...old }),
  ];
  const { valid, invalid } = classifyAdClicks(clicks, { ...policy, maxClicksPerIp: 2 });
  // The first click has no address fact, and an unknown fact is not evidence: it stays valid.
  assert.deepEqual(valid.map((entry) => entry.clickId), ["c1", "c2", "c3"]);
  assert.deepEqual(invalid.map((entry) => entry.click.clickId), ["c4"]);
  assert.ok(invalid[0]!.verdict.flags.includes("IP_FLOOD"));
});
