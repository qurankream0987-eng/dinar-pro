# Deliverable 8 — Adoption recommendation

Each capability is classified with the evidence from this lab. "Adopt" means: bring the *idea* into
JassimAI through normal review. Nothing here authorises a production change.

## ADOPT

### 1. The benchmark, as a JassimAI acceptance asset
Evidence: 42 runnable cases, deterministic scoring, zero cost, 100% reproducible, and it found five
real Arabic recall gaps in production code (A-11, A-12, A-13, A-14, A-17). It runs with
`node lab/evaluate.mjs` in about 40 seconds and needs no database.
Recommendation: keep it as the regression net for `ads-conversation-intent.ts`, and grow it. A
benchmark that finds product gaps is worth more than the optimisation loop that consumes it.

### 2. The hard-rejection gate
Evidence: `dom1` scored the best average on both splits (+3.1 / +12.5 points) and was rejected for
one critical failure (`dev/G-11`). Without the gate the loop would have shipped an authorisation
bypass.
Recommendation: any future harness optimisation anywhere in JassimAI reports per-category results
plus a hard-criteria gate. No single aggregate score.

### 3. The five coverage fixes, as a reviewed product change
Evidence: `agg1` fixes exactly the gaps with no regression and no critical violation. The edit is
one `scripts/resolve.py` fallback whose rule is: *only when production resolves nothing, and never
an approval, a confirmation or a stop*.
Recommendation: port the rule into `ads-conversation-intent.ts` with unit tests, as a normal
reviewed change on a normal branch. Do not ship the lab script.

## ADAPT

### 4. Task-level recursion (Propose–Probe–Compose)
What fits: contrastive probing without ground truth is a sensible way to improve a harness when the
outcome is fuzzy — exactly the model-facing layer.
What must change for JassimAI: no editor of ours may run with network access, and every gate stays
server-side. JassimAI also needs its own proposal prompt, because Harness²'s are written for
OpenCode and Codex file layouts (`core/prompts.py`).
Evidence for the adaptation cost: the surface-name coupling and the prompt pack (finding 4,
`docs/03-feasibility-and-security.md`).

### 5. The eight-component split
Useful as a **checklist**, not as an architecture. JassimAI has four of the eight in a comparable
form (system prompt, guardrails, memory, tool guidance), one in a partial form (scripts = the
deterministic turn modules) and three absent (sub-agents, skills, plugins).
Evidence: `docs/02-jassimai-architecture-map.md`.
Recommendation: describe JassimAI's harness with those eight names for comparison; do not create
empty directories to match the picture.

### 6. The improvement library (harnessing-level recursion)
The idea — one lesson per domain, with evidence attached — is cheap and useful. It needs a human
editor: the reflection step is where `dom1`'s unsafe shortcut would be written down as a "lesson".
Evidence: `runs/harness2-round1/reflection-edits-A-01.md`.

## RESEARCH FURTHER

### 7. Model-facing optimisation with Gemma 4 through OpenRouter
No evidence exists. Nothing was called. Open questions the owner must answer before a run:
which provider and model id, a budget ceiling, how the key is held, and whether rollouts may reach
the network. The mechanism is plausible (`ChannelSpec` accepts a provider-prefixed model id); the
result is unknown.

### 8. Optimising `conversationGuidance`
It is data, it is server-authored, and it is the closest thing to an editable system prompt. Its
effect can only be measured through model behaviour, so it inherits every limitation of item 7. It
is also the most promising place for a real gain.

### 9. Category E (PDF catalog import)
Six cases are declared and unrunnable here. Nothing is claimed. Any future work must keep seller
review mandatory and must not weaken publication rules to raise a score.

## REJECT

### 10. Sub-agents, skills and plugin hooks in JassimAI
JassimAI has no such layer, and adding one to satisfy a research framework is a product decision
with a new attack surface (a plugin is middleware inside the tool loop). Evidence:
`docs/02-jassimai-architecture-map.md` — three of the eight components are absent by design.

### 11. Prompt-only edits as a way to change deterministic behaviour
`inv1` moved the score by exactly 0.0 points on both splits while changing two prompt files. In
JassimAI most turns are deterministic; a prompt cannot change a matcher.

### 12. The official security defaults
Unrestricted executor network, Codex sandbox disabled, approvals bypassed, bridge on `0.0.0.0`.
Not usable in a repository that holds real seller and buyer data. Evidence: `README.md` and
`benchmarks/lab.py`; see `docs/03-feasibility-and-security.md`.

### 13. Letting the loop write to a product branch
The Lab produces proposals and evidence. It never merges, never deploys and never edits
`artifacts/**`. A candidate that improves an average and breaks a permission rule proves why.

## The three-layer architecture, as a proposal

| layer | content | authority |
|---|---|---|
| **1 JassimAI Core** | Gemma 4 as the intended model, the conversation engine, memory, marketplace, cards, catalog import, permissions, server business logic | authoritative; unchanged by this work |
| **2 JassimAI Harness** | server context, tool guidance, intent modules, context policy, routing, recovery, guardrails | part of the product; changed only by reviewed PRs |
| **3 JassimAI Harness Lab** | this directory: dataset, executor, round, gate, report | **no authority**: it proposes and measures |

Feasibility is demonstrated at a small scale: layer 3 read layer 1 through pure modules, produced a
candidate, measured it, and rejected one. Layers 1 and 2 were not modified. That is the smallest
honest version of the architecture, and it is enough to decide whether to invest in the larger one.
