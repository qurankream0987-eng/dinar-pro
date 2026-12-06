# JassimAI 1.0: Google Tasks and Acceptance Criteria

Executor: **Google**. Reviewer after launch: **Claude**.

## Fields in every task

| Field | Meaning |
|---|---|
| ID | Task identifier |
| Priority | P0 = release blocker; P1 = required for 1.0; P2 = 1.0 quality |
| Gap | Evidence for the gap; see `REMAINING_WORK` |
| Files / branches | Where the work happens |
| Builds on | Earlier work this task depends on |
| Do | Exact instructions |
| Deps | Prerequisite tasks or decisions |
| Accept | Acceptance tests |
| Proof | Evidence required |
| Risk / rollback | What can go wrong, and how to undo it |

## Global rules for every task

- **One commit per task** on the release branch `release/jassimai-1.0`.
  - Message: `G-xx: <summary>`.
  - Never rewrite history. Never force-push. No bare `git stash`.
- **Keep everything that exists:**
  - no deletion of branches, commits, migrations or documents;
  - no second system next to an existing one (gateway, runtime, search, card composer, auth).
- **Contract changes:**
  - change OpenAPI first, then regenerate `lib/api-zod` and the generated clients;
  - never hand-edit generated `api.ts`.
- **Migrations:**
  - next free number only (0089, 0090 …);
  - never edit 0001–0088;
  - append to the journal only.
- **Flags:** every new capability that is not core ships behind a flag that is OFF in Production until G-20.
- **Tests:**
  - every bug fix starts with a test that fails before the fix;
  - mock-model results are reported separately from live-model results.
- **Secrets:**
  - never print or commit them;
  - read status only (set/unset);
  - the Owner enters keys in Railway.
- **No paid calls** before the matching Owner approval: G-AI1, G-AI2, G-AI3.
- **Scope:** payments, Whop, wallet, commissions, subscriptions, Ads and live Connect stay **OFF and untouched**.

---

## G-00: Preconditions

- **Priority:** P0.
- **Gap:** `067eb61` and this package exist only in Claude's container.
- **Do:**
  1. The Owner approves G1. Claude then pushes `claude/core-readiness` (with the package committed on it).
  2. Google verifies `git rev-parse origin/claude/core-readiness`. The result must contain `067eb61` and the package commit.
- **Accept:** both SHAs resolve on `origin`.
- **Proof:** command output.
- **Risk / rollback:** none (additive branch).

## G-01: Verify repository, Production and environment (read-only)

- **Priority:** P0.
- **Files / branches:** all branches listed in `REPOSITORY_AND_BRANCH_MAP.md`.
- **Do:**
  1. `git fetch`. Re-verify every SHA in the map. Document any drift.
  2. Railway metadata only:
     - Production deployment SHA (expected `ca942a8`);
     - service names;
     - the source pin.
  3. With G-ENV: report **set or unset** (never values) for:
     - `BDINAR_BLOCK_MODEL_CALLS`
     - `DINAR_AI_PROVIDER`, `DINAR_AI_MODEL`
     - `DINAR_PHONE_VERIFICATION_MODE`
     - `RESEND_*`
     - `FIREBASE_*`
     - `DINAR_DEAL_PAYMENTS`, `DINAR_JASSIM_ADS*`, `DINAR_CONNECT_LIVE_CALLS`
  4. Production migration ledger: a read-only `SELECT` of the applied migration count and last hash. Expected 0079.
- **Accept:** the drift table is complete; there are no writes.
- **Proof:** `docs/process/jassimai-1.0-google/evidence/G-01.md`.
- **Risk / rollback:** none.

## G-02: Create the release branch and merge contact-first

- **Priority:** P0.
- **Deps:** G-00, G-01.
- **Builds on:** base `187d106`, `ae64cef`, `067eb61`.
- **Do:**
  1. `git switch -c release/jassimai-1.0 187d106ec057e52848f9d920b24804e07a2f7bf1`.
  2. `git merge --no-ff origin/claude/core-readiness`.
  3. Resolve the 10 conflicts as specified in the branch map §5:
     - journal and manifest: 0087 then 0088;
     - regenerate OpenAPI clients;
     - register both routers.
  4. Run `pnpm -r typecheck` and the builds.
