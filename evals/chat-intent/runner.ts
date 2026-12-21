/**
 * Chat-intent evaluation runner.
 * Imports the app's EXISTING deterministic intent/parsing functions directly
 * (read-only, zero edits, zero model API calls, zero DB calls).
 */
import { writeFileSync } from "node:fs";
import { CHAT_INTENT_DATASET, type Dialect, type EvalIntent, type IntentTestCase } from "./dataset.ts";
import {
  addToCartIntent,
  authIntentMode,
  backIntent,
  promotionIntent,
  recommendationIntent,
  surfaceIntent,
} from "../../artifacts/api-server/src/ai/intent.ts";
import { hasExplicitMarketplaceSearchIntent } from "../../artifacts/api-server/src/ai/marketplace-intent.ts";
import {
  contextText,
  priceEdit,
  quoteRequest,
  statusQuestion,
} from "../../artifacts/api-server/src/ai/context-intent.ts";
import { isAiUsageQuestion } from "../../artifacts/api-server/src/ai/usage-intent.ts";
import {
  adsCampaignAction,
  adsDaysIn,
} from "../../artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts";
import {
  normalizeMarketplaceText,
  parseNumericMentions,
} from "../../artifacts/api-server/src/ai/arabic-normalization.ts";

// Mirrors the existing CANCEL regex in artifacts/api-server/src/ai/draft-actions.ts (line 45)
// without importing the DB-coupled module.
const DRAFT_CANCEL_RE = /^(?:لا|كلا|الغاء|الغ|الغي|تراجع|لا تنشر)$/u;

// Mirrors the existing bare city extraction heuristic for reporting entity extraction coverage.
function extractCityHeuristic(message: string): string | undefined {
  const norm = normalizeMarketplaceText(message);
  const match = norm.match(/(?:^|\s)(?:في|بمدينة|مدينة)\s+([\p{L}]+)(?:\s|$)/u);
  return match?.[1];
}

interface Prediction {
  intent: EvalIntent | "UNKNOWN";
  source: string;
  price?: number;
  city?: string;
  durationDays?: number;
  rawSignals: string[];
}

