# JASSIMAI — Unified project control

**Version 1 (2026-12-07). The baseline in §2 was APPROVED by the owner on 2026-12-07 as the temporary authoritative integration baseline. It is not a release approval. The rest of this document is PROPOSED.**

This is the single operational reference for the owner and every agent. Update this file whenever a fact changes, and record the date and the evidence.

## 1. Identity
- **Product:** JassimAI, a general-purpose intelligent conversational assistant. Conversation is the interface; contextual smart cards are the action layer; commerce is contact-first.
- **Repository:** https://github.com/qurankream0987-eng/dinar-pro. Never use `qurankream0987-eng/jassem`.

## 2. Authoritative source
**`claude/jassimai-1.0-integration` @ `33f49266c64173685b25fa11f60b9df98c99cafe`**

Why this baseline and not the alternatives:

| Alternative | Why not |
|---|---|
| `main` (`b1b20e5`) | A one-commit export from 2026-10-26. It has none of the 1.0 work |
| `release/jassimai-1.0` (`0d781aa`) | An ancestor of the selected branch. It lacks G-03–G-18A, G-15 push, G-16, contact-first fixes, complements fix (28 commits) |
| `claude/jassimai-1.0-g03-card-engine` (`507cb3c`) | Merged into the selected branch; it lacks Google's G-00–G-02 |
| `claude/jassim-connect-universal-engine` (`ca942a8`, Production) | 154 commits behind; schema at 0079; pre-contact-first |
| `freebuff/product-options` (`83041cc`) | Based on `cf28c94`, 40 commits behind. Lacks Google's work, contact-first, push and migrations 0087–0089. Its PDF migration collides |

The selected branch is the only line that contains all of the following together:
- Google's G-00–G-02;
- Claude's G-03–G-18A, G-15 and G-16;
- every merged branch (96) and the re-landed content of 35 more;
- a migration chain verified fresh, upgrade and rerun (0086–0089 on PostgreSQL 18; full chain on 16);
- the latest full test evidence: 313/345 suites, 32 failing, documented.

It is **not** release-ready.

## 3. Branch hierarchy (current, then target)
- **Current:**
  - `main` (export root);
  - `release/jassimai-1.0` (G-02);
  - **integration (authoritative)**;
  - `freebuff/product-options` (active, unique);
  - Production deploys from `claude/jassim-connect-universal-engine`;
  - 152 historical branches (see `JASSIMAI_BRANCH_INVENTORY.md`).
- **Target** (`JASSIMAI_BRANCH_REORGANIZATION_PROPOSAL.md`): `main` ← `release/jassimai-1.0` ← integration ← short `task/<agent>-<topic>` branches. History is preserved by annotated `archive/*` tags. Production deploys only from `main`.

## 4. Ownership matrix (proposed)

| Area | Primary owner | Review / integration |
|---|---|---|
| The five 1.0 stages: runner and defects, agent loop and journeys, Firebase/Resend/Gemma integrations, final suite | **Google** | Claude |
| Files Google declares in its status reply (`GOOGLE_STATUS_REQUEST.md`) | Google, exclusively | — |
| Project-wide consistency, merges into integration, migration-number registry, this document | **Claude** | Owner approval |
| Product options 1c/1d port; isolated docs/runbooks; archive-tag preparation | Free (non-overlapping only) | Claude |
| Independent acceptance re-runs (read-only to code) | Free or a test agent | Claude |
| Railway changes, Production deploys, merges to release/main, credentials, spend | **Owner** | — |

Rule: **one writer per file at a time.** Claude keeps the file-ownership list in §14 once Google replies.

## 5. 1.0 scope status
Details are in `JASSIMAI_1_0_RELEASE_READINESS.md`; duplicates in `JASSIMAI_UNIFICATION_FINDINGS.md` §C.

| Feature | Status | Owner | Blocks release |
|---|---|---|---|
| General conversation | IMPLEMENTED BUT NOT VERIFIED (real model) | Google | yes |
| Gemma 4 / OpenRouter | BLOCKED BY CREDENTIALS | Google + owner key | yes |
| Streaming / cancel | PARTIAL (browser recovery fails) | Google | yes |
| Context continuity | IMPLEMENTED BUT NOT VERIFIED (real model) | Google | yes |
| Tool calling / agent loop | PARTIAL (`smart-turn` + read-only loop, flag off) | Google | yes |
| Smart cards | IMPLEMENTED; browser a11y failing | Google | yes |
| Search / discovery / catalog / stores | COMPLETE AND VERIFIED (mock); complements heuristic | Google (complements) | partial |
| Seller workflow | IMPLEMENTED (server); browser journey NOT IMPLEMENTED | Google | yes |
| Buyer contact-first | IMPLEMENTED (server); browser NOT RUN | Google | yes |
| Product options via conversation | PARTIAL (Claude 1B in; Free 1c/1d outside) | Free → Claude | yes |
| Guest-first / in-chat auth | PARTIAL (failing test) | Google | yes |
| Resend email verification | IMPLEMENTED BUT NOT VERIFIED (real) | Google | yes |
| Firebase push | PARTIAL (server only) | Google | yes |
| PostgreSQL / migrations | VERIFIED on disposable DBs; Production 10 behind | Claude + owner | yes (rehearsal) |
| AR/EN, responsive | PARTIAL | Google | yes |
| Security / performance | PARTIAL (CSP candidate; load baseline failing) | Google | yes |

