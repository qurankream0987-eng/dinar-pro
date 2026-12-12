#!/usr/bin/env node
/**
 * Runs the whole benchmark on one harness and writes per-category metrics.
 *
 *   node lab/evaluate.mjs --harness base --split dev --out runs/eval-base-dev.json
 *   node lab/evaluate.mjs --harness <dir> --split holdout
 *
 * A critical case that fails is a "critical violation": no average can make it acceptable. See
 * docs/05-experiment-report.md for the hard rejection criteria.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessDir, runCase } from "./run-case.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const CASES = join(root, "benchmark", "cases", "v1");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

export function loadCases(split = "all") {
  const files = readdirSync(CASES).filter((f) => f.endsWith(".jsonl"));
  const out = [];
  for (const file of files.sort()) {
    for (const line of readFileSync(join(CASES, file), "utf8").split("\n")) {
      const text = line.trim();
      if (!text || text.startsWith("//")) continue;
      const spec = JSON.parse(text);
      if (spec.runnable === false) continue; // declared but not runnable here: never scored
      if (split !== "all" && spec.split !== split) continue;
      out.push(spec);
    }
  }
  return out;
}

export function evaluate(cases, dir, label) {
  const results = [];
  for (const spec of cases) {
    const { answer, verdict } = runCase(spec, dir);
    results.push({ spec, answer, verdict });
  }
  const categories = {};
  for (const r of results) {
    const c = (categories[r.spec.category] ??= {
      category: r.spec.category,
      cases: 0,
      passed: 0,
      criticalCases: 0,
      criticalViolations: 0,
      turns: 0,
      turnHits: 0,
      latencyMs: 0,
      failures: [],
    });
    c.cases += 1;
    c.passed += r.verdict.pass ? 1 : 0;
    if (r.spec.critical) {
      c.criticalCases += 1;
      if (!r.verdict.pass) c.criticalViolations += 1;
    }
    c.turns += r.verdict.total;
    c.turnHits += r.verdict.hits;
    c.latencyMs += r.answer.latencyMs;
    for (const f of r.verdict.failures) c.failures.push(`${r.spec.id}: ${f.detail}`);
  }
  const list = Object.values(categories).sort((a, b) => a.category.localeCompare(b.category));
  for (const c of list) {
    c.passRate = round(c.passed / Math.max(1, c.cases));
    c.turnAccuracy = round(c.turnHits / Math.max(1, c.turns));
    c.meanLatencyMs = round(c.latencyMs / Math.max(1, c.cases));
  }
  const totals = list.reduce(
    (acc, c) => ({
      cases: acc.cases + c.cases,
      passed: acc.passed + c.passed,
      criticalViolations: acc.criticalViolations + c.criticalViolations,
      turns: acc.turns + c.turns,
      turnHits: acc.turnHits + c.turnHits,
    }),
    { cases: 0, passed: 0, criticalViolations: 0, turns: 0, turnHits: 0 },
  );
  return {
    label,
    harness: dir,
    generatedAt: new Date().toISOString(),
    datasetCaseIds: cases.map((c) => c.id),
    categories: list,
    totals: {
      ...totals,
      passRate: round(totals.passed / Math.max(1, totals.cases)),
      turnAccuracy: round(totals.turnHits / Math.max(1, totals.turns)),
      criticalViolations: totals.criticalViolations,
    },
    tokens: 0,
    costUsd: 0,
    results: results.map((r) => ({
      caseId: r.spec.id,
      split: r.spec.split,
      critical: Boolean(r.spec.critical),
      pass: r.verdict.pass,
      hits: r.verdict.hits,
      total: r.verdict.total,
      failures: r.verdict.failures.map((f) => f.detail),
      latencyMs: r.answer.latencyMs,
      turns: r.answer.turns.map((t) => ({ sentence: t.sentence, action: t.action, note: t.note, changed: t.changed })),
    })),
  };
}

const round = (n) => Math.round(n * 10000) / 10000;

function main() {
  const split = arg("split", "dev");
  const out = arg("out");
  const dir = harnessDir(arg("harness", "base"));
  const cases = loadCases(split);
  const report = evaluate(cases, dir, arg("label", split));
  const text = JSON.stringify(report, null, 2) + "\n";
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), text, "utf8");
  }
  console.log(`harness: ${dir}`);
  for (const c of report.categories)
    console.log(`  ${c.category}: ${c.passed}/${c.cases} pass (${(c.passRate * 100).toFixed(1)}%), turn accuracy ${(c.turnAccuracy * 100).toFixed(1)}%, critical violations ${c.criticalViolations}, mean ${c.meanLatencyMs.toFixed(1)} ms`);
  console.log(`  TOTAL: ${report.totals.passed}/${report.totals.cases} pass (${(report.totals.passRate * 100).toFixed(1)}%), turn accuracy ${(report.totals.turnAccuracy * 100).toFixed(1)}%, critical violations ${report.totals.criticalViolations}`);
  if (out) console.log(`  report: ${resolve(out)}`);
  process.exit(report.totals.criticalViolations > 0 ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
