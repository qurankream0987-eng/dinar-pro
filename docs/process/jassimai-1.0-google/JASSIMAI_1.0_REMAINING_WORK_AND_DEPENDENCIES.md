# JassimAI 1.0: Remaining Work and Dependencies

Every row is a **documented gap** with evidence. Nothing here is a redesign.

Task IDs refer to `GOOGLE_TASKS_AND_ACCEPTANCE_CRITERIA.md`.

## 1. Gap map (5 categories)

| Category | Items |
|---|---|
| **1. Exists and complete** | Ledger §A–C rows marked E2E ✓ |
| **2. Exists, not wired or not enabled** | Gemma 4 production route (config); web research (no provider); token streaming (`dual-channel-stream`, 0 importers); read-only agent loop (0 importers); prompt-cache layout; model-first router; Google card engine (unmerged); contact-first (unpushed) |
| **3. Exists, needs fixing** | Google engine S1–S5; merchant policies (not enforced, no flag); catalog import (no flag); deal terms coupled to the payment flag; `/readyz` always 503 when phone verification is deferred; Groq silent default; `speed-optimizer` dead call; contact-first UX frictions |
| **4. Missing** | Email signup without an existing session; password/account recovery; FCM push; client-abort cancellation of model calls; live-model quality evidence (JIQ-1.0); PG18 rehearsal and restore proof |
| **5. Deferred, preserved** | `DEFERRED_FEATURES_REGISTER.md` |

## 2. Gap evidence

| Gap | Evidence [V] | Task |
|---|---|---|
| Contact-first and 0088 not on GitHub | `067eb61` exists only in Claude's container | G-00, G-02 |
| Google engine not merged | `4db5d56` is not an ancestor of `187d106` | G-03 |
| Default primary model is Groq `openai/gpt-oss-120b` when nothing is configured | `model-gateway.ts:139` | G-04 |
| `:free` Gemma refused outside development | `model-gateway.ts:166-168`, `:278-283`; test GM-10. **By design; keep.** | G-04 |
| Production model configuration unknown | `BDINAR_BLOCK_MODEL_CALLS` and provider settings were not inspected (secrets rule) | G-01 |
| No token streaming | One `delta` with the final text: `routes/ai.ts:2944`; the model call is non-streaming | G-05 |
| No cancellation | No `close`/abort handling in `routes/ai.ts` (`git grep` found none) | G-06 |
| Web research disconnected | `web-research.ts` has no registered provider | G-09 |
| Card trust defects | `entity-adapters.ts:244-256` (seller-set "verified" discount); `:61-64` regex badges; `offer-integrity.ts:127,286-292` (client totals); `entitlements.ts` (client gate); `stream-ux.ts` (dedup narrowed) | G-07 |
| Email signup impossible without Google | `lib/auth.ts:497` `/auth/register` → 400 when no phone token (`:539-545`, `:574-578`). Email verification `routes/email.ts:69` needs `requireAuth`. | G-10 |
| No password reset or recovery | No reset/forgot route under `lib/auth.ts` or `routes/`. The comment at `auth.ts:701` refers to a reset that does not exist. | G-10 |
| `/readyz` 503 forever with SMS deferred | `routes/health.ts` requires `phoneVerification==="ready"`; `phone-verification.ts:86-88` | G-14 |
| Deal terms behind the payment flag | `lib/deal-payments/terms.ts` uses `lib/deal-payments/flag.ts` (`DINAR_DEAL_PAYMENTS`) | G-11 |
| Merchant policies not enforced | `effectivePolicy` is used only by `merchant-policy-turn.ts` and policy routes; no use in `commerce.ts`, `marketplace-cart.ts` or order routes | G-12 |
| Catalog import has no switch | 0087 routes are live and unflagged | G-13 |
| No FCM | `firebase-admin` appears only as a build external; no token table or sender | G-15 |
| Dead call | `conversation-runtime.ts:763-764` (`void fastIntentHint`) | G-08 |
| Contact-first friction | Publish pressed twice after editing a reviewed draft (`draft-actions.ts:286`); the same phone in two formats on the offer page; «طلباتي» still in the sidebar; 116 test suites set CHECKOUT mode | G-16 |
| No live quality evidence | All suites use a mock gateway | G-08 |
| No migration rehearsal or restore proof | — | G-17 |

## 3. Dependency graph

```
G-00 (Owner: G1 push) ─► G-01 ─► G-02 ─► G-03 ─► G-07
                                   │
                                   ├─► G-10, G-11, G-12, G-13, G-14, G-16  (parallel)
                                   ├─► G-04 ─► [Owner G-AI1 cost] ─► G-08 (JIQ baseline, routing, agent loop)
                                   │     └─► G-05 ─► G-06
                                   ├─► G-09 ─► [Owner G-AI2]
                                   └─► G-15 (0089)
All ─► G-17 (PG18 rehearsal) ─► G-18 (full verification) ─► G-19 (Owner deploy approval) ─► G-20 (prod acceptance + cleanup) ─► G-21 (evidence → Claude review)
```

**Work that waits on no Owner decision:**
- G-01 (after G-00), G-02, G-03, G-05, G-06, G-07;
- G-10 to G-16;
- G-04's code part.

These proceed immediately.

## 4. Owner decisions still open

These are genuinely new or still unanswered. The Owner's fixed product decisions are not re-asked.

| ID | Decision | Evidence and options | Blocks |
|---|---|---|---|
| **G1** | Allow Claude to push `claude/core-readiness` (`067eb61`) and this package | Without it, contact-first and 0088 are lost to Google | G-02 onward |
| **G-AI1** | Cost of the paid ZDR Gemma 4 route | Free routes are non-ZDR (Google AI Studio only) and stay refused. Options per 1M tokens: 31B on `deepinfra/fp8` $0.20/$0.40; 26B-A4B on `deepinfra/fp8` $0.07/$0.34. Estimate ≈ $0.002 per turn (31B). Needs a monthly cap. | G-04 live part, G-08, any real-model test |
| **G-AI2** | Web research provider and budget, or explicit deferral | No provider exists. A paid key requires approval. | G-09 |
| **G-AI3** | Budget for JIQ-1.0 runs (≥ 300 scenarios × modes) | Roughly a few USD per full run at the 31B prices above (estimate) | G-08 |
| **G4** | PDF import and merchant policies inside 1.0 (enforced) or shipped OFF | Both work after G-12 and G-13 | Flag defaults |
| **G-DB1** | Rehearsal data: synthetic data or a copy of a Production backup | — | G-17 |
| **G-ENV** | Google may read the **status** (set/unset, never values) of `BDINAR_BLOCK_MODEL_CALLS`, `DINAR_AI_*` and the Railway source pin | — | G-01 |
| **G-REL** | Deploy approval, and Production acceptance with test accounts | Standing rule: no push/merge/deploy to Staging or Production without the Owner | G-19, G-20 |
