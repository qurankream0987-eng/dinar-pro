# JassimAI 1.0: Repository and Branch Map

| Field | Value |
|---|---|
| Repository | `github.com/qurankream0987-eng/dinar-pro` (152 remote branches) |
| Verified | 2026-12-06, after a fresh `git fetch` (read-only: `rev-parse`, `merge-base --is-ancestor`, `rev-list --count`, `ls-tree`, `merge-tree`) |
| Author | Claude (preparation only; Google executes) |

**Evidence tags:**
- **[V]** verified now from git or Railway metadata.
- **[V-test]** a test run by Claude, always with a mock model.
- **[R]** a report in the repository, not re-run.
- **[Q]** unknown; must be checked.

---

## 1. Anchor commits [V]

| Role | Ref | Full SHA | In base `187d106`? | Notes |
|---|---|---|---|---|
| **Release base** | `origin/claude/pdf-catalog-import-cards` | `187d106ec057e52848f9d920b24804e07a2f7bf1` | — | Newest integrated Claude line. Migrations through **0087**. Contains the Production and Staging commits. |
| Production (running) | Railway deployment (Railway Production deployment; ID in Owner records) | `ca942a87fc736a92855109c7ec8170b528a5fdbb` | yes | Code through migration **0079**. Base is 120 commits ahead. |
| Staging | — | `bbfe8f3be7c21bf031ca9f052ed5b70ce6ffb785` | yes | Through 0062. **Older than Production.** Do not treat as a reference. |
| `origin/main` | — | `b1b20e513ed25952bc086778fb71af88adcc54ba` | yes | 869 commits behind. Migrations through 0039. **Never a base and never a merge target for 1.0.** |
| Claude local, not pushed | `claude/core-readiness` | `ae64cef2b4cea3e764a7154eab1f109ae8a661f2` | **no** | Parent `cf28c94`, which is in the base. Universal entity cards and the consented public phone. |
| Claude local, not pushed | `claude/core-readiness` | `067eb619cc7003433626ebe2f780ff0ade64d77c` | **no** | Contact-first commerce and migration **0088**. 299 files. |
| Google card engine | `origin/google/universal-smart-card-engine` | `4db5d5634c8cd8fd7a7124f80e318016ca0562b7` | **no** | One commit on top of `2393631`. 16 files changed. |
| Google UX handoff | `origin/google/g-ux-06-final-frontend-handoff` | `2393631…` | yes | Already integrated; 68 commits behind base. |
| AI Brain V2 | `80b2ff97d01a17f89cc8ee19d251618c9113299b` | — | content yes | All 7 modules are byte-identical in the base. **Do not re-merge.** |

### ⚠ Blocking precondition (P0-GIT)

The two Claude commits exist **only in Claude's container**. Google cannot see them until the Owner approves the push (decision **G1**).

When approved, Claude pushes:
- `claude/core-readiness` at `067eb61`;
- this package, which is committed on the same branch.

Google must verify both SHAs before starting.

---

## 2. Already in the base: do not redo [V]

The following Google branches are ancestors of `187d106`:

| Branch | Short SHA |
|---|---|
| `g-ux-01-unified-conversation` | `c11b122` |
| `g-ux-02-intelligent-search` | `abdfdba` |
| `g-ux-03-commerce-experience` | `428f622` |
| `g-ux-05-performance-motion` | `9161467` |
| `g-ux-06` | `2393631` |
| `jassimai-smart-stores-implementation` | `1d48e59` |
| `jassimai-g1-g6-final-handoff` | `aaf2340` |
| `g4-deal-agreement-cards` | — |
| `g5-arabic-glossary-copy` | — |
| `g6-final-quality-gate` | — |

Also in the base:
- Claude's lines `claude/rc1-intelligence-sellbuy` (`cf28c94`), `pdf-catalog-import`, `-review` and `-cards`.
- Card engine stages 1A-1 to 1A-4.
- Product options (1B).
- The Stage 1 and Stage 2 lifecycle work.

---

## 3. Outside the base [V]

