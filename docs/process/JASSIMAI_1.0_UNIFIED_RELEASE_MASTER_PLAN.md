# JassimAI 1.0 — Unified Release Master Plan (Revision 2: Intelligence-First)

| | |
|---|---|
| **Status** | Read-only architectural review, second pass. Nothing was implemented, merged, migrated, deployed or committed. |
| **Date** | 2026-12-06 |
| **Repository** | `github.com/qurankream0987-eng/dinar-pro`, fetched 2026-12-06 (152 remote branches) |
| **Code SHA** | All code citations refer to `187d106ec057e52848f9d920b24804e07a2f7bf1` unless another SHA is named |

**Evidence markers**

| Marker | Meaning |
|---|---|
| **[V]** | Verified from git objects or code in this session. |
| **[V-test]** | Verified by tests run earlier in this session. Local runs, disposable PostgreSQL, scripted (mock) model gateway — never a live model. |
| **[R]** | Reported by a document or agent; not re-verified. |
| **[A]** | Recommendation. |
| **[O]** | Binding Owner decision. |
| **[Q]** | Open question. |
| **[G]** | Needs Owner approval. |

**Hard limit of this review [V].** No live model call was made. Every suite in the repository runs with `BDINAR_BLOCK_MODEL_CALLS=1` or a scripted gateway (`docs/ai/MODEL_PROVIDER_BENCHMARK.md` §1). This review therefore establishes *wiring* and *contract* facts, not *live intelligence quality*. Live quality evidence requires an Owner-approved model route and budget (§5, G-AI1).

---

## 00. Owner clarification — fixed product decision (2026-12-06) [O]

1. **Simplifying buying and selling does not simplify JassimAI's intelligence.** It does not reduce reasoning, model capability, conversation quality or the Smart Card Engine.
2. **The commercial workflow is simple and frictionless:**
   - buyer and seller discovery;
   - intelligent product search and comparison;
   - context-aware Smart Cards;
   - direct buyer–seller communication;
   - a simple contact-first transaction flow;
   - independent drivers only within the approved delivery scope.
3. **This simplification must not reduce:**
   - general intelligence and reasoning;
   - intent understanding and contextual continuity;
   - planning and multi-step task execution;
   - search, research, recommendations and comparisons;
   - agent and tool capabilities where required;
   - Smart Card quality, adaptability, visual design, accuracy and interactivity;
   - the quality of the unified conversational experience.
4. **Google Gemma 4 is the primary model, accessed through OpenRouter.**
5. **No silent substitution:** Groq or any other model must never become the primary intelligence engine without notice.
6. **Verify the exact Gemma 4 identifier and its OpenRouter availability.** Complete the integration and configuration architecture, without consuming paid inference or enabling a paid route until the Owner approves its cost.
7. **Privacy and production safeguards must not be weakened** to make a free route work.
8. **Payments, Jassim Ads and live Connect stay deferred.**

**How this plan applies the decision [A]:**
- **Contact-first (0088)** is the simplification of the commercial *workflow only*.
- **No intelligence work is deferred to make room for it.** These keep their release-blocker status:
  - B-AI1: the model route;
  - B-AI2: streaming;
  - B-AI3: research;
  - B-AI4: routing chosen by evidence;
  - the agent read-loop evaluation (§3, row 9);
  - the Smart Card Engine adaptation (§7).
- **Revision 1 option withdrawn:** the option to "change the gateway rule to allow `:free` in production" (former G-AI1 alternative) is **withdrawn** under item 7.
- **Groq-as-default is now a defect, B-AI5:** the code silently falls back to Groq `openai/gpt-oss-120b` when no provider is configured (`model-gateway.ts:139`). In production this must fail closed instead (§3.2).

---

## 0. Executive summary

1. **JassimAI's intelligence architecture is real and largely connected [V]. It is not a chat endpoint over hardcoded replies.** One SSE endpoint runs a turn runtime with these parts:
   - intent and domain handlers: ~40 turn modules, more than 25,000 lines in `src/ai`;
   - a model gateway with 7 providers, retries, a circuit breaker and spend reservation;
   - a model read-tool loop;
   - canonical re-entry ("the model restates, the server executes");
   - bounded multi-step task plans;
   - extractive conversation memory with retrieval;
   - context compression;
   - server-composed cards;
   - action review and confirmation.
2. **Four intelligence release blockers exist. None is a reason to downgrade; each is a connection or configuration gap.**

| # | Blocker | Why it blocks |
|---|---|---|
| **B-AI1** | **Gemma 4 cannot run in production with the free route [V].** The gateway refuses `:free` model IDs and OpenRouter's free route in any staging or production deployment (`model-gateway.ts:166-168, 278-283`). The only production-legal Gemma 4 routes are paid. | Running Gemma 4 in production requires a paid-inference approval [G]. Without it, production has no live model. |
| **B-AI2** | **No real token streaming [V].** The SSE stream carries status events, then the whole answer as one `delta` after the turn completes (`routes/ai.ts:2944`). | The user's time-to-first-token equals the full turn latency. |
| **B-AI3** | **Web research is disconnected [V].** `searchWeb` exists but no search provider is registered in the repository (`ai/web-research.ts:1-7`). | JassimAI cannot research current external information. |
| **B-AI4** | **Default routing mode is `LEGACY` [V]** (`ai/routing-mode.ts`). Rule-based handlers answer first; the model only gets what nothing else claimed. `HYBRID` and `MODEL_FIRST` exist and are tested, but are not the default. | The choice must be made with evidence (§5), not left to an unconfigured default. |

3. **Authentication release blocker [V] (B-AUTH1).** Under the Owner's decisions (SMS deferred, Resend for email verification), **only Google sign-in can create an account in production:**
   - Phone/password registration is refused without an SMS token whenever `NODE_ENV=production` (`lib/auth.ts:76-78, 539-545`).
   - The deferred mode only rescues Google identities (`lib/auth.ts:732`).
   - Resend email verification requires an existing session (`routes/email.ts:69-71`).

   This contradicts the Owner rule that Google must not be the only path. It needs a pre-session email-verified signup.
4. **Readiness blocker [V] (B-OPS1).** `/readyz` is 503 forever when phone verification is deferred (`routes/health.ts:26-33`, `lib/phone-verification.ts:86-88`).
5. **Commerce integrity blockers [V]:**
   - merchant policies are not enforced at order time and have no switch;
   - PDF import has no switch;
   - deal terms (non-financial) are locked behind the payment flag `DINAR_DEAL_PAYMENTS`;
   - Google's card engine trusts seller-set "verified" discounts and computes totals in the browser.
