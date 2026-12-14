# JassimAI — Handover recovery and forensic audit (read-only), 2026-12-14

Scope: read-only. No push, merge, branch creation, file change, SQL, variable change, restart or deploy was made.
Only `git ls-remote`, `git fetch <branch>` into FETCH_HEAD (no local branch moved), `git merge-tree` (in-memory),
and Railway read tools were used. Railway variable VALUES were not read.

## 0. Environment correction
The request assumes a Windows environment without `/home/user/jassimai-c1/`. This audit ran in the ORIGINAL cloud
container: the directory, the local worktree and all closure commits are present. VERIFIED.
- Worktree: `/tmp/claude-0/-home-user/062bab8e-2006-50f1-a3f3-93dc51be737f/scratchpad/gh1`, branch `claude/jassimai-1.0-freebuff-integration`, clean.
- Risk: this container is ephemeral; the closure work exists ONLY here (see §3).

## 1. GitHub remote inventory — VERIFIED
Repository `qurankream0987-eng/dinar-pro`. 88 branch heads, 0 tags, 7 pull-request refs. Remote HEAD = `google-development` (b1b20e5, 2026-10-26).
Key heads:
| Branch | Head | Date | Note |
|---|---|---|---|
| claude/jassimai-1.0-freebuff-integration | 4fc6dc5 | 2026-12-13 | 8 commits NOT in local (another session) |
| google-development | b1b20e5 | 2026-10-26 | default; local is 974 commits ahead |
| google/ai-01-token-streaming | 8ccd2f3 | — | latest Google branch |
| freebuff/jassimai-1.0-build | 9a2cae7 | 2026-12-12 | 9 ahead of local, diverged at 0d781aa |
| freebuff/product-options | 83041cc | 2026-12-07 | diverged at cf28c94 |
| freebuff/jassim-connect-universal | d970467 | — | |
| backup/acceptance-c1-504b0ca | 504b0ca | 2026-12-13 | ancestor of local |
| backup/acceptance-c2-a102cdb | a102cdb | 2026-12-13 | |

## 2. Local vs remote — VERIFIED
Against remote `claude/jassimai-1.0-freebuff-integration` (merge base d4b214d):
- Local-only: 20 commits (461c549 … 9582020).
- Remote-only: 8 commits, all 2026-12-13, author "Claude":
  1ba1aa7 payment/contact policy (seller-declared methods, phone confirmation); 66edcaf isolate dormant Whop payout and
  order-checkout behind CHECKOUT mode; 21fc32f, ca64fee, 62de546, 340ebb1 (Stage 0 fixture/UI fixes); 51ffaf2; 4fc6dc5.
  226 files, +1793/−92. These were NOT made in this session (parallel session on the same branch).
- Dry-run merge (`git merge-tree`, nothing written): 14 files conflict — acceptance-fixtures.ts, listing-photo-fixture.ts,
  seed.ts, catalog-import(.review).test.ts, closure-integrations/notifications, contact-first-browser-journey,
  d1-d2-business-foundation, g2-smart-conversation, heldout-defects, lab-commerce-browser-journey,
  lab-defect-regressions, search-sql-foundation. All test/fixture files; no product source conflicts.
- Both lines fixed the same problem (real uploaded photos in fixtures) independently → reconciliation needed, not a blind merge.

## 3. Closure-stage commits — VERIFIED present locally, VERIFIED absent remotely
None of these is reachable from any fetched remote head:
| Commit | Subject |
|---|---|
| 44e88ba | Start screen: old buttons + approved wording; deterministic UI journeys |
| a3f8818 | In-memory storage suites accept the real photo upload path |
| 6b1526e | PDF import: photo-less products saved as drafts |
| 73fc7bf | Entity-card stored photos; negotiation strict price rule |
| 49bf5a3 | Deterministic phone fixture, general brain routing |
| 9582020 | Arab markets open from launch (migration 0094) + admin reopen without legal file |
Earlier local-only (also unpushed): 461c549 … 9e8529f (14 commits).
Backups in `/home/user/jassimai-c1/`: closure-after-start-screen.bundle, start-screen.patch, catalog-memory-upload.patch,
catalog-photo-drafts.patch, entity-negotiation.patch, arab-markets-open.patch, acceptance-arab-markets-open.sql, etc.

## 4. Migrations 0093 / 0094
- 0093_ad_personalization: on remote branch (commit d4b214d) — VERIFIED. Deployed to Acceptance in deployment
  5bf2ddf5 (2026-12-13 15:00, SUCCESS) whose pre-deploy step runs `migrate-release.mjs` → 0093 almost certainly APPLIED
  to the Acceptance DB — PARTIALLY VERIFIED (deploy success observed; DB journal not read). Note: owner placed
  Freebuff/0093 "on hold" later; it is already live on Acceptance.
