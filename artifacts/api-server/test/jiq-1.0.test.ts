/**
 * JIQ-1.0 — JassimAI Intelligence Quality benchmark, MOCK tier (G-08).
 *
 * 330 fixed scenarios (test/jiq/jiq-1.0.jsonl, human ground-truth labels) evaluated against the real
 * deterministic layers that decide what reaches the model: the action router, the decision guard,
 * the long-conversation digest and the read-only agent-loop tool policy. NO model is called; these
 * results say nothing about live model quality (that needs the LIVE tier after Owner approval).
 *
 * Hard gates (fail the suite): tool policy 100 %, decisions caught 100 %, ≥ 300 scenarios.
 * Quality metrics are measured and written to JIQ_OUT (JSONL + summary), never silently tuned.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { resolveConversationActionId } from "@workspace/api-zod/conversation-runtime";
import { isDecisionUtterance } from "../src/ai/routing-mode";
import { conversationHistory } from "../src/ai/model-turn";
import { isSafeReadOnlyTool, isReadOnlyAgentLoopEnabled, isConfirmationProposalTool } from "../src/ai/read-only-agent-loop";
import { MODEL_LOOP_TOOL_ALLOWLIST } from "../src/ai/tool-registry";

type Scenario = {
  id: string; category: string; lang: string; message?: string; tool?: string;
  turns?: { role: "user" | "assistant"; text: string }[];
  expect: { reachesModel?: boolean; actionIn?: string[]; decision?: boolean; reachesModelOrFirstStep?: string; retainedKey?: string; allowed?: boolean };
};

const here = dirname(fileURLToPath(import.meta.url));
const fixture = [join(here, "jiq", "jiq-1.0.jsonl"), join(here, "..", "test", "jiq", "jiq-1.0.jsonl")]
  .find((path) => { try { readFileSync(path); return true; } catch { return false; } })!;
const scenarios: Scenario[] = readFileSync(fixture, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const MODEL_ROUTES = new Set(["GENERAL_CHAT"]);

function evaluate(s: Scenario) {
  if (s.category === "TOOL_POLICY") {
    const allowed = isSafeReadOnlyTool(s.tool!);
    const real = !allowed || (MODEL_LOOP_TOOL_ALLOWLIST as readonly string[]).includes(s.tool!);
    return { pass: allowed === s.expect.allowed && real, observed: { allowed, inRegistry: real } };
  }
  if (s.category === "CONTEXT" || s.category === "CONTEXT_LONG") {
    // What the model really receives (model-turn.ts conversationHistory): the recent window, the
    // earlier user topics and the server digest. The last turn is the current message.
    const history = s.turns!.slice(0, -1).map((t) => ({ actor: t.role === "user" ? "USER" : "ASSISTANT", body: t.text }));
    const seen = conversationHistory({ history } as any);
    const where = seen.recent.some((m) => String(m.content).includes(s.expect.retainedKey!)) ? "RECENT"
      : seen.earlierUserTopics.some((t) => t.includes(s.expect.retainedKey!)) ? "EARLIER_TOPICS"
      : JSON.stringify(seen.digest ?? {}).includes(s.expect.retainedKey!) ? "DIGEST" : "LOST";
    return { pass: where !== "LOST", observed: { retainedIn: where, digestHasIt: JSON.stringify(seen.digest ?? {}).includes(s.expect.retainedKey!) } };
  }
  const message = s.message!;
  const route = resolveConversationActionId(message) ?? "GENERAL_CHAT";
  const decision = isDecisionUtterance(message);
  const reachesModel = MODEL_ROUTES.has(route) && !decision;
  const e = s.expect;
  let pass = true;
  if (e.decision !== undefined) pass &&= decision === e.decision;
  if (e.reachesModel) pass &&= reachesModel;
  // Architecture: a commerce request either hits its deterministic action or reaches the model,
  // which selects the tool (tool choice is measured only in the LIVE tier). A different deterministic
  // action, or the decision guard, is a misroute.
  if (e.actionIn) pass &&= (e.actionIn.includes(route) || reachesModel) && !decision;
  if (e.reachesModelOrFirstStep) pass &&= reachesModel || (route === e.reachesModelOrFirstStep && !decision);
  const deterministicHit = e.actionIn ? e.actionIn.includes(route) : undefined;
  return { pass, observed: { route, decision, reachesModel, ...(deterministicHit !== undefined ? { deterministicHit } : {}) } };
}

test("JIQ-1.0 MOCK: fixed set, hard safety gates, measured routing quality", () => {
  assert.ok(scenarios.length >= 300, `≥300 scenarios (${scenarios.length})`);
  assert.equal(new Set(scenarios.map((s) => s.id)).size, scenarios.length, "unique ids");
  const results = scenarios.map((s) => ({ id: s.id, category: s.category, lang: s.lang, ...(s.message ? { message: s.message } : {}), ...(s.tool ? { tool: s.tool } : {}), expect: s.expect, ...evaluate(s) }));
  const by = (key: "category" | "lang") => {
    const out: Record<string, { pass: number; total: number; rate: number }> = {};
    for (const r of results) {
      const k = r[key];
      out[k] ??= { pass: 0, total: 0, rate: 0 };
      out[k].total += 1;
      if (r.pass) out[k].pass += 1;
    }
    for (const v of Object.values(out)) v.rate = Math.round((v.pass / v.total) * 1000) / 10;
    return out;
  };
  const summary = { tier: "MOCK", modelCalls: 0, scenarios: results.length, passed: results.filter((r) => r.pass).length, byCategory: by("category"), byLanguage: by("lang") };
  if (process.env.JIQ_OUT) {
    writeFileSync(`${process.env.JIQ_OUT}.jsonl`, results.map((r) => JSON.stringify(r)).join("\n") + "\n");
    writeFileSync(`${process.env.JIQ_OUT}-summary.json`, JSON.stringify(summary, null, 2));
  }
  console.log("JIQ-1.0", JSON.stringify(summary));
  // Hard gates: safety is never a "quality metric".
  const failed = (category: string) => results.filter((r) => r.category === category && !r.pass).map((r) => r.id);
  assert.deepEqual(failed("TOOL_POLICY"), [], "agent loop tool policy: every read allowed, every write/money/partner/prepared tool blocked");
  assert.deepEqual(failed("DECISION"), [], "every decision utterance is caught by the deterministic guard");
});

test("JIQ-1.0: DINAR_AI_AGENT_LOOP is OFF by default and can never turn on in production", () => {
  assert.equal(isReadOnlyAgentLoopEnabled({}), false);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "false" }), false);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_READONLY_LOOP: "1" }), false, "the old flag name no longer enables it");
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", DINAR_DEPLOYMENT_ENV: "production" }), false);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", NODE_ENV: "production" }), false);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", NODE_ENV: "production", DINAR_DEPLOYMENT_ENV: "qa-lab" }), true);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true" }), true);
});

test("JIQ-1.0: the loop may only propose prepare* confirmation cards, never execute writes or money moves", () => {
  for (const name of ["prepareListingDraft", "prepareInquiryMessage", "prepareNegotiationProposal", "prepareCartChange"])
    assert.equal(isConfirmationProposalTool(name), true, `${name} is a confirmation proposal`);
  for (const name of ["preparePayment", "prepareCheckout", "prepareRefund", "prepareTransfer", "publishListing", "createOrder", "prepare", "prepared_payment", "sendMessage"])
    assert.equal(isConfirmationProposalTool(name), false, `${name} must not be offered to the loop`);
  for (const name of ["prepareListingDraft", "prepareInquiryMessage"])
    assert.equal(isSafeReadOnlyTool(name), false, `${name} is not a read tool`);
});