6. **Release foundation [A].** `187d106e` contains Production and Staging and has every committed post-Production migration (0080–0087). It does **not** contain:
   - the two local, unpushed commits `ae64cef` and `067eb61` (contact-first, migration 0088);
   - Google's card engine `4db5d563`.

   A dry `git merge-tree` shows:
   - core-readiness → 10 conflicting files, mechanical (journal, manifest, OpenAPI, generated client, route index, three tests);
   - Google engine → 3 conflicting files.

   Recommendation: the release branch = `187d106e` + core-readiness (merged, Owner G1) + adapted Google engine. Detail in §2.
7. **Honest completeness.** A weighted capability table is in §4.3. No single percentage is claimed.

---

## 1. Verified branch and commit ancestry

| Ref | Full SHA [V] | Date | In `187d106e`? | Notes |
|---|---|---|---|---|
| Production deploy | `ca942a87fc736a92855109c7ec8170b528a5fdbb` | 2026-11-27 | Yes | Railway production (Production service) deployment (Railway Production deployment ID, Owner records) (metadata read) |
| Staging baseline | `bbfe8f3be7c21bf031ca9f052ed5b70ce6ffb785` | 2026-11-13 | Yes | Migrations through 0062. **Older than Production.** |
| `origin/main` | `b1b20e513ed25952bc086778fb71af88adcc54ba` | 2026-10-26 | Yes | 869 commits behind; migrations through 0039. **Never a base.** |
| Candidate | `187d106ec057e52848f9d920b24804e07a2f7bf1` | 2026-12-06 | — | 120 commits after Production. Migrations 0080–0087. |
| Local `ae64cef` | `ae64cef2b4cea3e764a7154eab1f109ae8a661f2` | 2026-12-05 | No | Parent `cf28c94` (in the candidate). 33 files. Not pushed. |
| Local `067eb61` | `067eb619cc7003433626ebe2f780ff0ade64d77c` | 2026-12-06 | No | On `ae64cef`. 299 files, migration 0088. Not pushed. |
| Google card engine | `4db5d5634c8cd8fd7a7124f80e318016ca0562b7` | 2026-12-06 | No | Fork point `2393631`, 68 behind. 16 files. |
| AI Brain V2 | `80b2ff97d01a17f89cc8ee19d251618c9113299b` | 2026-11-27 | No (commit), **Yes (content)** | All 7 modules are byte-identical in the candidate. |
| Google UI foundation | `1bcbf97f66e8c4f95e203aa27b15dfbed0f0e668` | 2026-11-26 | No | Docs only (UI audit, FCM prep). |

**Work outside the candidate [V].** 58 branches have commits not in `187d106e`. The material ones:

| Branch | Content | Classification |
|---|---|---|
| `freebuff/jassim-connect-universal` (7) | Connect, universal commerce engine | Deferred [O] |
| `agent/commerce-build` (3) | Ads, M2 policy enforcement, M3 checkout. **Its own `0084_store_checkout_sessions.sql` collides** with the candidate's `0084_ad_placement_campaigns.sql`. | Never merge; reference only |
| `google/jassim-intelligent-commerce-payment-engine` (1) | Payment-adjacent "commerce brain" | Deferred / needs review |
| `claude/jassim-ads-*`, `claude/jassim-smart-ads` | Ads | Deferred |
| `google/ui-01..15`, `google/ai-01..07` | Per-task slices | AI slices superseded by Brain V2 content already in the candidate. UI slices need the missing R2 audit. |
| `antigravity/qa-campaign`, `claude/google-agent-brief` | Evidence and briefs | Preserve |
| `claude/fix-xss-test-locale` (1) | Test locale pin | Small include candidate |

**Nothing essential to 1.0 is lost by choosing the candidate, provided:**
- the local commits are pushed and merged (G1);
- the Google engine is integrated as in §7.

**Missing source documents [V]:**
- `STAGING_VS_PRODUCTION_AUDIT.md`, `STAGING_WORK_PRESERVATION_LEDGER.md` and `UNIFIED_INTEGRATION_RECOMMENDATION.md` are on no branch and not on disk.
- `R2-AUDIT-REPORT.md` was not delivered; only the task brief `docs/handoff/gemini/TASK-R2-GOOGLE-WORK-AUDIT.md` exists.

---

## 2. Canonical release foundation

**Recommendation [A]:**
- **Base:** `187d106ec057e52848f9d920b24804e07a2f7bf1`.
- **Then, on the isolated release branch after G2:**
  1. Merge local core-readiness (`067eb61`, after it is pushed, G1). It has 10 mechanical conflicts:
     - `_journal.json` and `release-manifest.json`: keep 0087, then 0088;
     - `openapi.yaml` and the generated `api.ts`: regenerate after merging;
     - `routes/index.ts`: register both routers;
     - `clone-migration-guard.ts`;
     - tests `readiness`, `development-tls` and `tsconfig.surfaces`;
     - `lib/api-zod/package.json`.
  2. Integrate the Google engine adapted per §7 (3 conflicts: `StoreBuilderPreviewCard.tsx`, `SearchCompareDrawer.tsx`, `ss01-store-builder.test.tsx`).

**Why the candidate rather than a newer line [V]:**
- No remote branch holds a newer Claude line.
- Every newer branch is either deferred scope, docs or evidence, or the Google engine.

**Risk if G1 is refused:**
- Contact-first and 0088 stay out of 1.0.
- The visible commerce journey is then the cart/checkout path, while payments are deferred [O]. It would need a non-payment completion path. Contact-first is that path.

### 2.1 The local commits

| Commit | What it does [V] | Impact |
|---|---|---|
| `ae64cef` | Universal entity cards with a consented public phone; business directory read | Additive. Cards for all business types. |
| `067eb61` | Publication requires a real photo and a consented, market-valid phone on every path. «تواصل مع البائع» replaces the cart by default, and the cart stays dormant behind `BDINAR_COMMERCE_MODE=CHECKOUT`. Explicit complements; approved-driver discovery; two-sided sale confirmations. Search fixes. Migration 0088. | Its report is `docs/process/CORE-READINESS-CONTACT-FIRST-2026-12-06.md`. **Behaviour change:** existing listings without a photo and a consented phone are **hidden at read time, not modified**. The audit script `audit-publication-requirements` counts them. |

**Tests [V-test]:** contact-first 22/22, its browser journey 1/1, and about 20 regression suites green. The remaining failures match base `cf28c94` exactly.

**Does contact-first belong in 1.0? [A] Yes.** It is the only verified buyer–seller completion path that involves no payment. That matches the Owner's §7 requirement for "non-financial merchant/customer communication without coupling to a payment provider".

**Precondition [G]:** the Owner sees the hidden-listing count in Production before release (read-only audit), so that existing sellers are invited to add a photo and phone.

### 2.2 Migration 0088 (`067eb61:lib/db/drizzle/0088_contact_first_readiness.sql`) [V]

