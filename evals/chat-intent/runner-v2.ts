/**
 * Chat-intent evaluation runner v2 (Task 9).
 * Runs the 150 new v2 cases directly against existing deterministic app functions.
 * Zero edits to existing files, zero model calls, zero DB calls.
 */
import { CHAT_INTENT_V2_DATASET, type Dialect, type EvalV2Category, type EvalV2Intent } from "./dataset-v2.ts";
import { backIntent, promotionIntent, stripCorrectionPrefix, surfaceIntent } from "../../artifacts/api-server/src/ai/intent.ts";
import { hasExplicitMarketplaceSearchIntent } from "../../artifacts/api-server/src/ai/marketplace-intent.ts";
import { correction, priceEdit, statusQuestion } from "../../artifacts/api-server/src/ai/context-intent.ts";
import { isAiUsageQuestion } from "../../artifacts/api-server/src/ai/usage-intent.ts";
import { adsCampaignAction, adsDaysIn } from "../../artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts";
import { parseContextualReference, parseResultReference } from "../../artifacts/api-server/src/ai/arabic-normalization.ts";

function classifyV2(message: string): { intent: EvalV2Intent | "UNKNOWN"; source: string; durationDays?: number } {
  const durationDays = adsDaysIn(message) ?? undefined;
  const back = backIntent(message);
  const corr = correction(message);
  const ctxRef = parseContextualReference(message, { correction: Boolean(corr) }) ?? parseContextualReference(stripCorrectionPrefix(message), { correction: true });
  const resRef = parseResultReference(message) ?? parseResultReference(stripCorrectionPrefix(message));
  const usage = isAiUsageQuestion(message);
  const promo = promotionIntent(message);
  const ads = adsCampaignAction(message);
  const status = statusQuestion(message);
  const edit = priceEdit(message);
  const search = hasExplicitMarketplaceSearchIntent(message);
  const surface = surfaceIntent(message);

  if (back || corr?.back) return { intent: "BACK", source: "backIntent/correction", durationDays };
  if (usage) return { intent: "PLAN_QUESTION", source: "isAiUsageQuestion", durationDays };
  if (promo) return { intent: "PROMOTE_AD", source: `promotionIntent:${promo.kind}`, durationDays };
  if (ads && ads.kind !== "CONFIRM_STOP" && ads.kind !== "CANCEL_STOP") {
    return { intent: "PROMOTE_AD", source: `adsCampaignAction:${ads.kind}`, durationDays };
  }
  if (status?.subject === "OFFER") return { intent: "DEAL", source: "statusQuestion:OFFER", durationDays };
  if (resRef || ctxRef) return { intent: "FOLLOWUP_REF", source: "resultRef/contextualRef", durationDays };
  if (edit) return { intent: "EDIT_LISTING", source: "priceEdit", durationDays };
  if (surface === "SELL") return { intent: "UNKNOWN", source: "surfaceIntent:SELL", durationDays };
  if (search) return { intent: "SEARCH", source: "hasExplicitMarketplaceSearchIntent", durationDays };
  return { intent: "UNKNOWN", source: "none", durationDays };
}

function pct(p: number, t: number): string {
  return t === 0 ? "0.0%" : `${((p / t) * 100).toFixed(1)}%`;
}

function main() {
  const results = CHAT_INTENT_V2_DATASET.map((tc) => {
    const pred = classifyV2(tc.message);
    const intentPass = pred.intent === tc.expectedIntent;
    const daysPass = tc.expectedDurationDays === undefined || pred.durationDays === tc.expectedDurationDays;
    return { ...tc, actual: pred.intent, source: pred.source, intentPass, daysPass, pass: intentPass && daysPass };
  });

  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const intentPassed = results.filter((r) => r.intentPass).length;

  console.log(`\n=== Chat-Intent Eval v2 Report (${total} New Cases) ===`);
  console.log(`V2 Full pass:   ${passed}/${total} (${pct(passed, total)})`);
  console.log(`V2 Intent-only: ${intentPassed}/${total} (${pct(intentPassed, total)})`);

  console.log(`\n--- Breakdown by Category ---`);
  const cats = [...new Set(results.map((r) => r.category))] as EvalV2Category[];
  for (const c of cats) {
    const sub = results.filter((r) => r.category === c);
    const p = sub.filter((r) => r.pass).length;
    console.log(`${c.padEnd(20)}: ${String(p).padStart(2)}/${String(sub.length).padStart(2)} (${pct(p, sub.length).padStart(5)})`);
  }

  console.log(`\n--- Breakdown by Dialect ---`);
  for (const d of ["JO", "GULF", "IQ", "MSA"] as Dialect[]) {
    const sub = results.filter((r) => r.dialect === d);
    const p = sub.filter((r) => r.pass).length;
    console.log(`${d.padEnd(5)}: ${String(p).padStart(2)}/${String(sub.length).padStart(2)} (${pct(p, sub.length).padStart(5)})`);
  }

  console.log(`\n--- Combined v1 (168) + v2 (${total}) ---`);
  const combinedTotal = 168 + total;
  const combinedPassed = 115 + passed;
  console.log(`Combined Full pass: ${combinedPassed}/${combinedTotal} (${pct(combinedPassed, combinedTotal)})`);
}

main();
