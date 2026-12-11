# JassimAI — Railway infrastructure discovery and consolidation audit

> **Superseded in part by `JASSIMAI_RAILWAY_AUDIT_PHASE2.md`.** The qa-lab database is **not empty**: it is a restored copy of production (151 tables, 80 migrations, per its own backup job). The row counts below are PostgreSQL statistics estimates. Where the two documents differ, Phase 2 is authoritative.

**Date:** 2026-12-11. **Mode:** read-only. Nothing in Railway was created, changed, deployed, restarted or deleted.

**Evidence sources:**
- Railway API reads: `describe-environment`, `get-service-config` (variable **names** only), `list-domains`, `list-deployments`, `get-database-stats` (sizes and row counts, no data), `list-service-backups`.
- Git: `qurankream0987-eng/dinar-pro`.

**Not included:** variable values, connection strings, credentials or Railway IDs. Resources are named by service name.

**Labels:**
- VERIFIED: read directly.
- INFERRED: strong indirect evidence.
- UNKNOWN: not observable read-only.

## 1. Accounts and projects

| Project | Relevance |
|---|---|
| `dinar-development-canonical` | **All JassimAI infrastructure.** 5 environments, 13 services, 4 volumes, 3 buckets |
| `grateful-creativity` | Unrelated ("tabyan"). Out of scope |

How Railway models this: a project service such as `jassimai-acceptance-app` exists **once per environment**. Each environment has its own instance, with its own variables, deployments and volume instance. The same name appearing in several environments does **not** mean shared data. Section 3 proves it.

## 2. Complete inventory (VERIFIED)

### production
| Service | Source | Deployed commit | Domain | Notes |
|---|---|---|---|---|
| `jassimai-acceptance-app` | GitHub `dinar-pro`, branch `claude/jassim-connect-universal-engine`, `Dockerfile.railway` | **`ca942a8`** (2026-11-27, "Jassim Ads Phase 1") | **`jassimai.com`** (custom) | **Serves the public website.** Pre-deploy runs `migrate-release.mjs`. Health check `/api/healthz`. The config's display `commitSha` `29e6702` is older (2026-11-25); the live deployment's meta reports `ca942a8` |
| `jassimai-acceptance-gate` | image `caddy:2.11.8` | — | `jassimai-acceptance-gate-production.up.railway.app` | Basic-auth reverse proxy (`GATE_*`). Legacy from the pre-launch gated period |
| `jassimai-production-postgres` | `postgres-ssl:18` (PG 18.0.7) | — | private | Volume `jassimai-production-postgres-volume`, 5 GB. **80 migrations (0000–0079); populated.** 1 live application connection |
| `Postgres-J--D` | `postgres-ssl:18` | — | private | Volume `jassimai-acceptance-postgres-volume`. 68 migrations; reference/seed data only (no offers, no messages); **no application connections** |
| `jassimai-production-backup-job` | image `postgres:18`, cron `0 1 * * *` | — | — | Nightly logical backup to the bucket `jassimai-backups`. Also contains COPY/transfer variables (dual-purpose job) |
| `jassimai-production-migration-dry-run` | GitHub, same branch | `29e6702` | — | Guarded: requires the ACK, `DINAR_MIGRATION_DRY_RUN=1` and an internal host. Run on demand |

Buckets: `jassimai-acceptance-ams` (the name says acceptance, but it is the production instance) and `jassimai-backups`.