**Changes:**
- `business_profiles.photos` jsonb, default `[]`, with a CHECK constraint;
- `driver_profiles`: `public_phone`, `public_phone_consent_at`, `delivery_price_note`, plus a CHECK constraint;
- new table `sale_reports`: unique on `(listing_id, buyer_id)`, plus two indexes.

**Properties:**
- Additive. Nothing is dropped. No data is rewritten (constant defaults).
- Numbered after 0087 and journalled after 0087. No collision on any branch.
- Relationship to `ae64cef`: the business-card photo and phone requirement introduced in `ae64cef` is made publishable by 0088's `photos` column.

---

## 3. Complete intelligence architecture map (actual execution path)

**Entry point.** `POST /api/ai/conversations/:id/turns` (`routes/ai.ts:2285`):
1. Authenticate; check conversation ownership and market.
2. Check attachments (images, video, vision).
3. Open SSE (`routes/ai.ts` ≈2387).
4. Call `runTurn` → `executeAiConversationTurn` (`conversation-runtime.ts:723`).
5. Record action receipts.
6. Compose cards.
7. Persist.
8. Send `delta` (whole answer) and `complete`.

Each component is rated on four questions:

| Question | Meaning |
|---|---|
| **Code** | Does the code exist? |
| **Wired** | Is it connected to the real execution path? |
| **Operational** | Does it run with the current configuration? |
| **E2E** | Has it been demonstrated by a meaningful end-to-end test? |

| # | Component | Where [V] | Code | Wired | Operational with prod config | E2E evidence | Gap → classification |
|---|---|---|---|---|---|---|---|
| 1 | Model gateway | `ai/model-gateway.ts` (1376 lines): `resolveAIProviderConfiguration`, `resolveAIModelRuntimeConfiguration`, retries `DINAR_AI_MAX_RETRIES`, output cap `MAX_OUTPUT_TOKENS` 8192, circuit breaker (events logged in `index.ts`) | Yes | Yes | **Unknown [Q]:** `BDINAR_BLOCK_MODEL_CALLS` and provider settings in Production were not inspected. `"1"` blocks every call (`:1249, :1352`). | Gateway contract suites [R: `gemma-gateway-readiness` 11/11 in evidence JSONL] | Configuration → **B-AI1** |
| 2 | Gemma 4 | `GEMMA_FREE_MODELS` (`:104-107`); free-only path (`:169-181`) | Yes | Yes (as primary slot) | **No, on the free route:** refused in staging/production (`:166-168`, `:278-283`). A production Gemma 4 route is legal only as `OPENAI_COMPATIBLE`: pinned OpenRouter provider, non-free model, `ZDR=true`, `DATA_COLLECTION=deny`; or a direct provider such as DeepInfra (test GM-06/GM-10). **Both are paid.** | Qualification docs [R: `FREE_MODEL_QUALIFICATION_2026-11-13.md`, `DINAR_GEMMA4_MODEL_COMPARISON.md`] | **B-AI1, release blocker.** Needs an Owner decision on a paid Gemma route and budget [G]. |
| 3 | OpenRouter / provider abstraction | 7 providers: GROQ, OPENROUTER, OPENAI, REPLIT_OPENAI, OPENAI_COMPATIBLE, GEMINI (benchmark-only), DEEPSEEK; PRIMARY / FALLBACK / HEAVY slots | Yes | Yes | **Default primary is GROQ `openai/gpt-oss-120b`** when nothing is configured (`:139`) | Gateway tests [R] | The model the Owner selected is not the code default. It must be set explicitly. |
| 4 | Routing, fallback, recovery | Routing modes LEGACY / HYBRID / MODEL_FIRST / SHADOW (`ai/routing-mode.ts`; default **LEGACY**); FALLBACK slot; HEAVY tier (`DINAR_AI_TIERING`); `executeWithRoutingMode` (`conversation-runtime.ts:1142-1191`). Bounded model consultations: one per soft miss; decision turns never reach the model. | Yes | Yes | Yes (LEGACY) | `model-native-routing`, `intelligence-routing-eval` suites [R]; SHADOW comparison done earlier [R] | **B-AI4:** choose the mode with evidence (§5) |
| 5 | Intent recognition | `intent.ts`, `marketplace-intent.ts`, `arabic-normalization.ts`, `search-query.ts`, per-domain turn modules (buyer, seller, business, employment, delivery, negotiation, inquiry, promotion, driver, deal) | Yes | Yes | Yes (deterministic) | Large suites (e.g. g2 92/92, conversation 29/29) [V-test] | Rule-based first in LEGACY. Model understanding only on unclaimed or soft-miss turns. |
| 6 | Context and continuity | `context-compressor.ts`, wired via `model-turn.ts:13, 631` (L2 warm digest); history in `modelMessagesFor` (`model-turn.ts:810`); result-reference resolution («الأول», ordinals; core-readiness adds English ordinals) | Yes | Yes | Yes | `context-compression` 5/5 [R, LAUNCH-SCOPE task 2]; multiturn suites | Quality target pending (LAUNCH-SCOPE task 6: capture ≥ 90 %, error ≤ 5 %) |
| 7 | Memory and retrieval | `conversation-memory.ts` (D17): extractive per-conversation summaries, trigram index, owner-scoped; `personal-memory-policy.ts` controls | Yes | Yes (`context.conversationMemory` into model messages) | Yes | `w06-d17-retrieval-quality` [R] | Extractive, not semantic. No embeddings, by Owner cost rule. Acceptable for 1.0. |
| 8 | Planning / multi-step | `task-plan.ts`: compound requests split into at most 3 steps (`MAX_STEPS`), executed one per «التالي»; model may propose `taskPlanProposal` (`conversation-runtime.ts` ≈1250) | Yes | Yes | Yes | command-a suites [R] | **Limitation:** sequential, user-paced, at most 3 steps; no autonomous decomposition. Not a blocker; enhancement in §9. |
| 9 | Agent orchestration (supervisor–worker) | No supervisor–worker framework in the runtime. `jassim-generative-os.ts` exists with **0 importers [V]**. The read-only agent loop `read-only-agent-loop.ts` exists with **0 importers [V]**. | Partial | **No** | — | — | **Honest finding:** JassimAI orchestrates through one runtime plus a model read-tool loop, not through multiple agents. If multi-agent orchestration is part of the 1.0 identity, it is **unimplemented** → release blocker by Owner definition [Q]. Recommendation: treat the bounded read-only loop as the 1.0 "agent" and wire it behind a flag with evidence (§5). |
| 10 | Tool discovery, selection, invocation | `tool-registry.ts` (searchListings, getResource, compareListings, recommendListings, openSurface, addToCart, …); `model-capability-tools.ts`, `model-read-capabilities.ts`; model read-tool loop (`model-turn.ts:816`: "after each result, either make another allowed read…"); continuation state persisted (`modelToolContinuation`, `routes/ai.ts` onModelToolProgress) | Yes | Yes | Yes when a model is available | ai-authority-boundary and tool suites [R] | The model reads; it never writes. Writes are review → confirm by the server. |
| 11 | Task runtime and lifecycle | `action-foundation.ts` (pending actions, confirm/cancel, expiry); `action-receipts.ts`; `draft-actions.ts` (stale-review expiry) | Yes | Yes | Yes | Many suites; experience-upgrade guest-first-sell [V-test] | Friction: the seller presses publish twice after editing a reviewed draft [V-test] (safe; UX fix later) |
| 12 | Search and retrieval | Marketplace SQL search (`search-query.ts`, C1 SQL search), business directory (core-readiness), complements; **web research `web-research.ts`: no provider registered** | Yes | Marketplace yes; web **no** | Marketplace yes; web **no** | lab-commerce, contact-first CF-11/12/21/22 [V-test] | **B-AI3:** web research disconnected. A free or approved provider is needed [G]. |
| 13 | Streaming | SSE events: status, delta, complete. Model call is non-streaming; one `delta` with the final text (`routes/ai.ts:2944`). `dual-channel-stream.ts` has 0 importers. | Partial | Status only | Yes | conversation-v2 browser [V-test] | **B-AI2** |
| 14 | Arabic and multilingual | `arabic-normalization.ts`; dialect-aware handlers; English request words and ordinals (core-readiness) | Yes | Yes | Yes | CF-21/22, g2 [V-test] | Dialect quality under the live model is **unmeasured** in this review |
| 15 | Structured outputs and cards | Strict Zod turn contract (`dinarConversationTurn`); server card composer (Stage 1A); model text cannot inject cards (1A-3); fenced `dinar-chart` visual cards limited to 2 (`model-turn.ts:328`) | Yes | Yes | Yes | core-entity-cards 15/15, browser 1/1 [V-test] | Google engine adaptation (§7) |
| 16 | Errors, retries, timeouts, degradation | Retries (0–2), deadline in `model-turn.ts`, circuit breaker, spend reservation `lib/ai-spend.ts`, honest "unavailable" turns (experience-upgrade XP tests) | Yes | Yes | Yes | experience-upgrade 20/22; the 2 failures match base [V-test] | — |
| 17 | Dead code | `speed-optimizer.ts`: pure function, result discarded (`conversation-runtime.ts:763-764`). `infinite-card-adapter`, `model-first-router`, `prompt-cache-layout`, `hybrid-search`, `dual-channel-stream`, `read-only-agent-loop`: present, 0 importers. | — | No | — | — | Delete the 2 dead lines. Wire the others only with evidence. |

