# JassimAI 1.0 — System readiness matrix

Code reference: `claude/jassimai-1.0-integration` @ `0f85d6b5bc2f7bf176ed564bd63dbf27cc96d9dc`, unless stated. Paths are relative to `artifacts/api-server/src` (api) or `artifacts/dinar/src` (web).

**Evidence sources:**
- **[H]** the Claude handoff full run at `7fa6317`/`afbf902` (345 suites).
- **[R]** Claude's re-run on `0f85d6b` (2026-12-07, Linux, PG16).
- **[G]** Google's report (REPORTED; Windows runner).

All providers are mocked unless stated otherwise. "Operational" means proven against real providers and in a browser.

| # | Subsystem | Location | Status | Evidence | Missing / defects | Acceptance criteria |
|---|---|---|---|---|---|---|
| 1 | Conversational core | api `ai/conversation-runtime.ts`, `conversation-router.ts`, `smart-turn.ts`, `model-turn.ts` | IMPLEMENTED_NOT_VERIFIED (real model) | [H] conversation, g2-smart-conversation; [R] model-native-routing 17/17 | Real-model run | J1–J2 pass with real Gemma 4 |
| 2 | Persistence and context continuity | `conversations` tables; `ai/turn-context.ts`, `context-compressor.ts`, personal memory | IMPLEMENTED_NOT_VERIFIED | [R] multiturn-context 1/1; [H] multiturn-continuity | Real-model continuity | J1 context kept across 10+ turns and reload |
| 3 | Streaming and cancellation | `ai/turn-cancel.ts`, `reply-draft-stream.ts`, SSE in `routes/ai.ts`; web `StreamStatusBanner` | PARTIALLY_IMPLEMENTED | [H] g05 pass; **browser `conversation-stream-recovery` FAIL** | Browser recovery; `dual-channel-stream.ts` unused | J11 stop mid-stream, recover after network drop |
| 4 | Gemma 4 via OpenRouter | `ai/model-gateway.ts` (OpenRouter base, Gemma IDs) | BLOCKED_BY_CREDENTIALS | [G] gemma-gateway-readiness 11/11 (mock) | Model ID `google/gemma-4-31b-it` availability UNVERIFIED; key | Real call: stream, tool call, error mapping, cost record |
| 5 | Agent loop and tool calling | `smart-turn.ts` + `read-only-agent-loop.ts` (flag `DINAR_AI_AGENT_LOOP`) | PARTIALLY_IMPLEMENTED; **REGRESSION** | [R] bounded-multistep 3/3, cross-domain 2/2; **[R] jiq-1.0 FAIL** (production hard-off removed in `83033d1`) | B-01; owner enablement policy; real-model multi-step | Multi-hop reads + `prepare*` cards only; no direct writes; real-model run |
| 6 | Tool registry and permissions | `ai/tool-registry.ts`, `capability-registry.ts`, `model-capability-tools.ts` (30 capabilities) | VERIFIED_COMPLETE (mock) | [R] wave04 20/20 (count 30) | — | Tools filtered per role; writes via confirmation only |
| 7 | Web research and search | `ai/web-research.ts`, `search-providers.ts`, `research-source-contract.ts` | IMPLEMENTED_NOT_VERIFIED | [H] research-source-contract | Real search provider credentials (UNKNOWN which provider for 1.0) | J3 a real web question answered with sources |
| 8 | Product and marketplace discovery | `ai/search-*.ts`, `lib/marketplace-search-index.ts`, `lib/complements.ts` | VERIFIED_COMPLETE (mock) | [R] engineering-topic-price-bound, complements-regression 3/3 | `hybrid-search.ts` dormant | J4 compare within a strict budget |
| 9 | Smart cards | api card contract v2; web `features/ai/UniversalCards*`, `universal-engine/` | PARTIALLY_IMPLEMENTED | [H] card suites pass; **browser w02u3 card accessibility FAIL**; core-entity-cards browser not run | a11y status region; browser runs | J5 card actions work; announced to screen readers |
| 10 | Buyer and seller journeys | `ai/draft-actions.ts`, `buyer-turn.ts`, seller management | IMPLEMENTED_NOT_VERIFIED (browser) | [H] g16 3/3 (server) | Seller browser journey MISSING; Free options 1c/1d not integrated | J6–J8 |
| 11 | Contact-First negotiation | `routes/contact-first.ts`, `lib/seller-contact.ts`, `ai/negotiation-turn.ts`, `contact-first-turns.ts` | IMPLEMENTED_NOT_VERIFIED (browser) | [H] g11-g12 4/4, seller-contact-consent 8/8; **[R] wave3 1 FAIL** (test assumption) | Browser buyer journey; B-03 | J8–J9 |
| 12 | Guest-first and in-chat auth | `lib/auth.ts`, `email-auth-tickets.ts`; web `pages/Auth*` | PARTIALLY_IMPLEMENTED | **[H] experience-upgrade in-chat sign-in FAIL** | Defect or expectation (D-ux) | J1 guest → sign in inside chat; conversation kept |
| 13 | Account security | `auth-rate-limiter.ts`, `admin-authority.ts`, `routes/security-incidents.ts` | VERIFIED_COMPLETE (mock) | [H] security suites; [R] w06-d16 19/19 | Full security pass | No IDOR; rate limits; session invalidation |
| 14 | Resend email verification | `lib/resend-email.ts`, `routes/email.ts`; `resend-notifications.ts` locked off | BLOCKED_BY_CREDENTIALS | [G] resend-email 2/2, g10-email-signup 10/10 (mock) | Test-mode real send | J10 code arrives and verifies; works without Google Sign-In |
| 15 | Firebase notifications | `lib/push.ts`, `routes/push.ts`, migration 0089, web `push/pushClient.ts`, `components/PushSettingsCard.tsx`, `public/push-sw.js` | **PARTIALLY_IMPLEMENTED** | [R] g15 7/7 (mock) | **`firebase-admin` and `firebase` packages ABSENT (B-02)**; credentials; device test | Test-project device receives a push; opt-out respected |
| 16 | PostgreSQL and migrations | `lib/db/drizzle` 0000–0089 | VERIFIED_COMPLETE (disposable DBs) | [H] fresh, upgrade and rerun on PG16/18 | Production at 0079; restore never tested | Restore + 0080–0089 rehearsal on a Production copy |
| 17 | Arabic RTL / English LTR | web `lib/ui-copy.ts`, `theme.ts` | IMPLEMENTED_NOT_VERIFIED | [H] contact-first-ui, premium-ux (intermittent) | Browser runs in both locales | All journeys AR and EN |
| 18 | Mobile / desktop responsive | web | PARTIALLY_IMPLEMENTED | **[H] command-e-ui motion FAIL at 390/844**; g3-ui status text | Defects | All journeys at 390 and 1440 |
| 19 | Performance and security | `index.html` CSP; `vite.config.ts` chunking | PARTIALLY_IMPLEMENTED | [G] inline CSP handler removed; [R] wave05-d13 7/7 | welcome-ads CSP image-host fixture; full security and performance pass | Zero CSP violations; load baseline documented |
| 20 | Error handling, observability, recovery | `lib/logger.ts`, `routes/health.ts` (`/readyz`), turn recovery | IMPLEMENTED_NOT_VERIFIED | [R] readiness 16/16 | Production log/alert review UNVERIFIED | `/readyz` green; errors visible without secrets |

**Deferred (DEFERRED; preserved; off):** payments/checkout, wallets/payouts/commissions/settlements, subscriptions, Ads, live Connect, PDF/OCR, SMS/phone, delivery. Details in `JASSIMAI_DEFERRED_WORK_INVENTORY.md`.
