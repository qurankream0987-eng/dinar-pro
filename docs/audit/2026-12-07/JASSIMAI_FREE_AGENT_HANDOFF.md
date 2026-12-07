# JassimAI — Handoff package for Free

**Status of this package: for reading only. Free must not change code or infrastructure until the owner approves this audit and assigns a specific task.**

## 1. Source of truth
- Repository: https://github.com/qurankream0987-eng/dinar-pro. Ignore `qurankream0987-eng/jassem`.
- Authoritative branch: `claude/jassimai-1.0-integration` @ `33f49266c64173685b25fa11f60b9df98c99cafe`. Google owns it now.
- `release/jassimai-1.0` @ `0d781aa`, an ancestor. `main` @ `b1b20e5`, a single 2026-10-26 export and the ancestor of everything.
- Production `jassimai.com` runs `ca942a8` from `claude/jassim-connect-universal-engine` (Railway service `jassimai-acceptance-app`, production environment).
- Staging `staging.jassimai.com` runs `bbfe8f3` (2026-11-13).

## 2. Read first, in order
1. `JASSIMAI_1_0_CLAUDE_TO_GOOGLE_HANDOFF.md` (repo root): tests, defects, G-15/G-16, migrations, agent-loop gap.
2. This audit folder: `JASSIMAI_RELEASE_READINESS`, `BRANCH_INVENTORY`, `DEFERRED_WORK_INVENTORY`, `DATABASE_MIGRATION_AUDIT`, `RAILWAY_INFRASTRUCTURE_AUDIT`.
3. `docs/process/jassimai-1.0-google/evidence/` (G-03 to G-18A, G-15, G-16, and `handoff/`).

## 3. Your own branches
- `freebuff/product-options` @ `83041cc`, 6 commits not in integration:
  - options 1c/1d (1.0 scope);
  - the PDF price list (deferred).
- **Collision:** your `0087_catalog_pdf_ocr.sql` versus integration's `0087_catalog_imports.sql`. Migrations are never rewritten, so your PDF migration must become a new number after 0089 when it is ported.
- `freebuff/jassim-connect-universal` @ `d970467`: deferred (live Connect). Leave it as it is.

## 4. Approved decisions (owner)
- Contact-First is the default. Checkout and payments stay off.
- Basic buying and selling stays free.
- Gemma 4 via OpenRouter is the primary model.
- Resend is used only for email verification. Firebase is used for push.
- Deferred, preserved and inactive:
  - payments, wallets, settlements, commissions, payouts, paid subscriptions;
  - Jassim Ads, live Connect;
  - PDF/OCR, SMS/phone, delivery operations.
- No rebuilds. Reuse existing modules.

## 5. Restrictions
- No pushes to `main` or `release`, no Production deploys, no Railway changes, no Production database access.
- No paid APIs, no secrets in chat, files or logs, no force-push, no branch deletion.
- Do not edit files Google is changing. Ask the owner for the current file-ownership map first.
- Migration numbers are assigned only on the integration branch.

## 6. Likely tasks for Free, in priority order (each needs owner approval)
1. **Product options 1c/1d: NOT YET** (owner decision, 2026-12-07). Your branch touches shared files (`conversation-runtime.ts`, `tool-registry.ts`, `ConversationContent.tsx`). Until Google declares its file set:
   - keep `freebuff/product-options` as it is, without pushing new commits that rewrite it;
   - then follow the isolated port plan (`JASSIMAI_INTEGRATION_EXECUTION_PLAN.md`, step 5). Under it, Free runs independent acceptance of the options journeys.
2. **Fix the test runner:**
   - per-suite guard values;
   - Playwright pointed at `/opt/pw-browsers/chromium` (or `executablePath`);
   - no global `BDINAR_WAVE4_ACCEPTANCE`.

   Only if Google has not already done this. Coordinate first.
3. **Archive tags** for the 22 unique-work branches (`JASSIMAI_UNIQUE_WORK_BRANCHES.md`). Only after owner approval.
4. **Railway preparation (documents only):**
   - a backup-restore verification script;
   - a Production rehearsal runbook for 0080–0089.

   Execution needs separate approval.

## 7. Do not touch
- Google's active stages: test runner and defects, agent loop and journeys, Firebase/Resend/Gemma integrations, final suite.
- `docs/agent-handoff/GOOGLE-AGENT-ADS-DESIGN-ATTRIBUTION.md`.
- The `GOOGLE-REUSE-LEDGER.md` history (append-only).
