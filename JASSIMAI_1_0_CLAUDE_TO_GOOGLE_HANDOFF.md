# JassimAI 1.0 — Claude → Google engineering handoff

**Status: NOT release-ready.** This document transfers the engineering state and its evidence. It does not
declare the product finished.

## 1. Handoff point (verified against GitHub on 2026-12-07)

| Item | Value |
|---|---|
| Repository | https://github.com/qurankream0987-eng/dinar-pro (`gh api repos/qurankream0987-eng/dinar-pro` → `qurankream0987-eng/dinar-pro`) |
| Branch | `claude/jassimai-1.0-integration` |
| Remote HEAD before this document | `afbf902908d83ac0497c612df581ad201c031463` (`gh api …/branches/claude%2Fjassimai-1.0-integration` and `git rev-parse origin/…` agree) |
| Local vs remote | identical; 0 unpushed commits; clean working tree |
| Handoff commit | the commit that adds this file (its SHA is reported in the handoff message; it is the branch HEAD right after `afbf902`) |
| `release/jassimai-1.0` | `0d781aab2cd883459e443538668a6e0e242477c8`, not modified by Claude |
| `main` | `b1b20e513ed25952bc086778fb71af88adcc54ba`, not modified by Claude |

Every commit below was verified as an ancestor of the remote branch (`git merge-base --is-ancestor`).

## 2. Integration history

| Source | Commits |
|---|---|
| Base | `187d106` |
| Google, `release/jassimai-1.0` | G-00 `5c6fa1e`, G-01 `c8ad6e7`, G-02 `0d781aa`. G-02 merges Claude's `claude/core-readiness` (`a8f7aee`, `ae64cef`, `067eb61`). |
| Claude, `claude/jassimai-1.0-g03-card-engine` (tip `507cb3c`) | G-10 `e237d9d`, G-11 `2f7eb23`, G-12 `dd81cb6`, G-13 `ddb2f41`, G-10 screens + G-11 recall `2837860`, G-17 `07afe2e`, G-14 `f42d9e6`, vision policy `b36a7d6`, stale tests aligned `a37b41b`, CartProvider/top-bar fix `09df103`, Connect accept fix `a3eb370`, G-18A prep `507cb3c`. Earlier G-03..G-09 commits are in the same branch history. |
| Merge | `8c98de6`: g03 branch merged into `release/jassimai-1.0` (conflicts in `routes/ai.ts`, `ai-foundation-acceptance.test.ts`, `readiness.test.ts`, and g11/g12 test fixtures) |
| After merge (Claude) | G-15 `f541341`, G-16 `4b7ae0a`, G-12 contact-first contact path `7fa6317`, complements fix `afbf902` |

### Merge-loss audit (merge-base `187d106`)
- **Google side.** Every line Google added between the base and `0d781aa` (319 files) is present in `8c98de6`. At HEAD,
  4 files differ only by Claude's later intentional G-15/G-16 edits: `listing-contact-consent.ts`, `seller-contact.ts`,
  `readiness.test.ts`, `development-tls.test.ts`.
- **Claude side** (114 files). Lines absent from the merge are deliberate conflict resolutions in 3 test files, plus the
  same later G-15/G-16 edits.
- **Contracts.**
  - OpenAPI has 273 paths and 243 operations on the Claude side and 278/248 on Google's, versus 280/252 at HEAD. No operationId was lost.
  - `lib/api-zod`, `lib/api-client-react` and `lib/db` package exports: none missing.
  - 0 exported TS symbols (`export function|const|class|type|interface|enum`) lost from either side, card components included.
- 13 Google files use CRLF line endings. Claude preserved them; Google should keep them consistent.

## 3. Files and modules by owner

**Google** (`5c6fa1e`, `c8ad6e7`, `0d781aa`, plus earlier Google commits on release): G-00 to G-02.
`git diff --stat 187d106 0d781aa` is authoritative (319 files). Note that 0d781aa also carries Claude's core-readiness
work, merged by Google.

**Claude:** see `git diff --stat 0d781aa afbf902` and the per-task evidence in
`docs/process/jassimai-1.0-google/evidence/` (G-03…G-18A-PREP, G-11-G-12-MODES).