### staging
| Service | Source | Deployed commit | Domain | Notes |
|---|---|---|---|---|
| `dinar-staging-app` | GitHub `dinar-pro`, **no branch set** (manual deploys) | `bbfe8f3` (2026-11-13; meta branch "main") | **`staging.jassimai.com`** + `dinar-staging-app-staging.up.railway.app` | Older DINAR-era build. AI vision and DeepSeek variables. No Resend or Whop |
| `dinar-staging-postgres-ams` | `postgres-ssl:18` | — | private | 63 migrations; AI usage rows (57 cost events). 1 application connection. INFERRED to be the database `dinar-staging-app` uses |
| `Postgres` | `postgres-ssl:18` | — | private | Volume `postgres-volume-9YaT`. State not read in staging (UNKNOWN) |
| `dinar-staging-backup-job` | `postgres:18`, region iad | — | — | Backup, restore, verify and compare scripts |
| `dinar-staging-policy-job` | GitHub | — | — | One-off "activate JO test market" job (ACK-guarded) |
| `dinar-staging-migration-dry-run` | GitHub, branch `recovery/dinar-railway-hobby`, `acc7c67` | — | — | Old recovery-branch migrator |
| `jassimai-transfer-grant-job` | `postgres:18` | — | — | One-off read-only grant and bucket-copy helper for the November production transfer |

Bucket: `dinar-staging-ams`.

### acceptance
| Service | Notes |
|---|---|
| `jassimai-acceptance-app` | Same branch. Smaller variable set (no Whop, no Google OAuth). No domain listed |
| `jassimai-acceptance-gate` | Caddy gate |
| `Postgres-J--D` | **80 migrations, 20 offers, 12 policy acceptances**: synthetic acceptance data. 7 application connections |

Bucket: `jassimai-acceptance-ams`.

### qa-lab
Contains six services:
- `jassimai-acceptance-app` (`jassimai-acceptance-app-qa-lab.up.railway.app`, full production-like variable set);
- `jassimai-acceptance-gate`;
- `jassimai-production-postgres`: **1 migration row; all tables empty**;
- `Postgres-J--D`;
- `jassimai-production-backup-job`, with cron;
- `jassimai-production-migration-dry-run`.

Buckets: `jassimai-backups` and `jassimai-acceptance-ams`.

This environment is a **clone of production created for the rehearsal on 2026-11-27**.

### development
- `Postgres` only, region iad, 500 MB volume.
- 28 migrations, plus **real-looking conversation history**: 289 messages, 63 conversations, 41 personal memories, 14 sessions.
- No application service.
- Legacy DINAR development database.

## 3. Data isolation (D12): VERIFIED by content

| Service name | Environment A | Environment B | Conclusion |
|---|---|---|---|
| `jassimai-production-postgres` | production: 80 migrations, populated | qa-lab: 1 migration row, empty | **Separate volume instances** |
| `Postgres-J--D` | production: 68 migrations, no app connections | acceptance: 80 migrations, 20 offers, 7 connections | **Separate** |
| Backups | production `jassimai-production-postgres`: volume instance A | production `Postgres-J--D`: volume instance B | Different instances |

The earlier concern ("the volume `jassimai-acceptance-postgres-volume` is listed in production, acceptance and qa-lab") is **resolved**. It is one volume *definition* with separate per-environment instances and different data.

**Caveat:**
- The bucket *names* are reused across environments: `jassimai-acceptance-ams` in production, acceptance and qa-lab; `jassimai-backups` in production and qa-lab.
- Railway buckets are also per-environment instances.
- Isolation was **not** proven by content. That needs object listing, which I did not do. Status: **UNKNOWN**.

## 4. Domain ownership (VERIFIED)

| Domain | Environment | Service | Commit |
|---|---|---|---|
| `jassimai.com` | **production** | `jassimai-acceptance-app` | `ca942a8` |
| `staging.jassimai.com` | staging | `dinar-staging-app` | `bbfe8f3` |
| `*-production.up.railway.app` (gate) | production | gate | — |
| `jassimai-acceptance-app-qa-lab.up.railway.app` | qa-lab | app | — |

**The public website is served by production, not staging.** The service name `jassimai-acceptance-app` is misleading.

## 5. Code correlation

| Commit | Relation |
|---|---|
| `ca942a8` (production) | An ancestor of the current integration branch `claude/jassimai-1.0-integration`. **156 commits behind** its HEAD `0f85d6b` |
| `bbfe8f3` (staging) | In integration history. Its "main" label does not match today's `main` (UNKNOWN: an earlier `main` before it was reset) |
| `29e6702` | The config display SHA for production and the dry-run. Older than `ca942a8` |
| `acc7c67` (`recovery/dinar-railway-hobby`) | Pre-JassimAI migrator |

