# JassimAI 1.0: Completed Work Preservation Ledger

**Rule.** Everything below exists and must survive unification.

- Do not rewrite it, replace it with a parallel system, or delete it.
- Any change to a listed component must:
  - cite a gap from `REMAINING_WORK`;
  - keep its tests green;
  - keep its public contract (API, schema, card contract) unless a task explicitly versions it.

**Status columns:**
- **Code:** exists.
- **Wired:** on the real execution path.
- **Live:** works with the current Production configuration.
- **E2E:** shown by an end-to-end test.

All automated evidence uses a **mock model**. Nothing here proves live-model behaviour.

## A. Intelligence runtime (base `187d106`) [V]

| Component | Location | Code | Wired | Live | E2E | Preserve note |
|---|---|---|---|---|---|---|
| Turn endpoint and SSE | `routes/ai.ts:2285` → `runTurn` | ✓ | ✓ | ✓ | ✓ | Extend for token streaming (G-05). **Do not replace it.** |
| Conversation runtime | `ai/conversation-runtime.ts`: `executeAiConversationTurn` `:723`, `executeWithRoutingMode` `:1142` | ✓ | ✓ | ✓ | ✓ | The single orchestrator. **No second runtime.** |
| Routing modes | `ai/routing-mode.ts`: LEGACY (default), HYBRID, MODEL_FIRST, SHADOW | ✓ | ✓ | ✓ | ✓ | The mode is chosen by measurement (G-08), not by rewriting |
| Model gateway | `ai/model-gateway.ts` (7 providers; PRIMARY / FALLBACK / HEAVY slots; retries; circuit breaker; spend reservation `lib/ai-spend.ts`) | ✓ | ✓ | [Q] | mock | Configure it; do not fork it (G-04) |
| Model turn and read-tool loop | `ai/model-turn.ts` (`modelMessagesFor` `:810`; loop `:816`) | ✓ | ✓ | needs a model | mock | Keep the "model reads, server writes" boundary |
| Tool registry | `ai/tool-registry.ts`, `model-capability-tools.ts`, `model-read-capabilities.ts` | ✓ | ✓ | needs a model | mock | Extend by registration only |
| Context compressor | `ai/context-compressor.ts` (wired `model-turn.ts:631`) | ✓ | ✓ | ✓ | ✓ (5/5) | Do not shrink context without evidence from the JIQ-1.0 evaluation suite (G-08) |
| Conversation memory D17 | `ai/conversation-memory.ts` (extractive, trigram, owner-scoped) | ✓ | ✓ | ✓ | ✓ | No embeddings (Owner cost rule) |
| Task plans | `ai/task-plan.ts` (`MAX_STEPS`=3, one step per «التالي») | ✓ | ✓ | ✓ | ✓ | Extend; do not replace |
| Actions and receipts | `action-foundation.ts`, `action-receipts.ts`, `draft-actions.ts` | ✓ | ✓ | ✓ | ✓ | Every write is review → confirm. Stale reviews expire. |
| Intent and Arabic | `intent.ts`, `marketplace-intent.ts`, `arabic-normalization.ts`, `search-query.ts`, domain turn modules | ✓ | ✓ | ✓ | ✓ (g2 92/92) | — |
| Web research skeleton | `ai/web-research.ts` (`registerSearchProvider`, `DINAR_WEB_SEARCH_ENABLED`) | ✓ | interface only | **✗ (no provider)** | — | Register a provider into it (G-09). **No second search system.** |
| AI Brain V2 modules, unwired | `read-only-agent-loop.ts`, `dual-channel-stream`, `prompt-cache-layout`, `model-first-router`, `hybrid-search`, `infinite-card-adapter`, `jassim-generative-os.ts` | ✓ | **0 importers** | — | — | **Keep the files.** Wire only where G-05 or G-08 shows gain. |

## B. Cards and UI [V]