Main areas:
- `artifacts/api-server/src/ai/*`: card engine, conversation runtime, draft actions, action foundation.
- `artifacts/api-server/src/lib/*`:
  - `push.ts` (new);
  - `notifications.ts`, `complements.ts`, `listing-contact-consent.ts`, `seller-contact.ts`;
  - `deal-payments/*` (G-11), `merchant-policies/*` (G-12), `catalog-import/flag.ts` (G-13);
  - `phone-verification.ts` and `routes/health.ts` (G-14).
- `artifacts/api-server/src/routes/push.ts` (new), and `routes/index.ts`.
- `artifacts/dinar/src/*`: CartContext, SiteChrome, Account, Ai page, ConnectAgreements, `push/pushClient.ts`,
  and `public/push-sw.js`.
- `lib/db`: migration 0089, `schema/push.ts`, journal, release manifest, clone guard.
- `lib/api-spec/openapi.yaml`, and the regenerated `lib/api-zod` and `lib/api-client-react`.

## 4. Test evidence (exact figures from logs)

### How the tests were run
- All runs used disposable local PostgreSQL only: PG16 on port 55432 and PG18 on port 55433, inside the session container.
  No Staging or Production database was used.
- Model calls were scripted or mocked; every suite reports `outbound=0`.
- PDF/catalog-import suites are excluded (deferred).
- Runner: `artifacts/api-server/test/isolation/local-suite.sh <suite>.test <flags>`, via a wrapper that adds
  `BDINAR_TEST_DATABASE=development BDINAR_PROMOTIONS_ENABLED=true BDINAR_WAVE4_ACCEPTANCE=development`. The wrapper also sets
  every `requireSafeReplitDevelopmentDatabase("X")` and `X_ACCEPTANCE` variable to `development`. This forcing is the
  reason some guarded suites could not run (see 4.3).
- Raw lane summaries are kept in `docs/process/jassimai-1.0-google/evidence/handoff/`. Full per-suite logs are kept
  outside the repo (2.3 MB) and should be regenerated by Google.

| Run | Code | Scope | Result |
|---|---|---|---|
| Run 0 (stopped) | `8c98de6` | first 84 suites | superseded; kept as `run0-partial-8c98de6-stopped.txt` |
| **Run 1 (full)** | `7fa6317` | **345 unique suites**: browser lane 80 on PG16, non-browser lane 265 on PG18 | **301 pass / 44 fail**; tests **2600 pass / 49 fail / 8 skipped** |
| Run 2 (rerun, one at a time on PG16) | working tree identical to `afbf902` (complements fix, before commit) | the 29 Run-1 failures not already attributed to the environment | **13 now pass**, 16 still fail |
| **Final (Run 1 + Run 2)** | `afbf902` | 345 | **313 pass / 32 unique failing suites** |

Corrections to Claude's earlier chat report:
- 345 suites, not 346. One summary line was double-counted.
- 44 initial failures, not 45.
- The rerun fixed 13 suites, not 11: `premium-ux-browser-journey` and `wave06-d16-compliance-acceptance` also passed.
- Final failures: 32, not 34. `wave3-acceptance` is counted once.

Notes on Run 1:
- **Skipped (8):** `deepseek-chat-compatibility` 6 (needs a live provider), `live-model-benchmark` 1, `development-tls` 1.
- **`market-capability-registry`** exited 0 but printed no TAP counts. It is counted as passing, but whether it ran any test is **unverified**.
- **Mid-run fixes.** Run 1 suites ran while two later fixes landed. `afbf902` (complements) changed results, and Run 2 covers it.
  Suites that passed in Run 1 were **not** rerun after `afbf902`. Google should run the full suite on the handoff commit.

### 4.1 The 32 unique failing suites at `afbf902`

**A. Could not execute (13): the suite aborts before any test; no TAP result.**

