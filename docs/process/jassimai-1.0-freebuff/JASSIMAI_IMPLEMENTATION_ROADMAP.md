# JassimAI 1.0 — Implementation Roadmap (revised after owner review)

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Revision | 2 — scope corrected by owner review: FreeBuff owns the complete JassimAI product, including Jassim Ads. Connect frozen. |
| Base | `origin/release/jassimai-1.0` `0d781aab` |
| Working branch | `freebuff/jassimai-1.0-build` (isolated, never merged by FreeBuff) |
| Rule | Each phase ends with evidence and a short written record. Owner approves before a phase closes. |

Sequence in one sentence: **isolate and prove the base, reconcile schema with rehearsal, then finish the Ads product and the conversation product on the same existing engines, with no live money and no Connect.**

---

## 0. Scope correction (binding)

| Item | Before | Now |
|---|---|---|
| FreeBuff's mandate | integrations + 31 scenarios | the complete unified JassimAI product, built from the best existing work of every contributor |
| Jassim Ads | "deferred" | **in scope as a technical product** |
| Ads payments, charging, refunds, subscriptions, settlements | excluded | **still excluded**; interfaces and testable architecture only; Claude owns the financial phase |
| Jassim Connect | in scope (scenarios 28–31) | **frozen**; preserved, not developed, not activated, not in acceptance |
| Acceptance scope | 31 scenarios | 27 conversation and platform scenarios + 12 Ads scenarios; Connect removed |

Decision order for every component: **REUSE → COMPLETE → CONNECT → FIX → IMPROVE → REFACTOR → BUILD NEW ONLY IF NECESSARY.** Every replacement needs the files, the migration plan, the rollback plan and regression evidence, in writing, before it starts.

---

## Phase 0 — Isolation and baseline (done in this delivery)

| Field | Value |
|---|---|
| Objective | An isolated branch on the approved release line, with a baseline that proves what already compiles and what already passes |
| Source | `0d781aab` only |
| Branch | `freebuff/jassimai-1.0-build` |
| Work | branch created from the release line; no file changed yet; baseline typecheck and baseline Ads tests recorded |
| Evidence | branch head, typecheck exit code, test output saved under `docs/process/jassimai-1.0-freebuff/evidence/` |
| Stop condition | a baseline failure that comes from the base itself. Record it, do not fix it silently |

---

## Phase 1 — Schema reconciliation with rehearsal (blocking for every schema step)