| Component | Location | Status | Note |
|---|---|---|---|
| Card contract v2 and server composer (1A-1, 1A-2) | `lib/api-zod` `dinarConversationTurn`; server card composer | ✓ E2E | **Server-authoritative.** Model text cannot inject cards (1A-3). |
| Unified renderer, LayeredStage, sizes, busy/stale states (1A-4) | `artifacts/dinar/src/features/ai/…` | ✓ browser 390/1440 | Base for Google's engine |
| Smart store cards and SmartStoreCard | contract, server builder, events, quote, renderer | ✓ | — |
| Universal entity cards and consented public phone | `ae64cef` (local) | ✓ 15/15 + browser | Requires G1 |
| Google G-UX-01..06, smart stores, G1–G6 | in base | ✓ | — |
| Google Universal Smart Card Engine | `4db5d56` | not merged | **INCLUDE adapted** (G-07). Keep: adapters, schema, renderer, draft state, "never invent a reference price", offer-intent, optional provenance. |

## C. Commerce (contact-first) [V]

| Component | Location | Status |
|---|---|---|
| Listing creation and publish with mandatory real photo and consented, market-valid phone | `067eb61` | ✓ contact-first 22/22 + browser |
| «تواصل مع البائع» (contact seller); cart dormant behind `BDINAR_COMMERCE_MODE=CHECKOUT` | `067eb61` | ✓ |
| Explicit complements, recommendations, comparison | base + `067eb61` | ✓ |
| Approved independent drivers: discovery, consented public phone, price note | `067eb61` + 0088 | ✓ |
| Two-sided sale confirmations (`sale_reports`) | `067eb61` + 0088 | ✓ |
| Deal agreement cards, dual approval, buyer contact consent, deal recall | base (P2.x) | ✓. Currently gated by the payment flag; decouple in G-11. |
| Product options with server pricing (1B, 0086) | base | ✓ |
| PDF → product catalog import (product-card-first; orphan image cleanup) | base (0087) | ✓. **No flag** → G-13. |
| Merchant policies (0083) | base | Display only; **not enforced** → G-12 |

## D. Deferred but complete. Preserve, flags OFF [V]

| Feature | Location |
|---|---|
| Whop payments and Platforms | base: `lib/whop*` |
| Deal payments | `lib/deal-payments` (0081) |
| Seller classification / commissions | 0082 |
| Jassim Ads phases 1–2 and closure A–D | base (0080, 0084) |
| Connect stages 0–5a, store payment link | base (0079) and `freebuff/jassim-connect-universal` |
| Arab-markets technical readiness | 0078 |
| Jordan legal drafts | docs |

See `DEFERRED_FEATURES_REGISTER.md`.

## E. Evidence documents to keep

| Document | Content |
|---|---|
| `docs/process/CORE-READINESS-CONTACT-FIRST-2026-12-06.md` | Results, bug list, verdict NOT READY |
| `docs/process/JASSIMAI_1.0_UNIFIED_RELEASE_MASTER_PLAN.md` | Revision 2 + owner clarification |
| `docs/agent-handoff/GOOGLE_UNIVERSAL_SMART_CARD_ENGINE_HANDOFF.md` (`4db5d56`) | Google's card-engine handoff |
| Benchmarks | `test/live-model-benchmark*.ts`, `run-benchmark.mjs`, `FREE_MODEL_QUALIFICATION_2026-11-13.md`, `DINAR_GEMMA4_MODEL_COMPARISON.md` |
| `GOOGLE-REUSE-LEDGER.md` | **Append-only** |
| `docs/agent-handoff/GOOGLE-AGENT-ADS-DESIGN-ATTRIBUTION.md` | Untracked on Claude's disk. **Leave untouched.** |

## F. Known failures at the base (not regressions) [V-test]

| Suite | Failing cases |
|---|---|
| experience-upgrade | XP-19 |
| experience-upgrade browser journeys | in-chat-sign-in-continuity; registered-phone-signup; admin-market-category-promotion-controls |

**Rule.** These failures are identical on `cf28c94`. Any new failure is a regression.
