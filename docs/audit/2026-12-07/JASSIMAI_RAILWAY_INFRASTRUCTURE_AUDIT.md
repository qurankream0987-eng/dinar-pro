# JassimAI — Railway infrastructure audit (read-only, 2026-12-07)

Method: Railway MCP read calls only (`list-projects`, `list-services`, `describe-environment`, `list-domains`, `list-deployments`, `list-service-backups`). Nothing was changed, deployed, restarted or deleted. No variable values were read.
Variable names were not inventoried in this pass (UNVERIFIED). They can be listed name-only on request.

## 1. Projects

| Project | Relevance |
|---|---|
| `dinar-development-canonical` | **All JassimAI/DINAR infrastructure** |
| `grateful-creativity` | Services `tabyan-*` — a different product. Not inspected further. Do not touch |

## 2. Environments and services (`dinar-development-canonical`)

A Railway service can have an instance in several environments. The same service ID appearing in several environments is expected.

| Environment | Service | Source | Latest deploy | Domain | Data |
|---|---|---|---|---|---|
| **production** | `jassimai-acceptance-app` | repo `dinar-pro`, branch `claude/jassim-connect-universal-engine` | SUCCESS 2026-11-27, commit `ca942a8` ("Jassim Ads Phase 1") | **`jassimai.com`** (custom) | — |
| production | `jassimai-production-postgres` | postgres-ssl:18 | SUCCESS 2026-11-25 | none | **volume `jassimai-production-postgres-volume` (5 GB): PUBLIC LIVE DATA** |
| production | `jassimai-production-backup-job` | postgres:18, cron `0 1 * * *` | SUCCESS 2026-11-27 | none | writes to bucket `jassimai-backups` (assumed from name; UNVERIFIED) |
| production | `jassimai-acceptance-gate` | caddy 2.11.8 | SUCCESS 2026-11-26 | `jassimai-acceptance-gate-production.up.railway.app` | — |
| production | `Postgres-J--D` | postgres-ssl:18 | SUCCESS | none | volume `jassimai-acceptance-postgres-volume`. **The same volume (`jassimai-acceptance-postgres-volume`) appears in production, acceptance and qa-lab**; isolation is UNVERIFIED |
| production | `jassimai-production-migration-dry-run` | branch `claude/jassim-connect-universal-engine` | SUCCESS 2026-11-27 | none | — |
| production | buckets `jassimai-acceptance-ams`, `jassimai-backups` | ams | — | — | object storage and backups |
| **staging** | `dinar-staging-app` | repo `dinar-pro` (branch field empty) | SUCCESS **2026-11-13**, commit `bbfe8f3` (meta says branch `main`) | **`staging.jassimai.com`**, `dinar-staging-app-staging.up.railway.app` | — |
| staging | `dinar-staging-postgres-ams` | postgres-ssl:18 | SUCCESS 2026-11-08 | none | volume `dinar-staging-postgres-ams-volume` (5 GB) |
| staging | `Postgres` | postgres-ssl:18 | SUCCESS 2026-11-08 | none | volume `postgres-volume-9YaT`. Region `iad`, also attached in development |
| staging | `dinar-staging-backup-job`, `dinar-staging-policy-job` | postgres:18 / repo | 2026-11-25 / 2026-11-10 | none | — |
| staging | `dinar-staging-migration-dry-run` | branch `recovery/dinar-railway-hobby` | 2026-11-09 | none | — |
| staging | `jassimai-transfer-grant-job` | postgres:18 | 2026-11-26 | none | one-off grant job; probably obsolete (UNVERIFIED) |
| staging | bucket `dinar-staging-ams` | ams | — | — | staging objects |
| **acceptance** | `jassimai-acceptance-app`, `jassimai-acceptance-gate`, `Postgres-J--D` | same branch `claude/jassim-connect-universal-engine` | 2026-11-27 / 11-19 / 11-14 | gate: `jassimai-acceptance-gate-acceptance.up.railway.app` | acceptance DB |
| **qa-lab** | instances of `jassimai-acceptance-app`, the gate, both Postgres services, the backup job and the dry-run | 2026-11-27 | none | no domains | — |
| **development** | `Postgres` | postgres-ssl:18 | 2026-10-08 | none | `postgres-volume-9YaT` (500 MB as shown here) |