| Suite | Evidence (from log) |
|---|---|
| `fresh-environment` | "fresh-environment needs its own dinar_test_fresh_* database" |
| `market-legal-acceptance` | "Synthetic country-legal fixtures require explicit acceptance authorization and disposable-…" |
| `wave4-payment-acceptance` | "Wave 4 acceptance … requires a disposable database" |
| `whop-platform` | "Whop acceptance … requires a disposable database" |
| `phase1-acceptance`, `phase2-commission-acceptance` | "acceptance run blocked. Requires the Replit editor's development database or …" |
| `pre-switch`, `model-tiers` | "Database integration tests blocked. Requires …" |
| `listing-pricing-invariants` | expects `BDINAR_DISPOSABLE_TEST_DATABASE="1"`; the wrapper forced `development` |
| `listing-image-publication-acceptance` | expects `BDINAR_IMAGE_PUBLICATION_ACCEPTANCE="disposable"`; the wrapper forced `development` |
| `g-final`, `g1-provider` | need `BDINAR_LOG_SCAN=1` (runner log scanning) |
| `g33-docker-acceptance` | needs Docker, not available in the container |

**B. Executed, failed for an environment or runner reason (5), with evidence.**

| Suite | Evidence |
|---|---|
| `block-d-acceptance` (27/1) | D16: "run with BDINAR_LOG_SCAN=1 so the runner scans captured logs" |
| `personal-intelligence` (0/1) | "Use a disposable loopback database via DINAR_PERSONAL_TEST_DATABASE_URL" |
| `listing-image-policy-review` (10/1) | the failing case needs OCR screening; OCR is not authorized |
| `contact-first-browser-journey` (0/1) | `browserType.launch: Executable doesn't exist at …/ms-playwright/chromium_headless_shell-1243/…`. The suite's Playwright does not find the container's preinstalled Chromium (`/opt/pw-browsers/chromium`). **Its G-16 «طلباتي» assertion has therefore never run.** |
| `core-entity-cards-browser-journey` (0/1) | same launch error |

**C. Executed and failed: unresolved (14). See sections 6 and 7.**
- 9 browser/UI suites: `conversation-stream-recovery-browser-journey`, `w02u3-card-accessibility-browser-journey`,
  `command-e-ui`, `g3-ui`, `experience-upgrade-acceptance`, `welcome-ads-browser`, `google-oauth-public-pages-browser`,
  `contact-browser-microclosure`, `wave3-acceptance`.
- 5 wave suites: `wave05-d15-money-model`, `wave05-d13-load-baseline`, `wave04-d10-d12-acceptance`, `w06-d16-adversarial`,
  `wave09-policy-consent-compliance`.

**Intermittent:** `premium-ux-browser-journey` failed in Run 1 and passed alone in Run 2. Treat it as unstable until rerun.

### 4.2 Not executed at all in this pass
- PDF / catalog-import suites (deferred).
- Any real-provider test: Gemma 4 via OpenRouter, Firebase, SMS, payments, OCR. No approved keys exist in the
  environment, and none were requested or spent.
- Staging and Production: not accessed.

## 5. Complements fix (`afbf902`)
- **Feature.** The contact-first core-readiness work (`067eb61`, Claude; reached release via G-02) appends up to 3
  "complementary" real listings after the direct search results. Examples: a charger or cover for a phone, conditioner for shampoo.
  - Rules are in `COMPLEMENT_RULES`, `artifacts/api-server/src/lib/complements.ts`.
  - Selection is in `complementListings`; wiring is in `ai/buyer-turn.ts` (~line 388).
- **Failing case.** `engineering-topic-price-bound`: a phone search, then a return to it with a newly stated strict
  price ceiling. The expected direct result was one phone. The result also carried `JO_lst_phone`.
- **Root cause.** The complement search for «شاحن» (charger) matched `JO_lst_phone`, a **phone** listing whose text
  mentions a charger. Complements are selected by a text search on the complement word. They are checked only against the
  direct-result ids, never against what kind of item they are. They also ignore the buyer's budget, which is by design for a
  different product but not verified. So a phone entered a phone request, bypassing the ceiling and inflating result counts:
  "two isolated phone offers" became 3 in `model-native-routing`.
- **Fix.** In `complementListings`, a candidate is rejected when its **title** matches the trigger of the rule that the
  request itself triggered: same kind as the request.
  - Files changed: `artifacts/api-server/src/lib/complements.ts` only.
  - **No new regression test was added.** The fix is evidenced by existing suites.