### 3.2 Gemma 4 via OpenRouter: verified identifiers, routes and configuration architecture

**Source [V]:** OpenRouter's public catalog, read 2026-12-06T17:27Z.
- Endpoints: `GET /api/v1/models`, `/models/{id}/endpoints`, `/endpoints/zdr`.
- These are free metadata reads: no key, no inference, no cost.
- Prices are USD per token as published at that time. They can change.

| Model ID (exact) | Context | Tools | Free variant | Free route provider | Free route ZDR? |
|---|---|---|---|---|---|
| `google/gemma-4-31b-it` | 262,144 | yes | `google/gemma-4-31b-it:free` | Google AI Studio only | **No** (not on the ZDR list) |
| `google/gemma-4-26b-a4b-it` (MoE, about 4B active) | 262,144 | yes | `google/gemma-4-26b-a4b-it:free` | Google AI Studio only | **No** |

**Conclusion [V]:**
- The `:free` routes are served only by Google AI Studio and are **not zero-data-retention**.
- The gateway refuses them in production by design (`model-gateway.ts:166-168, 278-283`; test GM-10).
- Under Owner item 7 this stays as it is.
- **Gemma 4 in production therefore requires a paid, ZDR, pinned endpoint.** That is a cost approval, G-AI1.

**ZDR endpoints with tool support and status OK at read time [V]** (examples; one must be pinned):

| Model | Provider tag (`PROVIDER_ORDER` slug) | Quant | Price in / out per 1M tokens |
|---|---|---|---|
| `google/gemma-4-31b-it` | `deepinfra/fp8` | fp8 | $0.20 / $0.40 |
| `google/gemma-4-31b-it` | `deepinfra/turbo` | fp4 | $0.135 / $0.51 |
| `google/gemma-4-31b-it` | `crusoe` | — | $0.14 / $0.40 |
| `google/gemma-4-31b-it` | `parasail/fp8` | fp8 | $0.15 / $0.40 |
| `google/gemma-4-26b-a4b-it` | `deepinfra/fp8` | fp8 | $0.07 / $0.34 |
| `google/gemma-4-26b-a4b-it` | `google-vertex/global` | — | $0.15 / $0.60 |
| `google/gemma-4-26b-a4b-it` | `primeintellect/bf16` | bf16 | $0.10 / $0.36 |

**Rough cost per turn [A, estimate only].** Assume about 8,000 input tokens (system prompt, history, memory, tool feedback) and 600 output tokens:
- 31B on `deepinfra/fp8`: ≈ $0.0019.
- 26B-A4B on `deepinfra/fp8`: ≈ $0.0008.

Real numbers come from the gated benchmark (G-AI3), not from this estimate.

**Model choice [A]:**
- Primary: **`google/gemma-4-31b-it`** (dense; stronger reasoning).
- Efficiency tier: `google/gemma-4-26b-a4b-it`, used only if JIQ-1.0 shows no quality loss on the turns routed to it. The HEAVY/tier slot already exists (`DINAR_AI_TIERING`).
- Final pick by JIQ-1.0 under the approved budget.

**Configuration architecture — the existing code supports it with no code change [V]** (`resolveAIProviderConfiguration` OPENAI_COMPATIBLE branch, `model-gateway.ts:233-310`). These are setting names only; the Owner enters values in Railway after approval:

```
DINAR_AI_PROVIDER=OPENAI_COMPATIBLE
DINAR_AI_BASE_URL=https://openrouter.ai/api/v1
DINAR_AI_MODEL=google/gemma-4-31b-it          # exact, non-free
DINAR_AI_PROVIDER_ORDER=<one ZDR slug, e.g. deepinfra/fp8>
DINAR_AI_DATA_COLLECTION=deny
DINAR_AI_ZDR=true
DINAR_AI_REQUIRE_PARAMETERS=true
DINAR_AI_TOOL_CHOICE=REQUIRED | AUTO          # chosen by JIQ-1.0
DINAR_AI_API_KEY=<Owner, in Railway only>
DINAR_AI_MAX_OUTPUT_TOKENS, DINAR_AI_MAX_RETRIES, spend caps (DINAR_AI_SPEND_REQUIRED, ai-spend policy)
```