- 0094_arab_markets_open_at_launch: local only (9582020) — VERIFIED absent remotely; NOT applied anywhere.
- Production: 0093/0094 not deployed (Production app source = claude/jassim-connect-universal-engine, last deploy 2026-11-27) — PARTIALLY VERIFIED (journal not read).

## 5. Railway inventory — VERIFIED
Project `dinar-development-canonical`; envs: production, acceptance, staging, development, qa-lab.
Acceptance: jassimai-acceptance-app (repo dinar-pro, branch claude/jassimai-1.0-freebuff-integration, commitSha d4b214d,
preDeploy migrate-release, health /api/healthz), Postgres-J--D (volume jassimai-acceptance-postgres-volume),
jassimai-acceptance-gate (caddy), jassimai-acceptance-backup-job, bucket jassimai-acceptance-ams.
App variable NAMES include DATABASE_URL, DINAR_MIGRATION_EXPECTED_DATABASE, DINAR_MIGRATION_TARGET,
DINAR_MIGRATION_ACK, DINAR_DEPLOYMENT_ENV, DINAR_PRE_LEGAL_OPERATION, BDINAR_BLOCK_MODEL_CALLS, OBJECT_STORAGE_* (values not read).
Production env lists: jassimai-production-postgres (own volume), production backup job (cron 01:00), production
migration dry-run, and ALSO instances named jassimai-acceptance-app / Postgres-J--D / acceptance-gate (branch
claude/jassim-connect-universal-engine, deployed 2026-11-27). Postgres-J--D shows the same volume id f1733193 in both
environments — UNVERIFIED whether that is a shared volume or per-environment instances of one volume definition.
Second project `grateful-creativity` (tabyan-*) is unrelated.

## 6. Acceptance app → database binding — VERIFIED (network evidence)
Network-flow logs (2026-12-14 ~12:19Z): app deployment 5bf2ddf5 egress tcp/5432 from fd12:…:58f1:7477 to fd12:…:3fce:b71c.
Postgres-J--D in acceptance (deployment f60d24a2) shows ingress on fd12:…:3fce:b71c:5432 from fd12:…:58f1:7477 with the
same source ports (35106, 35110, 35156). So the running Acceptance app talks to the Acceptance Postgres-J--D instance.
The peerServiceId in the app's log (d84ff348…) is not a project service id (likely an instance id) — cosmetic.
Not proven: that it is NOT also connected elsewhere; that the production-env "jassimai-acceptance-app" points to production-postgres — UNVERIFIED.

## 7. Unverified assumptions and blockers
- UNVERIFIED: Acceptance DB migration journal head (0093 applied?) — needs SQL read.
- UNVERIFIED: shared vs separate volume for Postgres-J--D across production/acceptance envs.
- UNVERIFIED: what the production-env app instance binds to; is it serving public traffic.
- BLOCKED: running SQL (Acceptance market update) — no SQL-capable tool; requires owner action or credential.
- RISK: closure work exists only in an ephemeral container; parallel remote commits conflict in 14 test files.

## 8. Artifacts to preserve from this environment (all exist; nothing reconstructed)
1. Git bundle of local branch: create `git bundle create jassimai-closure.bundle d4b214d..claude/jassimai-1.0-freebuff-integration` (34 commits) — not yet created (would be a write; awaiting approval).
2. Commit list d4b214d..9582020 (§3) and HEAD = 9582020.
3. `lib/db/drizzle/0094_arab_markets_open_at_launch.sql` + journal/manifest/clone-guard edits (in 9582020); 0093 is already remote.
4. `/home/user/jassimai-c1/*.patch`, `*.bundle`, `acceptance-arab-markets-open.sql`.
5. Test evidence: `scratchpad/sweep/results.txt`, `sweep/*.log`, `scratchpad/arab-matrix.json`, screenshots `scratchpad/closure-shots/`.
Never copy: ACCEPTANCE-TEST-ACCOUNT.txt, acceptance-gate-login.txt, .acc-synth-secret.

## 9. Recommended next steps (each needs owner approval)
1. Preserve: push the local line to a NEW backup branch (e.g. backup/closure-9582020) — no merge, no deploy.
2. Reconcile with the 8 remote commits in an isolated branch; resolve the 14 test-fixture conflicts; rerun suites.
3. Read-only SQL check of Acceptance `__drizzle_migrations` head and markets (owner-run or with granted access).
4. Clarify the production-env acceptance-named instances and the shared volume id before any Production action.
5. Only then apply 0094 (Acceptance first), per the approved option 1.