| Branch | Ahead / behind base | Content | 1.0 decision |
|---|---|---|---|
| `google/universal-smart-card-engine` (`4db5d56`) | 1 / 68 | Universal card engine (16 files) | **INCLUDE, adapted** (task G-07). Dry merge: 3 conflicts. |
| `claude/core-readiness` (`067eb61`, local) | 2 / — | Contact-first, 0088 | **INCLUDE** (task G-02). Dry merge: 10 mechanical conflicts. |
| `freebuff/jassim-connect-universal` (`d970467`) | 7 / 120 | Connect universal engine and commerce engine (112 files, +17.5k lines, no SQL) | **DEFERRED.** Preserve; do not merge. |
| `agent/commerce-build` (`c91f912`) | 3 / 106 | Ads, M2 policy enforcement, M3 checkout. **Its `0084_store_checkout_sessions.sql` collides** with base `0084_ad_placement_campaigns.sql`. | **REFERENCE ONLY.** Never merge. The M2 enforcement idea may be re-read for G-12. |
| `google/jassim-intelligent-commerce-payment-engine` | 1 / — | Payment-adjacent | **DEFERRED** |
| `claude/jassim-ads-*`, `claude/jassim-smart-ads` | — | Ads | **DEFERRED** (also inside the base, behind flags) |
| `google/ui-01..15`, `google/ai-01..07` | per-task slices | AI slices superseded by Brain V2 content in the base | **SUPERSEDED**; keep the branches |
| `claude/fix-xss-test-locale` | 1 | Test locale pin | Small INCLUDE candidate (review) |
| `antigravity/qa-campaign`, `claude/google-agent-brief` | — | Evidence and briefs | PRESERVE |

**Missing source documents.** These were referenced in earlier briefs but exist on no branch:
- `STAGING_VS_PRODUCTION_AUDIT.md`
- `STAGING_WORK_PRESERVATION_LEDGER.md`
- `UNIFIED_INTEGRATION_RECOMMENDATION.md`
- `R2-AUDIT-REPORT.md`

Do not cite them as evidence.

---

## 4. Migrations [V]

**Location:** `lib/db/drizzle/`. The ledger is `_journal.json`; the release manifest is `release-manifest.json`.

| # | File | Branch | Status |
|---|---|---|---|
| 0001–0079 | — | base | Applied in Production (code level). **Production DB ledger level not inspected [Q]**; G-01 checks it read-only. |
| 0080 | `promotion_whop_direct` | base | Additive. Ads/payments. Apply with the feature OFF. |
| 0081 | `deal_payment_agreement` | base | Additive. Payments. Apply OFF. |
| 0082 | `seller_classification` | base | Additive. Commissions. Apply OFF. |
| 0083 | `merchant_policies` | base | Additive. **Live routes with no flag.** Needs G-12 first. |
| 0084 | `ad_placement_campaigns` | base | Additive. Ads. Apply OFF. Number collides with `agent/commerce-build` (never merge that). |
| 0085 | `deal_terms_versions` | base | Additive. Required after decoupling (G-11). |
| 0086 | `cart_item_option_selection` | base | Required (product options). Drops `cart_offer_unique` and adds a new unique index; rehearse duplicates. |
| 0087 | `catalog_imports` | base | Additive. **Live routes with no flag.** Needs G-13 first. |
| 0088 | `contact_first_readiness` | Claude local | Additive. Required. |
| 0089 | — | **next free number** | Reserve for FCM `push_tokens` (G-15). |

**Rules:**
- Never edit an applied migration. Never reuse a number. Append to the journal only.
- All of 0080–0088 are applied; deferred features stay OFF by flag.
- Reason: `/readyz` reports `migrations: pending` if any journal entry is unapplied (`routes/health.ts`, `assessMigrationLedger`).

---

## 5. Dry-merge conflict list [V] (`git merge-tree`, no refs touched)

**`067eb61` into `187d106` (10 files):**

| File | Resolution |
|---|---|
| `artifacts/api-server/src/routes/index.ts` | Register both routers |
| `artifacts/api-server/test/development-tls.test.*` | Merge both test changes |
| `artifacts/api-server/test/readiness.test.*` | Merge both test changes |
| `tsconfig.surfaces.json` | Union |
| `lib/api-spec/openapi.yaml` | Merge, then **regenerate** clients |
| `lib/api-zod/package.json` | Merge |
| generated `api.ts` | **Regenerate**; do not hand-merge |
| `lib/db/drizzle/meta/_journal.json` | Keep 0087, then append 0088 |
| `release-manifest.json` | Keep 0087, then append 0088 |
| `lib/db/src/clone-migration-guard.ts` | Merge |

**`4db5d56` into `187d106` (3 files):**
- `StoreBuilderPreviewCard.tsx`
- `SearchCompareDrawer.tsx`
- `ss01-store-builder.test.tsx`

⚠ Do **not** take a tree snapshot or checkout of `4db5d56` over the base. A raw `git diff 187d106 4db5d56` shows −19,768 lines, because the branch is 68 commits behind. Use a real 3-way merge (or a cherry-pick of its single commit) and resolve the 3 files.