**Production lacks migrations 0080–0089.** Deploying any current integration build would run them in the pre-deploy step. That makes it a data-affecting release, covered by backlog B-10.

### Integration names in production (names only)

| Area | Variable names present |
|---|---|
| Model | `DINAR_AI_PROVIDER` / `DINAR_AI_MODEL` / **`DINAR_DEEPSEEK_API_KEY`**, plus `BDINAR_BLOCK_MODEL_CALLS` and `DINAR_PAID_FALLBACK_KILL` |
| Email | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `DINAR_EMAIL_STAGING_ALLOWLIST` |
| Payments (deferred for 1.0) | `WHOP_*`, `DINAR_WHOP_*` |
| Storage | `OBJECT_STORAGE_S3_*` |
| Authentication | `SESSION_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID` |
| Live-call kill switches | `DINAR_LIVE_PROVIDERS_ENABLED`, `DINAR_CONNECT_LIVE_CALLS` |

Absent:
- **OpenRouter** (the 1.0 target model provider);
- **Firebase** (`FIREBASE_*`, `VITE_FIREBASE_*`, VAPID);
- a **web-search provider** key;
- `DINAR_AI_AGENT_LOOP`. Its absence is correct.

Conflicts and obsolete configuration:
- DeepSeek is configured, but 1.0 targets Gemma 4 via OpenRouter.
- The staging app has `DINAR_AI_VISION_*` variables, which production lacks.
- The backup job mixes backup, copy and transfer variables (`SRC_*`, `DST_*`, `COPY_RO_PASSWORD`). The transfer is finished, so these are obsolete. Removing them requires owner approval.

## 6. Environment classification

| Environment | Actual purpose | Class |
|---|---|---|
| production | **Public production** (`jassimai.com`, real data) | Production |
| acceptance | JassimAI acceptance with synthetic data | Testing / Acceptance |
| qa-lab | One-time production rehearsal clone (empty database) | Testing (duplicate) |
| staging | Older DINAR-era public preview (`staging.jassimai.com`) with its own data | Legacy |
| development | Old DINAR development database with conversation history | Legacy (contains data) |

## 7. Target architecture (two environments)

**Testing / Acceptance = the existing `acceptance` environment**, completed to:
- `jassimai-acceptance-app` built from `claude/jassimai-1.0-integration`;
- `Postgres-J--D` (acceptance instance) as the test database;
- the acceptance bucket;
- test integrations: OpenRouter key with a spend cap, Resend test mode, a Firebase test project.

**Production = the existing `production` environment:**
- the app;
- `jassimai-production-postgres` as the authoritative database;
- `jassimai-backups`;
- the production bucket;
- `jassimai.com`.

No new environment is required.

## 8. Resource-by-resource disposition