## 6. Deferred (DEFERRED BY OWNER; preserved; inactive; never release blockers)
- Payments and checkout; wallets, payouts, commissions, settlements.
- Subscriptions and billing; Jassim Ads; live Connect.
- PDF/OCR; SMS and phone; delivery operations.

See `JASSIMAI_DEFERRED_WORK_INVENTORY.md`. In-code deferred features stay in place, disabled. Work outside integration is preserved by tags:
- `freebuff/jassim-connect-universal`;
- `agent/commerce-build`;
- `google/jassim-intelligent-commerce-payment-engine`;
- the PDF part of `freebuff/product-options`;
- the ads branches.

## 7. Database and migration rules
1. Only the integration line assigns numbers. The next free number is **0090**; reservations are recorded here.
2. Never rewrite or renumber a published migration. Ports are new SQL.
3. Every new migration needs: journal, manifest, clone guard, and fresh/upgrade/rerun tests on disposable PostgreSQL 16 and 18.
4. Known conflicts (0045, 0084, 0087) and their resolution: `JASSIMAI_UNIFICATION_FINDINGS.md` §D.
5. Before Production moves 0079 → 0089: restore the latest nightly dump into an isolated DB, run the migrator, compare schemas, run the publication audit (read-only). Owner approval required.

## 8. Railway deployment map
Details in `JASSIMAI_RAILWAY_INFRASTRUCTURE_AUDIT.md`.

| Domain | Service / environment | Code | Database |
|---|---|---|---|
| `jassimai.com` | `jassimai-acceptance-app` / production | `ca942a8` (branch `claude/jassim-connect-universal-engine`, 2026-11-27) | `jassimai-production-postgres`, ledger 80 |
| `staging.jassimai.com` | `dinar-staging-app` / staging | `bbfe8f3` (2026-11-13) | `dinar-staging-postgres-ams` |

- Nightly Production backups: `BACKUP_OK` every night (12-04 to 12-07). **Restore untested.**
- Volume `jassimai-acceptance-postgres-volume` is listed in the production, acceptance and qa-lab environments. **Isolation UNVERIFIED.** It is a shared-resource risk until proven otherwise.
- Variable names: UNVERIFIED (not read, because the tool returns values).

## 9. Integration readiness

| Provider | Engineering | Missing |
|---|---|---|
| OpenRouter / Gemma 4 | gateway exists; real adapter acceptance not done | approved key; model ID verification; real tests |
| Firebase | server + service worker + client helper | `firebase-admin` dependency, settings UI, web config/VAPID, credentials, device test |
| Resend | implemented | test-mode verification |
| Google Sign-In | implemented | policy-version test fix |

## 10. Current blockers (priority order)
1. Real-model verification (key approval).
2. Agent-loop acceptance (owner decision on enablement).
3. Browser acceptance (runner fix first).
4. 14 executed failures.
5. Firebase completion.
6. Product-options port.
7. Production rehearsal and restore test.
8. Deploy-source change.

## 11. Evidence
- `JASSIMAI_1_0_CLAUDE_TO_GOOGLE_HANDOFF.md` and `docs/process/jassimai-1.0-google/evidence/` (on the branch).
- The nine audit reports, `JASSIMAI_UNIFICATION_FINDINGS.md`, `GOOGLE_STATUS_REQUEST.md`.

## 12. Decisions needed from the owner
1. Approve the authoritative baseline (§2) and this control document.
2. Approve the storage location: `docs/audit/2026-12-07/` on integration (docs only), or a separate docs branch.
3. Send `GOOGLE_STATUS_REQUEST.md` to Google; authorize Google to push its WIP to a Google-owned branch.
4. Approve annotated archive tags for the 22 unique-work branches (`JASSIMAI_UNIQUE_WORK_BRANCHES.md`). Not approved yet (owner, 2026-12-07).
5. Approve the product-options port plan (`JASSIMAI_UNIFICATION_FINDINGS.md` §E) and its timing relative to Google.
6. OpenRouter key and spend cap; Firebase test project; Resend test mode.
7. Agent-loop production enablement policy.
8. A restore test of the nightly backup in an isolated database (no Production writes).
9. Later: switch the Production deploy source to `main`; Production migration 0080–0089; release promotion.
10. Pick a PDF design (Free's `catalog_documents/drafts` or Claude's `catalog_imports`) when PDF is reopened. Not now.

## 13. Roadmap
**Phase A–F: done.** This package.

**Phase G**, each step small and reversible, starting only after approval:

| Step | Action | Who | Gate |
|---|---|---|---|
| G1 | Google status reply; WIP preserved on a Google-owned branch | Google | owner OK to push |
| G2 | Commit the audit package (docs only) | Claude | approval 2 |
| G3 | Annotated archive tags for unique and historical branches (no deletions) | Claude or Free | approval 4 |
| G4 | Google continues stages 1–5 on integration (or its WIP branch, merged by Claude with no conflicts in owned files) | Google | — |
| G5 | Product-options port: Claude task branch from integration, no PDF migration, full suites. Starts when it does not touch Google-owned files | Claude/Free | approval 5 |
| G6 | UI diff review of the 23 Google UI branches with never-landed versions (U1); port only genuine polish | Claude | after G4's UI work |
| G7 | Backup restore test into an isolated DB; isolation proof for shared volumes | Claude | approval 8 |
| G8 | Production rehearsal: restored copy, 0080–0089, schema compare, publication audit | Claude | approval 8 |
| G9 | Staging deploy of the integration release candidate; full acceptance including browser and real providers | Google/Claude | owner |
| G10 | Promote: fast-forward release, then main; tag `v1.0.0`; switch the Production source to main; deploy with a rollback plan | Owner | owner |
| G11 | Clean up merged branches (already tagged) and obsolete Railway one-off services | Claude | owner |

## 14. Rules for all agents
1. Read this file first. Work only from the authoritative SHA, or from your own task branch cut from it.
2. Declare your files before editing. Never edit another agent's declared files.
3. No force-push, reset, history rewrite, branch delete or rename, tag move, or bare stash.
4. No push or merge to `main` or `release`, no deploy, no Railway or Production change, no Production DB access, no paid usage — without owner approval.
5. Never expose secrets. Never present mock results as real.
6. Migration numbers come from §7 only.
7. Every report states: branch, full SHA, commands, real results, and UNVERIFIED items.
8. Deferred features stay off. Never enable Checkout to make a test pass.

**File-ownership list:** pending Google's reply.

## 15. Decision table

| # | Question | Answer |
|---|---|---|
| 1 | Best authoritative source | `claude/jassimai-1.0-integration` |
| 2 | SHA | `33f49266c64173685b25fa11f60b9df98c99cafe` |
| 3 | Work outside it | Free product options + PDF; Free universal Connect; commerce-build checkout; Google payment brain; smart-ads code; Codex numeric fix (superseded); QA campaign docs; possible unlanded Google UI polish (23 branches, review U1); docs in about 15 branches |
| 4 | Valuable contributions to preserve | Every item in 3, plus all merged history (by tags) |
| 5 | Google now | UNVERIFIED: nothing pushed since G-02. Protect via the status request and a Google-owned WIP branch; no one edits its declared files |
| 6 | Safe Free tasks | Product-options port preparation (no shared files until cleared); archive-tag list; Railway restore/rehearsal runbooks (docs); independent read-only acceptance re-runs |
| 7 | What Claude integrates and verifies | Google's WIP into integration; product options; migration registry; UI-polish review; restore and rehearsal; final consistency and evidence |
| 8 | 1.0 blockers | §10 |
| 9 | Source of the public site | Service `jassimai-acceptance-app` (production) running `ca942a8` from `claude/jassim-connect-universal-engine` |
| 10 | Staging isolated? | Separate service, environment and DB: **yes** at app level. Volume-level isolation for acceptance/qa-lab is UNVERIFIED |
| 11 | DB/volume sharing risk | `jassimai-acceptance-postgres-volume` listed in 3 environments; `postgres-volume-9YaT` in 2. Must be proven |
| 12 | Conflicting migrations | 0087 (Free), 0084 (commerce-build), 0045 (Codex, superseded); old Qoder variants |
| 13 | Safest product-options integration | §E of the findings: port onto current integration, no 0087, PDF gated or excluded, after Google clears shared files, full suites |
| 14 | Deferred to preserve | §6 |
| 15 | Final hierarchy | `main` ← `release/jassimai-1.0` ← integration ← `task/*`; `archive/*` tags |
| 16 | Unification sequence | §13 G1–G11 |
| 17 | Minimum evidence for "release-ready" | Full suite on the release SHA with 0 unexplained failures; browser acceptance of all journeys (AR+EN, 390 and 1440); real OpenRouter/Gemma 4 tests (tool call, stream, cancel, continuity); Resend test send; Firebase device test on a test project; Production-copy migration rehearsal; restore test; security and performance passes; this document updated |
| 18 | Owner approvals | §12 |

## 16. Update: 2026-12-07 (later the same day)
- `claude/jassimai-1.0-integration` moved by fast-forward to **`0f85d6b5bc2f7bf176ed564bd63dbf27cc96d9dc`**. Google pushed `83033d1` and `0f85d6b` directly, not to a Google-owned branch.
- Claude's independent re-run (Linux, PG16): typechecks pass; 13 suites pass.
- **Two problems found:**
  - **jiq-1.0 regression**: the agent-loop production hard-off was removed.
  - **wave3-acceptance 10/11**.
- **Push is not functional**: `firebase-admin` and `firebase` are not dependencies.
- Details: `GOOGLE_START_HERE.md` §3. Pending owner decision D1 (`JASSIMAI_OWNER_DECISION_REGISTER.md`).
- Ownership model: Google is the sole 1.0 implementation owner after approval of the handoff (D2). Backlog: `JASSIMAI_MASTER_EXECUTION_BACKLOG.md`.