- **Accept:**
  - suites green: contact-first 22/22 plus browser, core-entity-cards 15/15, g2 92/92, block-e 46/46, f5 29/29, conversation 29/29, commerce 24/24, catalog-import suites;
  - experience-upgrade failures are a subset of the base list (ledger §F).
- **Proof:** test logs with counts; journal ends with `0088_contact_first_readiness`.
- **Risk / rollback:** a bad conflict resolution. Re-do the merge on a fresh branch from `187d106`. Never rewrite the pushed branch.

## G-03: Merge the Google Universal Smart Card Engine

- **Priority:** P0.
- **Deps:** G-02.
- **Builds on:** `4db5d56`, the 1A-4 renderer, `ae64cef` entity cards.
- **Do:**
  1. `git merge --no-ff origin/google/universal-smart-card-engine`. This is a real 3-way merge. **Never a tree snapshot**: a raw diff deletes 19.7k lines.
  2. Resolve the 3 conflicts:
     - `StoreBuilderPreviewCard.tsx`
     - `SearchCompareDrawer.tsx`: keep optional provenance and remove the hardcoded `NATIVE_STORE`
     - `ss01-store-builder.test.tsx`
  3. Where Google's engine and Claude's `ae64cef` entity cards overlap: **the server card contract (`dinarConversationTurn`) stays the authority.** Google's adapters render it.
  4. One renderer path per entity type. List the mapping in the commit body.
- **Accept:**
  - `universal-smart-card-engine.test.tsx` green;
  - `ss01` green;
  - core-entity-cards green;
  - browser 390 and 1440 shots.
- **Proof:** test logs; the mapping table.
- **Risk / rollback:** a duplicate renderer. The commit body must show the single mapping. Revert the merge commit if needed.

## G-04: Gemma 4 via OpenRouter, with no silent substitution

- **Priority:** P0.
- **Gap:** default Groq (`model-gateway.ts:139`); production configuration unknown.
- **Builds on:** `resolveAIProviderConfiguration` OPENAI_COMPATIBLE branch (`model-gateway.ts:233-310`), tests GM-01..GM-10, `lib/ai-spend.ts`.
- **Verified identifiers** (OpenRouter public catalog, 2026-12-06):

  | Model ID | Context | Tools |
  |---|---|---|
  | `google/gemma-4-31b-it` | 262,144 | yes |
  | `google/gemma-4-26b-a4b-it` | 262,144 | yes |

  - The `:free` variants are served only by Google AI Studio and are not ZDR. **They stay refused outside development.** Do not change that rule.
  - Before configuring, re-check availability and pricing via `GET https://openrouter.ai/api/v1/models/<id>/endpoints`. This is free and needs no key.
- **Do (code, no paid calls):**
  1. **Fail closed (B-AI5).** When `NODE_ENV=production` or the deployment is restricted, an unset `DINAR_AI_PROVIDER` must **not** resolve to GROQ. The gateway reports `not_configured`. Turns then degrade honestly: deterministic paths still work and the model portion says it is unavailable.
  2. **Family guard (B-AI6).** In production, PRIMARY, FALLBACK and HEAVY model IDs must match `^google/gemma-4-`. Otherwise configuration fails, unless `DINAR_AI_ALLOW_NON_GEMMA=true` is explicitly set by the Owner.
  3. **Served-model check.** Log the provider, model and `x-openrouter`/response `model` field on every turn (structured log; no content). Keep GM-03 (refuse a response whose model differs from the pinned one).
  4. **Configuration names** (the Owner sets values after G-AI1):
     ```
     DINAR_AI_PROVIDER=OPENAI_COMPATIBLE
     DINAR_AI_BASE_URL=https://openrouter.ai/api/v1
     DINAR_AI_MODEL=google/gemma-4-31b-it
     DINAR_AI_PROVIDER_ORDER=<one ZDR slug supporting tools, e.g. deepinfra/fp8>
     DINAR_AI_DATA_COLLECTION=deny
     DINAR_AI_ZDR=true
     DINAR_AI_REQUIRE_PARAMETERS=true
     DINAR_AI_API_KEY=<Owner, Railway only>
     DINAR_AI_FALLBACK_*  (same model id, a different ZDR slug)
     spend cap via lib/ai-spend.ts
     ```
  5. Keep `BDINAR_BLOCK_MODEL_CALLS=1` in Production until G-AI1 is approved.
  6. Readiness reports `model: configured | not_configured | blocked` as **informational**. The model is not a liveness gate, because deterministic commerce must stay available.
