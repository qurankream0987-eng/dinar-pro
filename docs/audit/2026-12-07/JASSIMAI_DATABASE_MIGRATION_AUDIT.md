# JassimAI — Database and migration audit (2026-12-07)

## 1. Chain on the authoritative branch
- `claude/jassimai-1.0-integration` holds 90 migrations, `0000`–`0089`: one linear journal with a release manifest and a clone guard.
- `release/jassimai-1.0` holds 89 (ends at 0088). `main` holds whatever the 2026-10-26 export had (an early chain).
- Claude's verification (handoff, section 11): empty → HEAD; 0085 → HEAD; 0088 → HEAD; rerun = CURRENT; identical `pg_dump` schemas. Done on disposable local PostgreSQL 18 only.

## 2. Deployed state (from Railway deployment metadata; DB contents not queried)

| Environment | App commit | Migrations in that commit | Gap to integration |
|---|---|---|---|
| Production (`jassimai.com`) | `ca942a8` (2026-11-27) | 0000–0079 | **0080–0089 not applied** (10) |
| Staging | `bbfe8f3` (2026-11-13) | earlier than 0079 | larger; UNVERIFIED count |

Whether each database's ledger matches its app commit is **UNVERIFIED** (no DB access in this audit).

## 3. Pending for Production (0080–0089)

| # | Name | Feature | Deferred? |
|---|---|---|---|
| 0080 | promotion_whop_direct | Ads payment | deferred, but must be applied (chain) |
| 0081 | deal_payment_agreement | G-11 | deferred |
| 0082 | seller_classification | commerce brain | active-adjacent |
| 0083 | merchant_policies | G-12 | active (contact-first uses pause/stock) |
| 0084 | ad_placement_campaigns | Ads | deferred |
| 0085 | deal_terms_versions | G-11 | deferred |
| 0086 | cart_item_option_selection | product options | active |
| 0087 | catalog_imports | PDF | deferred |
| 0088 | contact_first_readiness | contact-first | **active, required** |
| 0089 | push_tokens | Firebase push | **active, required** |

Active 1.0 features (0088, 0089) depend on the chain passing through deferred migrations. **Deferred migrations cannot be skipped or moved out.** Creating empty tables is harmless while the features stay off.

## 4. Conflicts with branches outside integration

| Branch | Its file | Integration's file at the same number |
|---|---|---|
| `freebuff/product-options` | `0087_catalog_pdf_ocr.sql` | `0087_catalog_imports.sql` |
| `agent/commerce-build` | `0084_store_checkout_sessions.sql` | `0084_ad_placement_campaigns.sql` |
| `codex/11-c1-sql-search` | `0045_c1_numeric_compat.sql` | `0045_c1_sql_search.sql` |
| `qoder/15`, `qoder/17`, `qoder/wave06*` | 0042/0043/0051 variants | superseded parallel numbering (Oct–Nov) |

Rule going forward: never merge these branches directly. Port them as new migrations numbered after 0089.

## 5. Risks
1. Production is 10 migrations behind. The first 1.0 deploy applies all ten at once, so it needs a rehearsal on a restored copy of Production. Staging is not enough, because its data differs.
2. Production backup: one manual snapshot (2026-11-27). A restore has never been verified (see the Railway audit).
3. Possible volume sharing across environments (UNVERIFIED).
4. Free's branch is active and carries a colliding 0087. Coordinate before it lands.

## 6. Recommended verification (owner approval; isolated only)
1. Restore the latest Production backup into a temporary Railway database, or a local one.
2. Run the release migrator `ca942a8` → `33f4926`, then the audit script `audit-publication-requirements.ts` (read-only) to count listings hidden by 0088's requirements.
3. Compare the schema to a fresh HEAD database.
4. Destroy the temporary database.
