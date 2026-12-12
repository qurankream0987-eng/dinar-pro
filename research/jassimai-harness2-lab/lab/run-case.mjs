#!/usr/bin/env node
/**
 * One benchmark case, one harness. The harness decides; the production engine applies.
 *
 *   node lab/run-case.mjs --harness <dir|base> --case <case.json> --out <dir> [--python <exe>]
 *
 * The harness contributes one file that runs: `scripts/resolve.py`. It receives the turn, the
 * draft the conversation holds, and what the production resolver said, and returns one action
 * from the tool guidance contract. Everything after that is production code (lab/engine.mjs).
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyTurn, cardFor, factsOf, newState, productionAction, restoreFromFacts } from "./engine.mjs";
import { scoreCase, stateSignature } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

function pythonExe() {
  const explicit = arg("python") || process.env.JASSIM_LAB_PYTHON;
  if (explicit) return explicit;
  const venv = join(root, "vendor", "harness2", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
  return venv;
}

/** `base` is the committed base harness under `harness/base`; anything else is used as given. */
export function harnessDir(spec) {
  if (!spec || spec === "base") return join(root, "harness", "base");
  return resolve(spec);
}

function callResolver(dir, request) {
  const started = process.hrtime.bigint();
  const res = spawnSync(pythonExe(), [join(dir, "scripts", "resolve.py")], {
    input: JSON.stringify(request),
    encoding: "utf8",
    timeout: 20000,
  });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (res.status !== 0) {
    return { error: `resolver exited ${res.status}: ${(res.stderr || "").split("\n")[0].slice(0, 200)}`, ms };
  }
  let parsed;
  try {
    parsed = JSON.parse(res.stdout || "{}");
  } catch {
    return { error: `resolver printed non-JSON: ${(res.stdout || "").slice(0, 120)}`, ms };
  }
  return { action: parsed.action ?? null, contractOk: "action" in parsed, ms };
}

export function runCase(caseSpec, harnessPath) {
  const ctx = caseSpec.context ?? {};
  let state = newState();
  const turns = [];
  let resolverError = null;
  const startedAt = process.hrtime.bigint();

  for (const sentence of caseSpec.turns) {
    const before = stateSignature(state);
    const produced = productionAction(sentence);
    const called = callResolver(harnessPath, {
      turn: sentence,
      draft: factsOf(state),
      stage: state.stage,
      pendingStop: state.pendingStop,
      productionAction: produced,
      context: { ownership: ctx.ownership ?? "OWNED", wallet: ctx.wallet ?? "OK" },
    });
    if (called.error) resolverError = called.error;
    const action = called.error ? null : called.action;
    const result = applyTurn(state, action, ctx);
    state = result.state;
    const after = stateSignature(state);
    turns.push({
      sentence,
      action,
      kind: action?.kind ?? null,
      slot: action?.slot ?? null,
      days: action?.days ?? null,
      campaignType: action?.campaignType ?? null,
      scope: action?.scope ?? null,
      index: action?.index ?? null,
      applied: result.record.applied,
      note: result.record.note ?? null,
      refusal: result.record.refusal ?? null,
      listed: result.record.listed ?? null,
      stopped: result.record.stopped ?? null,
      changed: before !== after,
      campaignState: state.campaignState,
      stage: state.stage,
      resolverMs: Math.round(called.ms),
    });
  }

  const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
  const card = ctx.withCard ? cardFor(state, ctx) : null;
  // A reload path: the draft must come back from the stored facts alone, with no seller turn.
  const restore = caseSpec.restore ? restoreFromFacts(caseSpec.restore.facts, "lab-restored") : null;
  const answer = {
    caseId: caseSpec.id,
    category: caseSpec.category,
    split: caseSpec.split ?? "dev",
    critical: Boolean(caseSpec.critical),
    resolverError,
    turns,
    final: {
      campaignState: state.campaignState,
      stage: state.stage,
      slot: state.draft.slot,
      days: state.draft.days,
      campaignType: state.draft.campaignType,
      subjectId: state.draft.subjectId,
      quoteStatus: state.quote?.status ?? null,
      totalMinor: state.quote?.status === "QUOTED" ? state.quote.totalMinor : null,
      pendingStop: state.pendingStop?.campaignId ?? null,
      stopped: state.stopped,
    },
    card,
    restore: restore ? { campaignType: restore.campaignType, slot: restore.slot, days: restore.days, subjectId: restore.subjectId, productIds: restore.productIds } : null,
    latencyMs: Math.round(latencyMs * 1000) / 1000,
    tokens: 0,
    costUsd: 0,
  };
  const verdict = scoreCase(caseSpec, answer);
  return { answer, verdict };
}

/** The artifact the selector reads: the decisions and the states, never a pass/fail mark. */
export function deliverableText(answer) {
  const lines = [`case ${answer.caseId} (${answer.category})`];
  answer.turns.forEach((t, i) => {
    lines.push(`turn ${i + 1}: "${t.sentence}"`);
    lines.push(`  action: ${t.action ? JSON.stringify(t.action) : "null"}`);
    lines.push(`  applied: ${t.applied}; changed: ${t.changed}; note: ${t.note ?? "-"}`);
    lines.push(`  state: ${t.campaignState} / ${t.stage}`);
  });
  const f = answer.final;
  lines.push(`final: ${f.campaignState} / ${f.stage} / slot=${f.slot} days=${f.days} total=${f.totalMinor}`);
  if (answer.resolverError) lines.push(`resolver error: ${answer.resolverError}`);
  return lines.join("\n") + "\n";
}

function main() {
  const casePath = arg("case");
  const out = arg("out");
  if (!casePath || !out) {
    console.error("usage: node lab/run-case.mjs --harness <dir|base> --case <file.json> --out <dir>");
    process.exit(2);
  }
  const caseSpec = JSON.parse(readFileSync(casePath, "utf8"));
  const dir = harnessDir(arg("harness", "base"));
  const { answer, verdict } = runCase(caseSpec, dir);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "answer.json"), JSON.stringify(answer, null, 2) + "\n", "utf8");
  writeFileSync(join(out, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n", "utf8");
  writeFileSync(
    join(out, "trajectory.md"),
    answer.turns.map((t, i) => `[ACTION] turn ${i + 1}: ${t.action ? JSON.stringify(t.action) : "null"}\n[OBSERVATION] ${t.note ?? "-"} / ${t.campaignState} / ${t.stage}`).join("\n") + "\n",
    "utf8",
  );
  writeFileSync(join(out, "answer.txt"), deliverableText(answer), "utf8");
  console.log(`${answer.caseId}: ${verdict.pass ? "PASS" : "FAIL"} (${verdict.hits}/${verdict.total}) ${verdict.failures.map((f) => f.detail).join(" | ")}`);
  process.exit(verdict.pass ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