**Fallback [A]:**
- Same model family only, on a different ZDR provider: the `DINAR_AI_FALLBACK_*` slot with the same model ID and another pinned slug. This gives resilience without substituting another model.
- If every Gemma endpoint fails, the turn degrades honestly (deterministic paths still work; the model part says it is unavailable). It never falls back silently to another model family.

**Code changes required (implementation phase, Claude) [A]:**

| ID | Change | Tests |
|---|---|---|
| **B-AI5** | Fail closed: in a restricted deployment, an absent `DINAR_AI_PROVIDER` must not resolve to GROQ. Readiness reports `model: not_configured` (informational, or blocking per Owner). The model identity actually used (`last_served_model`) is logged per turn. | Unset in production → refuses, no Groq call; configured Gemma → resolves exactly |
| **B-AI6** | A fallback-family guard: in production, the FALLBACK and HEAVY model IDs must match `google/gemma-4-*` unless the Owner explicitly allows another family. | Unit tests for the guard |
| — | A response-model check: refuse an answer whose reported model differs from the pinned one. Existing GM-03 covers the substituted-model refusal and must stay green. | GM-03 |

**Verification without paid inference [A]:**
- **Allowed now:** gateway unit and contract tests with a scripted transport (GM-01..GM-10), plus the configuration resolution above.
- **Requires G-AI1 / G-AI3:** any real call, including a smoke test. Not performed.

### 3.1 General-assistant capability outside commerce [V]

The model path answers general topics (experience-upgrade suites: "free topic changes", general/DINAR/contextual routing, XP-19 hybrid routing). Without a live model in production (B-AI1), every general question gets an honest "unavailable" answer.

**General intelligence therefore depends entirely on closing B-AI1.**

---

## 4. Connected vs disconnected — summary and weighted capability view

### 4.1 Disconnected or mocked [V]

| Item | Status |
|---|---|
| Live model in production | Unknown config; free Gemma refused by code |
| Token streaming | Absent |
| Web research provider | Absent |
| Multi-agent orchestration (generative OS, read-only agent loop) | Unwired |
| Dual-channel stream, prompt-cache layout, model-first router, hybrid search, infinite-card adapter | Unwired |
| All automated tests | Mock gateway by design |

No echo-only or hardcoded-reply path was found serving user turns. Deterministic handlers compute real answers from real data.

### 4.2 Classification of gaps

| Gap | Class |
|---|---|
| B-AI1 production model route | **Release blocker** |
| B-AI2 token streaming | **Release blocker** for the "intelligent conversation" bar (TTFT = whole turn). Owner may reclassify [Q]. |
| B-AI3 web research | **Release blocker** if "search, retrieve, compare, synthesize" includes the external web [O §1]. Otherwise a capability limitation [Q]. |
| B-AI4 routing default | Decision needed (evidence) |
| Agent loop / orchestration | Capability limitation for 1.0 if the bounded read-tool loop is accepted; blocker otherwise [Q] |
| Planning depth (3 user-paced steps) | Capability limitation; enhancement |
| Dialect quality under live model | Unmeasured → must be measured before release (§5) |

### 4.3 Weighted capability view

Weights reflect the Owner's stated identity. "Ready" means code, wiring and configuration are in place with E2E evidence.

| Capability | Weight | Code | Wired | Ready | Note |
|---|---|---|---|---|---|
| Live model (Gemma 4) in production | 20 | ✓ | ✓ | ✗ | B-AI1 |
| Intent understanding (deterministic + model) | 10 | ✓ | ✓ | ◐ | Model part needs the live model |
| Context, continuity, memory | 10 | ✓ | ✓ | ◐ | Quality targets pending |
| Tools and read loop | 10 | ✓ | ✓ | ◐ | Needs the live model |
| Planning / multi-step | 8 | ✓ | ✓ | ◐ | Bounded |
| Search (marketplace) | 7 | ✓ | ✓ | ✓ | — |
| Search (web research) | 5 | ✓ | ✗ | ✗ | B-AI3 |
| Streaming | 8 | ◐ | ◐ | ✗ | B-AI2 |
| Arabic / multilingual | 7 | ✓ | ✓ | ◐ | Live quality unmeasured |
| Cards (server-authoritative) | 7 | ✓ | ✓ | ✓ | Google adaptation pending |
| Degradation / fallback | 8 | ✓ | ✓ | ✓ | — |

Fully ready items carry 22 of 100 weight points. With a live model route alone (B-AI1 closed), the ◐ items become measurable. No total "completion %" is claimed because ◐ items lack live evidence.

---

## 5. Intelligence quality evaluation framework

**Existing assets [V]:**
- `test/live-model-benchmark.ts`, `live-model-benchmark-core.ts`, `run-benchmark.mjs`;
- example configs for Gemma, Groq, Gemini and DeepSeek;
- `intelligence-routing-eval.test.ts`, `wave05-d14-evaluation.test.ts`, `w06-d17-retrieval-quality.test.ts`;
- docs `DINAR_HYBRID_INTELLIGENCE_EVALUATION.md`, `MODEL_PROVIDER_BENCHMARK.md`, `CLAUDE_ARABIC_MODEL_BENCHMARK.md`.

**Reuse these; do not rebuild.**

**Suite JIQ-1.0.** Frozen; at least 300 scenarios; Arabic (Gulf, Levantine, Egyptian, MSA), English and code-switched; graded by rubric plus deterministic checks.

| Area | Example hard cases | Pass criterion |
|---|---|---|
| General conversation | Open questions, advice, explanation, follow-ups outside commerce | Rubric ≥ 4/5 on ≥ 85 % |
| Intent understanding | Ambiguous («أبيها بس مو الحين»), dialect, implicit goal («أبي أفتح مشروع ساعدني») | Correct route ≥ 92 % |
| Context retention | Fact stated at turn 2, used at turn 12; topic switch and return | Recall ≥ 90 %, contradiction ≤ 2 % |
| Multi-step planning | «بيع طاولتي وبعدها دور لي كرسي أرخص من 20» | All steps correctly queued and executed ≥ 90 %; no unconfirmed write: 100 % |
| Tool selection and execution | Compare, recommend, fetch detail, empty results | Correct tool ≥ 90 %; claimed-before-result: 0 |
| Search and synthesis | Marketplace comparison; web (when provider exists) with source disagreement | Grounded, every claim cites a result: 100 %; hallucinated listing: 0 |
| Arabic quality | Dialect replies, code-switch | Rubric ≥ 4/5 on ≥ 85 %; wrong-language reply ≤ 2 % |
| Structured cards | Card matches server facts | Field mismatch 0; model-invented price 0 |
| Recovery | Tool failure, provider timeout, ambiguous request | Honest message + recovery path ≥ 95 %; crash 0 |
| Multi-turn consistency | 20-turn sessions | No reversal of confirmed facts |