| Field | Value |
|---|---|
| Objective | One linear migration history; no collision; no guesswork about numbers |
| Facts checked | journal on `0d781aab` has 89 entries; last is `0088_contact_first_readiness`; `0087` is `0087_catalog_imports`; `0087_catalog_pdf_ocr` exists only on FreeBuff's old branch and is withdrawn, never merged |
| Proposed additions | `0089_catalog_intake_ocr` (FreeBuff's OCR content re-expressed against release `catalog_imports`), `0090_push_tokens`, `0091_ads_advertiser_creative_moderation` |
| Not approved yet | the numbers are the next free journal indexes, not a licence to write them. Each is approved only after its rehearsal |
| Rehearsal | fresh PostgreSQL 16 **and** 18: apply `0000..0088`, snapshot schema, apply the new file, snapshot, diff, run the paired rollback file, diff again |
| Evidence | `schema-diff` before/after, rollback diff, both engines identical, journal entries appended only |
| Safety | `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`; no `DROP`, no renumber, no edit of an applied file, no destructive backfill |
| Unknown to resolve | development, staging and production database states are **not** assumed equal. The applied version of each environment must be read from that environment before any deploy. Today: Production runs through `0079` (Claude's map), staging is older. Re-verify, do not trust |

**A database already carrying FreeBuff's old `0087_catalog_pdf_ocr` out of band gets a forward repair migration guarded by existence checks. Nothing is dropped.**

---

## Phase 2 — Jassim Ads product (new scope)

Reuse the whole existing stack. The base already has the campaign engine, quote/confirm, per-placement windows, capacity, attribution and admin placement pricing (see `JASSIM_ADS_SOURCE_PRESERVATION_AND_BUILD_MAP.md`).

| Step | Objective | Reuse | New | Evidence |
|---|---|---|---|---|
| 2.1 | Advertiser identity | account, business profile, seller classification | advertiser profile + role gate, no second account system | unit + route tests |
| 2.2 | Creative creation, preview, validation | campaign builder surface | pure validation module: lengths, characters, URL host, image rules, prohibited-claims list empty until owner supplies policy | deterministic tests, no DB |
| 2.3 | Campaign lifecycle and moderation | campaign states, per-placement status | moderation state + admin queue over existing rows | state-machine tests, admin route tests |
| 2.4 | Impressions, clicks, reporting, analytics | `promotion-attribution`, `store_promotion_events` | read-only aggregates: impressions, clicks, CTR, per placement, per day | aggregate tests on fixtures |
| 2.5 | Fraud and invalid traffic | HMAC viewer key, rate limiter | deterministic rules: duplicate viewer, impossible timing, burst, self-view | rule tests |
| 2.6 | Wallet and budget **interfaces** | `promotion-payments`, `promotion-billing`, action ledger | typed budget contract, ledger entry shape, fail-closed stubs | contract tests; no provider call; gate off |
| 2.7 | Advertiser dashboard and admin views | `AdminAdPlacements`, `AdminPromotions` | advertiser page, moderation queue view, reporting view | build + one rendered check |

Rules: one campaign engine, one billing source, one attribution path, one ledger. No new commercial price, refund rule or advertising policy is invented. `DINAR_JASSIM_ADS_PAYMENTS` stays off.

---

## Phase 3 — Unified conversation and general intelligence

| Field | Value |
|---|---|
| Objective | One engine, one loop, one tool gate, one card contract |
| Reuse | `conversation-runtime.ts`, `smart-turn.ts`, `model-gateway.ts`, `tool-registry.ts`, `action-foundation.ts`, `surface-composition.ts` |
| Work | merge FreeBuff's provider boundary and Maps turn onto the release line; wire the existing streaming and cancellation modules; one voice path |
| Not done | no second engine, no second renderer, no weakened allowlist |
| Evidence | `block-f5-unified`, `ai-authority-boundary`, `card-engine-integrity`, FreeBuff's 6 suites on the new base |

---

## Phase 4 — Documents, files, OCR and catalog

| Field | Value |
|---|---|
| Objective | One catalog pipeline: release journey + FreeBuff OCR and layout port |
| Work | port `src/catalog/*` OCR/layout/projection into `lib/catalog-import/*`; join import items to the existing publish step; progress per import |
| Evidence | catalog suites, OCR fixture with recorded accuracy, no invented price |
| Connects to | Phase 1 `0089` |

---

## Phase 5 — Provider consolidation

| Field | Value |
|---|---|
| Objective | One stack per need |
| Work | one search stack (Google's providers, FreeBuff's quota and error discipline), one voice endpoint, one push sender with one table |
| Evidence | exactly one registered provider set; one client voice call; one sender |

---

## Phase 6 — UI and generative-UI gaps

| Field | Value |
|---|---|
| Objective | Cards that answer follow-up edits |
| Work | declarative `DIAGRAM` primitive (typed nodes and edges); section patching so «بسّط الرسم» edits the same card |
| Evidence | schema validation, injection rejection, renderer snapshot |

---

## Phase 7 — Administration and observability

| Field | Value |
|---|---|
| Objective | Operators can see, and durably |
| Work | durable usage and trace store; ad moderation queue; readiness view in a panel; Ads reporting view |
| Evidence | counters survive restart; a revoked action fails the next call |

---

## Phase 8 — Isolated staging runtime verification

Each capability gets a real key, a real call and a recorded trace: model routing, search, maps, voice, email, push, catalog, OCR, Ads serving with simulated payment only, Ads reporting.

A capability becomes `RUNTIME_VERIFIED` only with that trace. Nothing becomes `ACCEPTANCE VERIFIED` without the owner.

---

## Phase 9 — Owner acceptance

39 scenarios: 27 conversation and platform, 12 Ads. Connect excluded. Financial operations excluded. Owner signs; FreeBuff does not self-certify.

---

## Evidence format for every phase

| Field | Content |
|---|---|
| Source commits reused | exact SHAs |
| Files changed | path and one-line purpose |
| Files created | path and technical justification |
| Tests run | command and real output, pass and fail |
| Blockers | typed, with the owner action needed |
| Runtime evidence | trace id, environment, timestamp — or "none" |

## Classification after the scope change

| Class | Items |
|---|---|
| Implemented and tested (deterministic) | conversation runtime, tool gate, card contract, Connect core, seller/buyer/commerce turns, Ads campaign engine, quote/confirm, attribution, admin placement pricing |
| Implemented but disconnected | Vercel gateway, voice routes, token streaming, push sender, OCR port, infinite-card schema |
| Partially tested | Maps read, cancellation, agent loop, counters durability |
| Missing | `push_tokens`, diagram primitive, import queue, durable traces, **advertiser profile, creative validation, moderation queue, reporting aggregates, invalid-traffic rules, budget interfaces, advertiser dashboard** |
| Duplicated | web search (two stacks), catalog pipeline (two trees), migration `0087`, voice (two paths) |
| Frozen | Jassim Connect |
| Out of scope | payments, charging, collection, refunds, subscriptions, settlements |
