# JassimAI 1.0 — Implementation Roadmap

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Base | `origin/release/jassimai-1.0` `0d781aab` |
| Rule | Nothing starts without owner approval. Each phase ends with a check and a stop. |

Sequence logic in one sentence: **rebase before building, reconcile migrations before any schema work, make one provider stack per need, then prove each capability in an isolated staging environment in the order the scenarios depend on it.**

---

## Phase 0 — Make the work reviewable (blocking, no code)

| Field | Value |
|---|---|
| Objective | Another agent can fetch and diff FreeBuff's commits |
| Existing code | `freebuff/integrations-1.0` `13d5bb81` |
| Changes | push the branch (owner approval), or rebase onto `0d781aab` and push the rebased branch |
| Tests | branch contains `97ed0221` and `13d5bb81`; `git merge-base --is-ancestor 0d781aab HEAD` |
| Acceptance | the two SHAs are reachable from `origin` |
| Dependency | owner push approval |
| Risk | low; no production ref touched |
| Rollback | delete the remote branch |
| **Stop** | do not continue until this is done |

---

## Phase 1 — Rebase FreeBuff's layer onto the release line

| Field | Value |
|---|---|
| Objective | One tree: release line + integrations + Maps |
| Existing code | `src/integrations/*`, `ai/maps-turn.ts`, tests, `docs/dinar-next/FREEBUFF_1.0_*` |
| Files | `artifacts/api-server/src/integrations/*`, `src/ai/{tool-registry,smart-turn,card-envelope,maps-turn}.ts`, `lib/api-zod/src/conversation-runtime.ts`, `routes/integrations.ts` |
| Backend work | resolve the catalog registry entry (`src/catalog/*` no longer exists on the release line), re-point `FILES_PDF_OCR.files` to `lib/catalog-import/*`, re-add `NEARBY_PLACES` to the release-line token list |
| Frontend work | none |
| DB | none |
| Security | gates and allowlist unchanged |
| Tests | the 6 FreeBuff suites (37 tests) + `ai-authority-boundary` + `card-engine-integrity` + `block-f5-unified` |
| Acceptance | both typechecks clean; all six suites pass **on the release base** |
| Dependency | phase 0 |
| Risk | medium: `conversation-runtime.ts` and `smart-turn.ts` changed on both sides |
| Rollback | revert the rebase commit; the branch is not merged |

---

## Phase 2 — Migration reconciliation

| Field | Value |
|---|---|
| Objective | One linear history, no collision |
| Files | `lib/db/drizzle/0089_catalog_intake_ocr.sql` (new), `0090_push_tokens.sql` (new, from G-15), `meta/_journal.json`, `release-manifest.json` |
| Work | withdraw `0087_catalog_pdf_ocr`; express its additive content as `0089` against `catalog_imports`; add push tokens as `0090`; append journal entries |
| DB | additive only; `IF NOT EXISTS` everywhere |
| Tests | apply `0000..0088` then `0089`, `0090` on fresh PG16 and PG18; schema diff empty except the intended additions |
| Acceptance | no pre-existing journal entry changed; both rehearsals identical |
| Dependency | phase 1 |
| Risk | high if a database already has the withdrawn file applied out of band → forward repair migration |
| Rollback | drop the two new tables/columns in a rollback file, never by editing history |

---

## Phase 3 — One provider stack per need

