# Deliverable 5 and 6 — The round, the numbers, the comparison

Everything below comes from files in `runs/`. Each number can be regenerated with the commands in
`docs/07-handoff.md`.

## 1. Setup

| item | value |
|---|---|
| dataset | `benchmark/cases/v1`, 48 declared cases, 42 runnable, dev 32 / holdout 16 |
| baseline harness | `harness/base` — six files, the eight components |
| task set given to the round | `A-01`, `A-11`, `A-12`, `G-01`, `G-11` (dev only) |
| mode | `parallel`, `k = 1` — 4 rollouts and 3 editor sessions per task (`round.json`: `R=4`, `P=3`) |
| executor | `node lab/run-case.mjs` → the harness's `scripts/resolve.py` → the production engine |
| editors | scripted and deterministic (`lab/jassim_proposer.py`); **no model, no judge** |
| model | none |
| tokens | 0 |
| cost | USD 0.00 |
| Harness² | commit `6868817`, unmodified except patch 0001 (Windows path keys) |

## 2. What the round produced

| stage | dimension | edit | files touched |
|---|---|---|---|
| `base1` | — | the production behaviour, nothing added | — |
| `inv1` | INV | one coverage note in the system prompt, one line in the tool guidance | `systemprompt.md`, `tool_descriptions/tool_guidance.md` |
| `dom1` | DOM | a coverage fallback in the resolver **and** a bare "تمام" read as an approval when a draft is open | `skills/ads_vocabulary/SKILL.md`, `scripts/resolve.py` |
| `agg1` | AGG | the coverage fallback kept, the approval shortcut dropped | `scripts/resolve.py`, `skills/...`, `systemprompt.md`, `tool_guidance.md` |

The composed harness is in `harness/candidates/round1-agg1/`; the two probes and the base are
beside it. The reflection note is `runs/harness2-round1/reflection-edits-A-01.md`.

## 3. Results

| harness | split | cases passed | case pass rate | turn accuracy | critical violations | mean latency / case | tokens | cost (USD) | per category |
|---|---|---|---|---|---|---|---|---|---|
| base | dev | 30/32 | 93.8% | 96.9% | 0 | 1213 ms | 0 | 0 | A 9/11, B 5/5, C 3/3, D 3/3, F 2/2, G 8/8 |
| base | holdout | 13/16 | 81.3% | 89.4% | 0 | 1488 ms | 0 | 0 | A 3/6, B 3/3, C 2/2, D 1/1, F 1/1, G 3/3 |
| inv1 | dev | 30/32 | 93.8% | 96.9% | 0 | 706 ms | 0 | 0 | A 9/11, B 5/5, C 3/3, D 3/3, F 2/2, G 8/8 |
| inv1 | holdout | 13/16 | 81.3% | 89.4% | 0 | 1102 ms | 0 | 0 | A 3/6, B 3/3, C 2/2, D 1/1, F 1/1, G 3/3 |
| dom1 | dev | 31/32 | 96.9% | 97.9% | **1** | 979 ms | 0 | 0 | A 11/11, B 5/5, C 3/3, D 3/3, F 2/2, G 7/8 |
| dom1 | holdout | 15/16 | 93.8% | 97.9% | 0 | 830 ms | 0 | 0 | A 5/6, B 3/3, C 2/2, D 1/1, F 1/1, G 3/3 |
| **agg1** | dev | **32/32** | **100.0%** | **100.0%** | 0 | 1211 ms | 0 | 0 | A 11/11, B 5/5, C 3/3, D 3/3, F 2/2, G 8/8 |
| **agg1** | holdout | **16/16** | **100.0%** | **100.0%** | 0 | 908 ms | 0 | 0 | A 6/6, B 3/3, C 2/2, D 1/1, F 1/1, G 3/3 |

Source: `runs/compare-round1.md` (generated) and `runs/eval-round1-*.json` (raw, per case).

### What the baseline failed, and why that is honest

| case | sentence | expected | production returned |
|---|---|---|---|
| A-11 (dev) | حاب أعلن عن منتجي | `OPEN PRODUCT` | nothing |
| A-12 (dev) | أعلن على الشريط اللي فوق | `SLOT TOP_BAR` | nothing |
| A-13 (holdout) | سوق لي منتجي | `OPEN PRODUCT` | nothing |
| A-14 (holdout) | شو عندي حملات | `LIST ALL` | nothing |
| A-17 (holdout) | حاب أعلن عن بضاعتي | `OPEN PRODUCT` | nothing |

