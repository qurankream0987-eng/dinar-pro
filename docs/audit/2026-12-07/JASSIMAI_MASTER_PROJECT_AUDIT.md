# JassimAI — Master project audit (read-only, 2026-12-07)

Nothing was modified:
- no git push, merge, rename or delete;
- no Railway change;
- no database access beyond reading Railway metadata;
- no paid calls.

These documents exist only in Claude's session scratchpad until the owner approves their location.

## Companion documents
- `JASSIMAI_BRANCH_INVENTORY.md`: all 157 branches, with tip, status and recommendation.
- `JASSIMAI_AGENT_CONTRIBUTION_MAP.md`: what each agent contributed.
- `JASSIMAI_1_0_RELEASE_READINESS.md`: the readiness matrix and blockers.
- `JASSIMAI_DEFERRED_WORK_INVENTORY.md`: deferred features and how they are preserved.
- `JASSIMAI_BRANCH_REORGANIZATION_PROPOSAL.md`: the proposed branch structure.
- `JASSIMAI_RAILWAY_INFRASTRUCTURE_AUDIT.md`: services, domains, deployed code, data and backups.
- `JASSIMAI_DATABASE_MIGRATION_AUDIT.md`: migrations, conflicts and Production gap.
- `JASSIMAI_FREE_AGENT_HANDOFF.md`: the starting package for Free.

## Top findings
1. **`main` is not a product branch.** It is the single "sanitized source export" commit of 2026-10-26 and has never moved. All 903 commits of integration descend from it, so it can be fast-forwarded later without conflicts.
2. **The authoritative code** is `claude/jassimai-1.0-integration` @ `33f4926`. It contains Google's `release/jassimai-1.0` and 96 other branches, plus the re-landed content of 36 more.
3. **Production runs from a feature branch.**
   - `jassimai.com` serves `ca942a8` from `claude/jassim-connect-universal-engine` (2026-11-27), via a service named `jassimai-acceptance-app`.
   - It is 154 commits and **10 migrations** behind 1.0.
   - It has one verified-existing (but never restore-tested) manual DB backup.
4. **Staging and the public site are separate today**: different service, environment and database. Staging is stale (2026-11-13).
5. **Valuable unintegrated work.**
   - Free's product options (active today; 1.0 scope).
   - Free's universal Connect (deferred).
   - The `agent/commerce-build` checkout (deferred).
   - Codex's numeric search fix.
   - QA campaign evidence.
6. **Migration-number collisions** in unintegrated branches: 0045 (Codex), 0084 (commerce-build), 0087 (Free). These are the main technical hazard for future merges.
7. **Deferred features cannot be moved out** of the active code. They share schema, migrations and routes with 1.0. Keep them disabled in place, and preserve the outside work with archive tags.
8. **Google has pushed nothing since the handoff.** Its progress on the five stages is not visible on GitHub.

## Answers to the 22 questions
1. **Remote branches:** 157.
2. **Names:** all listed in `JASSIMAI_BRANCH_INVENTORY.md`, by prefix: `claude/` 57, `google/` 45, `qoder/` 28, `replit/` 10, `codex/` 6, `freebuff/` 2, plus `main`, `release/jassimai-1.0`, `recovery/…`, `fork/…`, `docs/…`, `antigravity/…`, `agent/…`, `ai-foundation-02/…`, `google-development/…`.
3. **Unique valuable work:**
   - `freebuff/product-options` and `freebuff/jassim-connect-universal`;
   - `agent/commerce-build`, `codex/11-c1-sql-search`, `antigravity/qa-campaign`;
   - `google/jassim-intelligent-commerce-payment-engine`;
   - `claude/jassim-smart-ads`;
   - documentation in 15 other branches.
4. **Duplicate or obsolete:**
   - 96 MERGED branches.
   - 36 CONTENT-PRESENT branches (archive after a content diff).
   - Qoder's parallel-numbered migration branches are superseded.
5. **Inside `main`:** a sanitized export of the early DINAR codebase as of 2026-10-26, as one commit.
6. **Is `main` a 1.0 base?** Not as content. It works as the fast-forward target once 1.0 is accepted.
7. **Most complete version:** `claude/jassimai-1.0-integration` @ `33f4926`.
8. **Agent contributions:** see the contribution map. Claude has the largest share (437 commits). Google contributed UI/AI engines and the smart stores/cards. Qoder, Codex and Replit contributed the waves, search and legal intake.
9. **Never integrated:** the items in answer 3.
10. **Possible duplication, to be confirmed:**
    - three card-engine generations;
    - two read-only agent loops;
    - two search engines;
    - Connect in two forms (integrated engine and Free's artifact).
11. **Must stay in active 1.0:**
    - conversation, model gateway, tool loop, cards, search, stores, contact-first, auth, Resend, push;
    - **and** the disabled deferred modules that share their schema.
12. **Preserve as deferred:** archive tags for the unintegrated deferred branches. The in-code deferred features stay disabled.
13. **Cannot be separated:** payments/orders/cart, settlements and journal, ads/promotions, Connect tool registry, phone verification, driver profiles, and all their migrations.
14. **Launch blockers:**
    - real Gemma 4;
    - agent-loop acceptance;
    - browser acceptance;
    - the 14 failing suites;
    - Firebase UI and dependency;
    - integrating Free's options;
    - the Production migration rehearsal and backup proof.
15. **Railway architecture:** one project (`dinar-development-canonical`) with 5 environments: production, staging, acceptance, qa-lab and development. The second project (`grateful-creativity`) is "tabyan", unrelated.
16. **Important services and data:**
    - `jassimai-production-postgres`;
    - buckets `jassimai-acceptance-ams` and `jassimai-backups`;
    - `jassimai-acceptance-app` (the public site);
    - `dinar-staging-postgres-ams` and `dinar-staging-ams`.
17. **Data at risk if simplified carelessly:**
    - the Production DB and its object storage;
    - the backup bucket;
    - possibly shared acceptance/qa-lab volumes (UNVERIFIED);
    - the oldest `Postgres` in iad.
18. **Safest branch architecture:** `main` ← `release` ← one integration line ← short task branches, with archive tags, single-owner migration numbering, and Production deploying from `main` only.
19. **Google should finish its five stages.**
    - Push progress to the integration branch frequently.
    - Above all: the real model, the agent loop, browser acceptance and the Firebase completion.
20. **Free should take over:**
    - integrating its own product options safely;
    - the test-runner fix, if Google has not done it;
    - archive tagging;
    - Railway runbooks (documents only).
21. **Postpone without affecting 1.0:** everything deferred, branch deletions, Railway renames, the card/loop/search de-duplication (after 1.0, unless a defect requires it).
22. **Exact next sequence:**
    1. The owner approves this audit and the document location.
    2. Ask Google to push its current progress and state which files it is changing.
    3. Create the archive tags (approval).
    4. Free integrates product options through a task branch (approval).
    5. Google completes its stages.
    6. Verify Production backups and isolation (approval).
    7. Rehearse 0080–0089 on a Production copy.
    8. Deploy to staging and run acceptance.
    9. Switch the Production deploy source to `main`.
    10. Fast-forward release and `main`, tag `v1.0.0`, and deploy with owner approval.
    11. Then the cleanup of merged branches and obsolete Railway services.

## Proposed storage location (needs approval before commit)
`docs/audit/2026-12-07-project-audit/` on `claude/jassimai-1.0-integration`. This is a docs-only commit and touches no file Google is editing. Alternatively, a separate docs-only branch `docs/project-audit-2026-12-07`, if the owner prefers to leave Google's branch untouched.
