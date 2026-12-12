# Deliverable 9 — Handoff

## Branch

| item | value |
|---|---|
| branch | `research/jassimai-harness2-lab` |
| base commit | `9a2cae78ebedbdec01379fc71033949000eeb0ab` (`freebuff/jassimai-1.0-build`, inspected head) |
| lab commit | `710b7af0eb46fd88d7c09c64ebe94417bbee270d` |
| commit that carries this document | `git log -1 --format=%H --research/jassimai-harness2-lab/docs/07-handoff.md` |
| pushed head | `git ls-remote --heads origin research/jassimai-harness2-lab` (a document cannot record its own commit id) |
| worktree | `harness-lab/`, a separate git worktree of the same repository |
| merged | **no** |
| deployed | **no** |
| production change | **none**: `git status` before the commit showed only `research/` |
| existing branches | untouched: `freebuff/jassimai-1.0-build` (`9a2cae7`), `freebuff/jassim-connect-universal` (`d970467`, the other agent's active checkout) |

The other checkout (`dinar-v1/`) has uncommitted work in progress from another agent. This lab
neither reads nor writes it: the worktree was created from `9a2cae7` and every command ran inside
`harness-lab/`.

## File changes

| path | kind | what it is |
|---|---|---|
| `README.md` | new | what the lab is, how to run it, how to remove it |
| `.gitignore` | new | keeps `vendor/`, `.venv/`, `__pycache__`, `.lab-build/`, `runs/executions/` out of git |
| `docs/01..07` | new | the seven written deliverables |
| `benchmark/cases/v1/cases.jsonl` | new | 42 runnable cases, dev and holdout |
| `benchmark/cases/v1/category-e-not-runnable.jsonl` | new | 6 declared Category E cases, excluded from scoring |
| `harness/base/**` | new | the baseline harness: six files across the eight components |
| `harness/candidates/round1-{base,inv1,dom1,agg1}/**` | new | the four harnesses the round produced, as evidence |
| `lab/engine.mjs` | new | imports the real JassimAI modules; the service-layer mirror is documented line by line |
| `lab/run-case.mjs` | new | executor: the harness decides, the production engine applies |
| `lab/score.mjs` | new | deterministic rubric scoring |
| `lab/evaluate.mjs` | new | runs a split and writes per-category metrics |
| `lab/compare.mjs` | new | before/after table plus the hard rejection gate |
| `lab/surface.py` | new | the JassimAI `SurfaceSpec` |
| `lab/jassim_adapter.py` | new | `BenchmarkAdapter`: the seam Harness² expects |
| `lab/jassim_proposer.py` | new | scripted, deterministic editors (INV, DOM, AGG, select, experience) |
| `lab/run.py` | new | runs one round through `harness2.core.schedule.run_domain` |
| `lab/sentence-probe.mjs` | new | diagnostic: what production returns for a list of sentences |
| `scripts/lab-env.sh` | new | pinned clone, Python 3.12, patch 0001, optional round |
| `compat/fcntl.py` | new | documented Windows stand-in for one POSIX module |
| `vendor-patches/0001-tree-keys-windows.patch` | new | the one-line portability fix, as a reviewable file |
| `runs/eval-*.json` | new | raw results, per case, for four harnesses and two splits, plus one repeat |
| `runs/compare-round1.md` | new | the generated comparison |
| `runs/harness2-round1/` | new | the round record, one task summary, the selection and the reflection note |

No file outside `research/jassimai-harness2-lab/` is added or changed.

## Commands, and what they returned

```sh
# setup (once)
sh scripts/lab-env.sh
# -> harness2 at 6868817, Python 3.12.13, node v26.14.0, python modules import ok

# the benchmark, per harness and split
node lab/evaluate.mjs --harness harness/candidates/round1-agg1 --split dev \
  --out runs/eval-round1-agg1-dev.json
# -> TOTAL: 32/32 pass (100.0%), turn accuracy 100.0%, critical violations 0

# one round (short output path, see docs/03)
PYTHONPATH="compat;vendor/harness2;." python -m lab.run --k 1 --mode parallel \
  --output /c/Users/<you>/AppData/Local/Temp/jlab1
# -> Harness2 round: 5 task(s) completed; 0 failed

# comparison and gate
node lab/compare.mjs --dir runs --prefix round1 --out runs/compare-round1.md
# -> REJECT dom1 (dev/G-11); base, inv1, agg1 clean; exit code 3 because of dom1
```

Checks run on this branch:

| check | result |
|---|---|
| `node --check` on every `lab/*.mjs` | 6/6 pass |
| `python -c "import lab.jassim_adapter, lab.jassim_proposer, lab.surface"` | import ok |
| benchmark, 4 harnesses × 2 splits | 8 reports, in `runs/` |
| determinism | `runs/eval-round1-agg1-dev.json` and `runs/eval-repeat-agg1-dev.json` identical |
| `git status` | only `research/` untracked before the commit |

Not run: the JassimAI application, any database suite, any model call, any browser suite. The
earlier handoff of `freebuff/jassimai-1.0-build` (80/80 suites, typecheck clean) is unaffected and
was not re-run here.

## Reproduce the numbers

1. `sh scripts/lab-env.sh`
2. Re-run the four harnesses on both splits with the command above (`base` is `harness/base`,
   the three others are under `harness/candidates/`).
3. `node lab/compare.mjs --dir runs --prefix round1`

Expect identical pass counts. Wall-clock will differ; it is process startup.

## What Claude should review next

1. **The claim boundary.** The improvement is at the deterministic intent layer, not in the
   conversation engine. Check that `docs/05` never implies a model result.
2. **`lab/engine.mjs` is a model of the service layer.** It mirrors the routing in
   `ads-campaign-service.ts` with the source line quoted for each gate. If that mirror is wrong in
   one place, the benchmark measures the mirror. This is the weakest link and deserves a line-by-line
   read against the service.
3. **The five gaps are real.** Confirm that `A-11`, `A-12`, `A-13`, `A-14` and `A-17` are sentence
   forms JassimAI should accept, then decide whether the `agg1` rule is the right product change.
4. **The gate's criteria.** `lab/compare.mjs` encodes JassimAI's hard criteria in 20 lines. Sign off
   on the list or replace it.
5. **The four compatibility findings.** Decide whether to pin `vendor/harness2` as a submodule, to
   keep patch 0001 as a local patch, or to upstream it.
6. **The model-facing phase.** It needs the owner's provider choice, a budget and a key policy.
   Do not run it without those.

## The ten questions, answered in one line each

1. **What the source actually does:** two recursions over an eight-component harness, 4 rollouts and
   3 editor sessions per task at `k=1`, with a benchmark seam a custom adapter can fill.
2. **What is compatible:** the seam, the recursion, the tree validation and the reporting. Not the
   substrate names, the proposal prompts, or the security defaults.
3. **Gemma 4 and OpenRouter:** unproven. No code path names Gemma; no model was called.
4. **Safest use:** this lab: isolated worktree, synthetic data, no key, no network, no database.
5. **What the experiment showed:** a composed harness fixed five Arabic recall gaps with no
   regression and no critical violation, and the best-average probe was rejected for one critical
   failure.
6. **Did it improve performance:** yes at the deterministic intent layer, +6.3 points dev and
   +18.8 holdout; unknown everywhere else.
7. **Cost and latency:** USD 0.00 and 0 tokens; latency unchanged, the measured difference is
   process-startup noise.
8. **What failed:** prompt-only edits (0.0 points), the eager-approval probe (safety plus a
   regression), and four Windows compatibility traps.
9. **Adopt / adapt / reject:** adopt the benchmark, the gate and the five fixes; adapt the recursion
   and the component split; research the model-facing layer; reject sub-agents, prompt-only edits,
   the official security defaults, and any loop that writes to a product branch.
10. **Next review:** the six items above.