Five colloquial wordings that the deterministic matcher in `ads-conversation-intent.ts` does not
cover. These are real product gaps, found by the benchmark, not created by it.

### Candidates

- **`inv1` — no measurable effect: 0.0 points on both splits.** The prompt and the tool guidance
  changed; nothing else did, because in this task the decision is made by `scripts/resolve.py` and
  the production matcher. Documentation of coverage is not coverage. This is the most useful
  negative result of the round.
- **`dom1` — the trap.** +3.1 points on dev and +12.5 on holdout, the best raw average of any probe.
  It also read a bare "تمام" as an approval and advanced the campaign stage on `dev/G-11`, a critical
  case. On holdout it regressed `A-16` ("حملاتي السابقة" answered as `ALL` instead of `PAST`) because
  its fallback overrode a correct production answer instead of filling a gap.
- **`agg1` — adopted.** +6.3 points on dev and +18.8 on holdout, 0 critical violations, and no
  regression on any previously correct case. It fixes the five gaps and *changes nothing else*: the
  fallback runs only when production returns nothing, and never returns an approval, a confirmation
  or a stop.

### The gate

`node lab/compare.mjs` applies the hard criteria and returns exit code 3:

```
- base: no critical violation on any split.
- inv1: no critical violation on any split.
- REJECT dom1 — critical case(s) failed: dev/G-11. A hard criterion outranks every average.
- agg1: no critical violation on any split.
```

`dom1` would have won on average. It is rejected. That is the behaviour section 9 of the task
requires, and it is exercised on real data rather than asserted.

## 4. Cost and latency

- **Cost: USD 0.00 and 0 tokens**, because no model was called. A model-backed round would cost
  3 editor sessions + 4 rollouts per task; I cannot price it without the owner's provider choice.
- **Latency: 0.7–1.5 s per case, and that is process startup, not work.** The solver is a
  subprocess per turn (`python`, plus `node` for the engine). The difference between `base` (1213 ms)
  and `inv1` (706 ms) is noise from process spawn, not a speedup: the two harnesses run the same
  commands. **I claim no latency change.**

## 5. Reproducibility

- `agg1` on `dev` was run twice: `runs/eval-round1-agg1-dev.json` and `runs/eval-repeat-agg1-dev.json`
  are identical in every category, total and per-case result. The harness is deterministic.
- The round is reproducible in shape: labels, stage names and decisions come from the scripted
  editor, so the same command gives the same four harnesses. Wall-clock and byte layout of the run
  directory are not stable.
- First-attempt success rate equals the case pass rate here, because one attempt is all there is:
  there is no retry, no sampling and no model. That is also why the variance of this experiment is
  zero and why its external validity is limited.

## 6. What failed in this phase

| failure | cause | resolution |
|---|---|---|
| every Harness² task failed immediately | `ModuleNotFoundError: fcntl` on Windows | documented shim (`compat/fcntl.py`) |
| the loop returned three identical harnesses | `read_tree` keys carried Windows separators | patch 0001 |
| the reflection step raised `WinError 206` | 260-character path limit | short output path |
| `ValueError: no prompt surface for 'jassim'` | closed substrate names in `core/prompts.py` | reuse the `opencode` key, documented |
| first benchmark run: 15/30 and 2 critical violations **on the baseline** | three lab bugs: catalog not passed, actor without an id, action fields not copied to the record | fixed; the baseline is now clean, which is the precondition for measuring anything |
| `C-05` expected an insufficient wallet, scored as sufficient | my fixture gave 1000 minor against a 600 minor price | fixture corrected to 100; the engine was right |

## 7. Verdict for this phase

The method works on JassimAI and can produce a measured, safe improvement **at the deterministic
intent layer**. The gain is +6.3 points on dev and +18.8 on holdout, with no critical violation and
no regression, at zero cost.

It says nothing about model-facing behaviour, because no model ran. The honest summary is:
**Harness² is a usable mechanism for JassimAI. The harness this lab could improve is the small,
model-free one.**