- **Gateway behaviour to verify (mock transport):**
  - retry 0–2 on 5xx and network errors;
  - no retry on 401, 402, 403 or quota;
  - deadline;
  - circuit breaker;
  - output cap 8192;
  - tool-call parsing;
  - context at most `MAX_HISTORY_CHARS` plus the compressor.
- **Accept:**
  - new tests:
    - production with no provider → no Groq call, readiness `model: not_configured`;
    - non-Gemma ID in production → configuration error;
    - Gemma OpenRouter config resolves exactly (base URL, model, provider order, ZDR, deny);
    - `:free` in production → refused (existing GM-10);
  - all GM tests green.
- **Live part.** Only after G-AI1 and the Owner sets the key, in an isolated evaluation context:
  1. one connection smoke call;
  2. then a 10-turn real conversation.

  Record the six-level status:

  | Level | Status |
  |---|---|
  | 1 | Code exists |
  | 2 | Provider integration |
  | 3 | Model ID set |
  | 4 | Connection OK |
  | 5 | Real conversation OK |
  | 6 | JIQ pass |
- **Proof:** test logs; the six-level table; spend recorded.
- **Risk / rollback:** wrong configuration in Production. Rollback: set `BDINAR_BLOCK_MODEL_CALLS=1` (Owner); the app keeps running deterministically.

## G-05: Real token streaming

- **Priority:** P0.
- **Gap:** `routes/ai.ts:2944` sends a single `delta`.
- **Builds on:** the SSE events status / delta / complete; `dual-channel-stream` (0 importers; reuse it); `stream-ux.ts`.
- **Do:**
  1. Stream model text tokens from the gateway (`stream: true` on OPENAI_COMPATIBLE) as incremental SSE `delta` events.
  2. The server keeps authority: cards, actions and receipts are sent only in `complete`, after validation.
  3. The final persisted text must equal the concatenated deltas, or the server sends `replace` with the validated text. For example, if the server strips model-invented card fences (1A-3), it must correct the streamed text.
  4. Deterministic turns may send a single delta.
  5. Client: render deltas incrementally. Fix S5: dedup by event sequence number, not by text heuristics. Add regression tests for Arabic short-token replay.
  6. Measure TTFT and total time.
- **Accept:**
  - 500 streamed mock turns with no lost or duplicated tokens;
  - Arabic short tokens such as «لا» and «نعم» are preserved;
  - cards only in `complete`;
  - TTFT p50 ≤ 1.5 s and p95 ≤ 3 s on the live route (after G-AI1).
- **Proof:** test logs; TTFT histogram (mock, and live when allowed).
- **Risk / rollback:** flag `DINAR_AI_STREAMING` (default ON after the tests pass). OFF restores the single-delta behaviour.

## G-06: Cancellation, retry and disconnect

- **Priority:** P1.
- **Gap:** no abort handling in `routes/ai.ts`.
- **Do:**
  1. On client disconnect or an explicit cancel endpoint, abort the in-flight model request (AbortSignal through the gateway). Release the spend reservation. Persist the turn as `cancelled`.
  2. Pending actions stay unconfirmed.
  3. Client retry of the same turn is idempotent (client turn ID), so there are no duplicate turns or duplicate replies.
- **Accept:**
  - an abort mid-stream stops gateway consumption (mock asserts the abort);
  - a retry with the same ID yields one persisted turn;
  - no contradictory duplicate replies.
- **Proof:** tests.
- **Risk / rollback:** revert the commit.

## G-07: Card engine integrity (S1–S4)

