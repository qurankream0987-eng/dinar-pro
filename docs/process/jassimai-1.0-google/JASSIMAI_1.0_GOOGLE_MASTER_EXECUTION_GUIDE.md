# JassimAI 1.0: Google Master Execution Guide

| Field | Value |
|---|---|
| To | Google, principal engineer and executor for JassimAI 1.0 |
| From | Claude (preparation). Claude performs the independent post-launch review. |
| Repository | `qurankream0987-eng/dinar-pro` |
| Verified | 2026-12-06 (fresh fetch) |

## 0. Read this first

1. **Precondition G-00.** Claude's contact-first work (`067eb61`, migration 0088) and this package are pushed only after the Owner approves G1. Verify both on `origin` before starting.
2. **Read the companion files in order:**

   | # | File |
   |---|---|
   | 1 | `JASSIMAI_1.0_REPOSITORY_AND_BRANCH_MAP.md` |
   | 2 | `JASSIMAI_1.0_COMPLETED_WORK_PRESERVATION_LEDGER.md` |
   | 3 | `JASSIMAI_1.0_REMAINING_WORK_AND_DEPENDENCIES.md` |
   | 4 | `JASSIMAI_1.0_GOOGLE_TASKS_AND_ACCEPTANCE_CRITERIA.md` (**the tasks**) |
   | 5 | `JASSIMAI_1.0_TEST_AND_EVIDENCE_MATRIX.md` |
   | 6 | `JASSIMAI_1.0_PRODUCTION_RELEASE_AND_ROLLBACK_PLAN.md` |
   | 7 | `JASSIMAI_1.0_DEFERRED_FEATURES_REGISTER.md` |

   Background: `docs/process/JASSIMAI_1.0_UNIFIED_RELEASE_MASTER_PLAN.md` (Revision 2) and `docs/process/CORE-READINESS-CONTACT-FIRST-2026-12-06.md`.

## 0.1 Owner decisions recorded 2026-12-06 (binding; they supersede "waits on" entries elsewhere)

| ID | Decision |
|---|---|
| G1 | **Approved:** push of `claude/core-readiness` only. No merge to `main` or Production. |
| G-AI1 | **Target fixed:** `google/gemma-4-31b-it` via OpenRouter. All code, provider, gateway and configuration work is approved now, without paid calls. **Before any paid run,** present to the Owner: <ul><li>the pinned provider and the fallback provider;</li><li>proof of ZDR and `data_collection=deny`;</li><li>expected cost by usage volume;</li><li>the proposed monthly cap;</li><li>how spend is monitored and hard-stopped at the cap (`lib/ai-spend.ts`).</li></ul> No Groq auto-fallback; no silent family switch. Gemma is not "complete" until an authorised real test passes. |
| G-AI2 | **Do not defer the architecture.** Build a provider-swappable search layer on `web-research.ts`, and recommend the best provider with cost, privacy and limits. The unpaid integration is approved now. Paid activation needs approval. |
| G-AI3 | **Approved:** build JIQ-1.0 (≥ 300 scenarios) and its harness. Run mock and unpaid runs first; report them separately. A paid benchmark needs a cost estimate plus separate approval. |
| G4 | **PDF catalog import is deferred from 1.0:** keep it, `DINAR_CATALOG_IMPORT` OFF. **Merchant policies must be enforced** in the sell/contact/order path, with a kill switch and tests. Never display a policy the server does not enforce: if the switch is OFF, the policy UI is hidden. |
| G-DB1 | **Synthetic data only** on a disposable, isolated PostgreSQL 18. No Production copy or data. G-17 §6 (Production backup restore) is replaced by: restore a `pg_dump` of the *synthetic* migrated DB, plus a documented Production restore procedure (not executed). |
| G-ENV | **Approved:** read set/unset status only. No values, no changes. |
| G-REL | **Not approved.** Google delivers the release candidate, evidence and release/rollback plan for separate explicit Owner approval. |

**Rule:** paid-usage and deploy decisions never block unpaid build and integration work.

## 1. Product vision (fixed Owner decision)

JassimAI is a **sophisticated general AI assistant with a simple commercial experience**, not a simplified assistant.

The unified conversation is the primary interface. Jassim must:
- understand natural language, intent and context;
- hold coherent multi-turn conversation;
- reason and analyse;
- research when needed;
- compare, recommend and explain;
- plan multi-step tasks and execute what the user's permissions allow;
- use real tools and data and never invent results;
- show context-aware, interactive smart cards.

**Commerce is simplified in its *steps* only:**
- discovery;
- intelligent search and comparison;
- smart cards;
- direct buyer–seller contact (contact-first);
- non-financial agreement;
- two-sided sale confirmation;
- approved independent drivers.

This **never** reduces model capability, context, planning, tools, research, card quality or conversation quality.

**The model leads when reasoning is needed.** Fixed handlers are used where they are better (exact data, safe writes), but they must not replace the model's understanding.

## 2. Model: Gemma 4 via OpenRouter

