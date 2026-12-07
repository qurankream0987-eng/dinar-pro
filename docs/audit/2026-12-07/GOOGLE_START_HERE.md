# JassimAI 1.0 — START HERE (Google implementation and release owner)

Read this file first, then the documents listed in §6. You do not need any prior conversation.

## 1. What JassimAI is
- A general-purpose intelligent conversational assistant. Conversation is the interface; contextual smart cards are the action layer.
- Commerce is **Contact-First**: buyers contact sellers. Internal checkout and payments are off.
- Not a marketplace with a chatbot attached.

## 2. Canonical source (verified on GitHub, 2026-12-07)
- Repository: `qurankream0987-eng/dinar-pro`. Never use `qurankream0987-eng/jassem`.
- Branch: `claude/jassimai-1.0-integration`.
- **Current HEAD: `0f85d6b5bc2f7bf176ed564bd63dbf27cc96d9dc`.**
  - Your two commits fast-forward the owner-approved baseline `33f49266c64173685b25fa11f60b9df98c99cafe`:
    - `83033d1f084afaca937b763c248f85e4ab228503`;
    - `0f85d6b5bc2f7bf176ed564bd63dbf27cc96d9dc`.
  - The owner must confirm `0f85d6b` as the new baseline (decision D1). Until then, treat `0f85d6b` as **baseline + unreviewed changes**.
- `main` (`b1b20e5…`) and `release/jassimai-1.0` (`0d781aa…`) are protected. Do not touch them.
- Audit and handoff documents: branch `audit/jassimai-unification-2026-12-07`, folder `docs/audit/2026-12-07/`.

## 3. Independent review of your last push (Claude, Linux, disposable PostgreSQL 16, 2026-12-07)

| Check | Result |
|---|---|
| `tsc --noEmit`, api-server and dinar | **PASS** |
| complements-regression | 3/3 |
| g15-push-notifications | 7/7 |
| integration-openapi-coverage | 3/3 |
| readiness | 16/16 |
| engineering-topic-price-bound | 1/1 |
| model-native-routing | 17/17 |
| wave04-d10-d12-acceptance | 20/20 |
| wave05-d13-load-baseline | 7/7 |
| bounded-multistep 3/3, cross-domain-agent 2/2, multiturn-context 1/1, ai-brain-v2 7/7, w06-d16-adversarial 19/19 | pass |
| **jiq-1.0** | **FAIL 1/2.** "DINAR_AI_AGENT_LOOP … can never turn on in production". Your change to `isReadOnlyAgentLoopEnabled` removed the production hard-off. **Regression introduced by `83033d1`** |
| **wave3-acceptance** | **FAIL 10/11.** A remaining `assert.ok(!detail.text.includes("551234567"))` still treats the consented phone as a leak. The fix is incomplete |
| `firebase-admin` (server) and `firebase` (web) in `package.json` | **ABSENT.** `lib/push.ts` and `push/pushClient.ts` import them dynamically, so **push cannot work even with credentials**. Your report's "only credentials remain" is not accurate for push |
| Three wave test files | Converted LF→CRLF (whole-file churn: wave3, wave04, wave05-d13). Restore LF |
| Full suite on the new HEAD | **Not run** by anyone. Your report covers 32 handoff suites plus 7 integration suites on a Windows runner (`corrected-runner.mjs`, **not committed**) |

## 4. Your first actions, in order
1. **Stop pushing directly to `claude/jassimai-1.0-integration`** until the owner confirms D1. Work on `google/jassimai-1.0-wip`, cut from `0f85d6b`.
2. Fix **B-01**: restore the production hard-off for the agent loop, or obtain an explicit owner decision D4 and update `jiq-1.0` accordingly. Do not do both silently.
3. Fix **B-02**: add `firebase-admin` (api-server) and `firebase` (dinar) as dependencies (lockfile change; owner approval D5), then test the token flow with a Firebase **test** project.
4. Fix the `wave3-acceptance` remaining assertion (**B-03**), and restore LF in the three test files.
5. Commit `corrected-runner.mjs` (Linux-compatible) and run the **full suite** on one SHA. Publish the log (**B-04**).
6. Then work the backlog `JASSIMAI_MASTER_EXECUTION_BACKLOG.md` in ID order.

## 5. Rules
- One owner (you) for the 1.0 application scope. Other agents only get isolated tasks. Claude reviews when asked.
- Do not edit `freebuff/product-options`. Its port is backlog item **I-01**.
- Migration numbers: the next is **0090**. Record it in the control document before use. Never rewrite or renumber existing migrations.
- Without owner approval: no force-push, history rewrite, branch delete or rename, tag creation, or merge to `release`/`main`.
- Never: Production deploy or database access, Railway change, paid provider calls, real customer notifications, enabling Checkout.
- Never expose secrets. Label mocked results "MOCKED — unverified against real provider".
- Every report states: branch, full SHA, exact commands, real pass/fail counts, and UNVERIFIED items.

## 6. Handoff package (all in `docs/audit/2026-12-07/`)

| # | Deliverable | File |
|---|---|---|
| 1 | Canonical source of truth | `JASSIMAI_UNIFIED_PROJECT_CONTROL.md` §2 + this file §2–3 |
| 2 | Branch and work preservation manifest | `JASSIMAI_UNIQUE_WORK_BRANCHES.md`, `JASSIMAI_BRANCH_INVENTORY.md` |
| 3 | Architecture and system readiness matrix | `JASSIMAI_SYSTEM_READINESS_MATRIX.md` |
| 4 | Release scope and deferred register | `JASSIMAI_DEFERRED_WORK_INVENTORY.md` + the matrix |
| 5 | Railway and database environment map | `JASSIMAI_RAILWAY_INFRASTRUCTURE_AUDIT.md` |
| 6 | Migration and data integrity | `JASSIMAI_DATABASE_MIGRATION_AUDIT.md`, `JASSIMAI_UNIFICATION_FINDINGS.md` §D |
| 7 | Test and acceptance matrix | `JASSIMAI_TEST_ACCEPTANCE_MATRIX.md` |
| 8 | Release blocker register | `JASSIMAI_MASTER_EXECUTION_BACKLOG.md` §A |
| 9 | Master execution backlog | `JASSIMAI_MASTER_EXECUTION_BACKLOG.md` |
| 10 | Google handoff | this file |
| 11 | Unified project control | `JASSIMAI_UNIFIED_PROJECT_CONTROL.md` |
| 12 | Owner decision register | `JASSIMAI_OWNER_DECISION_REGISTER.md` |

Background (read only when needed):
- `JASSIMAI_1_0_CLAUDE_TO_GOOGLE_HANDOFF.md` (repo root) and `docs/process/jassimai-1.0-google/evidence/`.
- Your own reports in `docs/process/jassimai-1.0-google/`.
