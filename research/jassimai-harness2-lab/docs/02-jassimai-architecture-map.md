# Deliverable 2 — JassimAI architecture map

Repository: `https://github.com/qurankream0987-eng/dinar-pro`, branch
`freebuff/jassimai-1.0-build`, inspected at `9a2cae7` in the isolated worktree. Every path below was
read in this worktree. Status words are used in one sense each:

- **IMPLEMENTED** — the code exists at the cited place.
- **WIRED** — a real call site reaches it from the conversation entry point (cited).
- **UNIT TESTED** — a file under `artifacts/api-server/test/` imports it directly.
- **INTEGRATION TESTED** — an HTTP-level suite exercises it through the server.
- **APP RUNTIME VERIFIED** — someone ran the application and saw it. **I did not run the app**, so
  nothing in this table carries that mark. Where the previous handoff recorded a browser run it is
  outside this task's evidence.
- **LAB VERIFIED** — I executed the real module from this lab. This is execution of production
  code, not of the application.

## The turn

| step | component | where | status | lab verified |
|---|---|---|---|---|
| 1. HTTP + SSE entry | route handler | `src/routes/ai.ts:2447` | IMPLEMENTED, WIRED | no |
| 2. conversation entry | `executeAiConversationTurn` | `src/ai/conversation-runtime.ts:728` | IMPLEMENTED, WIRED, INTEGRATION TESTED (`conversation.test.ts`, `conversation-v2-browser-journey.test.ts`) | no |
| 3. routing mode | `executeWithRoutingMode` | `conversation-runtime.ts:1176` | IMPLEMENTED, WIRED | no |
| 4. runtime body | `executeRuntime` | `conversation-runtime.ts:1229` (2,324-line file) | IMPLEMENTED, WIRED | no |
| 5. deterministic intent gates | `adsCampaignAction` gate | `conversation-runtime.ts:1237` | IMPLEMENTED, WIRED | **yes** |

The runtime is a chain of deterministic turns (ads, commerce, negotiation, delivery, deal payment,
provider, policy, privacy, employment, business, directory, contact-first, usage, inquiry, draft,
display, memory) that each answer a message or return nothing. Only when every gate declines does
the model run. That ordering is the single most important fact for this research: **most of
JassimAI's agent behaviour is not model-driven.**

## Model execution and routing

| component | where | status |
|---|---|---|
| model call | `src/ai/model-turn.ts` (1,074 lines), `model-gateway.ts` (1,376 lines) | IMPLEMENTED, WIRED |
| routing planner | `src/ai/model-routing.ts` — pure `planModelRoute`, at most one primary and one failover | IMPLEMENTED, WIRED |
| routing policy data | `src/lib/ai-usage-policy.ts`, `ai_model_prices` rows | IMPLEMENTED (DB-read) |
| spend caps | `src/lib/ai-usage.ts`, `ai-spend.ts` | IMPLEMENTED, WIRED |
| model profiles / tiers | `model-profiles.ts`, `model-tier.ts`, `model-first-router.ts` | IMPLEMENTED |
| provider kill switch | `paidFallbackKilled()` (`DINAR_PAID_FALLBACK_KILL`) | IMPLEMENTED |

Routing is a bounded planner over catalog rows with approved prices. It never sends a message to
every model, and a missing approved price excludes a model rather than guessing a cost. There is no
Gemma 4-specific code path in the repository that I found; the intended primary model is a catalog
row, not a constant.

## Context and memory

| component | where | status |
|---|---|---|
| server-authored context | `src/ai/conversation-guidance.ts:21` `conversationGuidance()` | IMPLEMENTED, WIRED (`smart-turn.ts:928`, `:1330`), UNIT TESTED (`conversation-router.test.ts` asserts it fits whole) |
| 3-tier compression | `src/ai/context-compressor.ts:101` `compressConversationWindow` (hot window, warm digest, cold recall) | IMPLEMENTED, WIRED (`model-turn.ts:631`, `hotWindowSize: 2`), UNIT TESTED (`context-compression.test.ts`) — **lab verified** for the digest helpers |
| long-term memory | `src/ai/conversation-memory.ts` (455 lines), `personal-memory-policy.ts` | IMPLEMENTED, WIRED |
| personal context | `personal-context-service.ts` | IMPLEMENTED |

`conversationGuidance` is the closest thing JassimAI has to a system prompt that is *data*: market,
authentication state, provider truth ("NOT_CONNECTED"), authority ("SUGGESTIONS_ONLY",
"EXPLICIT_USER_CONFIRMATION_REQUIRED") and one compact capability line per registered capability.

## Intent recognition

