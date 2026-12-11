# JassimAI — Railway audit, Phase 2: resolving the critical unknowns

**Date:** 2026-12-11. **Mode:** read-only. Nothing in Railway, GitHub's integration branch, any database or any bucket was changed.

**Evidence methods:**
- Railway network telemetry over 7 days (2026-12-04 to 2026-12-11):
  - DNS lookups: which internal host each service resolves;
  - network flows: which service talks to which;
  - HTTP edge logs: which host receives traffic.
- Backup job logs.
- Database statistics.
- Service configuration (variable names only).
- Git.

No `DATABASE_URL` value, secret or object content was read.

> **Correction to Phase 1.** Phase 1 called the qa-lab `jassimai-production-postgres` database "empty". That was based on PostgreSQL's `n_live_tup` statistics, which are estimates. They read 0 after a restore until the table is analyzed. Section 6 shows that qa-lab's own nightly backup job dumps **151 tables and 80 migrations** from that database. The qa-lab database is a **restored copy of production data**, not an empty database. Every row count in this report from `get-database-stats` is therefore labelled an *estimate*.

## 1. Actual database connections (VERIFIED by DNS and flow telemetry)

| Environment | Service | Internal database host it resolves | Lookups (7 days) | Storage host it resolves |
|---|---|---|---|---|
| production | `jassimai-acceptance-app` (serves `jassimai.com`) | `jassimai-production-postgres.railway.internal` | 184,728 | `jassimai-acceptance-ams-…` (production instance) |
| production | `jassimai-production-backup-job` | `jassimai-production-postgres.railway.internal` | 56 | `jassimai-backups-…` (production instance, suffix A) |
| production | `jassimai-production-migration-dry-run` | not run in the window | — | — |
| production | `Postgres-J--D` | **resolved by no service; no service-to-service flows** | 0 | — |
| acceptance | `jassimai-acceptance-app` | `postgres-j-d.railway.internal` | 185,872 | `jassimai-acceptance-ams-…` (acceptance instance) |
| qa-lab | `jassimai-acceptance-app` | `jassimai-production-postgres.railway.internal` (qa-lab's own instance) | 186,302 | `jassimai-acceptance-ams-…` (qa-lab instance) |
| qa-lab | `jassimai-production-backup-job` | `jassimai-production-postgres.railway.internal` (qa-lab) | 56 | `jassimai-backups-…` (qa-lab instance, suffix B ≠ A) |
| staging | `dinar-staging-app` (serves `staging.jassimai.com`) | `dinar-staging-postgres-ams.railway.internal` | 125,236 | `dinar-staging-ams-…` |
| staging | `Postgres` | resolved by no service | 0 | — |
| development | `Postgres` | no application service exists; 13 inbound flows in 7 days, consistent with Railway's own audit and stats probes (including mine) | — | — |

Connection properties:
- **Internal or external:** every application connection uses the private network (`*.railway.internal`). No application uses a public database proxy.
- **Number of databases per application:** each application resolves exactly **one** database host.
- **Database name:** not observable without reading `DATABASE_URL`.
  - The production backup job writes `jassimai_production-*.dump`, which implies the database name `jassimai_production`. This is INFERRED.
- **Background jobs:** both backup jobs read the same database as the application in their own environment. No job crosses environments.

**Internal DNS names are scoped to each environment.** The same name resolves to a different instance in each environment. The flows confirm the instances are distinct, so the "same name in several environments" problem is a naming issue, not a data-sharing issue.

## 2. The production gap: `ca942a8` → `0f85d6b`

### Size of the gap
- **840 files changed**: 84,476 lines added, 15,729 removed.
- The integration branch has 156 commits beyond `ca942a8`.

### Migrations to apply
Production is at 0079, so 10 migrations are pending.

| # | File | Kind | Destructive? | Data assumptions | Production data satisfies them? | Lock / downtime |
|---|---|---|---|---|---|---|
| 0080 | `promotion_whop_direct` | Replaces 6 CHECK constraints on `listing_promotions` with **wider** value sets, and adds 1 new CHECK | No | Existing rows hold only old values. The new `provider_mode_consistent` CHECK needs `payment_mode = PROVIDER_LIVE` ⇔ `payment_source = PROVIDER_DIRECT`; neither value was allowed before | Yes by construction: the old value lists are a strict subset (verified for `payment_status`) | Short ACCESS EXCLUSIVE lock while each CHECK validates; the table is tiny |
| 0081 | `deal_payment_agreement` | 4 new tables, indexes, triggers | No | — | — | None on existing tables |
| 0082 | `seller_classification` | 1 new table | No | — | — | None |
| 0083 | `merchant_policies` | 3 new tables | No | — | — | None |
| 0084 | `ad_placement_campaigns` | 3 new tables; `promotion_products` gets 6 columns (3 nullable, 3 with DEFAULT NOT NULL); 5 CHECKs replaced with wider sets and 6 added; `listing_promotions` gets a nullable FK column and 1 widened CHECK | No | Existing `promotion_products` rows must satisfy the new CHECKs once the defaults apply (`pricing_unit` = PERIOD, `subject_kinds` = `["LISTING"]`, `description` = '') | Expected yes. **Must be proven by the restore rehearsal (B-10)** | DEFAULT on PostgreSQL 18 is metadata-only; CHECK validation scans tiny tables |
| 0085 | `deal_terms_versions` | New table, function, triggers | No | — | — | None |
| 0086 | `cart_item_option_selection` | `cart_items` gets 2 DEFAULT NOT NULL columns; a new unique index on (cart, offer, selection_key); **DROP INDEX `cart_offer_unique`** | Drops an index (not data) | The old unique (cart, offer) implies the new unique (cart, offer, '') | Yes by construction | Brief lock during index build; the table is tiny (checkout is off) |
| 0087 | `catalog_imports` | New table | No | — | — | None |
| 0088 | `contact_first_readiness` | New table; `business_profiles.photos` (DEFAULT `[]`); 3 nullable `driver_profiles` columns; 2 CHECKs | No | Defaults satisfy the CHECKs | Yes by construction | Negligible |
| 0089 | `push_tokens` | 2 new tables | No | — | — | None |

### Classification
- **Additive:** all 10. None drops a table, a column or data.
- **Data-transforming:** none. There is no UPDATE or DELETE.
- **Reversible:**
  - The migrations are forward-only (no down scripts).
  - Rolling back the *code* to `ca942a8` while keeping the new schema is compatible:
    - the old code ignores new tables and columns;
    - new columns have defaults;
    - the old code has no `ON CONFLICT` on `cart_items`, so it does not depend on the dropped `cart_offer_unique`.
  - Restoring the *schema* requires restoring the pre-migration backup.

**Code compatibility:**
- The `0f85d6b` code **requires** 0080–0089. The production pre-deploy step `migrate-release.mjs` applies them before the new code starts.
- `ca942a8` code on the migrated schema is compatible, as above.

**Downtime and data-loss risk:**
- No data-loss path was found.
- Downtime is limited to the pre-deploy migration (seconds for tables this size) plus the container switch.

**Residual risk:** the CHECK validations in 0080 and 0084 run against real production rows. "Satisfied by construction" is strong but not proven. **Proof requires the isolated restore rehearsal (§6, B-10).**

### Safe migration and rollback plan (not executed)
1. Take a Railway volume backup of production `jassimai-production-postgres`, and confirm the latest `BACKUP_OK` dump.
2. Restore that dump into an **isolated** database. Run `migrate-release.mjs` there. Compare the schema with a fresh 0089 database. Report row counts before and after.
3. Deploy the release commit to acceptance and run the full suite plus journeys J1–J11.
4. Production:
   - run the migration dry-run job;
   - deploy the release commit (the pre-deploy migrates);
   - run smoke tests (`/api/healthz`, `/readyz`, J1, J8).
5. Rollback:
   - roll back the Railway deployment to `ca942a8`. The schema can stay, because it is compatible.
   - Only if a migration itself corrupted data: restore the step-1 backup into a new database and switch the database reference. That is an owner decision.

## 3. Development database

| Question | Answer | Evidence |
|---|---|---|
| Does any active service reference it? | **No.** The development environment has no application service. No service in any environment resolves its host | DNS and flows |
| Real users? | **UNKNOWN without reading content.** Indicators: 63 conversations, 289 messages, 41 personal memories, 14 sessions and 20 policy acceptances (estimates). 28 migrations, so it predates JassimAI (DINAR era, 2026-10) | Statistics only |
| Unique, or present elsewhere? | Likely unique. Its schema stops at migration 28, and no copy or backup job targets it. Comparing IDs would need reading rows | INFERRED |
| Preservation | **Yes:** export a logical dump to the backup bucket and keep it private before any decision. Deciding whether it holds personal data requires the owner's authorization to inspect, at minimum `users` counts and email domains (not message contents) | — |

## 4. The second production database `Postgres-J--D`

- **Classification: CONFIRMED UNUSED by any service** over the 7-day window:
  - 0 DNS lookups of its host;
  - 0 service-to-service flows;
  - only 5 inbound and 7 outbound *internet* flows, which indicate a public TCP proxy or Railway probes.
- **Also: historical data requiring preservation.**
  - It holds 68 migrations plus reference data from 2026-11-25, when it was deployed.
  - It was the pre-transfer target before `jassimai-production-postgres` was created.
- **Action:**
  - keep it;
  - take a final dump before any decommissioning;
  - check, with owner approval, whether it has a public TCP proxy, because that would be an exposed attack surface.

## 5. Storage and buckets

| Bucket instance | Environment | Used by | Isolated? |
|---|---|---|---|
| `jassimai-acceptance-ams` (production) | production | production app | Yes: a distinct host suffix per environment |
| `jassimai-acceptance-ams` (acceptance) | acceptance | acceptance app | Yes |
| `jassimai-acceptance-ams` (qa-lab) | qa-lab | qa-lab app | Yes |
| `jassimai-backups` (production) | production | production backup job | Yes (suffix A) |
| `jassimai-backups` (qa-lab) | qa-lab | qa-lab backup job | Yes (suffix B) |
| `dinar-staging-ams` | staging | staging app | Yes |

**Bucket identity, VERIFIED.** Each environment's services resolve a different bucket host. **No bucket is shared across environments.** Object paths can still look identical (for example `daily/2026/12/11/…` in both backup buckets), but they live in separate buckets.

**Object listings, BLOCKED.**
- Listing objects requires bucket credentials, which this audit may not retrieve.
- Unknown until then:
  - user uploads: listing photos, under `OBJECT_STORAGE_S3_PRIVATE_PREFIX` and the public prefix;
  - their counts per bucket.
- Proposed safe method, needing owner approval: a one-off read-only job inside each environment that prints object **counts and prefixes only**.

## 6. Backup reliability

| Item | Production | qa-lab |
|---|---|---|
| Source | `jassimai-production-postgres` (production) | `jassimai-production-postgres` (**qa-lab copy**) |
| Destination | `jassimai-backups` (production instance) | `jassimai-backups` (**separate** qa-lab instance) |
| Schedule | cron `0 1 * * *` | cron `0 1 * * *` (**still active**) |
| Most recent success | `BACKUP_OK` 2026-12-11 01:04, key `daily/2026/12/11/jassimai_production-20261211T010437Z.dump`, `counts=151\|80` | `BACKUP_OK` 2026-12-11 01:04, its own bucket |
| Isolation | **Yes.** Separate source instances and separate bucket hosts | — |
| Retention | **UNKNOWN.** The script variables were not read. Railway volume backups: 1 manual snapshot per database, dated 2026-11-27, with no expiry and no schedule | — |
| Restorable artifact | A SHA-256-stamped `.dump` exists nightly. Restorability is **NOT VERIFIED**: no restore test has ever run | — |
| Obsolete variables | The job still carries transfer variables (`SRC_*`, `DST_*`, `COPY_*`, `TRANSFER_PREFLIGHT_ONLY`) and dual-mode `JOB_MODE`. They are unused in backup mode but should be removed (owner approval) | Same |

**Proposed restore test (isolated only, needs approval):**
1. In the acceptance environment, create a **new** temporary PostgreSQL 18 service.
2. Run a one-off job:
   - download the latest production dump;
   - verify its SHA-256 against the `BACKUP_OK` line;
   - `pg_restore` it into the temporary database;
   - report table and migration counts (expected 151 and 80);
   - apply 0080–0089;
   - report counts again;
   - compare the schema with a fresh database at 0089.
3. Delete the temporary service afterwards, with approval.

Nothing existing is overwritten. Production is only read, through its backup bucket.

The qa-lab database proves a restore worked once, on 2026-11-27. That is not a repeatable test.

## 7. Test results: full suite on `claude/jassimai-1.0-stabilization` @ `5d824e9` (one commit)

Runner: `artifacts/api-server/test/isolation/run-full-suite.sh`, with `DINAR_FULL_PARALLEL=3`, local PostgreSQL 16 and Chromium.

Totals:
- **278 passed, 12 failed, 3 skipped, 63 not run** (356 suites).
- **The 63 "not run" are mostly a runner defect:**
  - **49 suites:** "browser third-party stub failed to start". The stub binds fixed port 443, so parallel browser suites collide. This was proven by running `g3-ui` alone, where the stub started. These 49 are being re-run **serially on the same commit**; see §7.3.
  - **14 suites:** the runner found no TAP summary line. They are not "not run". The real outcome of each is in §7.2.

**B-04 is NOT complete.**

### 7.1 The 12 failed suites

| Suite | Result | Failing case(s) and reason | Class | Blocks 1.0? |
|---|---|---|---|---|
| wave05-d15-money-model | 3/11 | "Purchase and payment via Jassim are not available in this release" | Outdated: checkout-only, conflicts with Contact-First | No: mark checkout-only (T-07) |
| wave07-financial-journal | 8/10 | Commission accrual on completion and refunds | Checkout/commission (deferred) | No |
| wave09-policy-consent-compliance | 18/19 | #15 "buyer side of checkout is gated by the same declaration" | Checkout (deferred) | No |
| catalog-import-lifecycle | 1/5 | LC-01–LC-03 export, deletion, expiry | PDF/catalog import (deferred) | No |
| catalog-import-publication-safety | 1/7 | PS-01–PS-03 photo rollback | PDF import (deferred) | No |
| catalog-import-browser-journey | 0/1 | Expected "published N products" | PDF import (deferred) | No |
| connect-catalog-import | 5/8 | CI-06–CI-08 import creates a listing; free; demand match | Connect import (deferred live Connect); likely the mandatory-image rule | No |
| g2-smart-conversation | **91/92** | #53 G2-36B: an unpriced open-to-offers listing receives a best-price request. Expected a proposal; got `CLARIFY` | **Code or expectation defect in negotiation (J9)** | **Yes, triage required** |
| command-e-ui | 1/2 | Layout metrics at 8 widths (known U-01 motion and layout) | UI defect | Medium; fix before release |
| welcome-ads-browser | 2/3 | WS-B1 viewport cards (known U-03 fixture) | UI / test fixture (Ads deferred) | No |
| sc03-browser-journey | 0/1 | Waits for `purchase-review` (checkout) | Checkout (deferred) | No |
| personal-intelligence | 0/1 | Needs `DINAR_PERSONAL_TEST_DATABASE_URL` | Runner configuration | No: runner fix |

### 7.2 The 14 suites without a TAP summary (actual outcome)

| Suite | Actual outcome | Class | Needed for acceptance? |
|---|---|---|---|
| xp-probe | exit 0: **passed** (custom output) | — | Yes; pass |
| g-final, g1-provider | Refused: "run with `BDINAR_LOG_SCAN=1`" | Runner configuration | Yes |
| fresh-environment | Refused: needs its own `dinar_test_fresh_*` database | Runner configuration | Yes (migration proof) |
| model-tiers, pre-switch, phase1-acceptance | Refused by the development-database guard (`NODE_ENV=development` plus an approved flag) | Runner configuration | Yes |
| market-legal-acceptance | Refused: synthetic legal-fixture authorization flag | Runner configuration | Yes |
| wave4-payment-acceptance | Refused: append-only, needs its own disposable database | Runner configuration (payments deferred) | No |
| market-capability-registry | Assertion output; no summary | Needs individual triage | Yes |
| listing-image-publication-acceptance, listing-pricing-invariants | **AssertionError** (strict equality) | Real failure; needs triage | Yes (J6) |
| catalog-import, catalog-import-review | AssertionError: "publishing requires at least one real photo" (Contact-First mandatory image) | Outdated fixture; PDF deferred | No |

### 7.3 The 49 browser suites re-run serially (same commit `5d824e9`)
Executed with `DINAR_FULL_PARALLEL=1`. **The run was stopped by owner directive after 17 of 49 suites had finished**, so 32 suites were not run. Stopping was clean: no partial results are counted.

| Suite | Result | Class | Blocks 1.0? |
|---|---|---|---|
| block-c-acceptance | 50/50 PASS | — | — |
| block-e-acceptance | 46/46 PASS | — | — |
| block-f4-driver | 48/48 PASS | — | — |
| block-f5-unified | 29/29 PASS | — | — |
| brand-polish-browser | 5/5 PASS | — | — |
| camera-search-browser-journey | 1/1 PASS | — | — |
| command-f-journeys | 3/3 PASS | — | — |
| connect-cards-browser-journey | 2/2 PASS | — | — |
| connect-finance-browser-journey | 1/1 PASS | — | — |
| connect-modes-browser-journey | 1/1 PASS | — | — |
| conversation-v2-browser-journey | 1/1 PASS | — | — |
| block-d-acceptance | 27/28 FAIL: D16 "run with `BDINAR_LOG_SCAN=1`" | Runner configuration | No (runner fix) |
| catalog-import-edge-browser-journey | 0/1 FAIL | PDF import (deferred) | No |
| contact-browser-microclosure | 0/1 FAIL | UNRESOLVED (previously classed as the T-06 consent expectation) | **Yes: J8** |
| contact-first-browser-journey | 0/1 FAIL (CFB-01 buyer contacts the seller by `tel:`) | UNRESOLVED | **Yes: J7/J8** |
| conversation-stream-recovery-browser-journey | 1/3 FAIL (recovery of completed and failed outcomes) | Known T-03 code or UI defect | **Yes: J11** |
| core-entity-cards-browser-journey | 0/1 FAIL (CEB-01 entity cards) | UNRESOLVED | **Yes: J5** |

Not run (stopped): 32 suites, including:
- d1-d2-business-browser, d16-readiness, d3a, deepseek-chat-compatibility;
- experience-upgrade-acceptance, followup-sc01, g10-email-auth, g3-ui, google-oauth-public-pages;
- lab-commerce, maps-tracking, phase2-commission, premium-ux, product-options;
- sc01, sc02, sc06, sc07, sc10;
- security-acceptance, smart-card-engine, universal-control, w02-ultra;
- w02u3 × 6, wave02-d6, wave03 × 2.

`g3-ui` was run once on its own during diagnosis: 3 failures (G3-03 status text, a known U-02 item; G3-19 and J-B, which are checkout, deferred). That run is **not** counted in the totals.

### 7.4 Final test counts (one commit `5d824e9`, 356 suites)

| Status | Count | Composition |
|---|---|---|
| **PASSED** | **290** | 278 parallel + 1 (xp-probe, exit code 0) + 11 serial |
| **FAILED** | **22** | 12 parallel (§7.1) + 4 without a TAP summary (listing-image-publication-acceptance, listing-pricing-invariants, catalog-import, catalog-import-review) + 6 serial |
| **SKIPPED** (explicit) | **3** | g33-docker (no Docker daemon), listing-image-policy-review (OCR, deferred), whop-platform (payments, deferred) |
| **NOT RUN** | **41** | 8 refused by guards (runner configuration) + 1 UNRESOLVED (market-capability-registry) + 32 stopped |

**Failures that likely block release** (each LIKELY until triaged):
- g2 G2-36B (negotiation);
- listing-image-publication-acceptance and listing-pricing-invariants (J6);
- contact-browser-microclosure and contact-first-browser-journey (J7/J8);
- core-entity-cards (J5);
- conversation-stream-recovery (J11);
- command-e-ui (UI).

All other failures are checkout, PDF/import or Ads (deferred) or runner configuration.

**B-04: NOT complete.**

### Runner fixes required for B-04 (not made in this read-only phase)
1. Run browser suites serially, or give the stub a unique port.
2. Classify by exit code when there is no TAP summary.
3. Per-suite environment:
   - `BDINAR_LOG_SCAN=1`;
   - dedicated `fresh_*` and personal databases;
   - development-guard flags.
4. Add checkout-only and deferred markers to the skip list, with reasons.

## 8. Can `acceptance` become the one Testing/Acceptance environment?

| Check | Finding | Status |
|---|---|---|
| Application and branch | `jassimai-acceptance-app` from `claude/jassim-connect-universal-engine` (stale). Must be pointed at the release or integration branch | Change needed (approval) |
| Database | `Postgres-J--D` (acceptance instance), reached privately, 80 migrations, synthetic data | OK |
| Storage | Its own bucket instance | OK |
| Public domain | **None.** Only `jassimai-acceptance-gate-acceptance.up.railway.app` (basic-auth gate). 0 HTTP requests in 7 days | OK (isolated); unused |
| Authentication and callbacks | Variables lack `APP_ORIGIN`, `APP_ADDITIONAL_ORIGINS`, `GOOGLE_OAUTH_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID` and `CSP_CONNECT_EXTRA_ORIGINS`. The OAuth callback cannot work as is | Missing |
| Integrations | DeepSeek key name present, plus `BDINAR_BLOCK_MODEL_CALLS`; Resend present. **Missing:** OpenRouter, Firebase, web search | Missing |
| Can it run the unified release? | Yes, once the branch and variables are set. The pre-deploy migrator would apply 0080–0089 to its synthetic database | Ready after approval |

**Verdict:** yes, it is suitable. It is already isolated in database, storage and network, and has no public domain. It needs:
1. a deploy-source change;
2. origin and OAuth variables;
3. test-provider credentials (D6, D7);
4. optionally, `staging.jassimai.com` moved onto it later.

## 9. Final consolidation blueprint (13 services across 5 environments)

The data classes below are: Production (real users), Copy of production (real users), Synthetic, Reference, Legacy (possible real users), and None.

| Environment / resource | Actual purpose | Data | Active dependencies | Destination | Preservation | Decommission? | Approval |
|---|---|---|---|---|---|---|---|
| production / `jassimai-acceptance-app` | Serves `jassimai.com` | Production | production postgres, production bucket | **Production** | — | No | Rename and branch switch |
| production / `jassimai-production-postgres` | Authoritative database | **Production** | app, backup job | **Production** | Nightly dump plus a volume snapshot before release | No | — |
| production / `jassimai-production-backup-job` | Nightly dump | — | postgres, `jassimai-backups` | **Production** | — | No | Remove obsolete variables |
| production / `jassimai-production-migration-dry-run` | Release tool | — | postgres (on demand) | **Production** | — | No | — |
| production / `Postgres-J--D` | Unused pre-transfer database | Reference / historical | **none** | — | Final dump | Yes, after the dump | Yes |
| production / `jassimai-acceptance-gate` | Basic-auth proxy, 1 request in 7 days | None | — | — | — | Yes | Yes |
| production buckets (2) | App storage; backups | Production | app, job | **Production** | — | No | — |
| acceptance / app, gate, `Postgres-J--D`, bucket | Acceptance stack | Synthetic | internal | **Testing** | — | No | Branch and variables |
| qa-lab / app, gate, `jassimai-production-postgres`, `Postgres-J--D`, backup job, migration dry-run, 2 buckets | 2026-11-27 rehearsal clone, **still running a nightly backup** | **Copy of production** (personal data) | internal | — | Not needed (production is the source); securely destroy | Yes: first disable the cron, then remove | Yes |
| staging / `dinar-staging-app` | Serves `staging.jassimai.com` (old build `bbfe8f3`) | — | staging postgres-ams, staging bucket | — (domain moves to Testing) | — | Yes, after the domain move | Yes |
| staging / `dinar-staging-postgres-ams` | Staging database (63 migrations, AI usage) | Legacy | staging app | — | Dump | Yes, after the dump | Yes |
| staging / `Postgres` | Unused | UNKNOWN | none | — | Dump | Yes, after the dump | Yes |
| staging / backup job, policy job, migration dry-run, transfer-grant job | One-off jobs | None | — | — | — | Yes | Yes |
| staging / bucket `dinar-staging-ams` | Staging uploads | Legacy | staging app | — | Object count, then archive | Yes, after archive | Yes |
| development / `Postgres` | Old DINAR development database | **Legacy, possible real users** | none | — | **Private dump required** | Only after a data decision | Yes |

### Ordered execution plan (rollback points marked ⟲)
1. **Owner approvals** for steps 2–10.
2. **Read-only completions:**
   - object counts per bucket (job);
   - TCP-proxy check of production `Postgres-J--D`;
   - development and staging user counts (aggregates only).
3. **Backups:**
   - volume snapshots of all 6 database instances;
   - logical dumps of development `Postgres`, staging databases and production `Postgres-J--D` into the production `jassimai-backups`, under the prefix `legacy/`. ⟲ Everything is restorable from here.
4. **Restore test** (§6) in acceptance. Proves the backups. ⟲ Delete the temporary database.
5. **Acceptance becomes Testing:**
   - set variables;
   - point at the release branch;
   - deploy, which migrates synthetic data to 0089;
   - full suite plus journeys. ⟲ Railway rollback to the previous acceptance deployment.
6. **Disable the qa-lab backup cron**, then remove qa-lab. ⟲ Before removal, it can be re-enabled.
7. **Move `staging.jassimai.com`** to the acceptance app. ⟲ Re-attach it to `dinar-staging-app`.
8. **Production release:**
   - snapshot;
   - dry-run;
   - deploy;
   - smoke test. ⟲ Deployment rollback to `ca942a8`; the schema is compatible.
9. **Decommission** after 14–30 days of stability: the staging services, production `Postgres-J--D`, both gates, and the development database (only after the data decision).
10. **Rename** `jassimai-acceptance-app` (production) for clarity. ⟲ Rename back.

## 10. Evidence status

**VERIFIED:**
- §1 connection mapping (DNS and flows);
- bucket-instance separation;
- backup source and destination, and the latest `BACKUP_OK`;
- `Postgres-J--D` (production) unused;
- the content of migrations 0080–0089;
- the deployed commits;
- test counts.

**LIKELY:**
- database names;
- that 0080 and 0084 validate on production rows;
- that the qa-lab database is a full copy of production;
- that the development data is unique.

**UNRESOLVED:** the items below.

## 11. Production / Acceptance isolation assessment

**VERIFIED isolated.** Production and Acceptance have:
- different database instances, with different migration counts and data;
- different bucket hosts;
- environment-scoped private DNS;
- no cross-environment flows.

Production and acceptance backups do not mix.

**One isolation risk remains:** qa-lab holds a live copy of production personal data, and its backup job runs nightly. That is a third copy of production data outside the production environment.

## 12. Owner approvals still required
1. Run a read-only object-count job per bucket.
2. Check whether `Postgres-J--D` (production) has a public TCP proxy.
3. Run aggregate user counts on the development and staging databases.
4. Take the backups and dumps of step 3 in §9.
5. Run the isolated restore test (§6).
6. Change the acceptance deploy branch and variables; add test credentials (D6, D7).
7. Disable the qa-lab cron, then remove qa-lab.
8. Move the `staging.jassimai.com` domain.
9. Approve the production release window (B-10).
10. Decommission and rename resources (§9).
11. Approve the runner fixes for B-04 (application test code).

## 13. Remaining unknowns
- Database names (inferred).
- Bucket object counts and user uploads.
- Backup retention policy.
- Whether development and staging data belong to real users.
- `Postgres-J--D` public proxy.
- The 32 browser suites not run (§7.3).
- The triage of the suites marked UNRESOLVED or LIKELY above, including:
  - g2 G2-36B;
  - listing-image-publication-acceptance;
  - listing-pricing-invariants;
  - market-capability-registry.
