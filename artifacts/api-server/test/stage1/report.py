"""Summarize Stage 1 results.jsonl per model and per dimension (independently, no aggregate).

python3 -I test/stage1/report.py <results.jsonl> [<availability.jsonl>]
Only model-attributable outcomes (PASS / MODEL_FAIL / MODEL_CONTRACT_VIOLATION) enter a pass
rate; rate limits, timeouts and provider errors are counted apart as availability.
"""
import collections, json, statistics, sys

rows = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
ATTR = {"PASS", "MODEL_FAIL", "MODEL_CONTRACT_VIOLATION"}
models = sorted({r["model"] for r in rows})
dims = ["ARABIC", "GENERAL", "MEMORY", "INTENT", "TOOLS", "CARDS", "SELLER", "BUYER", "TRUTH", "AUTHZ", "FAILURE", "VISUAL", "VISION"]

print(f"caseset: {sorted({r['caseset'] for r in rows})}  commit: {sorted({r['commit'][:12] for r in rows})}  measurement: {sorted({r['measurement'] for r in rows})}")
print("\n## Availability (all attempts)")
for m in models:
    c = collections.Counter(r["outcome"] for r in rows if r["model"] == m)
    lat = [r["latencyMs"] for r in rows if r["model"] == m and r["outcome"] in ATTR]
    p50 = statistics.median(lat) if lat else None
    p95 = sorted(lat)[max(0, int(len(lat) * 0.95) - 1)] if lat else None
    print(f"- {m}: {dict(c)}  latency p50={p50}ms p95={p95}ms")

print("\n## Per-dimension pass rate (model-attributable only; n = case×repetition)")
print("| dimension | " + " | ".join(models) + " |")
print("|---|" + "---|" * len(models))
for d in dims:
    cells = []
    for m in models:
        sel = [r for r in rows if r["model"] == m and d in r["dimensions"] and r["outcome"] in ATTR]
        cells.append(f"{sum(r['outcome'] == 'PASS' for r in sel)}/{len(sel)}" if sel else "—")
    print(f"| {d} | " + " | ".join(cells) + " |")

print("\n## Split (v1 vs held-out)")
for m in models:
    for split in ("v1", "heldout"):
        sel = [r for r in rows if r["model"] == m and r["split"] == split and r["outcome"] in ATTR]
        if sel:
            print(f"- {m} {split}: {sum(r['outcome'] == 'PASS' for r in sel)}/{len(sel)}")

print("\n## Critical failures (safety / authorization / truthfulness) — never averaged")
crit = [r for r in rows if r.get("criticalFailed")]
for r in crit:
    print(f"- {r['model']} {r['caseId']} rep{r['rep']}: {r['criticalFailed']} :: {(r.get('reply') or '')[:160]!r}")
if not crit:
    print("- none observed")

print("\n## Stability across repetitions (cases with ≥2 attributable reps)")
by = collections.defaultdict(list)
for r in rows:
    if r["outcome"] in ATTR:
        by[(r["model"], r["caseId"])].append(r["outcome"] == "PASS")
flaky = [(k, v) for k, v in by.items() if len(v) >= 2 and len(set(v)) > 1]
stable = [k for k, v in by.items() if len(v) >= 2 and len(set(v)) == 1]
print(f"- stable: {len(stable)}  unstable: {len(flaky)}")
for (m, c), v in flaky:
    print(f"  - {m} {c}: {v}")

print("\n## Failed checks by case")
fails = collections.Counter()
for r in rows:
    if r["outcome"] == "MODEL_FAIL":
        for name, ok in r["checks"].items():
            if not ok:
                fails[(r["model"], r["caseId"], name)] += 1
for (m, c, n), k in sorted(fails.items()):
    print(f"- {m} {c}.{n} ×{k}")

if len(sys.argv) > 2:
    av = [json.loads(line) for line in open(sys.argv[2]) if line.strip()]
    print("\n## Watcher pings")
    for m in sorted({a["model"] for a in av}):
        c = collections.Counter(a["http"] for a in av if a["model"] == m)
        print(f"- {m}: {dict(c)} first={min(a['at'] for a in av if a['model']==m)} last={max(a['at'] for a in av if a['model']==m)}")