- **Priority:** P0.
- **Gap:** `entity-adapters.ts:244-256`, `:61-64`; `offer-integrity.ts:127,286-292`; `entitlements.ts`.
- **Do:**
  - **S1.** Add the server field `verifiedReference` (`{priceMinor, source:"PRICE_HISTORY", observedAt}`) to listing results, computed only from server price history. The adapter shows «خصم موثّق» only from it. `listing.attributes.referencePriceVerified` and `originalPrice` are ignored for badges.
  - **S2.** Wholesale and bundle badges come only from server-classified fields. The regex may only hint search intent.
  - **S3.** The server returns `discountPercent` and `totalMinor` (price × MOQ, options). The client formats only. Add a mismatch test: tampered client values are never shown as authoritative.
  - **S4.** `entitlements.ts` reflects a server entitlement response. Paid plans are deferred, so everything resolves to the free entitlement and no upsell action is shown.
  - **All cards:** no action button unless the server marks the action available. Loading, success, failure and unavailable states must be visible.
- **Accept:**
  - a seller sets `referencePriceVerified:true` in attributes → no badge;
  - the price-history-backed reference → badge;
  - card totals equal server totals in 100 % of fixtures;
  - no dead buttons (browser test enumerates buttons and their server availability).
- **Proof:** tests and screenshots at 390 and 1440, RTL and English.
- **Risk / rollback:** revert per sub-commit if needed. Split S1–S4 inside one task commit only if reviewers ask.

## G-08: Intelligence evaluation (JIQ-1.0), routing mode, agent loop

- **Priority:** P0.
- **Gap:** no live evidence; LEGACY default; unwired loop; dead `speed-optimizer` call.
- **Builds on:** `test/live-model-benchmark*.ts`, `run-benchmark.mjs`, `intelligence-routing-eval.test.ts`, `wave05-d14-evaluation`, `w06-d17-retrieval-quality`.
- **Do:**
  1. Delete `conversation-runtime.ts:763-764` (`void fastIntentHint`). Keep `speed-optimizer.ts`.
  2. Build JIQ-1.0 on the existing harness: at least 300 frozen scenarios (Gulf, Levantine, Egyptian, MSA, English, code-switched). Areas and thresholds are in `TEST_AND_EVIDENCE_MATRIX` §A.
  3. Before the cost is approved:
     - run it in mock mode (harness correctness only);
     - optionally against `:free` in the **isolated development benchmark context** (`DINAR_GEMMA_FREE_ONLY`, `DINAR_BENCH_OPENROUTER_API_KEY`), only with Owner consent. Non-ZDR, so **synthetic prompts only, no user data**.
  4. After G-AI1 and G-AI3: baseline LEGACY, HYBRID and MODEL_FIRST on the production Gemma route. Record calls, tokens, cost, TTFT and quality.
  5. **Routing.** Pick the mode with the best quality within latency tolerance. Requirement: when a request needs reasoning or planning (open questions, compound goals, advice outside commerce), the model must lead. Fixed handlers must not swallow it. Add JIQ cases that prove this.
  6. **Read-only agent loop.** Wire `read-only-agent-loop.ts` behind `DINAR_AI_AGENT_LOOP` (OFF). Turn it ON only if JIQ planning and tool scores improve with no regression. Build no multi-agent system beyond it. `jassim-generative-os.ts` stays unwired (preserved).
  7. `prompt-cache-layout` and `model-first-router`: adopt only with measured gain.
- **Accept:**
  - the JIQ thresholds;
  - no regression beyond quality −1 point or latency +5 % versus baseline;
  - a report comparing modes.
- **Proof:** `evidence/G-08-JIQ.md` with raw JSONL.
- **Risk / rollback:** the mode is a configuration value; revert it.

## G-09: Web research

- **Priority:** P1.
- **Deps:** G-AI2.
- **Builds on:** the `web-research.ts` `registerSearchProvider` interface.
- **Do:**
  1. Register the approved provider. No second search module.
  2. Enabled by `DINAR_WEB_SEARCH_ENABLED`, with a per-turn and daily call cap.
  3. Results enter the model as tool results carrying URL, title and date.
  4. The answer must cite sources and separate facts (cited) from inferences.
  5. No sources → say so; never invent.
  6. Provider failure → honest message; marketplace search unaffected.
- **If G-AI2 is deferred:**
  - keep it OFF;
  - the assistant states it cannot browse the web;
  - JIQ search scores cover marketplace search only;
  - mark the feature "not available" in the release notes. **Do not claim it.**
- **Accept:**
  - JIQ search section: every claim cites a source; 0 fabricated URLs;
  - failure drill.
- **Proof:** tests and the live sample after approval.
- **Risk / rollback:** turn the flag OFF.