- **Suites passing after the fix** (each run alone):
  - `engineering-topic-price-bound` 1/1, `engineering-closure` 8/8, `engineering-remaining-context` 4/4;
  - `engineering-source-binding` 5/5, `model-native-routing` 17/17, `context-understanding` 3/3;
  - `bounded-multistep` 3/3, `cross-domain-agent` 2/2, `heldout-defects` 2/2;
  - `lab-defect-regressions` 12/12, `multiturn-context` 1/1.
- **Limits.** Google must verify these independently:
  - Title matching is a heuristic. A complement with a generic title, or another rule's vocabulary, can still slip through.
  - Complements versus alternatives are not modelled: an alternative phone is not a complement, and the code has no explicit notion of either.
  - Complements are not budget-checked against a stated ceiling.
  - Buyer intent: «بدون اقتراحات» disables complements. Other phrasings are untested.
  - Add explicit regression tests for product type, intent, budget and alternative-vs-complement.

## 6. Remaining browser/UI failures (evidence: `handoff/browser-failure-excerpts.txt`)

Classification uses only what the logs show. The origin is **not established** unless stated.

| Suite | Actual error | Classification |
|---|---|---|
| `conversation-stream-recovery-browser-journey` (1/2) | `waitFor getByTestId('button-verify-ai-turn')` timed out after 45s, in both "completed" and "failed" recovery cases | UI expectation mismatch or a real defect in stream-recovery UI. A bisect in an earlier pass pointed at UI changes after `9161467`, but the origin is unconfirmed. **Streaming recovery in the browser is not accepted.** |
| `w02u3-card-accessibility-browser-journey` (0/1) | "progress is announced through a status region": `null !== 'status'` | Accessibility regression or a changed markup expectation; unresolved |
| `command-e-ui` (1/1) | "premium 390/844 no-preference: motion preference must control visible entrance" | UI expectation mismatch (motion handling); unresolved |
| `g3-ui` (4/2) | G3-03: expected a neutral processing status; saw «جارٍ التحقق من الجلسة…» and «جاسم يفهم طلبك…» | UI text/state expectation mismatch; unresolved |
| `experience-upgrade-acceptance` (21/1) | `in-chat-sign-in-continuity` («ابي افتح حساب عندكم» should open the sign-in card in chat) and `registered-phone-signup` | Possibly a changed flow: phone signup is deferred in 1.0 (G-14). Could be an outdated assumption or a defect; unverified |
| `welcome-ads-browser` (2/1) | CSP violations: inline event handler blocked by `script-src 'self'`, and `https://images.example.test/listing.jpg` blocked by `img-src` | Two findings. (1) The inline handler is a **real CSP defect candidate** in the built page. (2) The image host is a test fixture host outside CSP, so it is a test-fixture mismatch |
| `google-oauth-public-pages-browser` (1/3) | public policy version `'2026-11-18'` vs expected `'2026-11-13'`; "the app shows the same version as the public page" | Outdated assumption (policy version changed) and/or version mismatch between app and public page; needs Google check |
| `contact-browser-microclosure` (0/1) | `GET` contact returns `404 {"error":"بيانات التواصل غير متاحة"}` where the test expects 200 | Likely an outdated assumption: contact-first now requires consent, image and phone for contact. Unverified |
| `wave3-acceptance` (10/1) | "listing leaked 55136052" | The suite's `publish` helper sets `contactSharing: { phone: true }` (required in contact-first), then asserts the account number never appears. The consented number is shown by design, so this is most likely an outdated assumption conflicting with the consent model. **Google must confirm the number shown is the consented one and nothing else private leaks.** |

Intermittent: `premium-ux-browser-journey`.
Environment: `contact-first-browser-journey` and `core-entity-cards-browser-journey` (section 4.1.B).

## 7. Wave failures (evidence: `handoff/wave-failure-excerpts.txt`)

Checkout was **not** enabled to make any of these pass.