| recogniser | where | status |
|---|---|---|
| ads campaign intent (pure, deterministic) | `src/ai/task-session/ads-conversation-intent.ts:82` | IMPLEMENTED, WIRED, INTEGRATION TESTED (`jassim-ads-conversation-integration.test.ts`), **lab verified** |
| Arabic normalisation | `src/ai/arabic-normalization.ts` (digits, letter folding, ordinals, negation) | IMPLEMENTED, WIRED |
| ads assistant intent | `ads-assistant-turn.ts:59` | IMPLEMENTED |
| marketplace / business / usage / context intent | `marketplace-intent.ts`, `business-intent.ts`, `usage-intent.ts`, `context-intent.ts`, `conversation-router.ts:19` | IMPLEMENTED, WIRED |

## Tools, skills, sub-agents, plugins

| component | where | status |
|---|---|---|
| tool registry (the only model-callable tools) | `src/ai/tool-registry.ts` (1,344 lines), imported by ~40 modules | IMPLEMENTED, WIRED, INTEGRATION TESTED |
| tool contracts | `capability-registry.ts`, `operation-contracts.ts`, `docs/ai/DINAR_TRUSTED_TOOL_CONTRACTS.md` | IMPLEMENTED |
| bounded read-only agent loop | `read-only-agent-loop.ts:61` `runBoundedReadOnlyLoop` (MAX_AGENT_HOPS 4, 8 calls, 6 s, hard block on write/money tools) | **IMPLEMENTED, NOT WIRED** — no call site in `src/**`; flag `DINAR_AI_READONLY_LOOP` is read only by the module itself |
| sub-agents | — | **ABSENT** |
| skills / plugin system | — | **ABSENT** (no skill directory, no hook or middleware layer) |
| task pipeline | `task-session/task-session.ts` — one state machine, 4 stages for `ADS_CAMPAIGN`, others for listing/negotiation/commerce | IMPLEMENTED, WIRED, INTEGRATION TESTED |

This is the decisive mapping fact. Harness² optimises *skills, plugins, sub-agents and a plugin
hook layer*. JassimAI has none of them. Of the eight components, four exist in a comparable form
(system prompt → `conversationGuidance` + model prompt; guardrails → server-side gates; memory →
compressor + memory; tool guidance → registry descriptions), one exists partially (scripts → the
deterministic turn modules), and three do not exist at all.

## Cards

| component | where | status |
|---|---|---|
| envelope + validation | `src/ai/card-envelope.ts` (316 lines), `display-composer.ts`, `display-interaction.ts` | IMPLEMENTED, WIRED, INTEGRATION TESTED (`card-engine.test.ts`, `card-engine-integrity.test.ts`) |
| server contract | `lib/api-spec/openapi.yaml` → generated `lib/api-zod` | IMPLEMENTED |
| seller campaign card | `task-session/ads-campaign-turn.ts` `adsSellerCard` | IMPLEMENTED, WIRED, INTEGRATION TESTED, **lab verified** |
| persistence / reload | `task-session-store.ts`, `routes/ai.ts` `payload.adsCampaign` | IMPLEMENTED, INTEGRATION TESTED |

Cards are server-authored: the model may not generate UI (`authority.ui = MODEL_MUST_NOT_GENERATE_UI_OR_SURFACES`),
and the card carries the price the server read.

## Streaming, telemetry, evaluation

| component | where | status |
|---|---|---|
| dual-channel stream | `dual-channel-stream.ts`, SSE in `routes/ai.ts` | IMPLEMENTED, INTEGRATION TESTED |
| usage and spend telemetry | `ai-usage.ts`, `ai-spend.ts` (DB) | IMPLEMENTED, WIRED |
| evaluation harness | `artifacts/api-server/test/run.mjs` + `test/isolation/local-suite.sh`, **352 test files** | IMPLEMENTED, used |
| acceptance evidence | `docs/process/jassimai-1.0-freebuff/` | present for earlier work |

## Where Harness² could attach

| attachment point | realistic | why |
|---|---|---|
| the model-facing prompt inside `model-turn.ts` | yes, but only with a model | needs a provider key and a live conversation |
| `conversationGuidance` capability strings | yes, low risk | it is data; the server still validates |
| the deterministic intent modules | **only as code** | a prompt cannot change a regex; a `scripts` edit can |
| tool descriptions in `tool-registry.ts` | yes, but only with a model | the registry is the boundary; describing a tool does not grant it |
| skills, plugins, sub-agents | no | the concepts do not exist in JassimAI; adding them is a product decision, not an optimisation |

The lab therefore targets the one place where the method can be measured today without a model and
without touching the product: the deterministic intent layer, with the production engine applying
the answer.