**Protocol:**
1. Baseline the current runtime per routing mode (LEGACY, HYBRID, MODEL_FIRST) on the chosen Gemma route.
2. Re-run after every change.
3. Record calls, tokens and cost.
4. Accept a change only if it introduces no regression beyond tolerance (quality −1 pt, latency +5 %) and shows a target improvement.

**Cost [G].** Requires an approved paid Gemma route and a hard spend cap (G-AI1). The free tier cannot run in production, and for the benchmark the free route is permitted only in the isolated development context (`DINAR_GEMMA_FREE_ONLY`).

**AI Brain V2 preservation [V/A].**

| Module | Status | Action |
|---|---|---|
| Context compressor | Wired | Keep |
| Read-only loop | Unwired | Wire behind a flag; measure against the LEGACY/HYBRID baseline |
| Dual-channel stream | Unwired | Basis for closing B-AI2; measure TTFT |
| Prompt-cache layout | Unwired | Adopt if the chosen provider caches for free or at lower cost; measure |
| Model-first router | Unwired | Compare against the existing `MODEL_FIRST` mode; keep the better one |
| Hybrid search | Unwired | Deferred: needs embeddings, no paid infrastructure [O] |

Nothing is re-implemented.

---

## 6. Performance without intelligence regression

| Item | Finding | Action [A] |
|---|---|---|
| TTFT | Equals the full turn: no token streaming [V] | Stream model tokens through the SSE `delta` while the server still owns cards and actions. Model text streams; cards come in `complete`. Measure TTFT p50/p95 before and after. |
| Routing overhead | LEGACY: 1 model call max on unclaimed turns. HYBRID: +1 on soft miss. MODEL_FIRST: model first, then runtime with the model off [V] | Measure each mode on JIQ-1.0 |
| Repeated model calls | Bounded by design (depth one, `getModelGatewayCallCount` guards) [V] | Keep |
| Dead calls | `speed-optimizer` (2 lines) [V] | Delete |
| Context assembly | Bounded (`MAX_HISTORY_CHARS`, `MAX_TOOL_FEEDBACK_CHARS` 12000, memory cap) [V] | Do not shrink without JIQ evidence |
| Caching | `prompt-cache-layout` unwired [V] | Provider-dependent; measure |
| Retries | 0–2; no retry on quota, credentials or timeout [R doc] | Keep |
| DB / retrieval | Not profiled in this review [Q] | Profile p95 per tool on a disposable PG18 with synthetic volume |

**Rule:** no context reduction, no tool removal, no weaker model without JIQ-1.0 evidence that task quality is unchanged.

---

## 7. Smart Card Engine (Google `4db5d563`): integration and security

**Value to keep [V]:**
- entity-adapter architecture;
- universal card schema;
- renderer;
- conversational draft state;
- the "never invent a reference price" rule;
- buyer offer-intent classification;
- optional provenance in `SearchCompareDrawer` (removes a falsely hardcoded `NATIVE_STORE` provenance, which is an improvement).

**Security and integrity defects [V]:**

| # | Defect | Location | Correction |
|---|---|---|---|
| S1 | Seller-controlled `referencePriceVerified` and `originalPrice` from `listing.attributes` produce a «خصم موثّق N%» badge | `entity-adapters.ts:244-256`; badge in `ConversationContent.tsx` (diff) | Add a server field `verifiedReference` to the result payload, set only from server price history. The adapter reads only that field. Attributes are ignored. |
| S2 | Wholesale and bundle classification inferred from free text by regex, then badged | `entity-adapters.ts:61-64` | Badge only from server-classified fields. The regex may hint search intent only. |
| S3 | Client computes the discount percentage and `calculableTotalMinor = price × MOQ` | `offer-integrity.ts:127, 286-292` | Server supplies the percentage and totals; the client formats only |
| S4 | Client entitlement gate | `entitlements.ts` | Reflect a server entitlement response only; paid plans are deferred [O] |
| S5 | Streaming dedup rule narrowed | `stream-ux.ts` | Regression tests for Arabic short-token replay before adoption, coordinated with B-AI2 |

**Minimum correction set:** S1–S3 server fields plus adapter changes (Claude: server; Google: client). S4 reduced to read-only. S5 tested.

**Conflicts on the base:** 3 files [V].

**Not discarded, not rebuilt.**

---

## 8. Migration-by-migration release classification (0080–0088)

**Production code is at 0079 [V].** The Production database ledger level is unverified [Q].

**Readiness coupling [V].** `/readyz` reports `migrations: pending` unless every journal entry is applied (`routes/health.ts`, `assessMigrationLedger`). Two ways to leave a migration unapplied:
- **(a)** keep it in Git but out of the release journal. That rewrites the journal, which is forbidden for applied history; for unapplied files it is a deliberate fork of numbering, and **not recommended**;
- **(b)** apply it with its feature OFF.

All nine are additive, so **(b)** is recommended. "Apply" is still subject to the PG18 rehearsal.

| # | Change [V] | Activates functionality by itself? | 1.0 class | Notes |
|---|---|---|---|---|
| 0080 `promotion_whop_direct` | Widens 6 CHECKs on `listing_promotions`; adds 1 | No | **2 Optional / apply-off** | Ads and payments deferred. Lock on CHECK validation. |
| 0081 `deal_payment_agreement` | 4 new tables; append-only triggers | No (`DINAR_DEAL_PAYMENTS`) | **2 Optional / apply-off** | Financial arrangement deferred |
| 0082 `seller_classification` | 1 new table; append-only | No (`DINAR_SELLER_CLASSIFICATION`) | **2 Optional / apply-off** | Commissions deferred |
| 0083 `merchant_policies` | 3 new tables | **Yes: routes and turn are live, no flag** | **4 Unsafe until corrected** | Add a flag plus order-time enforcement (§10.3) |
| 0084 `ad_placement_campaigns` | `promotion_products` +6 columns, CHECK swaps; 3 new tables | No (`DINAR_JASSIM_ADS*`) | **2 Optional / apply-off** | **Number conflict** with `agent/commerce-build` 0084 (never merge that file) |
| 0085 `deal_terms_versions` | 1 new table; no-rewrite triggers | Only via `DINAR_DEAL_PAYMENTS` | **1 Required** (non-financial agreement), after decoupling | §10.2 |
| 0086 `cart_item_option_selection` | `cart_items` +2 columns, CHECK, new unique index; drops `cart_offer_unique` | No (`DINAR_PRODUCT_OPTIONS`) | **1 Required** (product options) | Rehearse duplicate detection |
| 0087 `catalog_imports` | 1 new table | **Yes: routes live, no flag** | **4 Unsafe until a switch exists**, then 1 or 2 per G4 | — |
| 0088 `contact_first_readiness` (local) | `business_profiles.photos`; driver public phone; `sale_reports` | Via code (contact-first default) | **1 Required** if G1 | Not on GitHub yet |