| Suite | Actual failure | Assessment |
|---|---|---|
| `wave05-d15-money-model` (3/8) | `assertCheckoutAvailable`: «الشراء والدفع عبر جاسم غير متاحين في هذا الإصدار…»; a mixed-price cart returns `rejected`, expected `created` | **Conflicts with the approved Contact-First model.** The suite exercises checkout money logic without setting `BDINAR_COMMERCE_MODE=CHECKOUT`. Should be marked checkout-only (like the 118 listed in `handoff/checkout-only-suites.txt`). Not a contact-first defect |
| `wave09-policy-consent-compliance` (18/1) | "the buyer side of checkout is gated by the same declaration": `409 (CONTACT_FIRST) !== 403` | Same: the mode refusal precedes the declaration check. Checkout-only expectation |
| `wave05-d13-load-baseline` (4/3) | LD-10 "anonymous JO browse returns the synthetic catalog, not the default empty market" fails. LD-13/LD-14 then throw `Cannot read properties of undefined (reading '24'/'10')` in `cellOf` | Unresolved. LD-13/14 look like cascades of LD-10. LD-10 may be caused by contact-first publication requirements (image + consented phone) hiding the synthetic catalog. This suite sets CHECKOUT, but publication rules apply in both modes. Unverified |
| `wave04-d10-d12-acceptance` (19/1) | W04-18: `MODEL_TOOL_CAPABILITIES.length` 30 vs expected 29 | One model tool capability was added after the assertion was written; which one and by whom is not established. Google must confirm the new capability is approved, then update the count, or remove it |
| `w06-d16-adversarial` (18/1) | D16-D14: "payment simulation is unavailable unless the wave-4 fixture switch is set" (`paymentSimulationEnabled()` is true) | **Runner-caused, with evidence:** the wrapper exported `BDINAR_WAVE4_ACCEPTANCE=development` to every suite, which turns the switch on. Must be rerun without that flag |

## 8. Agent loop, tool calling and JIQ: scope conflict (critical)

Claude's reports listed "Agent loop OFF / JIQ MOCK" as standing constraints from earlier instructions. The approved 1.0
scope **requires** real tool calling, a functional agent execution loop, multi-step authorized tasks, context
continuity, streaming and cancellation. These are **not** deferred. Current state:

| Capability | What exists | What is missing / mocked |
|---|---|---|
| Tool calling | Model gateway `proposeToolCall` with registered tools (`ai/model-capability-tools.ts`, the capability registry); 109 suites exercise it with a **scripted** gateway | Not verified against a real model. Gemma 4 via OpenRouter has never run here (no approved key) |
| Agent loop | The working tool loop is in `ai/smart-turn.ts` (continuations, spend metering, limits). `ai/read-only-agent-loop.ts` (G-08) adds a read-only policy behind `DINAR_AI_AGENT_LOOP` (OFF by default, forced OFF in production), `MAX_AGENT_HOPS`=4, non-read tools refused | Write-capable multi-step execution is limited to existing confirmation-card flows (Connect workflows, draft publish). A general autonomous loop for authorized multi-step tasks is **not enabled or accepted**. Production enablement needs an owner decision |
| Multi-step tasks | `task-plan.ts`; suites `bounded-multistep`, `cross-domain-agent`, `multistep-intelligence` pass with mocks | No real-model evidence |
| Context continuity | `multiturn-context`, `multiturn-continuity`, `g2-smart-conversation` (92) pass with mocks | No real-model evidence |
| Streaming / cancellation | Server SSE turns; `g05-reply-draft-streaming` passes; abort paths covered in several suites | **Browser recovery fails** (`conversation-stream-recovery-browser-journey`). Browser streaming/cancel is not accepted |
| JIQ (G-08 / G-08b) | MOCK harness and evidence (`G-08-JIQ-1.0-mock*.json*`) | Never run against a live model; MOCK numbers are not live quality evidence |

Google must complete and verify these with a real approved model, reusing `smart-turn.ts`, the capability registry and
the existing card engine. Do not rebuild them.

## 9. G-15: push notifications (evidence `G-15.md`)

- **Migration 0089.** Tables `push_tokens` and `push_preferences`.
  - `push_tokens`: unique token, user FK with cascade, platform `WEB|ANDROID|IOS`, token shape check.
  - `push_preferences`: per-user, per-category opt-out over categories `ACCOUNT|TRUST|SUPPORT|BUYER_INTEREST|LISTINGS|BILLING`;
    a missing row means enabled.