| Field | Value |
|---|---|
| Objective | Remove duplication D1 and D4 |
| Files | `ai/web-research.ts` (keep Google's providers), `integrations/web-search.ts` (retire or keep as a thin adapter), `routes/voice.ts` + `ChatComposer.tsx` |
| Work | one search stack; one voice endpoint |
| Tests | `closure-integrations`, voice test, `integrations-foundation` |
| Acceptance | exactly one registered search provider set; exactly one client voice call |
| Dependency | phase 1 |
| Risk | low |
| Rollback | env gate per provider |

---

## Phase 4 — Isolated staging, then runtime verification, capability by capability

Order follows the scenario dependencies. Each capability is verified in staging with a real key and a recorded trace.

| Step | Capability | Gate | Verification |
|---|---|---|---|
| 4.1 | Model routing (free models) | `DINAR_LIVE_PROVIDERS_ENABLED` | one turn, recorded provider + model + latency |
| 4.2 | Web search | `DINAR_WEB_SEARCH_ENABLED` | scenario 15, sources listed |
| 4.3 | Maps | `DINAR_MAPS_ENABLED` | coordinates given by the user, real places, nulls stay null |
| 4.4 | Voice | `DINAR_VOICE_ENABLED` | spoken request → same conversation → typed follow-up |
| 4.5 | Email | `DINAR_EMAIL_ENABLED` | verification mail arrives, one send per request |
| 4.6 | Push | `DINAR_PUSH_ENABLED` + `0090` | one device token, one notification, dead token removed |
| 4.7 | Catalog import | `DINAR_CATALOG_IMPORT` | scenarios 1, 4, 8 |
| 4.8 | OCR | `DINAR_OCR_TESSDATA` | scenario 2, accuracy recorded |
| 4.9 | Connect scope and revoke | existing | scenarios 28–30 |
| 4.10 | Vercel gateway | owner approval | one echo call, cost recorded |

**Stop after each step** and record: pass, or a typed blocker. A step that passes becomes `RUNTIME_VERIFIED`; nothing becomes `ACCEPTANCE VERIFIED` without the owner's acceptance run.

---

## Phase 5 — Conversation and UI gaps

| Field | Value |
|---|---|
| Objective | Close U1–U5 from the smart-UI report |
| Files | `routes/ai.ts` (streaming import), `surface-composition.ts` (+ `DIAGRAM` primitive, section patch), `dinar/src/features/ai/surface/DiagramDrawing.tsx` |
| Tests | `composed-surface`, `generative-ui`, `phase1-ui-harness`, new diagram schema test |
| Acceptance | «بسّط الرسم» patches the same card; a diagram has typed nodes only; script injection still rejected |
| Dependency | phase 1 |
| Risk | medium: a new primitive touches schema and renderer |
| Rollback | keep the primitive unreferenced |

---

## Phase 6 — Administration and durability

| Field | Value |
|---|---|
| Objective | Operator can see and revoke |
| Files | `routes/integrations.ts` (readiness + traces view), new counters table, Connect revoke route, admin panel page |
| Tests | admin suites, usage suites |
| Acceptance | counters survive restart; a revoked scope fails the next action |
| Dependency | phase 2 |

---

## Phase 7 — Acceptance run (owner-driven)

| Field | Value |
|---|---|
| Objective | Execute the 31-scenario matrix on staging |
| Evidence | per scenario: request id, trace, DB before/after, card snapshot, viewport captures 320/390/768/1440, RTL/LTR |
| Metrics | completion rate, extraction accuracy, search precision, continuity, tool correctness, permission enforcement, latency, error rate, recovery |
| Acceptance | owner signs the matrix; FreeBuff does not self-certify |
| Dependency | phases 3–6 |

---

## Work classification (as required)

| Class | Items |
|---|---|
| **1. Implemented and verified (mock/integration)** | conversation runtime, tool allowlist, card contract, envelope, connect core, seller/buyer/commerce turns, PDF review and publish behind switch |
| **2. Implemented but disconnected** | Vercel gateway, voice routes, token streaming, catalog OCR on the release line, push sender, infinite-card schema |
| **3. Implemented but not sufficiently tested** | Maps conversation read (mock only), cancellation, agent loop, counters durability |
| **4. Missing** | `push_tokens`, diagram primitive, file queue, durable traces, chat location grant, live-quality evidence |
| **5. Duplicated, needs consolidation** | web search (two stacks), catalog pipeline (two trees), migration `0087` (two files), voice (two paths) |
| **6. Deferred by product decision** | payments/checkout/wallets/subscriptions, advertising charging, Connect per-company adapters, universal commerce engine branch, Ads branches |

---

## Dependency graph

```
Phase 0 (push)
   └─► Phase 1 (rebase) ──┬─► Phase 2 (migrations) ──┬─► Phase 4.6 push
                          │                          └─► Phase 6 durability
                          ├─► Phase 3 (one stack)
                          ├─► Phase 4.1–4.5, 4.7–4.9 (staging)
                          └─► Phase 5 (UI gaps)
                                   └─► Phase 7 (acceptance, owner)
```

## Why this order

- **Rebase before build**: every hour spent on the old base creates merge work.
- **Migrations before schema features**: push and OCR both need a table; the collision must be gone first.
- **One stack before verification**: verifying two search stacks doubles cost and proves nothing.
- **Staging before scenarios**: a scenario run on a mock is not evidence.
- **Acceptance last and by the owner**: the same rule that stopped FreeBuff from claiming ACCEPTANCE VERIFIED before.
