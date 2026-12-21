/**
 * Intent Router v2 evaluation runner.
 * Runs ALL 318 cases (168 v1 + 150 v2) through src/v2-lab/intent/routeIntentV2
 * and compares every single case against the baseline existing functions.
 *
 * Zero edits to existing files, zero model calls, zero DB calls.
 * Skips TIME_LISTING_EDIT (20) and PHOTOS_VISUAL (16) because another agent owns those.
 */
import { writeFileSync } from "node:fs";
import { CHAT_INTENT_DATASET, type Dialect } from "./dataset.ts";
import { CHAT_INTENT_V2_DATASET, type EvalV2Category } from "./dataset-v2.ts";
import { routeIntentV2 } from "../../src/v2-lab/intent/index.ts";
import { normalizeMarketplaceText } from "../../artifacts/api-server/src/ai/arabic-normalization.ts";

const SKIPPED_CATEGORIES = new Set<EvalV2Category>(["TIME_LISTING_EDIT", "PHOTOS_VISUAL"]);

interface Row {
  id: string;
  suite: "v1" | "v2";
  category: string;
  dialect: Dialect;
  message: string;
  expectedIntent: string;
  baseIntent: string;
  v2Intent: string;
  basePass: boolean;
  v2Pass: boolean;
  skipped: boolean;
  regressed: boolean;
  fixed: boolean;
  source: string;
  correctionRule?: string;
  entityIssues: string[];
}

function pct(p: number, t: number): string {
  return t === 0 ? "0.0%" : `${((p / t) * 100).toFixed(1)}%`;
}