- **Ownership and device cap.** A token belongs to one user. Re-registering it under another account moves it. Delete
  works only for the owner. The cap is 10 devices per user; the newest are kept.
- **Routes** (`routes/push.ts`, authenticated):
  - `POST` and `DELETE /push/tokens`; `GET` and `PUT /push/preferences`.
  - Register is rate limited at 20 per 15 minutes per account (`push-token-user` bucket).
  - Routes return 404 `PUSH_DISABLED` while the flag is off.
- **Server** (`lib/push.ts`):
  - Lazy `firebase-admin`, loaded only when `DINAR_PUSH=true` and `FIREBASE_SERVICE_ACCOUNT_JSON` are set.
    **`firebase-admin` is not a dependency in the lockfile**, so the real transport currently resolves to "not configured".
  - Sending starts from `notifyUser` (`lib/notifications.ts`, fire-and-forget after template validation).
  - Payload: generic Arabic title/body, category, and an allowlisted deep link (`/account` or `/offers/<uuid>`).
  - Tokens reported invalid are deleted.
  - `/readyz` reports `checks.push` for information only.
- **Client:**
  - `public/push-sw.js`: background notification and click, link re-validated.
  - `src/push/pushClient.ts`: permission is requested only from a user action, through an injected token getter.
  - Logout deletes the token.
- **Flag:** `DINAR_PUSH` is unset (OFF) everywhere. Nothing was changed in any environment.
- **Tests:**
  - `g15-push-notifications` 7/7 (mocked transport, PG18), `readiness` 16/16, `development-tls` 7/7.
  - Server-side only; no browser acceptance.
- **Missing:**
  - Firebase project and credentials; the web SDK `getToken` and VAPID key.
  - Settings UI (no button calls `enablePushFromUserAction`); foreground in-app notification centre.
  - Real-device and real-send acceptance.

## 10. G-16: contact-first polish (evidence `G-16.md`)

- **Seller re-review.**
  - Files: `draft-actions.ts` (`openPublishReview`, `renewPublishReviewAfterEdit`), `conversation-runtime.ts`, and
    `createPendingAction.expectedVersion` in `action-foundation.ts`.
  - Behaviour: an explicit field edit while a publish review is open cancels the old review through the action authority
    and returns a fresh review pinned to the shown draft. One «نعم» publishes; a different stored draft asks again.
  - Tests (server/HTTP/DB): `g16-contact-first-polish` G16-1 and G16-2.
- **E.164 phone formatting.**
  - `displayPhone` in `listing-contact-consent.ts` (libphonenumber, listing market) for primary, WhatsApp and extra numbers.
  - Tests: G16-2b, `seller-contact-consent` 8/8.
  - The conversation contact card (`revealSellerContact`) uses its own `{e164, display}` shape; Google should confirm both surfaces agree.
- **«طلباتي» visibility.**
  - `/auth/me.commerceMode` → account `checkoutEnabled`.
  - Hidden in the sidebar, top bar, bottom nav (4 columns), profile shortcuts and chat menu unless CHECKOUT.
  - Typecheck and web unit tests 190/190. **The browser assertion added to `contact-first-ui.mjs` has never run** (Playwright launch failure, 4.1.B).
- **CHECKOUT-only suites:** listed in `handoff/checkout-only-suites.txt` (118 suites).
- **Hidden-listing audit:** `src/scripts/audit-publication-requirements.ts` is read-only and was run only on a disposable DB.
- **Missing:** a browser journey "guest → seller draft → single publish". All re-review evidence is server-side.

### G-11 / G-12 by mode (evidence `G-11-G-12-MODES.md`, suite `g11-g12-contact-first-mode` 4/4)
- **Works in Contact-First.** Paused store and out-of-stock withhold the number on both the offer page and the
  conversation contact path. The contact path was a gap, fixed in `7fa6317`.
- **CHECKOUT-only** (inactive, not tested and not complete in Contact-First): G-11 deal terms record, G-12 MIN_ORDER,
  and order-time refusals.

## 11. Database and migrations 0086–0089

