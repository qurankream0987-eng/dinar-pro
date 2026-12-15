/**
 * Jassim Ads — one click, recorded and judged (directive §9).
 *
 * Pure and offline. It proves the documented thresholds, the fallback when the configuration is
 * malformed, the counts the seller reads, and that a flood is flagged while the first clicks stay
 * qualified. It does not touch a database and charges nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_IVT_POLICY, ivtPolicyFromEnv } from "../src/lib/ads/ivt-policy.ts";
import { clickSummaryLine, summarizeClicks, type RecordedClick } from "../src/lib/ads/click-summary.ts";
import { evaluateAdClick, type AdClickFacts } from "../src/lib/ads/invalid-traffic.ts";

const click = (id: string, atMs: number, extra: Partial<AdClickFacts> = {}): AdClickFacts => ({
  clickId: id,
  campaignId: "P1",
  visitorId: "v1",
  ipHash: "ip1",
  userAgentHash: "ua1",
  at: new Date(atMs),
  impressionAt: new Date(atMs - 30_000),
  ...extra,
});

test("IVT-01: the documented defaults are the launch thresholds", () => {
  assert.deepEqual(DEFAULT_IVT_POLICY, {
    maxClicksPerVisitor: 3,
    maxClicksPerIp: 20,
    maxClicksPerUserAgent: 30,
    minSecondsFromImpression: 2,
    windowSeconds: 3600,
  });
});

test("IVT-02: the environment can change a threshold, and a bad value falls back to the default", () => {
  assert.equal(ivtPolicyFromEnv({ ADS_IVT_POLICY: '{"maxClicksPerVisitor":5}' }).maxClicksPerVisitor, 5);
  assert.deepEqual(ivtPolicyFromEnv({ ADS_IVT_POLICY: "not json" }), DEFAULT_IVT_POLICY);
  assert.deepEqual(ivtPolicyFromEnv({ ADS_IVT_POLICY: '{"maxClicksPerVisitor":0}' }), DEFAULT_IVT_POLICY);
  assert.deepEqual(ivtPolicyFromEnv({}), DEFAULT_IVT_POLICY);
});

test("IVT-03: the first clicks from one visitor qualify, and the flood after them does not", () => {
  const policy = DEFAULT_IVT_POLICY;
  const seen: AdClickFacts[] = [];
  for (let i = 0; i < 3; i += 1) {
    const fact = click(`c${i}`, 1_000_000 + i * 1000);
    assert.equal(evaluateAdClick(fact, seen, policy).invalid, false, `click ${i}`);
    seen.push(fact);
  }
  const flood = click("c3", 1_000_000 + 3000);
  const verdict = evaluateAdClick(flood, seen, policy);
  assert.equal(verdict.invalid, true);
  assert.ok(verdict.flags.includes("VISITOR_FLOOD"));
});

test("IVT-04: a click too soon after its impression is flagged, and one from another campaign is no evidence", () => {
  const tooSoon = click("c1", 1_000_000, { impressionAt: new Date(999_500) });
  assert.ok(evaluateAdClick(tooSoon, [], DEFAULT_IVT_POLICY).flags.includes("CLICK_TOO_SOON"));
  const other = click("c2", 1_000_000, { campaignId: "P2" });
  const seen = [other, other, other];
  assert.equal(evaluateAdClick(click("c3", 1_001_000), seen, DEFAULT_IVT_POLICY).invalid, false);
});

test("IVT-05: the seller reads both numbers, and no click is never shown as a measured zero", () => {
  const rows: RecordedClick[] = [
    { campaignId: "P1", clickedAt: new Date(1000), qualified: true, flags: [] },
    { campaignId: "P1", clickedAt: new Date(2000), qualified: true, flags: [] },
    { campaignId: "P1", clickedAt: new Date(3000), qualified: false, flags: ["VISITOR_FLOOD"] },
    { campaignId: "P2", clickedAt: new Date(4000), qualified: true, flags: [] },
  ];
  const summary = summarizeClicks(rows, "P1");
  assert.equal(summary.clicks, 3);
  assert.equal(summary.qualified, 2);
  assert.equal(summary.rejected, 1);
  assert.deepEqual(summary.byFlag, { VISITOR_FLOOD: 1 });
  assert.equal(summary.measured, true);
  assert.ok(clickSummaryLine(summary).includes("غير مؤهلة"));

  const empty = summarizeClicks([], "P1");
  assert.equal(empty.measured, false);
  assert.ok(clickSummaryLine(empty).includes("لم تُسجل"));
});

test("IVT-06: a rejected click without a named rule is still visible, not counted as unspecified silence", () => {
  const summary = summarizeClicks([{ campaignId: "P1", clickedAt: new Date(1), qualified: false, flags: [] }], "P1");
  assert.equal(summary.rejected, 1);
  assert.equal(summary.byFlag.UNSPECIFIED, 1);
});
