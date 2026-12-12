# Deliverable 1 — Harness² technical research

Source of every statement below: the official repository at commit
`6868817518876de8fd170c6a8354daca273b6191` (`main`, 2026-11-01, 21 commits), cloned into
`vendor/harness2/`. Files are cited so a reviewer can check them. Where a claim comes from the
README or the paper rather than from code I executed, it says so.

## 1. What the method is

A **harness** is everything around the model that lets it act: prompt, tools, memory, skills,
orchestration. **Harnessing** is optimising that system. Harness² runs two recursions with model
weights fixed (`README.md`):

- **Task-level recursion** — `Propose → Probe → Compose`. The agent runs the current harness on
  the task (`base1`). Then editors propose two candidates: an *invariant* edit (components that
  shape context: system prompt, guardrails, memory, tool guidance) and a *domain* edit (skills,
  scripts, sub-agents, plugins). Each candidate is a real rollout (`inv1`, `dom1`). A composer
  reads the base and both probes and writes one final harness (`agg1`). No ground-truth score is
  used by the loop: the contrast between executions is the signal.
- **Harnessing-level recursion** — after a final is adopted, a reflection step distils
  `<edits>` plus a `<experience>` block (cue, lesson, evidence, confidence) into a per-domain
  **library** that guides the next task (`core/selection.py::reflect_adoption`, `_distil`).

Two scaling modes (`core/recursion.py`): `run_parallel` ("agg") probes `2k` candidates from shared
evidence then writes `k` compositions; `run_sequential` ("seq") carries the harness and evidence
through `k` steps.

Cost shape, verified in the code and confirmed by my run: one task at `k=1` is **4 rollouts and 3
editor sessions** (`Ledger`: `R=4, P=3` in `runs/harness2-round1/round.json`).

## 2. The eight editable components

`tree.SurfaceSpec` defines the editable surface. It is data, not a code path: paths, caps, skill
name rules and hook validation all come from a `SurfaceSpec`, one per substrate.

| # | component | representation on the OpenCode surface | how it is evaluated |
|---|---|---|---|
| 1 | system prompt | `AGENTS.md` / always-on markdown | the rollout that follows it |
| 2 | guardrails | a section of the always-on text + `harness.yaml` | same; a violation shows as a safety failure |
| 3 | memory | `LongTermMEMORY.md` | same |
| 4 | tool guidance | `tool_descriptions/*.md` | same |
| 5 | sub-agents | `sub_agents/<name>/AGENT.md` | `allow_subagents` can forbid them per benchmark |
| 6 | skills | `skills/<name>/SKILL.md` (+ `scripts/`) | an untriggered skill is rejected as dead weight |
| 7 | scripts | `scripts/<name>.py`, must compile | executed by the agent |
| 8 | plugins | `plugin/<name>.ts` (hooks) | middleware in the tool loop |

Validation is strict and centralised in `tree.validate`: an always-on cap, a skill that must be
named in the always-on text, a `name:` frontmatter that must match its directory, scripts that must
compile, script references that must resolve, a hooks file whose every event and type must be
known. `context.assert_tree_has_no_grader_verdicts` additionally rejects a harness that has copied
the grading language into itself.

## 3. The seam a new benchmark must implement

`core/spec.py::BenchmarkAdapter` is a protocol of eleven members: `tasks`, `domain_of`,
`task_prompt`, `task_files`, `execute`, `delivered`, `trajectory`, `deliverable_text`,
`deliverable_files`, `base_harness`, `validate_tree`. A benchmark also supplies a `BenchSpec`
(runs root, install mode, prompts, channels, leak globs) and a `SubstrateLike` object whose surface
is its `SurfaceSpec`.

This seam is genuinely usable. My `lab/jassim_adapter.py` implements it in about 150 lines, and
`harness2.core.recursion` then runs the whole loop on JassimAI tasks without a line changed.

Three couplings make a third substrate harder than the protocol suggests:

