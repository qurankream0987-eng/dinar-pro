# Task for Freebuff — JassimAI 1.0 closure, investigation batch

## Base (start here, nothing else)
- Bundle: `freebuff-base.bundle` (sent with this brief).
- Commit: `6b1526e7aef11e3b10e318e11ac595bcdbe2bc27` on `claude/jassimai-1.0-freebuff-integration`
  (origin `d4b214d` + 17 local commits: real-photo test fixtures, start screen, PDF photo-less drafts).
- Create your own branch from that commit: `freebuff/closure-investigations`.
  `git clone freebuff-base.bundle jassimai && cd jassimai && git checkout -b freebuff/closure-investigations 6b1526e`
- Do NOT base on any older branch, and do NOT bring in your earlier 9 commits or migration 0093 (they are under separate review).

## Your scope (only these suites)
| Suite | Symptom | Classify as |
|---|---|---|
| d16-readiness | after a country is suspended, an order is still created (expected 409) | possible real defect |
| search-sql-foundation | 2 failures | investigate |
| same-origin-web | expects no external connection by default | investigate |
| personal-intelligence | failing | investigate |
| followup-search-condition-trace, followup-sc01-observed-browser, sc01-browser-journey | follow-up search / condition | investigate |
| contact-first-browser, contact-browser-microclosure, conversation-stream-recovery, w02u3 (×2), google-oauth-public-pages | browser timeouts / network | runner vs defect |

For each suite, report one of: genuine defect (fixed) · outdated fixture (fixed) · runner/environment · deferred · unverified — with the evidence (failing assertion, cause, file:line).

## File ownership — to avoid conflicts
You MAY edit:
- the test files of the suites above, and helpers used only by them;
- product source only where a suite proves a genuine defect, limited to the smallest fix.

You must NOT edit (owned by the other agent, in progress):
- `artifacts/api-server/test/listing-photo-fixture.ts`, `search-fixture.ts`, `lab-fixtures.seed.ts`
- anything under `src/lib/catalog-import/`, `src/features/ai/catalog-import/`
- `src/ai/intent.ts`, `src/ai/conversation-runtime.ts`, `src/ai/business-turn.ts`, `src/ai/marketplace-intent.ts`, `src/routes/ai.ts`
- `artifacts/dinar/src/features/ai/ConversationHistory.tsx`, `ChatComposer.tsx`, `src/pages/Ai.tsx`, `index.html`
- business-profile / core-entity-cards, negotiation, g3-ui, admin-bootstrap, commercial-policy-cli, general-brain-routing tests
- `package.json`, lockfiles, `lib/db` schema, any migration.

If a fix needs one of those files, STOP and describe the needed change in your report instead.

## Hard rules
- Everything local. No push, merge, cherry-pick, rebase or history rewrite. No deploy; no Acceptance/Production; no Railway; no shared databases; no migrations; no secrets; no paid model/API calls.
- Do not weaken any rule to make a test pass: publication needs a real photo uploaded to Jassim, a consented phone, and an explicit price in the market currency; database safety guards stay; only loopback network in tests; real external requests stay blocked.
- Out of scope entirely: payments, subscriptions, Whop, wallet, Connect finance, ads/promotions, SMS, Gemma evaluation.
- Test DB names must not contain production/staging/canonical/legacy/development (the guard refuses them); use `dinar_test_*` or a hashed name.
- Deterministic tests: no `Date.now()`/random for identities like phone numbers.

## Deliverables
1. Small, separate commits on `freebuff/closure-investigations` (one concern per commit, no model IDs in messages).
2. `git format-patch 6b1526e..HEAD` output plus a bundle of your branch.
3. A short report: per suite — classification, cause, fix, before/after pass counts, and anything you stopped on.

Your work will be reviewed before anything is merged.