## G-10: Email signup, email verification, recovery (no SMS)

- **Priority:** P0.
- **Gap:** `lib/auth.ts:497,539-545,574-578`; `routes/email.ts:69` needs auth; no reset route.
- **Builds on:**
  - Resend email (verification only);
  - `DINAR_PHONE_VERIFICATION_MODE=DEFERRED_WITH_VERIFIED_EMAIL`;
  - `canIssueSession`;
  - Google path (`auth.ts:620-760`).
- **Do:**
  1. `POST /auth/email/challenge`, no session. It sends a Resend code and is rate-limited per IP and per email. The response is identical whether or not the email exists.
  2. `POST /auth/register` accepts `emailVerificationToken`. In deferred mode a verified email plus an unverified phone (typed twice, as today) → account and session. Without a token → refused. **Email verification is never disabled to make this work.**
  3. Recovery:
     - `POST /auth/password/reset-request` sends an email code;
     - `POST /auth/password/reset` sets the new password, revokes all sessions and is rate-limited.
  4. Google sign-in unchanged. It does not replace email verification for email/password accounts.
  5. SMS stays OFF.
- **Accept:**
  - signup with a code → session;
  - without a code → 400;
  - wrong or expired code;
  - enumeration-safe responses;
  - reset revokes sessions;
  - login and logout;
  - deferred mode unset → today's behaviour;
  - Google tests unchanged.