- **Order** (journal `when`): 0086 `cart_item_option_selection` → 0087 `catalog_imports` → 0088
  `contact_first_readiness` → 0089 `push_tokens`.
- **Dependencies:** all on older tables only.

| Migration | Depends on |
|---|---|
| 0086 | `cart_items` |
| 0087 | `conversations`, `markets`, `users` |
| 0088 | `business_profiles`, `driver_profiles`, `offers`, `markets`, `users` |
| 0089 | `users` |

- **Environment.** Local PostgreSQL 18 (server version 180007) on loopback port 55433, inside the session container.
- **Databases.** Disposable `dinar_migration_a|b|c`. The release runner (`runReleaseMigration`, target `disposable`)
  refused a non-disposable database name.

| Path | Result |
|---|---|
| empty → HEAD | 90 applied, `MIGRATED` |
| empty → `a6778b4` (journal ends at 0085), then → HEAD | `appliedBefore` 86, applied exactly 0086–0089 (4) |
| empty → `8c98de6` (0088), then → HEAD | `appliedBefore` 89, applied 0089 only |
| HEAD rerun | `applied 0`, `CURRENT` |
| `pg_dump --schema-only` of a, b and c | identical (9,372 lines each); ledgers 90/90/90 |

- **PG16** applied the full chain in every Run-1 browser-lane suite (each creates a fresh migrated DB).
- **No Production, Staging or shared database was accessed or modified.** Google must re-verify the chain on isolated
  temporary databases.

## 12. Deferred from 1.0 (code preserved, inactive; not release blockers)

These must stay inactive:
- Payments and Checkout (`BDINAR_COMMERCE_MODE` unset means CONTACT_FIRST).
- Wallets, settlements, commissions, payouts; paid subscriptions.
- Jassim Ads activation; live Jassim Connect integrations.
- PDF import (`DINAR_CATALOG_IMPORT` off) and OCR.
- SMS and phone verification (deferred mode with verified email).
- Fully integrated delivery operations; COD.

Claude enabled no flag in any deployed environment. All test-only flags were set inside test processes.

## 13. Known risks and open decisions
1. The agent loop and real tool-calling requirement versus the current OFF/read-only default (section 8). This needs an
   owner decision on production enablement and a real-model verification plan.
2. The complements heuristic (section 5).
3. The welcome-page CSP inline handler (section 6).
4. `wave04` tool-capability count drift: an unidentified new model capability.
5. `firebase-admin` is absent from dependencies. Adding it changes the lockfile and needs approval.
6. `createPendingAction.expectedVersion` is a new authority seam. Only `renewPublishReviewAfterEdit` uses it; it should be reviewed.
7. Stale assumptions: 118 checkout-only suites and older suites encode pre-contact-first behaviour (sections 6 and 7).
8. The test wrapper forces `development` on guard variables. Google needs a runner that sets each suite's required guard
   values and points Playwright at the installed Chromium.

## 14. Required next actions for Google
1. Audit this branch at the handoff commit; do not create competing branches or change the integration architecture.
2. Run the full suite on the handoff commit with a correct runner: guard values per suite, Playwright browser path, no
   global `BDINAR_WAVE4_ACCEPTANCE`, and `BDINAR_LOG_SCAN` where required.
3. Resolve the 14 executed failures (section 4.1.C). Fix genuine defects. For contact-first conflicts, mark the suite
   checkout-only or update it, **without enabling Checkout**.
4. Complete browser acceptance:
   - stream recovery, card accessibility, contact-first buyer journey (including «طلباتي» hidden);
   - seller guest → single-publish journey.
5. Complete and verify the agent loop and tool calling with Gemma 4 via OpenRouter, once the owner approves keys and spend.
6. Finish Firebase with approved credentials: dependency, web token getter, settings UI, real-device test, no real customer sends.
7. Strengthen complements: type, intent, budget, alternative vs complement (with tests).
8. Run regression, security, performance and integration testing, then produce an evidence-based release-readiness report.

## 15. Restrictions that remain in force
- No Production deployment and no public website changes.
- No Production DB access for testing.
- No paid APIs without owner approval; no credential disclosure; no real customer notifications.
- No Checkout or payments activation.
- No merge into `main` or release branches without owner approval.