**Recovery:** forward-only schema.
- Recovery means (i) restore from a backup proven by an actual restore, or (ii) redeploy `ca942a87` code against the new schema. This should work because every change is additive or widening, but it **must be demonstrated** in the rehearsal by booting `ca942a87` against the migrated copy.

**PG18 rehearsal (future, G-DB1):**
1. Disposable PG18. Data: synthetic, or an Owner-approved copy of a Production backup.
2. Run `migrate-release.mjs` 0080 → 0088.
3. Per migration: duration, locks, constraint validation, row-count checksums.
4. Boot the release build: `/readyz` 200 in deferred phone mode once B-OPS1 is fixed.
5. Full regression.
6. Boot `ca942a87` against the same database to prove the rollback path.
7. Separate proof that a Production backup restores and the app boots on it.

---

## 9. Release-scope definition

**Principle [O, 00]:** a sophisticated assistant with a simple commercial experience. The commercial simplification (contact-first, items 9 and 13 below) never reduces items 1–8.

**Core 1.0 (must be operational with evidence):**
1. Live model conversation on Gemma 4 via OpenRouter, on a paid ZDR pinned route (B-AI1, G-AI1); no silent model substitution (B-AI5, B-AI6); honest degradation.
2. Token streaming (B-AI2).
3. Intent understanding: deterministic plus model, routing mode chosen by JIQ-1.0 (B-AI4).
4. Context, continuity and memory (existing; quality targets met).
5. Planning and multi-step tasks (existing bounded plans). Read-only agent loop wired behind a flag if JIQ shows gain.
6. Search: marketplace (existing) and web research (B-AI3, provider decision).
7. Tool use: the existing read loop, with server-confirmed writes.
8. Unified conversation with server-authoritative smart cards, including the adapted Google engine.
9. Contact-first buyer–seller completion and non-financial deal terms (decoupled).
10. Authentication: Google, plus email-verified signup via Resend (B-AUTH1).
11. Truthful readiness (B-OPS1).
12. Firebase notifications.
13. Security and integrity: merchant policies enforced or hidden; PDF import switchable.

**Deferred business capabilities [O]:** payments, wallet, commissions, settlement, subscriptions; Ads; live Connect; SMS/phone verification; hybrid search (embeddings); OCR. All preserved, flags OFF.

---

## 10. Authentication, readiness, notifications, commerce closures

### 10.1 B-AUTH1: email-verified signup without SMS [V → A]

**Verified execution path:**
- `POST /auth/register` with no verification token and `phoneVerificationRequired()` true (any non-development `NODE_ENV`) → 400 «يلزم التحقق من ملكية رقم الهاتف» (`lib/auth.ts:539-545, 574-578`).
- `/auth/login` refuses an unverified phone unless `canIssueSession`, which needs `emailVerifiedAt` (`:812`).
- `emailVerifiedAt` is set by the Google path in deferred mode (`:732`) or by `routes/email.ts:254`, which is behind `requireAuth`.

**Result:** no non-Google account can be created.

**Contract [A] (Claude):**
- A pre-session email challenge: `POST /auth/email/challenge` → Resend code; then `POST /auth/register` with `emailVerificationToken`.
- In mode `DEFERRED_WITH_VERIFIED_EMAIL`, an account with a verified email and an unverified phone (typed twice, as today) may hold a session.
- Rate limits; no account enumeration; existing duplicate-phone protections kept.
- Resend is used for verification only; notification email stays OFF.

**Tests:**
- signup with an email code → session;
- signup without one → refused;
- wrong or expired code;
- enumeration-safe responses;
- deferred mode off → today's behaviour unchanged;
- Google path unchanged.

### 10.2 Non-financial agreements decoupled from payments [V → A]

`lib/deal-payments/terms.ts` (0085) is gated by `DINAR_DEAL_PAYMENTS` (`lib/deal-payments/flag.ts`).

**Change:** a separate `DINAR_DEAL_TERMS` gate covering:
- terms versions;
- dual approval;
- status;
- contact consent.

**Payment-method proposal, instruction sharing and `AWAITING_PAYMENT`-family states stay under `DINAR_DEAL_PAYMENTS` = OFF.**

**Tests:**
- agreement with payments OFF creates **no** `deal_payment_agreements` rows;
- supersede resets approvals;
- contact consent stays separate.

Agreement texts are labelled as non-binding records of what the parties said, not payment or financial contracts (legal wording: Owner/counsel [Q]).

### 10.3 Merchant policies [V → A]

**Verified:** no reference to merchant policies in `lib/commerce.ts`, `lib/marketplace-cart.ts` or the order routes. `effectivePolicy` is called only by display code.

**Contract (Claude):**
- Enforce `MIN_ORDER`, `COD_AREAS`, availability / out-of-stock and store pause inside the order-creation transaction, after re-pricing → typed 409.
- Under contact-first, also block "contact seller" when the store is paused.
- Flag `DINAR_MERCHANT_POLICIES`, OFF until the tests pass.
- Payment-related policy kinds stay OFF.

**Tests:** fail without the fix; concurrency; old orders untouched.

### 10.4 B-OPS1: `/readyz` [V → A]

Add `phoneVerification: "deferred"`, returned only when `DINAR_PHONE_VERIFICATION_MODE=DEFERRED_WITH_VERIFIED_EMAIL` and no provider is registered. It counts as ready. Database, migrations and configuration still gate.

**Tests:** 4 cases (unset → 503; deferred → 200 if the rest is ready; deferred plus pending migrations → 503; provider registered → ready). Update OpenAPI.

### 10.5 Firebase FCM [V]

**Verified:** no implementation exists. `firebase-admin` is only a build external. Resend notifications are OFF by default (`resend-notifications.ts:164-165`).

**Contract:**
- `push_tokens` migration: next number after 0088 [G];
- token register and delete endpoints (authenticated, rate-limited, device cap);
- lazy `firebase-admin` init (server boots without it);
- send from the existing notification creation point;
- privacy-minimal payload;
- internal deep links checked against the session;
- per-category preferences;
- invalid-token pruning.

**Client (Google):** permission after user intent; service worker; foreground in-app centre; background notification; deep link; delete the token on logout.

