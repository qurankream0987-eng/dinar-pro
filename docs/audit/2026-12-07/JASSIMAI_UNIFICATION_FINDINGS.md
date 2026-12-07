# JassimAI — Unification findings (Phases A–C evidence, 2026-12-07)

This document adds to the nine audit reports. Everything here is read-only evidence from `git` on a fresh fetch and from Railway read calls.

## A. Phase A: re-verification
- Fresh `git fetch --all --prune`: still 157 remote branches; **no branch moved since the audit**.
- Newest refs:

| Branch | SHA | Time |
|---|---|---|
| `claude/jassimai-1.0-integration` | `33f49266c64173685b25fa11f60b9df98c99cafe` | 10:46Z |
| `claude/jassimai-1.0-g03-card-engine` | `507cb3c…` | |
| `release/jassimai-1.0` | `0d781aab2cd883459e443538668a6e0e242477c8` | |
| `freebuff/product-options` | `83041cc91a0091874fd7595198841d8de0ec84cf` | |

- **Google's current branch is UNVERIFIED.** No Google push exists after `0d781aa` (G-02). If Google is working, it is on unpushed local work. A status request is in `GOOGLE_STATUS_REQUEST.md`.
- **Production nightly backups work.** `jassimai-production-backup-job` logs `BACKUP_OK` every night from 12-04 to 12-07. Example: `key=daily/2026/12/07/jassimai_production-20261207T010321Z.dump sha256=28fca0cc… counts=151|80`.
  - The `80` matches a ledger of 80 migrations (0000–0079), consistent with Production code `ca942a8`.
  - **A restore has never been tested** (UNVERIFIED).
- Environment variable names were **not** read. The Railway variable tool returns values, and reading values would breach the no-secrets rule. Ask the owner to export names only from the dashboard, or approve a names-only method.

## B. Phase B: re-landed branches compared by content
Of the 36 branches whose added files all exist in integration:
- **5** are byte-identical (nothing to recover).
- **31** differ. For each differing file I checked whether the branch's exact version ever existed in integration's history:
  - 8 branches: every version did exist in integration, then was modified later. **Nothing lost.** These are `claude/jassim-ads-phase2-rollback-l1`, `google/ai-03`, `ai-04`, `ai-brain-v2-complete`, `ui-12`, `ui-13`, `ui-14`, `qoder/07-stock`, `qoder/closure-12…`.
  - 23 branches have file versions that **never existed** in integration (full list in `content-lost.txt`). Most are Google UI-01–UI-15 polish that was re-landed in adapted form through `google/universal-smart-card-engine` and Claude's review fixes:
    - `Connect.tsx`, `SmartStoreCardView.tsx`, `AiChat.css`, `Ai.tsx`, `LayeredStage.tsx`;
    - `UniversalCardEngine.tsx`, `JassimGoSellCard.tsx`, `LiveDeliveryTrackerCard.tsx`;
    - `WhopPayment.tsx`, `docs/ui-progress.md`.

    The old Qoder/Replit ones (`qoder/parallel-w07-w12-ultra`, `replit/wave03-intent-integration`, `replit/d16…`, `qoder/a02…`) changed shared files such as `conversation-runtime.ts`, `marketplace.ts` and the journal on a base 650–850 commits old.

    **Verdict:**
    - The Qoder/Replit differences are superseded by later rewrites (base too old to carry over).
    - The Google UI differences **may contain visual polish that never landed**. They need one focused UI diff review (Phase G, item U1) before any archive. None of this is release-blocking.

## C. Phase B: duplicate implementations (who imports what at `33f4926`)

