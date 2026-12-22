/**
 * Owner spend alerts: a settlement that carries a platform or plan cap past 80% or 100% logs one
 * `dinar_ai_spend_threshold` line per threshold and period; the admin summary shows the level.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { aiSpendCounters, db } from "@workspace/db";
import { DEFAULT_AI_USAGE_POLICY, usagePeriod, type AiUsagePolicy } from "../src/lib/ai-usage-policy";
import { aiSpendSummary, GLOBAL_SPEND_SCOPE, holdAiSpend, settleAiSpend, spendAlertLevel, spendThresholdsCrossed } from "../src/lib/ai-spend";
import { logger } from "../src/lib/logger";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

test("SA-01 thresholds fire only on the move that reaches them", () => {
  assert.deepEqual(spendThresholdsCrossed(0, 79, 100), []);
  assert.deepEqual(spendThresholdsCrossed(79, 80, 100), [80]);
  assert.deepEqual(spendThresholdsCrossed(80, 95, 100), [], "80% already reached before this move");
  assert.deepEqual(spendThresholdsCrossed(95, 100, 100), [100]);
  assert.deepEqual(spendThresholdsCrossed(50, 120, 100), [80, 100]);
  assert.deepEqual(spendThresholdsCrossed(100, 130, 100), []);
  assert.deepEqual(spendThresholdsCrossed(0, 500, null), [], "uncapped scopes never alert");
  assert.deepEqual(spendThresholdsCrossed(90, 80, 100), [], "a downward correction never alerts");
});

test("SA-02 alert level per cap", () => {
  assert.equal(spendAlertLevel(10, null), "UNCAPPED");
  assert.equal(spendAlertLevel(79, 100), "OK");
  assert.equal(spendAlertLevel(80, 100), "WARN_80");
  assert.equal(spendAlertLevel(100, 100), "EXHAUSTED");
});

test("SA-03 a real settlement logs each crossing once and the summary reports it", async () => {
  requireSafeReplitDevelopmentDatabase("BDINAR_SPEND_ALERTS_ACCEPTANCE");
  const now = new Date();
  const start = usagePeriod(DEFAULT_AI_USAGE_POLICY.spend.global.period, now).start;
  const [counter] = await db.select().from(aiSpendCounters).where(and(eq(aiSpendCounters.scopeKey, GLOBAL_SPEND_SCOPE), eq(aiSpendCounters.periodStart, start), eq(aiSpendCounters.currencyCode, "USD")));
  const already = (counter?.spentMicros ?? 0) + (counter?.reservedMicros ?? 0);
  assert.equal(already, 0, "needs a fresh disposable database");
  const HOLD = 10_000;
  const policy: AiUsagePolicy = {
    ...DEFAULT_AI_USAGE_POLICY,
    spend: { ...DEFAULT_AI_USAGE_POLICY.spend, global: { ...DEFAULT_AI_USAGE_POLICY.spend.global, limitMicros: 2 * HOLD }, holdMicros: { ...DEFAULT_AI_USAGE_POLICY.spend.holdMicros, TEXT_REQUEST: HOLD }, unpricedModel: "CHARGE_HOLD" },
  };
  const seen: { event?: string; scope?: string; thresholdPercent?: number }[] = [];
  const original = logger.warn.bind(logger);
  (logger as any).warn = (object: any, ...rest: any[]) => {
    if (object?.event === "dinar_ai_spend_threshold") seen.push(object);
    return (original as any)(object, ...rest);
  };
  try {
    const settleOnce = () =>
      db.transaction(async (tx) => {
        const hold = await holdAiSpend(tx, { ownerKey: "spend-alert-test", tier: null, purpose: "TEXT_REQUEST", resource: "TEXT_REQUEST", policy, now });
        assert.equal(hold.scopes[0]!.limitMicros, 2 * HOLD, "the hold keeps the cap it was taken under");
        // An unpriced call is charged its full hold, so each settlement spends exactly HOLD.
        await settleAiSpend(tx, hold.id, [{ kind: "PRIMARY", outcome: "SUCCESS", provider: "UNKNOWN", model: "unpriced-test-model" }], 100, now);
      });
    await settleOnce();
    assert.deepEqual(seen.map((line) => line.thresholdPercent), [], "50% is below every threshold");
    assert.equal((await aiSpendSummary(policy, now)).global.alertLevel, "OK");
    await settleOnce();
    assert.deepEqual(seen.map((line) => [line.scope, line.thresholdPercent]), [["GLOBAL", 80], ["GLOBAL", 100]]);
    assert.equal((await aiSpendSummary(policy, now)).global.alertLevel, "EXHAUSTED");
    await assert.rejects(settleOnce(), /GLOBAL_SPEND_EXHAUSTED|spend/i, "the cap still refuses the next hold");
    assert.equal(seen.length, 2, "no repeated alert in the same period");
  } finally {
    (logger as any).warn = original;
  }
});
