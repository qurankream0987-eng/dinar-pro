# FreeBuff vs Google vs the Integrated JassimAI Codebase — Capability Comparison

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Repository | `product-options-v1` (clone of `qurankream0987-eng/dinar-pro`) |
| FreeBuff branch | `freebuff/integrations-1.0` at `13d5bb81` (local only) |
| Integrated base compared against | `origin/release/jassimai-1.0` at `0d781aab` |
| Google reference | `origin/google/universal-smart-card-engine` at `4db5d563`, plus `origin/audit/jassimai-unification-2026-12-07` at `540f0ecd` |
| Method | Read-only inspection of git objects, files, routes, tests and reports. No runtime call to any provider. |

**Evidence tags used below**

- **[V]** verified now from a git object, file or command in this repository.
- **[V-test]** a test suite that exists and was read; the result is quoted from the project report, not re-run here unless stated.
- **[R]** a report in the repository, not re-verified.
- **[Q]** unknown; must be checked by the owner or with credentials.
- **[MOCK]** deterministic test with a mock model or mock provider.

---

## 0. Two facts that limit this comparison

1. **FreeBuff's 1.0 layer is not on GitHub.** `git ls-remote origin 'refs/heads/freebuff/*'` returns only `freebuff/jassim-connect-universal` (`d9704676`) and `freebuff/product-options` (`83041cc9`). Commits `97ed0221` and `13d5bb81` exist only in this clone. Google and Claude cannot see them. **[V]**
2. **FreeBuff branched from `cf28c94a`, not from the release line.** The release line adds 11 commits that FreeBuff does not have, including the PDF→conversation import (`a15b6875`, `23d1b4ec`, `187d106e`), universal entity cards (`ae64cef2`), contact-first readiness and migration `0088` (`067eb619`, `0d781aab`). FreeBuff therefore rebuilt some PDF machinery that the release line already had, and it lacks the entity-card layer entirely. **[V]**

Both facts are recoverable. Neither author can be blamed for them. They change the merge plan, not the goal.

---

## 1. Foundation decision (the question the owner asked first)

| Candidate | What it is | Verdict |
|---|---|---|
| `origin/main` `b1b20e51` | One sanitized export commit, 2026-10-26, migrations through `0039`, 869 commits behind | **Never a base, never a merge target.** This matches Claude's own branch map (`docs/process/jassimai-1.0-google/JASSIMAI_1.0_REPOSITORY_AND_BRANCH_MAP.md`). **[V]** |
| `origin/release/jassimai-1.0` `0d781aab` | `cf28c94a` + G-00..G-02 merge: 0087 catalog import, 0088 contact-first, entity cards | **The only correct base for 1.0.** |
| `freebuff/integrations-1.0` `13d5bb81` | Release base minus 11 commits, plus the 12-integration layer and the Maps conversation wire | **A contribution to merge into the release line, not a base.** |
| `google/universal-smart-card-engine` `4db5d563` | 1 commit, 16 files, on top of `2393631` | **Include, adapted** (Claude's G-03). Conflicts: 3 (Claude dry merge). **[R]** |
| `freebuff/jassim-connect-universal` `d9704676` | 7 ahead / 120 behind, 112 files, +17.5k lines, no SQL | **Preserve, do not merge** (Claude's decision). FreeBuff accepts it. |

**Engineering reason, not authorship:** the release line is the only ref that carries the newest database schema (`0088`), the conversation-native catalog import, and the entity-card contract. Code that sits on `0039` or on `0087_catalog_pdf_ocr` cannot accept a 1.0 scenario without a schema reconciliation.

---

## 2. Capability-by-capability comparison

Each row compares the three states that actually exist: **Integrated base**, **Google**, **FreeBuff**. "Better" is judged only on the listed evidence.

### 2.1 Architecture and maintainability

| Item | Integrated base `0d781aab` | Google `4db5d563` + audit package | FreeBuff `13d5bb81` |
|---|---|---|---|
| Conversation engine | One runtime: `ai/conversation-runtime.ts` (2,304 lines) → `ai/smart-turn.ts` (3,223 lines) **[V]** | No second engine; adds card shell only | No second engine; adds `ai/maps-turn.ts` as a turn module, called from `tool-registry.ts` **[V]** |
| Card system | `lib/api-zod/src/surface-composition.ts` (composed surfaces, 16 KB cap) + `ai/card-envelope.ts` + `ComposedSurfaceView` (154 lines) **[V]** | `UnifiedCardShell.tsx` (270), `card-continuity.tsx` (265), engine review M1–M3/m2–m3 | Adds no card component; `NEARBY_PLACES` reuses `ComposedSurfaceView` **[V]** |
| Integration abstraction | None: provider calls sit inside `ai/model-gateway.ts`, `ai/web-research.ts`, `lib/resend-*.ts` | None new | `src/integrations/*` (11 modules, 1,666 lines): contracts, registry, http, and one adapter per provider **[V]** |
| Admin surface for integrations | None for integrations specifically | G-01 environment status report (document) | `GET /admin/integrations/readiness` and `/catalog` (`routes/integrations.ts:46,70`) **[V]** |
| Verdict | Strongest core, no integration layer | Strongest UI shell | Strongest provider boundary |

**Better:** base for the core, Google for the shell, FreeBuff for the provider boundary. None of the three alone is the best answer.

### 2.2 Conversation intelligence and Arabic

| Item | Evidence | Verdict |
|---|---|---|
| Intent routing | `ai/intent.ts`, `ai/marketplace-intent.ts`, `ai/arabic-normalization.ts` (543 lines: digits, letter folding, ordinals, negation, numeric mentions) **[V]** | Base leads. Google's JIQ-1.0 mock harness (330 scenarios, 328/330 after G-08b) is the only quality instrument of its kind. **[R]** |
| Context continuity | `ai/conversation-memory.ts` (455), `ai/action-foundation.ts` `resolveReference` (`:240`), `parseContextualReference`, `explicitListingOrdinal` **[V]** | Base leads. |
| Quality measurement | All suites use a mock gateway (Claude gap list, section 2). JIQ-1.0 is mock-only. **[R]** | Nobody has live-model evidence. Blocked by cost approval. |
| Arabic copy registry | `google/g5` glossary + `ui-copy` registry, merged in base | Base carries it. |

**Better:** base. Google's contribution is measurement design, not conversation logic.

### 2.3 Model routing and provider management

| Item | Evidence |
|---|---|
| Default model | `ai/model-gateway.ts:99` `GROQ_MODEL = "openai/gpt-oss-120b"`; free Gemma list at `:106-107`; `:free` refused outside development (`:174`, Claude G-04). **[V]** |
| Gates | `DINAR_LIVE_PROVIDERS_ENABLED` (`:457`), `DINAR_GEMMA_FREE_ONLY`, paid switch enforced before the request (`:249-303`). **[V]** |
| Reliability | Circuit breaker per provider+model (`:679-744`), fallback only after a non-timeout failure (`:617`, `:385`). **[V]** |
| FreeBuff addition | `integrations/vercel-ai-gateway.ts` (283 lines): OpenAI-compatible gateway, streaming, retries, usage. **Disconnected**: no route imports it (`registry.ts` marks it `UNIT_TESTED`). **[V]** |
| Google addition | G-04 code part (routing policy), G-05 provisional streaming, G-06 cancellation. Streaming route `:2944` today emits one `delta`; `dual-channel-stream.ts` has **0 importers**. **[V]** |

**Better:** base for routing and breakers; Google for streaming and cancellation; FreeBuff for a second gateway that can be used as a fallback path. The gateway adapter is the only piece that can add a provider without touching `model-gateway.ts`.

### 2.4 Tool execution and permission enforcement

| Item | Evidence |
|---|---|
| Registry | `ai/tool-registry.ts` (1,350), `ai/capability-registry.ts` (746), `ai/model-capability-tools.ts` (767), `MODEL_LOOP_TOOL_ALLOWLIST` **[V]** |
| Authority | `ai/action-receipts.ts` `enforceModelAuthority` (`:502`), `claimsCompletedAction` (`:422`); model text cannot claim an unledgered action **[V]** |
| Google | G-08 agent loop wired behind `DINAR_AI_AGENT_LOOP` (off, never production); `ai-authority-boundary.test.ts` asserts the allowlist **[V-test]** |
| FreeBuff | Adds one read-only tool (`findNearbyPlaces`) by the book: registry entry + allowlist + server-side gate + quota + trace, and withdraws all tools after untrusted provider text (`smart-turn.ts:1751`) **[V]** |
| Verdict | Base leads. FreeBuff's new tool is the cleanest example of "one more tool, no new engine". |

### 2.5 Web search and page fetching

| Item | Evidence |
|---|---|
| Base | `ai/web-research.ts` with **no registered provider** (Claude G-09); `ai/web-reader.ts` SSRF-safe fetch **[V]** |
| Google | `dadcae8a` G-09: provider-swappable search (Brave, Tavily, SearXNG, Google CSE), **off by default**, production approval gate, daily hard stop. In the release line. **[V]** |
| FreeBuff | `integrations/web-search.ts` (98) + gate `DINAR_WEB_SEARCH_ENABLED` read by `web-research.ts:24`; result card is prose + numbered sources, no invented comparison card. **Not in release line.** **[V]** |
| Duplication | **Yes.** Two provider sets for one need: Google's four adapters vs FreeBuff's one. |
| Verdict | **Reuse Google's (already merged, four providers, hard stop). Port only FreeBuff's `IntegrationError`/quota discipline onto it.** Do not ship two search stacks. |

### 2.6 Google Maps and location

| Item | Evidence |
|---|---|
| Base | `google-maps` work exists for delivery tracking only (`docs/dinar-next/DINAR_MAPS_DELIVERY_TRACKING.md`); the only device-location grant belongs to delivery. **[V]** |
| Google | No chat Maps tool. |
| FreeBuff | `integrations/google-maps.ts` (279: place search, details, geocoding, routes) + `ai/maps-turn.ts` conversation read + `NEARBY_PLACES` surface + 12 tests (C-01..C-09, W-01..W-03). **[V]** |
| Limit | Directions/ETA need an origin; no general chat location grant exists, so FreeBuff refuses instead of faking. **[V]** |
| Verdict | **FreeBuff leads and is the only implementation. Keep it; it needs a scoped location grant to grow.** |

### 2.7 Voice and multimodal input

| Item | Evidence |
|---|---|
| Base | `ChatComposer.tsx:209` → `POST /ai/voice-transcription` (`routes/ai.ts:950`, Groq). Used by the product. **[V]** |
| FreeBuff | `routes/voice.ts` (98) + `integrations/voice.ts` (179) → mounted at `routes/index.ts:56`, **zero frontend importers** (`grep -rn "ai/voice" artifacts/dinar/src` returns nothing). **[V]** |
| Google | Marks voice as a missing integration; no adapter. **[R]** |
| Verdict | **Base wins for the user, FreeBuff wins for the adapter.** Do not add a second microphone path; route the existing composer through the new adapter, or drop the new routes. |

### 2.8 PDF, OCR and catalog extraction

| Item | Evidence |
|---|---|
| Release line | `lib/catalog-import/{extract,lines,pdf-reader,retention,service}.ts`; conversation hook (`a15b6875`), cards-before-publish (`23d1b4ec`), flag `DINAR_CATALOG_IMPORT` off by default (G-13, 0087 `catalog_imports`). **[V]** |
| FreeBuff | `src/catalog/{pdf-intake,ocr-port,text-layout,catalog-parse,catalog-draft,smart-catalog-contract}.ts` (1,403): local-only tesseract `ara+eng` with no cloud fallback and `assertLocalOcrEngine`; approved-only projection into the option engine. Migration `0087_catalog_pdf_ocr`. **[V]** |
| Duplication | **Partial and serious:** same migration number `0087`, two files (`0087_catalog_pdf_ocr.sql` vs `0087_catalog_imports.sql`); `src/catalog/` exists on FreeBuff and **was deleted** on the release line. **[V]** |
| Verdict | **Release line owns storage, retention, review and conversation. FreeBuff owns OCR port, layout, and the smart-catalog contract.** Merge them; never keep both migrations. |

### 2.9 Files and storage

| Item | Evidence |
|---|---|
| Base | `lib/objectStorage.ts` S3-compatible, URL-style microfix `757a704f`, privacy lifecycle in `retention.ts`. **[V]** |
| FreeBuff | Reuses it; no new bucket, no new credential name except `S3_ENDPOINT`/`S3_BUCKET` in the catalog entry. **[V]** |
| Verdict | Base. No change. |

### 2.10 Email and notifications

| Item | Evidence |
|---|---|
| Base | Resend (`lib/resend-email.ts`, `lib/resend-notifications.ts`, `lib/notification-email-outbox.ts`), verification route `routes/email.ts` (355), email signup and reset behind `DINAR_EMAIL_SIGNUP` (G-10, in release line). **[V]** |
| FreeBuff | Registers it as integration `EMAIL` (`INTEGRATION_TESTED`), reuses Resend, adds no second sender. **[V]** |
| Google | G-10 built the signup/reset screens; G-15 adds FCM. **[V]** |
| Verdict | Base + Google. FreeBuff's contribution is the readiness record, not a new mail path. |

### 2.11 Push and in-app notifications

| Item | Evidence |
|---|---|
| Base | In-app only (`lib/notifications.ts`); **no `push_tokens` table** — `git grep push_tokens` finds only documents on both branches. **[V]** |
| Google | `f5413411` G-15: push behind `DINAR_PUSH` (off), migration `0089`. **Not in the release line** (`0089` does not exist there). **[V]** |
| FreeBuff | `integrations/push.ts` (197): FCM HTTP v1 transport, service-account JWT signing, `INVALID_TOKEN` result, in-process dedup, no storage. **[V]** |
| Verdict | **Complementary, not competing.** Google owns the table and the product switch; FreeBuff owns the sender. Merge both behind one flag. |

### 2.12 Universal Connect

| Item | Evidence |
|---|---|
| Base | `src/connect/*` 19 modules, 7,918 lines: `partners` (1,716), `finance` (783), `agreements` (500), `network` (476), `api-connector` (393), `diagnostics` (378), `domains` (350), `universal-site-ingestor` (147), `catalog-pull` (203), `oauth` (159). **[V]** |
| Conversation | `connect/conversation.ts` (204): partner search and domain lookup as read-only surfaces, with a deterministic clarification and rate limit. **[V]** |
| Google | `connect-universal-any-site`, `connect-v2-upgrades`, `google/connect-*` branches; audit package treats Connect as in-base. **[V]** |
| FreeBuff | `freebuff/jassim-connect-universal` `d9704676` (7 ahead / 120 behind) **deferred** by Claude; the 1.0 branch adds only the readiness entry `UNIVERSAL_CONNECT: INTEGRATION_TESTED`. **[V]** |
| Verdict | **Base is the foundation.** The deferred branch is a reference, not a merge. |

### 2.13 Smart cards and Generative UI

| Item | Evidence |
|---|---|
| Base | `CONVERSATION_SURFACE_TOKENS` with 29 core tokens (`conversation-runtime.ts:199-231`, counted) plus 13 families; 49 semantic surfaces in `CONVERSATION_SURFACE_REGISTRY` (`:282-410`); 12 model-open tokens (`:251`). **[V]** |
| Composed primitives | `SURFACE_PRIMITIVES`, states with terminal set, tables ≤ 8×30, series ≤ 24 points, tones, `CardPresentation` (`surface-composition.ts:15-306`). **[V]** |
| Google | `UnifiedCardShell`, card continuity, G1–G6 quality gate, 16-file engine. A2UI is cited as *inspiration*, not a dependency: `docs/universal-infinite-card-engine.md:9`, `dinar/src/features/ai/infinite-cards/schema.ts:3`. **[V]** |
| FreeBuff | One new token + one semantic surface, no component. **[V]** |
| Verdict | **Base contract is the system of record.** Google's shell is an adapter over it. A2UI must stay a reference; replacing the contract would break 49 surfaces and 391 test files. |

### 2.14 Marketplace workflows, seller and buyer

| Item | Evidence |
|---|---|
| Base | `ai/seller-management.ts` (1,719), `ai/listing-draft.ts` (2,286), `ai/buyer-turn.ts` (1,553), `ai/commerce-turn.ts` (1,740), `ai/negotiation-turn.ts` (1,011), `ai/employment-turn.ts` (1,502), `ai/delivery-turn.ts` (1,012), option engine `lib/product-options`, cart re-pricing (`cf28c94a`). **[V]** |
| Google | G-03..G-18A: contact-first polish, merchant policies, deal terms, sale reports; base carries them. **[V]** |
| FreeBuff | No marketplace change. Correct: not FreeBuff's scope. |
| Verdict | Base. |

### 2.15 Administration and observability

| Item | Evidence |
|---|---|
| Base | `routes/admin-*`, `lib/monitoring.ts`, `lib/logger.ts`, request correlation. **[V]** |
| FreeBuff | Integration catalog and per-integration `state/configured/enabled/blockedBy/costClass` (`integrations/registry.ts`), safe error vocabulary (`contracts.ts`), in-process traces and usage counters. **[V]** |
| Limit | Counters and traces do not survive a restart; no durable table. **[V]** |
| Verdict | **FreeBuff leads on the contract, base leads on durability.** Persist the counters; keep the contract. |

### 2.16 Security and privacy

| Item | Evidence |
|---|---|
| Base | `lib/auth.ts` server checks, rate limiter, XSS tests, `GEN_UI_SECURITY_AUTHORITY.md`, `threat_model.md`. **[V]** |
| Google | G-07 card trust defects found and fixed (`entity-adapters.ts:244-256`, `offer-integrity.ts:127`); `g1` closed the untrusted model-text card path. **[V]** |
| FreeBuff | `IntegrationError` never carries a message, URL or key (`contracts.ts`); `assertLocalOcrEngine` forbids external OCR; tool withdrawal after provider text; SSRF reader reused, not rewritten. **[V]** |
| Verdict | Base + Google for enforcement, FreeBuff for provider-boundary hygiene. |

### 2.17 Performance and cost control

| Item | Evidence |
|---|---|
| Base | `ai/speed-optimizer.ts` (388, one dead call per G-08), prompt-cache layout (G-07), Google `g-ux-05`: −51.2% entry bundle, LCP 1.74 s **[R]** |
| FreeBuff | Monthly caps per provider, per-user hourly quotas (`maps-turn.ts`), `usage-counters.ts`, `abuse-guard.ts`. All in-process. **[V]** |
| Verdict | Complementary. |

### 2.18 Mobile, desktop and accessibility

| Item | Evidence |
|---|---|
| Base | Google G-06 WCAG 2.2 AA focus/touch, 7/10/20-viewport suites, G-18A 390 px top bar fix. **[R]** |
| FreeBuff | Never opened a browser. **No visual evidence at all.** **[V]** |
| Verdict | Base + Google. FreeBuff has nothing to offer here and must not claim otherwise. |

### 2.19 Testing and runtime reliability

| Item | Evidence |
|---|---|
| Base | 391 files in `artifacts/api-server/test`; Playwright browser journeys; PG16 and PG18 rehearsals (G-17). **[V]** |
| Google | JIQ-1.0 mock harness 328/330, test-and-evidence matrix, G-18A full verification. **[R]** |
| FreeBuff | 6 suites / 37 tests for the new layer, two typechecks clean. **Mock only. No live provider call.** **[V-test]** |
| Verdict | Base + Google. FreeBuff's tests are a merge gate, not acceptance evidence. |

### 2.20 Summary scorecard

| Dimension | Best available | Where it lives |
|---|---|---|
| Conversation runtime | Base | `ai/smart-turn.ts`, `ai/conversation-runtime.ts` |
| Arabic understanding | Base | `ai/arabic-normalization.ts` |
| Model routing and fail-closed paid switch | Base | `ai/model-gateway.ts` |
| Provider abstraction, readiness, quotas | **FreeBuff** | `src/integrations/*` |
| Maps in conversation | **FreeBuff** | `ai/maps-turn.ts` |
| Search providers | Google | `G-09` in release line |
| Streaming and cancellation | Google | G-05, G-06 |
| Card shell and continuity | Google | `UnifiedCardShell`, `card-continuity` |
| Card contract and validation | Base | `surface-composition.ts` |
| PDF storage, review, conversation | Base (release) | `lib/catalog-import/*` |
| OCR and catalog projection | **FreeBuff** | `src/catalog/*` |
| Push transport | **FreeBuff** | `integrations/push.ts` |
| Push storage and switch | Google | G-15, `0089` |
| Connect | Base | `src/connect/*` |
| Admin observability for integrations | **FreeBuff** (contract) | `routes/integrations.ts` |
| Accessibility and viewports | Google | G-06, G-18A |

---

## 3. Duplication, disconnection and regression register

| # | Item | State | Evidence |
|---|---|---|---|
| D1 | Two web-search provider sets | DUPLICATED | `dadcae8a` vs `integrations/web-search.ts` |
| D2 | Two catalog pipelines | DUPLICATED | `lib/catalog-import/*` vs `src/catalog/*` |
| D3 | Two migrations numbered 0087 | REGRESSION RISK | `0087_catalog_pdf_ocr.sql` vs `0087_catalog_imports.sql` |
| D4 | Voice: two server paths, one client | IMPLEMENTED_NOT_WIRED | `routes/voice.ts` has no importer; `routes/ai.ts:950` is the live one |
| D5 | Vercel gateway adapter | IMPLEMENTED_NOT_WIRED | No importer of `integrations/vercel-ai-gateway.ts` |
| D6 | Push sender with no token table | BLOCKED | No `push_tokens` on either branch |
| D7 | Usage counters and traces | INCOMPLETE | In-process only |
| D8 | Token streaming module | IMPLEMENTED_NOT_WIRED | `dual-channel-stream.ts`, 0 importers |
| D9 | Agent loop | WIRED_NOT_VERIFIED | `DINAR_AI_AGENT_LOOP`, off, never production |
| D10 | FreeBuff commit visibility | BLOCKED | `13d5bb81` not on origin |

---

## 4. What each side should keep, improve, or drop

| Component | Decision |
|---|---|
| `ai/smart-turn.ts`, `conversation-runtime.ts`, `model-gateway.ts`, `tool-registry.ts` | **Keep unchanged** as the single runtime and the single registry. |
| `surface-composition.ts`, `card-envelope.ts`, `ComposedSurfaceView` | **Keep** as the single card contract and renderer. |
| `UnifiedCardShell`, `card-continuity` | **Keep as adapters** inside `ComposedSurfaceView`, not as a parallel renderer. |
| `src/integrations/*` | **Keep and extend**; add persistence for counters and traces. |
| `ai/maps-turn.ts` + `NEARBY_PLACES` | **Keep**; add a scoped location grant later. |
| `src/catalog/ocr-port.ts`, `text-layout.ts`, `smart-catalog-contract.ts` | **Port onto the release line**; drop the rest of `src/catalog/` in favour of `lib/catalog-import/*`. |
| `integrations/web-search.ts` | **Drop as a second stack**; keep its quota/error discipline. |
| `integrations/vercel-ai-gateway.ts` | **Keep**, wire as an explicit fallback provider after owner approval. |
| `integrations/push.ts` | **Keep**; supply the table from G-15. |
| `routes/voice.ts` + `integrations/voice.ts` | **Keep one path**: adapt the existing composer, or remove the routes. |
| Deferred `freebuff/jassim-connect-universal` | **Preserve**, do not merge. |

---

## 5. Answer to "which implementation is the foundation?"

> **The release line `origin/release/jassimai-1.0` (`0d781aab`) is the only foundation.** It carries the newest schema, the conversation-native catalog import and the entity-card contract. Google's shell and Google's search/streaming work are already inside it or merge cleanly into it. FreeBuff's contribution is a provider boundary, one conversation tool (Maps), the OCR port and the push transport — all of which are additive and all of which must be rebased onto `0d781aab` before they can be accepted.

No implementation is chosen for its author. `origin/main` is rejected on measurable grounds (869 commits behind, migrations `0039`); the Google card engine is accepted on measurable grounds (one commit, three known conflicts, no schema change).