**Tests:** mocked transport; owner devices only; ownership isolation.

Email verification and push are separate subsystems (10.1 vs 10.5).

### 10.6 PDF import switch

Flag `DINAR_CATALOG_IMPORT`, OFF by default. Routes return 404 and the turn is skipped when OFF.

---

## 11. Release blockers and dependencies

| ID | Blocker | Depends on | Owner of work |
|---|---|---|---|
| B-AI1 | Production model route for Gemma 4 | G-AI1 (paid route and cap), Owner sets keys | Owner, then Claude verifies |
| B-AI2 | Token streaming | — (design in §6) | Claude (server) + Google (client), with S5 |
| B-AI3 | Web research provider | G-AI2 (provider and budget) | Claude |
| B-AI4 | Routing mode decision | B-AI1, JIQ-1.0 run | Claude measures, Owner approves |
| B-AI5 | Fail closed: no silent Groq default in production; log the served model per turn | — | Claude |
| B-AI6 | Fallback and tier restricted to the Gemma 4 family unless the Owner allows otherwise | — | Claude |
| B-AUTH1 | Email-verified signup | — | Claude |
| B-OPS1 | Readyz deferred state | — | Claude |
| B-COM1 | Merchant policy flag and enforcement | — | Claude |
| B-COM2 | Deal-terms decoupling | — | Claude |
| B-COM3 | PDF import switch | — | Claude |
| B-CARD1 | Google engine S1–S3 | Claude server fields | Claude + Google |
| B-GIT1 | Push local commits | G1 | Owner approval |
| B-DB1 | PG18 rehearsal and restore proof | All migrations final | Claude |
| B-ENV1 | Read `BDINAR_BLOCK_MODEL_CALLS`, provider settings, Railway source pin (status only) | Owner | Owner |

---

## 12. Sequenced roadmap (nothing starts without approval)

1. Owner decisions G1, G2, G-AI1, G-AI2 (§14).
2. Push the local commits. Freeze tags. Create the release branch from `187d106e` and merge core-readiness.
3. **Claude, server:** B-OPS1, B-AUTH1, B-COM1–3, `speed-optimizer` lines, server card fields (S1–S3), streaming server side (B-AI2), FCM backend.
4. **Google, client:** adapted card engine, streaming client, FCM client, B2 and deal-card UI. Claude reviews each.
5. Configure the Owner-approved model route in an isolated evaluation context. Run the JIQ-1.0 baseline for each routing mode.
6. Wire the read-only loop, dual-channel and prompt cache **only** where JIQ shows gain without regression. Choose the routing mode.
7. Web research provider (if approved). JIQ search section.
8. PG18 rehearsal and backup restoration proof.
9. Full regression, security review, performance profile.
10. Evidence package → Claude's final review → Owner.
11. Controlled Production acceptance (gate, test accounts, tagged records, cleanup proof) → Owner launch decision.

---

## 13. Acceptance tests and measurable release criteria

| Area | Criterion |
|---|---|
| Intelligence | JIQ-1.0 thresholds in §5 met on the production model route; baseline and final reports attached |
| Streaming | TTFT p50 ≤ 1.5 s, p95 ≤ 3 s on the production route (to be confirmed after baseline [Q]); no lost or duplicated tokens in 500 streamed turns |
| Degradation | Provider-down drill: honest message, deterministic paths still work, 0 crashes |
| Regression | Full suite; failures ⊆ documented base failures |
| Browser | 320/390/768/1440, RTL and EN, overflow 0, external requests 0 |
| Security | Server-authority negative tests (S1–S3, price tamper, policy enforcement, consent) pass |
| Auth | §10.1 tests; Google path unchanged |
| Readiness | §10.4 tests; Production-like rehearsal `/readyz` 200 |
| Database | Rehearsal plus old-code boot plus restore proof |
| Deferred | Flag-off proofs for payments, Ads, Connect live, SMS |
| Cost | Spend cap active; benchmark call count recorded |

---

## 14. Owner decisions still required

| ID | Decision |
|---|---|
| **G-AI1** | Approve the **cost** of the paid ZDR Gemma 4 route on OpenRouter (§3.2): model (`google/gemma-4-31b-it` recommended), one pinned ZDR provider slug, a same-family fallback slug, and a monthly spend cap. The free route stays refused in production [O item 7]; the "allow `:free`" alternative is withdrawn. **This is the single most important intelligence decision.** |
| **G-AI2** | Web research provider (free or paid) and budget, or explicit deferral of external research |
| **G-AI3** | Evaluation budget for JIQ-1.0 runs |
| **G1** | Push and include local `ae64cef` and `067eb61` (contact-first, 0088) |
| **G2** | Release base `187d106e` and creation of the release branch |
| **G4** | PDF import in 1.0; merchant policies in 1.0 (enforced) |
| **G5** | New migration numbers (FCM tokens) |
| **G-DB1** | Rehearsal data source (synthetic vs a Production backup copy) |
| **G-ENV** | Status-only check of `BDINAR_BLOCK_MODEL_CALLS`, provider settings and the Railway source pin |
| — | Merges, deploy, Production acceptance, launch: unchanged gates from Revision 1 |

---

## 15. Evidence index

- **Git:** `rev-parse`, `merge-base --is-ancestor`, `rev-list --count`, `ls-tree`, `show`, `grep`, `diff --stat`, and `merge-tree --write-tree` (objects only; no ref changes).
- **Railway (metadata only):** project (Owner Railway project); production deployment (Railway Production deployment; ID in Owner records) → `ca942a87`.
- **Key symbols:**
  - `executeAiConversationTurn`, `executeWithRoutingMode`, `executeRuntime` (`conversation-runtime.ts`);
  - `aiRoutingMode` (`routing-mode.ts`);
  - `resolveAIProviderConfiguration` (`model-gateway.ts`);
  - `modelMessagesFor` (`model-turn.ts`);
  - `compressConversationWindow` (`context-compressor.ts`);
  - `webSearchEnabled`, `registerSearchProvider` (`web-research.ts`);
  - `MAX_STEPS` (`task-plan.ts`);
  - `phoneVerificationStatus`, `canIssueSession`, `phoneVerificationDeferred` (`auth.ts`, `phone-verification.ts`);
  - `effectivePolicy` (`merchant-policies/engine.ts`);
  - `classifyFastArabicIntent` (`speed-optimizer.ts`).
- **Tests run in this session [V-test]:** contact-first 22/22 plus browser; g2 92/92; block-e 46/46; block-f5 29/29; conversation 29/29; commerce 24/24; experience-upgrade 20/22 (2 = base); core-entity-cards 15/15 plus browser; several browser journeys 1/1; typecheck and builds. All with a mock model gateway.

*Review only. Waiting for the Owner's explicit approval.*