## 3. Answers to the specific questions

- **Do public and staging share one service?** **No, not today.**
  - `jassimai.com` is served by `jassimai-acceptance-app` in the **production** environment.
  - `staging.jassimai.com` is served by `dinar-staging-app` in the **staging** environment.
  - Different service, environment and database. The earlier report is outdated.
- **Production service naming is misleading.** The public site runs on a service called `jassimai-acceptance-app`. Railway also lists `qa-lab` and `acceptance` instances of the same service ID. Each environment instance has its own variables, but the shared name invites mistakes.
- **What code is public?** Commit `ca942a8`, which is in integration history.
  - Integration is 154 commits ahead of it.
  - Production's schema ends at migration **0079**. Integration adds **0080–0089** (ten migrations), and none of them have been applied to Production.
- **Production deploys from a feature branch** (`claude/jassim-connect-universal-engine`), not from `main` or a release branch. A push to that branch could trigger a Production deploy if auto-deploy is on (UNVERIFIED).
- **Staging is 3.5 weeks old** (`bbfe8f3`, 2026-11-13). It does not reflect integration.
- **Backups.**
  - Production Postgres has one manual volume backup: 2026-11-27 12:11 UTC, 172 MB, no expiry. No backup schedule is configured.
  - There is a nightly `jassimai-production-backup-job` (cron 01:00). Whether its dumps land and restore is **UNVERIFIED**.
- **Possible volume sharing.**
  - Volume `jassimai-acceptance-postgres-volume` (acceptance Postgres) is listed in production, acceptance and qa-lab.
  - `postgres-volume-9YaT` is listed in staging and development.
  - Railway forks volumes per environment, so this may be display only, but isolation is **UNVERIFIED**. It must be proven before any cleanup or test traffic.

## 4. Valuable data, ordered by risk

1. `jassimai-production-postgres` and bucket `jassimai-acceptance-ams` (production instance): live public data. Never touch without a verified restore.
2. Bucket `jassimai-backups`: the backup chain.
3. `dinar-staging-postgres-ams` and bucket `dinar-staging-ams`: the staging dataset.
4. `Postgres-J--D` (acceptance/qa-lab): test data, possibly evidence.
5. `Postgres` (development/staging, region iad): oldest database from 2026-10-08. Purpose unclear; may hold historical data.

## 5. Safe simplification plan (NOT executed; each step needs owner approval)

1. **Verify backups first.** Restore the latest production backup into a new, temporary, isolated database. Compare row counts, then delete only the temporary copy.
2. **Prove isolation.** For each database service, confirm the volume instance and `DATABASE_URL` host per environment (names only).
3. **Rename for clarity.** Rename `jassimai-acceptance-app` (production instance) to `jassimai-web` or similar. Renaming changes no data, but check variable references first.
4. **Stop deploying Production from a feature branch.** Point production at `main` or `release/jassimai-1.0` with manual deploys only.
5. **Retire obsolete one-off services** only after they are proven unused, their logs are exported and a restore point is recorded:
   - `jassimai-transfer-grant-job`;
   - `dinar-staging-migration-dry-run` (from branch `recovery/dinar-railway-hobby`);
   - the duplicate qa-lab instances.
6. **The iad `Postgres`.** Snapshot it, inspect its table list read-only, and then decide. Do not delete it on age alone.
7. **Refresh staging.** Deploy integration and apply 0080–0089 to staging only, after approval. This is the rehearsal for Production.

## 6. Not verified in this pass
- Environment variable names and presence per service.
- Auto-deploy settings and watch paths.
- The output of the nightly backup job.
- DNS records outside Railway.
- Railway billing usage.