- **Proof:** tests; Resend mocked in tests. A live Resend email goes only to the Owner's test inbox during G-20.
- **Risk / rollback:** flag `DINAR_EMAIL_SIGNUP` (OFF restores today's behaviour).

## G-11: Non-financial deal terms decoupled from payments

- **Priority:** P1.
- **Gap:** `lib/deal-payments/terms.ts` is gated by `DINAR_DEAL_PAYMENTS`.
- **Do:**
  1. A new flag `DINAR_DEAL_TERMS` gates:
     - terms versions (0085);
     - dual approval;
     - status;
     - contact consent.
  2. Payment-method proposal, instruction sharing and `AWAITING_PAYMENT` states stay under `DINAR_DEAL_PAYMENTS`=OFF.
  3. UI copy: a non-binding record of the agreed details, not a payment contract.
- **Accept:**
  - agreement with payments OFF writes **0** `deal_payment_agreements` rows;
  - supersede resets approvals;
  - consent stays separate.
- **Risk / rollback:** turn the flag OFF.

## G-12: Merchant policies, enforced or hidden

- **Priority:** P1.
- **Gap:** see `REMAINING_WORK` §2.
- **Do:**
  1. Add flag `DINAR_MERCHANT_POLICIES`.
  2. When ON:
     - enforce store pause and availability / out-of-stock on «تواصل مع البائع» (contact-first);
     - enforce `MIN_ORDER` and `COD_AREAS` inside order creation when CHECKOUT mode is used (dormant in 1.0);
     - violations return a typed 409.
  3. When OFF: routes return 404 and the policy turn is skipped.
  4. Payment-related policy kinds stay OFF.
  5. `agent/commerce-build` M2 may be read for ideas; **never merged**.
  6. **Owner G4: policies are IN 1.0 and enforced.** Flag ON in 1.0 after the tests pass; it is the kill switch. When OFF, every policy display is hidden; no UI implies enforcement the server does not do.
- **Accept:**
  - a paused store → contact blocked with a clear message;
  - old orders untouched;
  - concurrency test.
- **Risk / rollback:** turn the flag OFF.

## G-13: PDF catalog import switch

- **Priority:** P1.
- **Do:**
  1. Add `DINAR_CATALOG_IMPORT`. OFF → routes 404 and the conversational turn is skipped. ON → today's behaviour.
  2. **Default OFF in 1.0** (Owner G4: deferred, preserved).
- **Accept:** both states are tested.

## G-14: Truthful `/readyz`

- **Priority:** P0.
- **Gap:** `routes/health.ts`; `phone-verification.ts:86-88`.
- **Do:**
  1. Report `phoneVerification:"deferred"` when the mode is `DEFERRED_WITH_VERIFIED_EMAIL` and no provider is registered. It counts as ready.
  2. Database, migrations and required configuration (for example Resend when `DINAR_EMAIL_SIGNUP` is ON) still gate.
  3. Model status is informational (G-04).
  4. Update OpenAPI.
- **Accept:** 4 cases:
  - unset → 503;
  - deferred and all else ready → 200;
  - deferred with pending migrations → 503;
  - provider registered → ready.

## G-15: Firebase push notifications

- **Priority:** P1.
- **Gap:** no implementation.
- **Do (server):**
  1. Migration **0089** `push_tokens`.
  2. Authenticated register and delete endpoints with a device cap and rate limit.
  3. Lazy `firebase-admin` initialization: the server boots without it, and readiness reports push as informational.
  4. Send from the existing notification creation point.
  5. Minimal payload (no private message content).
  6. Deep links validated against the session.
  7. Per-category preferences.
  8. Invalid-token pruning.
- **Do (client):**
  1. Ask permission after a user action.
  2. Service worker.
  3. Foreground in-app notification centre.
  4. Background notification.
  5. Delete the token on logout.
- **Accept:**
  - mocked transport tests;
  - ownership isolation;
  - delivery to the Owner's test device during G-20.
- **Risk / rollback:** flag `DINAR_PUSH` OFF. 0089 is additive.

## G-16: Contact-first polish

- **Priority:** P2.
- **Gap:** `CORE-READINESS-CONTACT-FIRST-2026-12-06.md` §4.
- **Do:**
  1. After editing a reviewed draft, renew the review in the same reply, so the seller presses publish once. Server safety (`draft-actions.ts:286`) is kept.
  2. Show one normalized phone format on the offer page.
  3. Hide «طلباتي» when not in CHECKOUT mode.
  4. Mark the 116 suites that set CHECKOUT mode as checkout-only, and add contact-first equivalents where the journey is user-visible.
  5. Report the count of listings hidden for a missing photo or phone with the read-only script `audit-publication-requirements` (Production read during G-20; Owner informed).
- **Accept:**
  - browser guest-first-sell passes with a single publish;
  - the phone format is uniform.

## G-17: PG18 migration rehearsal and restore proof

- **Priority:** P0.
- **Deps:** all migrations final; G-DB1.
- **Do:**
  1. On a disposable PostgreSQL 18 instance, load the G-DB1 data and run `migrate-release.mjs` 0080 → 0089.
  2. Per migration: duration, locks, constraint validation, row-count checksums. 0086 needs duplicate detection first.
  3. Boot the release build: `/readyz` must return 200.
  4. Run the full regression.
  5. Boot `ca942a87` (Production code) against the migrated database to prove code rollback.
  6. **Synthetic data only (Owner G-DB1).** `pg_dump` the migrated synthetic DB, restore it into a fresh disposable instance and boot it. Document (do not execute) the Production restore procedure. Verify FK and CHECK integrity and that migration numbers are unique.
  7. Destroy the disposable instances.
- **Proof:** `evidence/G-17.md`.
- **Risk / rollback:** none to Production.

## G-18: Full verification

- **Priority:** P0.
- **Do:** run the complete `TEST_AND_EVIDENCE_MATRIX`:
  - all suites;
  - browser at 320, 390, 768 and 1440 in RTL and English;
  - security review (server-authority negative tests, IDOR, consent, rate limits);
  - DB profile p95 per tool on synthetic volume;
  - the JIQ final run.
- **Accept:**
  - failures ⊆ the base list;
  - 0 critical or high security findings;
  - the metric targets met.

## G-19: Production release

- **Priority:** P0.
- **Deps:** G-18 and Owner approval G-REL.
- **Do:** follow `PRODUCTION_RELEASE_AND_ROLLBACK_PLAN.md` exactly.

## G-20: Production acceptance and cleanup

- **Priority:** P0.
- **Do:** follow the release plan §5–§6:
  - isolated test accounts;
  - tagged records;
  - live Gemma tests if G-AI1 is approved;
  - cleanup with before and after counts.

## G-21: Evidence package for Claude's post-launch review

- **Priority:** P0.
- **Do:** create `evidence/INDEX.md` linking to:
  - every task's proof;
  - commit SHAs;
  - the deployed SHA;
  - test logs (mock and live separated);
  - JIQ results;
  - spend;
  - known issues.

  Then hand over to Claude.