| Capability | Implementations present | Actually wired | Recommendation |
|---|---|---|---|
| Agent / tool loop | `ai/smart-turn.ts` (Claude), `ai/read-only-agent-loop.ts` (Claude G-08 on Google AI-04 design) | `smart-turn.ts` imports `read-only-agent-loop` | **One loop already**: keep both as layers. Google completes the real loop here |
| Context compression | `ai/context-compressor.ts` (Google AI-03) | imported by `model-turn.ts` | keep |
| Hybrid RRF search | `ai/hybrid-search.ts` (Google AI-05) | **no importer (dead)** | search runs on `search-*.ts` and the C1 SQL path. Decide: wire it in after 1.0, or mark experimental |
| Model-first router | `ai/model-first-router.ts` (Google AI-02) | **no importer** | `conversation-router.ts` is live; leave unused until reviewed |
| Prompt-cache layout | `ai/prompt-cache-layout.ts` (AI-07) | **no importer** | same |
| Dual-channel streaming | `ai/dual-channel-stream.ts` (AI-01) | **no importer** | live streaming uses `reply-draft-stream.ts` and turn SSE. Possibly relevant to Google's streaming stage. Google decides |
| Card engines | Claude card contract v2 + `UniversalCards`/`universal-card-surface` (wired through tool registry, Connect, `ConversationContent`) | live | **canonical** |
| | `infinite-cards/UniversalCardEngine.tsx` (Google UI-15) | only `pages/dev/SmartStorePreview.tsx` | dev-only; not in the product path |
| | `features/ai/universal-engine/` (Google universal smart cards) | 2 importers | live in parts; part of the canonical surface |

**Conclusion.** There is **one** live path for each core capability. The duplicates are unused Google "Brain v2" modules. Remove nothing: list them as dormant, and let Google wire `dual-channel-stream` if its streaming stage needs it.

## D. Migration conflicts (SQL read)

| Conflict | Branch SQL | Integration SQL | Assessment |
|---|---|---|---|
| **0087**, Free `0087_catalog_pdf_ocr` | `catalog_documents`, `catalog_drafts` (FKs to users and markets; checks on pages, size, source, revision, status, currency) | `0087_catalog_imports`: one table, `catalog_imports` | **Different schemas for the same deferred PDF feature** (two independent designs). Neither is 1.0. Free's PDF must not land as 0087. If the owner later picks Free's design, port it as 0090+ and decide whether `catalog_imports` is retired by a new migration. **Free's product-options part has no migration of its own** beyond the journal; it reuses 0086 from Claude's 1B base |
| **0084**, `agent/commerce-build` `0084_store_checkout_sessions` | `store_checkout_adapters`, `store_checkout_sessions`, `store_checkout_webhook_events` | `0084_ad_placement_campaigns` | Unique schema; **deferred (checkout)**. Preserve only; port as 0090+ if checkout is reopened |
| **0045**, Codex `0045_c1_numeric_compat` | replaces `dinar_search_number(jsonb)` | `0045_c1_sql_search`; **`dinar_search_number` does not exist anywhere in integration's migrations** | Codex's fix targets a function integration's C1 design does not define. **Superseded** (verify by a search-suite run before archiving) |
| Qoder parallel 0042/0043/0051 variants | old numbering | integration renumbered them | superseded |

Renumbering a file is never enough. Any port means new SQL that is idempotent against the current schema, a journal entry, a manifest and clone-guard update, then fresh, upgrade and rerun verification on disposable PostgreSQL 16 and 18 (the same method as the handoff, section 11).

## E. Free's `freebuff/product-options`: overlap with shared foundations
- 40 files changed, +4,808 lines, 6 commits on base `cf28c94`. Integration is 40 commits ahead of that base.
- It changes shared files Google is likely to touch during the agent-loop and journey stages:
  - `ai/conversation-runtime.ts`, `ai/tool-registry.ts`, `ai/seller-management.ts`;
  - `routes/ai.ts`, `routes/index.ts`, `app.ts`;
  - `dinar/src/features/ai/ConversationContent.tsx`, `ai-api.ts`, `package.json`, `build.mjs`.
- **Safe path.** After Google pushes and declares its file set, Claude ports options 1c/1d onto the then-current integration as one task branch:
  - drop or flag-gate the PDF part (`DINAR_CATALOG_IMPORT`), with no 0087 migration;
  - run options, cart, contact-first and conversation suites.

  If Google owns `conversation-runtime.ts` at that moment, the port waits.