function main() {
  const rows: Row[] = [];

  // ── v1 (168 cases) ──────────────────────────────────────────────────────────
  for (const tc of CHAT_INTENT_DATASET) {
    const decision = routeIntentV2(tc.message);
    const entityIssues: string[] = [];

    if (tc.expectedEntities?.price !== undefined && decision.price !== tc.expectedEntities.price) {
      entityIssues.push(`price: exp=${tc.expectedEntities.price} act=${decision.price ?? "none"}`);
    }
    if (tc.expectedEntities?.durationDays !== undefined && decision.durationDays !== tc.expectedEntities.durationDays) {
      entityIssues.push(`days: exp=${tc.expectedEntities.durationDays} act=${decision.durationDays ?? "none"}`);
    }
    if (tc.expectedEntities?.city !== undefined) {
      const expCity = normalizeMarketplaceText(tc.expectedEntities.city);
      const actCity = decision.city ? normalizeMarketplaceText(decision.city) : undefined;
      if (actCity !== expCity) {
        entityIssues.push(`city: exp=${expCity} act=${actCity ?? "none"}`);
      }
    }

    const entityOk = entityIssues.length === 0;
    const basePass = decision.baseIntent === tc.expectedIntent && entityOk;
    const v2Pass = decision.intent === tc.expectedIntent && entityOk;

    rows.push({
      id: tc.id,
      suite: "v1",
      category: tc.expectedIntent,
      dialect: tc.dialect,
      message: tc.message,
      expectedIntent: tc.expectedIntent,
      baseIntent: decision.baseIntent,
      v2Intent: decision.intent,
      basePass,
      v2Pass,
      skipped: false,
      regressed: basePass && !v2Pass,
      fixed: !basePass && v2Pass,
      source: decision.source,
      correctionRule: decision.correctionRule,
      entityIssues,
    });
  }

  // ── v2 (150 cases) ──────────────────────────────────────────────────────────
  for (const tc of CHAT_INTENT_V2_DATASET) {
    const skipped = SKIPPED_CATEGORIES.has(tc.category);
    const decision = routeIntentV2(
      tc.message,
      tc.category === "MULTI_TURN_FOLLOWUP" ? { hasVisibleResults: true, previousIntent: "SEARCH" } : {},
      { enableFollowupRef: tc.category === "MULTI_TURN_FOLLOWUP" },
    );
    const entityIssues: string[] = [];
    if (tc.expectedDurationDays !== undefined && decision.durationDays !== tc.expectedDurationDays) {
      entityIssues.push(`days: exp=${tc.expectedDurationDays} act=${decision.durationDays ?? "none"}`);
    }
    const entityOk = entityIssues.length === 0;
    // Mirror runner-v2 baseline intent (followupRef / SELL handling)
    let baseIntent = decision.baseIntent;
    if (baseIntent === "SELL_DRAFT" && tc.expectedIntent !== "SELL_DRAFT") baseIntent = "UNKNOWN";
    if (decision.rawSignals.includes("followupRef") && tc.category === "MULTI_TURN_FOLLOWUP" && baseIntent !== "BACK" && baseIntent !== "PLAN_QUESTION" && baseIntent !== "PROMOTE_AD" && baseIntent !== "DEAL") {
      baseIntent = "FOLLOWUP_REF";
    }
    const basePass = baseIntent === tc.expectedIntent && entityOk;
    const v2Pass = decision.intent === tc.expectedIntent && entityOk;

    rows.push({
      id: tc.id,
      suite: "v2",
      category: tc.category,
      dialect: tc.dialect,
      message: tc.message,
      expectedIntent: tc.expectedIntent,
      baseIntent,
      v2Intent: decision.intent,
      basePass,
      v2Pass,
      skipped,
      regressed: !skipped && basePass && !v2Pass,
      fixed: !skipped && !basePass && v2Pass,
      source: decision.source,
      correctionRule: decision.correctionRule,
      entityIssues,
    });
  }

  const totalAll = rows.length;
  const skippedRows = rows.filter((r) => r.skipped);
  const activeRows = rows.filter((r) => !r.skipped);
  const v1Rows = rows.filter((r) => r.suite === "v1");
  const v2ActiveRows = rows.filter((r) => r.suite === "v2" && !r.skipped);

  const baseAllPass = rows.filter((r) => r.basePass).length;
  const v2AllPass = rows.filter((r) => r.v2Pass).length;
  const baseActivePass = activeRows.filter((r) => r.basePass).length;
  const v2ActivePass = activeRows.filter((r) => r.v2Pass).length;
  const regressions = rows.filter((r) => r.regressed);
  const remainingFails = activeRows.filter((r) => !r.v2Pass);

  console.log(`\n=== Intent Router v2 Eval Report (ALL ${totalAll} Cases) ===`);
  console.log(`ALL 318 cases:       before ${baseAllPass}/${totalAll} (${pct(baseAllPass, totalAll)}) -> after ${v2AllPass}/${totalAll} (${pct(v2AllPass, totalAll)})`);
  console.log(`In-scope (${activeRows.length}):      before ${baseActivePass}/${activeRows.length} (${pct(baseActivePass, activeRows.length)}) -> after ${v2ActivePass}/${activeRows.length} (${pct(v2ActivePass, activeRows.length)})`);
  console.log(`Skipped (other agent): ${skippedRows.length} cases (TIME_LISTING_EDIT=20, PHOTOS_VISUAL=16)`);
  console.log(`v1 (168 cases):      before ${v1Rows.filter((r) => r.basePass).length}/168 (${pct(v1Rows.filter((r) => r.basePass).length, 168)}) -> after ${v1Rows.filter((r) => r.v2Pass).length}/168 (${pct(v1Rows.filter((r) => r.v2Pass).length, 168)})`);
  console.log(`v2 in-scope (${v2ActiveRows.length}):  before ${v2ActiveRows.filter((r) => r.basePass).length}/${v2ActiveRows.length} (${pct(v2ActiveRows.filter((r) => r.basePass).length, v2ActiveRows.length)}) -> after ${v2ActiveRows.filter((r) => r.v2Pass).length}/${v2ActiveRows.length} (${pct(v2ActiveRows.filter((r) => r.v2Pass).length, v2ActiveRows.length)})`);
  console.log(`Fixed:               ${rows.filter((r) => r.fixed).length}`);
  console.log(`Regressions:         ${regressions.length}`);
  console.log(`Remaining failures:  ${remainingFails.length}`);

  console.log(`\n--- Breakdown by Dialect (In-Scope ${activeRows.length}) ---`);
  for (const d of ["JO", "GULF", "IQ", "MSA"] as Dialect[]) {
    const sub = activeRows.filter((r) => r.dialect === d);
    const b = sub.filter((r) => r.basePass).length;
    const a = sub.filter((r) => r.v2Pass).length;
    console.log(`${d.padEnd(5)}: ${String(b).padStart(2)}/${sub.length} (${pct(b, sub.length).padStart(5)}) -> ${String(a).padStart(2)}/${sub.length} (${pct(a, sub.length).padStart(5)})`);
  }

  console.log(`\n--- Breakdown by Category (All 318) ---`);
  const cats = [...new Set(rows.map((r) => `${r.suite}:${r.category}`))];
  for (const key of cats) {
    const sub = rows.filter((r) => `${r.suite}:${r.category}` === key);
    const b = sub.filter((r) => r.basePass).length;
    const a = sub.filter((r) => r.v2Pass).length;
    const tag = sub[0]?.skipped ? " [SKIPPED]" : "";
    console.log(`${key.padEnd(24)}: ${String(b).padStart(2)}/${String(sub.length).padStart(2)} (${pct(b, sub.length).padStart(5)}) -> ${String(a).padStart(2)}/${String(sub.length).padStart(2)} (${pct(a, sub.length).padStart(5)})${tag}`);
  }

  if (regressions.length > 0) {
    console.log(`\n--- REGRESSIONS (${regressions.length}) ---`);
    for (const r of regressions) {
      console.log(`[REG] ${r.id} | ${r.dialect} | exp=${r.expectedIntent} base=${r.baseIntent} v2=${r.v2Intent} | src=${r.source} rule=${r.correctionRule} | ${r.message}`);
    }
  }

  if (remainingFails.length > 0) {
    console.log(`\n--- REMAINING IN-SCOPE FAILURES (${remainingFails.length}) ---`);
    for (const r of remainingFails) {
      console.log(`[FAIL] ${r.id} | ${r.category} | ${r.dialect} | exp=${r.expectedIntent} base=${r.baseIntent} v2=${r.v2Intent} | src=${r.source} | ${r.message}${r.entityIssues.length ? ` | ${r.entityIssues.join("; ")}` : ""}`);
    }
  }

  const outArg = process.argv.find((a) => a.startsWith("--json="));
  if (outArg) {
    writeFileSync(outArg.slice("--json=".length), JSON.stringify({ rows }, null, 2), "utf8");
  }

  if (regressions.length > 0) {
    process.exitCode = 1;
  }
}

main();