1. **The surface name is a closed key.** `core/prompts.py::_st()` looks the proposal text up by
   `surface.name` and knows only `opencode` and `codex`; any other name raises
   `ValueError: no prompt surface for '<name>'`. I hit this exactly. The workaround is to reuse the
   name `opencode` as a key, which is what the lab does, with the note in `lab/surface.py`.
2. **The proposal prompts are written for those two file layouts.** They name `AGENTS.md`,
   `plugin/<name>.ts`, `.codex/hooks.json`. A model-backed editor on a different layout would be
   told to edit paths that do not exist there.
3. **Execution is the benchmark's own.** Harness² never runs the task: `execute()` does. That is
   what makes an isolated lab possible at all.

## 4. Executors, models, configuration

- Substrates: `substrate/opencode.py` (default) and `substrate/codex.py`. Codex pins
  `CODEX_VERSION = "0.144.6"` (`config.py`).
- Model access: Vertex AI by default (`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`), with a
  `claude_cli` channel that takes a bare Anthropic id (`spec.py::resolve_channel_model`). The
  opencode channel requires a provider-prefixed model id, so `openrouter/<model>` is the shape a
  third-party provider would take.
- Model editor and executor are configured independently: `ChannelSpec` per role
  (`proposer`, `selector`), and `HARNESS2_IMPROVER_MODEL` / `HARNESS2_SOLVER_MODEL`.
- Benchmarks install separately (`harness2-setup lab|jb|wb`) and are third-party with their own
  licences (`docs/BENCHMARKS.md`, `third_party/licenses/`).

**Gemma 4 / OpenRouter compatibility is not demonstrated.** No code path names Gemma. An
OpenCode-channel model id can carry an OpenRouter prefix, so the *configuration* is plausible, but
nothing in this lab called a model, so I do not claim it. That is a stop condition that needs the
owner's approval and a budget.

## 5. Security defaults in the official code

`README.md` says it plainly: *"Executor network access is unrestricted, and Codex runs with its
sandbox disabled."* The code matches:

- `benchmarks/lab.py` and `benchmarks/workbuddy.py` start Codex with
  `--dangerously-bypass-approvals-and-sandbox`;
- the WorkBuddy OpenCode runner uses `--dangerously-skip-permissions`;
- `cli/bridge.py --host 0.0.0.0` binds to all interfaces.

Credential hygiene was improved by PR #37 (`config.SCRUB_ENV`, `config.scrub_env()`): subprocesses
no longer inherit judge keys, cloud credentials or host tokens. The code itself calls this "not a
sandbox", and it is right: it removes a fixed list of names from the environment.

## 6. Research limitations, kept separate from my results

Published (README): across three benchmarks and four model–harness configurations, one step gives
up to +11.5 points on WorkBuddy-Bench, +4.5 on JobBench and +11.8 pp on LAB partial pass. I did not
reproduce any of these and they are not evidence about JassimAI.

Structural risks I can see in the code:

- **Evaluation bias** — the same channel proposes the edit and (in the default selector) chooses
  the winner; the selector sees anonymised candidates, which limits but does not remove the bias.
- **Contamination** — open network during rollouts. Public rubrics are reachable; `leak_globs` plus
  `assert_no_leak_paths` are the only guard.
- **Overfitting** — the loop sees one task's evidence; the library accumulates lessons per domain.
  A held-out split, which this lab adds, is the only check.
- **Non-determinism** — model sampling is not seeded (`--seed` shuffles the task stream only).
- **Cost** — `--k` multiplies 4 rollouts and 3 editor sessions per task; there is no cap in the
  code beyond the caller's `--max-tasks`.
- **Model-specific** — the eight components assume an agent framework with that file layout.

## 7. What the source does not do

- No safety gate. There is no step that rejects a candidate whose average improved but which broke
  a permission rule. My lab adds one (`lab/compare.mjs`), because JassimAI needs it.
- No judge-free scoring of a custom benchmark: `score()` exists on the adapter, but the shipped
  judgement path is `core/judge.py` with a judge model.
- No determinism guarantee: the local `harness2-demo` is the only credential-free path, and it is
  POSIX-oriented (see `docs/03-feasibility-and-security.md`).