| Resource | Disposition |
|---|---|
| production / `jassimai-acceptance-app` | KEEP IN PRODUCTION. Later: rename (D10) and switch the deploy branch to the release branch |
| production / `jassimai-production-postgres` | KEEP IN PRODUCTION (authoritative) |
| production / `jassimai-production-backup-job` | KEEP IN PRODUCTION. Remove obsolete transfer variables after approval |
| production / `jassimai-production-migration-dry-run` | KEEP IN PRODUCTION (release tool) |
| production / `Postgres-J--D` | SAFE TO DECOMMISSION after approval and a final backup. 68 migrations, seed data only, no connections. Confirm first that no `DATABASE_URL` references it |
| production / `jassimai-acceptance-gate` | NEEDS MORE INVESTIGATION. No custom domain; probably obsolete. Confirm nothing links to it |
| production buckets | KEEP. `jassimai-acceptance-ams` is misnamed; keep the name (a rename risks storage paths) |
| acceptance (all 3 services + bucket) | KEEP IN TESTING |
| qa-lab (6 services, 2 buckets) | MERGE INTO TESTING (nothing to merge: the database is empty), then SAFE TO DECOMMISSION after approval. Confirm the qa-lab bucket instances are empty first. **Its backup job has an active cron**: check that it does not write into a shared backup prefix (UNKNOWN) |
| staging / `dinar-staging-app` + `staging.jassimai.com` | LEGACY — RETAIN TEMPORARILY. Later point `staging.jassimai.com` at the acceptance app (domain cutover; owner approval) |
| staging / `dinar-staging-postgres-ams` | LEGACY — RETAIN. Export a backup before any decommissioning. Contains AI usage history; user-data presence UNKNOWN |
| staging / `Postgres` | NEEDS MORE INVESTIGATION (state not read) |
| staging jobs (backup, policy, migration-dry-run, transfer-grant) | SAFE TO DECOMMISSION after approval (one-off or obsolete) |
| staging bucket `dinar-staging-ams` | LEGACY — RETAIN until its objects are inventoried |
| development / `Postgres` | LEGACY — RETAIN TEMPORARILY. **Contains conversation and memory data.** Back up before any decision |

## 9. Migration, cutover and rollback plan (proposal only; nothing executed)

1. **Authoritative data:** production `jassimai-production-postgres`. No data moves *into* production from any other environment. Staging and development data are legacy and are **not** merged into production unless the owner decides otherwise.
2. **Backups first:**
   - take a Railway volume backup of every database before any step;
   - export logical dumps of staging `dinar-staging-postgres-ams` and development `Postgres` into the backup bucket;
   - restore-test the latest production nightly dump into an isolated database (D8 / B-10).
3. **Testing environment:** redeploy the acceptance app from the integration branch; add the test credentials (D6, D7).
4. **Release rehearsal:** in acceptance, restore the production dump, apply migrations 0080–0089 and run the full suite and journeys.
5. **Domain:** when acceptance is accepted, move `staging.jassimai.com` from `dinar-staging-app` to the acceptance app. DNS stays the same: the CNAME target changes in Railway, and TLS is re-issued.
   - Downtime: minutes, staging only.
   - Rollback: re-attach the domain to `dinar-staging-app`.
6. **Production release:** volume backup → run the migration dry run → deploy the release commit (the pre-deploy migrates) → smoke test.
   - Rollback: Railway deployment rollback to `ca942a8` **plus** a database restore if a migration was applied. Migrations 0080–0089 are forward-only.
   - Sessions survive if `SESSION_SECRET` is unchanged.
7. **Decommission** (after 30 days of stable operation, each with approval and a final backup): qa-lab, the staging jobs, production `Postgres-J--D`, the gate.

**Risks:**
- Data loss if a volume is deleted without a dump.
- The bucket reuse is unproven.
- The development database holds real conversations.
- Production is 156 commits behind.
- Decommissioning the gate could break unknown links.

## 10. Unknowns and blockers

- Which database each `DATABASE_URL` references. Values were not read. INFERRED from connection counts and migration counts.
- Bucket contents and isolation (needs an object listing).
- The staging `Postgres` instance's state.
- The number of real users in production. `users` is not among the 10 largest tables, so the count is ≤22 by elimination.
- Whether the qa-lab backup cron writes to the same bucket prefix as production.
- The Railway AI agent call timed out; its outcome is unknown. The prompt it was sent was read-only and names-only.

## 11. Operations requiring owner approval (none were performed)

1. Deleting or decommissioning any environment, service, volume or bucket (qa-lab, staging jobs, production `Postgres-J--D`, the gate).
2. Moving the `staging.jassimai.com` domain.
3. Changing the deploy branch or redeploying any service, production or acceptance.
4. Removing or adding variables: obsolete transfer variables, OpenRouter, Firebase, search.
5. Any database restore, dump into a new database, or migration of production.
6. Renaming services.
7. Listing bucket objects (read-only, but touches production storage).
8. Reading `DATABASE_URL` host names (names only) to confirm the database mapping.