function classifyWithExistingFunctions(message: string): Prediction {
  const signals: string[] = [];
  const norm = normalizeMarketplaceText(message);
  const ctx = contextText(message);

  // Extract entities using existing deterministic parsers
  const mentions = parseNumericMentions(norm);
  const priceMention =
    mentions.find((m) => m.kind === "PRICE") ??
    mentions.find((m) => m.kind === "GENERAL" && m.value >= 10);
  const edit = priceEdit(message);
  const price = edit?.amount ?? priceMention?.value;
  const durationDays = adsDaysIn(message) ?? undefined;
  const city = extractCityHeuristic(message);

  // Collect all signals fired by existing app functions
  const surface = surfaceIntent(message);
  const auth = authIntentMode(message);
  const promo = promotionIntent(message);
  const ads = adsCampaignAction(message);
  const status = statusQuestion(message);
  const rec = recommendationIntent(message);
  const cart = addToCartIntent(message);
  const back = backIntent(message);
  const usage = isAiUsageQuestion(message);
  const quote = quoteRequest(message);
  const search = hasExplicitMarketplaceSearchIntent(message);
  const draftCancelExact = DRAFT_CANCEL_RE.test(ctx);

  if (surface) signals.push(`surface:${surface}`);
  if (auth) signals.push(`auth:${auth}`);
  if (promo) signals.push(`promo:${promo.kind}`);
  if (ads) signals.push(`ads:${ads.kind}`);
  if (status) signals.push(`status:${status.subject}`);
  if (rec) signals.push("rec");
  if (cart) signals.push("cart");
  if (back) signals.push("back");
  if (usage) signals.push("usage");
  if (quote) signals.push("quote");
  if (edit) signals.push(`priceEdit:${edit.amount ?? "dir"}`);
  if (search) signals.push("search");
  if (draftCancelExact) signals.push("draftCancel");

  // Priority order mirroring DINAR's deterministic routing chain
  const pick = (intent: EvalIntent | "UNKNOWN", source: string): Prediction => ({
    intent,
    source,
    ...(price !== undefined ? { price } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(durationDays !== undefined ? { durationDays } : {}),
    rawSignals: signals,
  });

  if (back) return pick("BACK", "intent.backIntent");
  if (surface === "LOGOUT" || surface === "AUTH" || auth) return pick("AUTH", "intent.authIntentMode/surfaceIntent");
  if (surface === "CHECKOUT") return pick("CHECKOUT", "intent.surfaceIntent");
  if (surface === "CART" || cart) return pick("CART", "intent.addToCartIntent/surfaceIntent");
  if (surface === "POLICIES") return pick("POLICY", "intent.surfaceIntent");
  if (surface === "ORDERS" || status?.subject === "ORDER") return pick("ORDER_STATUS", "intent.surfaceIntent/statusQuestion");
  if (usage) return pick("PLAN_QUESTION", "usage-intent.isAiUsageQuestion");
  if (draftCancelExact) return pick("CANCEL_DRAFT", "draft-actions.CANCEL");
  if (promo?.kind === "ACTION" || promo?.kind === "EXPLAIN" || promo?.kind === "ADVICE") {
    return pick("PROMOTE_AD", `intent.promotionIntent:${promo.kind}`);
  }
  if (ads && ads.kind !== "CONFIRM_STOP" && ads.kind !== "CANCEL_STOP") {
    return pick("PROMOTE_AD", `ads-conversation-intent:${ads.kind}`);
  }
  if (status?.subject === "OFFER") return pick("DEAL", "context-intent.statusQuestion:OFFER");
  if (quote) return pick("ASK_PRICE", "context-intent.quoteRequest");
  if (edit) return pick("EDIT_LISTING", "context-intent.priceEdit");
  if (surface === "SELL") return pick("SELL_DRAFT", "intent.surfaceIntent:SELL");
  if (rec) return pick("RECOMMENDATION", "intent.recommendationIntent");
  if (search) return pick("SEARCH", "marketplace-intent.hasExplicitMarketplaceSearchIntent");

  // Surface-free fallback: if pure price mention exists (e.g. "450 ألف دينار"), classify as UNKNOWN intent
  // while still evaluating extracted entities accurately.
  return pick("UNKNOWN", "none");
}

export interface EvalResultRow {
  id: string;
  dialect: Dialect;
  message: string;
  expectedIntent: EvalIntent;
  actualIntent: EvalIntent | "UNKNOWN";
  intentPass: boolean;
  entityPass: boolean;
  pass: boolean;
  knownFailure: boolean;
  source: string;
  entityIssues: string[];
  rawSignals: string[];
  notes?: string;
}

function evaluateCase(tc: IntentTestCase): EvalResultRow {
  const pred = classifyWithExistingFunctions(tc.message);
  const intentPass = pred.intent === tc.expectedIntent;
  const entityIssues: string[] = [];

  if (tc.expectedEntities?.price !== undefined && pred.price !== tc.expectedEntities.price) {
    entityIssues.push(`price: expected=${tc.expectedEntities.price} actual=${pred.price ?? "none"}`);
  }
  if (tc.expectedEntities?.durationDays !== undefined && pred.durationDays !== tc.expectedEntities.durationDays) {
    entityIssues.push(`days: expected=${tc.expectedEntities.durationDays} actual=${pred.durationDays ?? "none"}`);
  }
  if (tc.expectedEntities?.city !== undefined) {
    const expCity = normalizeMarketplaceText(tc.expectedEntities.city);
    const actCity = pred.city ? normalizeMarketplaceText(pred.city) : undefined;
    if (actCity !== expCity) {
      entityIssues.push(`city: expected=${expCity} actual=${actCity ?? "none"}`);
    }
  }

  const entityPass = entityIssues.length === 0;
  return {
    id: tc.id,
    dialect: tc.dialect,
    message: tc.message,
    expectedIntent: tc.expectedIntent,
    actualIntent: pred.intent,
    intentPass,
    entityPass,
    pass: intentPass && entityPass,
    knownFailure: Boolean(tc.knownFailure),
    source: pred.source,
    entityIssues,
    rawSignals: pred.rawSignals,
    notes: tc.notes,
  };
}

function pct(passed: number, total: number): string {
  return total === 0 ? "0.0%" : `${((passed / total) * 100).toFixed(1)}%`;
}

function main() {
  const rows = CHAT_INTENT_DATASET.map(evaluateCase);
  const total = rows.length;
  const intentPassed = rows.filter((r) => r.intentPass).length;
  const entityCases = rows.filter((r) => CHAT_INTENT_DATASET.find((c) => c.id === r.id)?.expectedEntities);
  const entityPassed = entityCases.filter((r) => r.entityPass).length;
  const fullPassed = rows.filter((r) => r.pass).length;

  console.log(`\n=== DINAR / Jassim Chat-Intent Eval Report ===`);
  console.log(`Total cases:        ${total}`);
  console.log(`Full pass (I+E):    ${fullPassed}/${total} (${pct(fullPassed, total)})`);
  console.log(`Intent-only pass:   ${intentPassed}/${total} (${pct(intentPassed, total)})`);
  console.log(`Entity-only pass:   ${entityPassed}/${entityCases.length} (${pct(entityPassed, entityCases.length)})\n`);

  console.log(`--- Known Failures Check ---`);
  for (const r of rows.filter((x) => x.knownFailure)) {
    const status = r.pass ? "PASS" : "FAIL";
    const detail = [
      !r.intentPass ? `intent=${r.actualIntent} (exp ${r.expectedIntent})` : null,
      ...r.entityIssues,
    ]
      .filter(Boolean)
      .join("; ");
    console.log(`[${status}] ${r.id} | "${r.message}" | src=${r.source} | signals=[${r.rawSignals.join(",")}]${detail ? ` | ${detail}` : ""}`);
  }

  console.log(`\n--- Breakdown by Dialect ---`);
  for (const d of ["JO", "GULF", "IQ", "MSA"] as Dialect[]) {
    const sub = rows.filter((r) => r.dialect === d);
    const p = sub.filter((r) => r.pass).length;
    const ip = sub.filter((r) => r.intentPass).length;
    console.log(`${d.padEnd(5)}: full ${String(p).padStart(2)}/${sub.length} (${pct(p, sub.length).padStart(5)}) | intent ${String(ip).padStart(2)}/${sub.length} (${pct(ip, sub.length).padStart(5)})`);
  }

  console.log(`\n--- Breakdown by Expected Intent ---`);
  const intents = [...new Set(rows.map((r) => r.expectedIntent))];
  for (const intent of intents) {
    const sub = rows.filter((r) => r.expectedIntent === intent);
    const ip = sub.filter((r) => r.intentPass).length;
    console.log(`${intent.padEnd(15)}: ${String(ip).padStart(2)}/${String(sub.length).padStart(2)} (${pct(ip, sub.length).padStart(5)})`);
  }

  console.log(`\n--- Pass / Fail Table (All ${total} Cases) ---`);
  console.log(`ID     | DL   | ST   | EXPECTED       | ACTUAL         | MESSAGE | ISSUES`);
  console.log(`-------|------|------|----------------|----------------|---------|-------`);
  for (const r of rows) {
    const st = r.pass ? "PASS" : r.intentPass ? "ENT!" : "FAIL";
    const issues = r.entityIssues.join("; ");
    console.log(
      `${r.id.padEnd(6)} | ${r.dialect.padEnd(4)} | ${st.padEnd(4)} | ${r.expectedIntent.padEnd(14)} | ${r.actualIntent.padEnd(14)} | ${r.message} | ${issues}`,
    );
  }

  const outArg = process.argv.find((a) => a.startsWith("--json="));
  if (outArg) {
    const outPath = outArg.slice("--json=".length);
    writeFileSync(
      outPath,
      JSON.stringify(
        {
          summary: {
            total,
            fullPassed,
            fullPassRate: Number(((fullPassed / total) * 100).toFixed(2)),
            intentPassed,
            intentPassRate: Number(((intentPassed / total) * 100).toFixed(2)),
            entityTotal: entityCases.length,
            entityPassed,
            entityPassRate: Number(((entityPassed / entityCases.length) * 100).toFixed(2)),
          },
          rows,
        },
        null,
        2,
      ),
      "utf8",
    );
    console.log(`\nWrote JSON report to ${outPath}`);
  }
}

main();
