# JassimAI 1.0 — Integration execution plan

Baseline: `33f49266c64173685b25fa11f60b9df98c99cafe`. Status: **PROPOSED**; every step marked "Owner" waits for approval.

## 1. Already complete in the baseline (do not redo)

| Capability | Code | Proof (tests at `afbf902`/`7fa6317`; mocked providers) |
|---|---|---|
| Conversation runtime, routing, turn cancel | `ai/conversation-runtime.ts`, `conversation-router.ts`, `turn-cancel.ts` | conversation, g2-smart-conversation, multiturn-* |
| Tool-calling loop (gateway → tools → continuation) | `ai/smart-turn.ts`, `model-capability-tools.ts`, `tool-registry.ts` | model-native-routing 17/17, bounded-multistep 3/3, cross-domain-agent 2/2 |
| Read-only agent-loop policy | `ai/read-only-agent-loop.ts` (flag `DINAR_AI_AGENT_LOOP`) | g08 suites |
| Context compression | `ai/context-compressor.ts` (wired in `model-turn.ts`) | — |
| Server streaming | turn SSE, `reply-draft-stream.ts` | g05-reply-draft-streaming |
| Cards (canonical) | card contract v2, `UniversalCards`, `universal-card-surface`, `universal-engine/` | card-engine suites, g03 |
| Search / discovery / stores | `search-*.ts`, `marketplace-search-index.ts`, smart stores | search suites; complements fix `afbf902` |
| Contact-first commerce, consent, E.164 | `commerceMode`, `listing-contact-consent.ts`, `seller-contact.ts` | g11-g12 4/4, g16 3/3, seller-contact-consent 8/8 |
| Seller re-review (server) | `draft-actions.ts` | g16 |
| Product options 1B (server pricing) | migration 0086 | options suites |
| Push (server) | 0089, `lib/push.ts`, `routes/push.ts`, `push-sw.js` | g15 7/7 |
| Migrations 0000–0089 | `lib/db/drizzle` | fresh, upgrade and rerun on PG16/18 |

## 2. Genuinely missing or failing (the real work)

| ID | Gap | Owner | Proof required |
|---|---|---|---|
| M1 | Real OpenRouter/Gemma 4 path verified (model ID, auth, stream, tool call, continuity, error/fallback) | Google | A real-provider run log with a request ID. Needs the owner key and spend cap |
| M2 | Agent loop for authorized multi-step tasks (writes only via confirmation cards); enablement policy | Google | New acceptance suite plus a real-model run |
| M3 | Browser stream recovery and cancel | Google | `conversation-stream-recovery-browser-journey` green |
| M4 | Browser journeys: seller (guest → draft → edit → re-review → publish); buyer contact-first (including «طلباتي» hidden); in-chat sign-in | Google | Browser suites green at 390 and 1440, AR and EN |
| M5 | 14 executed failures (handoff §4.1.C) fixed or reclassified, without enabling Checkout | Google | Full-suite log |
| M6 | Test runner: per-suite guards, Playwright path, no global wave-4 flag | Google (stage 1) | Full-suite log with 0 "not executed" except declared environmental ones |
| M7 | Firebase: `firebase-admin` dependency, web token/VAPID, settings UI, credentials injection | Google | g15 + UI test + test-project device test |
| M8 | Resend test-mode verification, independent of Google Sign-In | Google | Test-mode send log |
| M9 | Complements: type, intent, budget, alternative vs complement | Google | New regression tests |
| M10 | Product options 1c/1d from Free's branch | Claude (port) + Free (acceptance) | options, cart, contact-first and conversation suites; browser options journey |
| M11 | CSP inline-handler defect candidate; load baseline LD-10 | Google | welcome-ads-browser and wave05-d13 green, or a documented reason |
| M12 | Production DB path 0079 → 0089: restore test and rehearsal | Claude (runbook + isolated run) | Restore log, migration log, schema diff, publication audit. Owner approval needed |

## 3. Preserve but keep disabled (no work for 1.0)
- Payments and checkout; settlements; subscriptions.
- Ads; live Connect; PDF/OCR; SMS; delivery.
- Dormant Google modules: `hybrid-search.ts`, `model-first-router.ts`, `prompt-cache-layout.ts`. `dual-channel-stream.ts` is Google's choice under M3.

## 4. Who does what and when

| Order | Step | Owner | Independent? | Approval |
|---|---|---|---|---|
| 1 | Google status reply; WIP preserved on a Google-owned branch | Google | yes | Owner: allow the Google push |
| 2 | Claude reviews Google's WIP diff against the baseline: file list, conflicts, test evidence | Claude | after 1 | — |
| 3 | Fix the file-ownership list in `JASSIMAI_UNIFIED_PROJECT_CONTROL.md` §14 | Claude | after 2 | Owner |
| 4 | Google continues M1–M9, M11 | Google | — | Keys: Owner |
| 5 | Product-options port plan (exact files, conflicts with Google's set, test list) → task branch `task/claude-product-options` from the then-current integration head | Claude | after 3; only if there is no overlap | Owner |
| 6 | Free: independent acceptance re-runs of options and contact-first journeys on the task branch (read-only to code) | Free | after 5 | — |
| 7 | Integrate Google's WIP into integration (merge, no rewrite) when Google declares a stage complete | Claude | — | Owner |
| 8 | UI review U1 of the 23 never-landed Google UI versions; port only real polish | Claude | after Google's UI work | Owner |
| 9 | Preservation tags (`JASSIMAI_UNIQUE_WORK_BRANCHES.md`) | Claude | anytime | Owner |
| 10 | M12 restore test and rehearsal on isolated databases | Claude | yes | Owner |
| 11 | Staging deploy of the RC; full acceptance with real providers | Google/Claude | after 4–8 | Owner |
| 12 | Release promotion: fast-forward release, then main; Production source switch; deploy | Owner | last | Owner |

## 5. Definition of "release-ready" (minimum evidence)
- Full suite on one SHA: 0 unexplained failures; every skip justified.
- Browser: all journeys in M3/M4, AR and EN, 390 and 1440.
- Real providers: OpenRouter/Gemma 4 (M1, M2), Resend test mode, Firebase test project.
- Production-copy migration rehearsal plus restore proof (M12).
- Security pass (including CSP) and performance baseline.
- `JASSIMAI_UNIFIED_PROJECT_CONTROL.md` updated with the SHAs and evidence.