| Item | Decision / fact |
|---|---|
| Primary | `google/gemma-4-31b-it` (verified on OpenRouter: 262k context, tools) |
| Efficiency tier | `google/gemma-4-26b-a4b-it`, only if JIQ-1.0 shows no quality loss |
| Route | `OPENAI_COMPATIBLE` → `https://openrouter.ai/api/v1`; **one pinned ZDR provider that supports tools**; `data_collection=deny`; `zdr=true`; `require_parameters=true` |
| `:free` | Google AI Studio only, **not ZDR**. Refused outside development by existing code. **Keep it refused.** Do not weaken privacy to use it. |
| Why Groq today | It is the code default when nothing is configured (`model-gateway.ts:139`). G-04 makes Production fail closed instead. |
| Fallback | Same Gemma model on a different ZDR provider. If all fail → honest degradation. **Never a silent switch to another family.** |
| Cost | No paid call until the Owner approves G-AI1. Reference: 31B on `deepinfra/fp8` is $0.20 / $0.40 per 1M tokens, ≈ $0.002 per turn (estimate). |
| Proof levels | Report each level separately; never merge them: (1) code → (2) provider integration → (3) model ID → (4) connection → (5) real conversation → (6) JIQ quality |

## 3. Non-negotiable execution rules

1. **No rebuild from scratch.** Do not re-implement anything listed as working in the Preservation Ledger.
2. **Keep all work:**
   - do not delete or replace Claude's or Google's work for style or preference;
   - do not delete branches, commits, migrations or documents.
3. **One system per function:**
   - one runtime (`conversation-runtime.ts`);
   - one gateway (`model-gateway.ts`);
   - one search interface (`web-research.ts` plus marketplace search);
   - one card contract (`dinarConversationTurn`, server-authoritative);
   - one auth module (`lib/auth.ts`).

   Where two components overlap, the task names the authority and the migration path.
4. **Contracts and schemas.**
   - Before changing an API or schema, list its consumers (`git grep`). Then change OpenAPI first and regenerate the clients.
   - Migrations: next free number (0089+) only.
5. **No blind merges.** Resolve each conflict deliberately (branch map §5). Take `4db5d56` by a real merge, never as a tree snapshot.
6. **Flags.**
   - Payments, Whop, Ads and live Connect stay OFF and untouched.
   - New non-core capabilities ship behind flags.
7. **Secrets.**
   - Never print them.
   - Read status (set/unset) only.
   - The Owner enters values in Railway.
8. **Owner approval required for:**
   - any push or merge to protected lines;
   - any deploy;
   - Production environment changes;
   - paid usage (G-AI1, G-AI2, G-AI3).
9. **Evidence:**
   - a task is complete only with its proof;
   - mock success is never presented as live success;
   - failed tests are reported, never hidden.
10. **Speed.** The Owner wants this finished fast.
    - Do not open new planning rounds. Do not add improvements outside the task list.
    - Tasks that do not wait on a decision proceed in parallel.
    - A new decision that is genuinely needed is raised separately, with evidence, options, cost and impact, and does not stop unrelated tasks.

## 4. Execution order

| Phase | Tasks | Waits on |
|---|---|---|
| 0 Verify | G-00, G-01 | G1, G-ENV |
| 1 Unify | G-02 → G-03 | — |
| 2 Fix and complete (parallel) | G-04 (code), G-05, G-06, G-07, G-10, G-11, G-12, G-13, G-14, G-15, G-16 | — |
| 3 Intelligence proof | G-04 (live), G-08, G-09 | G-AI1, G-AI3, G-AI2 |
| 4 Rehearse | G-17 | G-DB1 |
| 5 Verify | G-18 | — |
| 6 Release | G-19 → G-20 | G-REL |
| 7 Handover | G-21 → Claude post-launch review | — |

Each task carries:
- priority;
- gap evidence;
- files;
- prior work;
- instructions;
- dependencies;
- acceptance tests;
- required proof;
- risk and rollback.

The full list is in `GOOGLE_TASKS_AND_ACCEPTANCE_CRITERIA.md`.

## 5. Status at handover (honest) [V]

| Area | State |
|---|---|
| Release verdict | **NOT READY** |
| Code status | Most capabilities exist and are wired |
| Production | Runs `ca942a8`, 120 commits behind the base |
| Release blockers | Gemma route not configured (G-04 + G-AI1); no token streaming (G-05); email signup impossible without Google (G-10); `/readyz` 503 with SMS deferred (G-14); card trust defects (G-07); unmerged contact-first and card engine (G-02, G-03); no rehearsal (G-17); no live intelligence evidence (G-08) |
| Test evidence | All automated tests so far use a **mock model**. Staging was **not** tested. |

## 6. Post-launch

When G-21 is delivered, Claude performs an independent review of:
- the deployed SHA;
- preservation of all prior work;
- the evidence;
- security;
- intelligence quality;
- deferred-scope isolation.

The review ends with a defect and improvement list for the Owner.
