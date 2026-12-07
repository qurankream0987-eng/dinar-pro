# JassimAI 1.0 — Master execution backlog

Owner of every item: **Google**, unless stated otherwise. Base: `0f85d6b5bc2f7bf176ed564bd63dbf27cc96d9dc`. Work on `google/jassimai-1.0-wip`; integration only after review and owner approval.

Each item is done only when:
- its tests pass on one SHA;
- the evidence (command, SHA, pass/fail counts) is committed under `docs/process/jassimai-1.0-google/evidence/<ID>.md`;
- `JASSIMAI_UNIFIED_PROJECT_CONTROL.md` is updated.

## A. Release blockers (in this order)

| ID | Objective | Files | Dependency | Risk | Acceptance and required tests |
|---|---|---|---|---|---|
| B-01 | Restore the agent-loop production safety, or implement the owner's D4 decision explicitly | `ai/read-only-agent-loop.ts`, `ai/smart-turn.ts`, `test/jiq-1.0.test.ts` | D4 | High (safety) | jiq-1.0 2/2; ai-brain-v2 7/7; a test proving `prepare*` tools only create confirmation cards |
| B-02 | Make Firebase push functional | `artifacts/api-server/package.json`, `artifacts/dinar/package.json`, lockfile, `lib/push.ts`, `push/pushClient.ts` | D5 (dependencies), D7 (test project) | Medium | g15 7/7; build; a test-project device receives a push; no real customer sends |
| B-03 | wave3 consented-phone assertion; restore LF in 3 test files | `test/wave3-acceptance.test.ts`, `wave04…`, `wave05-d13…` | — | Low | wave3 11/11; `git diff --ignore-cr-at-eol` shows no content change from the LF restore |
| B-04 | Committed Linux-compatible runner; full suite on one SHA | `test/isolation/*`, the runner | B-01–B-03 | Medium | Full log: every suite pass, or justified non-1.0 / environment with evidence; Playwright uses the installed Chromium |
| B-05 | Real Gemma 4 via OpenRouter | `ai/model-gateway.ts` | D6 (key + spend cap) | Medium | Verify the model ID; real stream, tool call, cancellation, continuity, error mapping; cost recorded; logs show no key |
| B-06 | Agent loop accepted with the real model | loop + registry | B-01, B-05 | High | Multi-step authorized task (≥3 hops) with confirmation cards; refusal of direct writes |
| B-07 | Browser streaming and cancellation | web `StreamStatusBanner`, `routes/ai.ts` SSE | B-04 | Medium | conversation-stream-recovery green; J11 |
| B-08 | Browser journeys J1, J5–J9 | web features/ai, pages | B-04 | Medium | Browser suites for each journey, AR and EN, 390 and 1440 |
| B-09 | Resend test-mode verification | `lib/resend-email.ts`, `routes/email.ts` | D7 | Low | J10 email part; independent of Google Sign-In |
| B-10 | Production data path rehearsal | migrator, backup dump | D8 | **High (data)** | Restore the latest nightly dump to an isolated DB; apply 0080–0089; schema equals fresh HEAD; publication audit counts reported. **Owner + Claude review** |

## B. High-priority defects

| ID | Defect | Tests |
|---|---|---|
| T-03 | Stream recovery UI (`button-verify-ai-turn` never appears) | conversation-stream-recovery |
| T-04 | Card accessibility status region | w02u3-card-accessibility; premium-ux stability |
| T-05 | In-chat sign-in continuity | experience-upgrade-acceptance (phone-signup case → deferred, mark it) |
| T-06 | contact-browser-microclosure 404 (consent expectation) | contact-browser-microclosure |
| T-07 | Checkout-only suites (wave05-d15, wave09) marked as such, without enabling Checkout | both suites |

## C. Required integrations

| ID | Item | Owner |
|---|---|---|
| I-01 | Port product options 1c/1d from `freebuff/product-options` (`83041cc…`): `ai/option-turn.ts`, `ai/options-draft.ts`, `ProductOptionsReviewCard.tsx`, plus its shared-file edits. **Excluded:** PDF files and the 0087 migration | Google (sole owner) after B-04; Free may run acceptance only |
| I-02 | Decide the web-search provider for J3 and wire the credential (D9) | Google |
| I-03 | Port a CI secret scan (`qoder/09-launch-gates` workflow) | Google, low priority |

## D. UX and polish
- U-01: motion preference.
- U-02: neutral status text.
- U-03: CSP fixture image host.
- U-04: policy version alignment.
- U-05: review the 23 never-landed Google UI versions (`JASSIMAI_UNIQUE_WORK_BRANCHES.md` §C). Port genuine polish only.

## E. Deferred (do not work on)
See `JASSIMAI_DEFERRED_WORK_INVENTORY.md`. Keep everything off.

## F. Post-launch
- Dormant Google modules: `hybrid-search`, `model-first-router`, `prompt-cache-layout`. Decide whether to wire or remove.
- Branch cleanup after archive tags (D3).
- Railway naming and deploy-source switch (D10).
