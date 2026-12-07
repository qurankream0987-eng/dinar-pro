# JassimAI — Branch inventory

Source: `git fetch --all` of `qurankream0987-eng/dinar-pro` on 2026-12-07. 157 remote branches; 0 tags; GitHub releases and PR list UNVERIFIED (GraphQL blocked in this session; branch protection API returned 403).
Reference: `claude/jassimai-1.0-integration` @ `33f49266c64173685b25fa11f60b9df98c99cafe`.

Counts: AUTHORITATIVE 1, CONTENT-PRESENT 36, MAIN 1, MERGED 96, RELEASE 1, UNIQUE 16, UNIQUE-ACTIVE 1, UNIQUE-DEFERRED 3, UNIQUE-DOCS 1, UNIQUE-REVIEW 1

- ahead/behind: commits relative to integration.
- uniqP: commits whose patch has no equivalent in integration (`git cherry`).
- missing: files the branch added that do not exist in integration.
- MERGED: tip is an ancestor of integration; nothing is lost if archived.
- CONTENT-PRESENT: files re-landed in integration by another path; contents not byte-compared.

| Branch | Tip | Date | Author | ahead/behind | uniqP | missing | Status | Recommendation |
|---|---|---|---|---|---|---|---|---|
| `agent/commerce-build` | `c91f9127af` | 2026-11-28 | Jassim Build Agent | +3/-140 | 3 | 15 | UNIQUE-DEFERRED | Store checkout; its 0084_store_checkout_sessions collides with 0084_ad_placement_campaigns. Checkout deferred. Preserve. |
| `ai-foundation-02` | `2ef9c07ab5` | 2026-11-03 | qurankream0987-eng | +0/-669 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `antigravity/qa-campaign` | `60b9f73d86` | 2026-11-27 | qurankream0987-eng | +10/-156 | 9 | 12 | UNIQUE-DOCS | QA campaign evidence (qa/). Preserve as archive. |
| `claude/02-sc-acceptance` | `9679e488c5` | 2026-10-27 | Claude | +0/-887 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/04-reconciliation` | `e5bbd1ba59` | 2026-10-30 | Claude | +0/-831 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/05-w04-context` | `4322fb6d7b` | 2026-10-30 | Claude | +0/-826 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/06-w02-ultra` | `8f4662b8a8` | 2026-10-31 | Claude | +2/-821 | 2 | 1 | UNIQUE | Unique files not in integration; review before any action. |
| `claude/07-legal-cards` | `e17fad2733` | 2026-10-30 | Claude | +0/-820 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/08-model-native` | `09ff489f0a` | 2026-10-31 | Claude | +0/-815 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/09-dual-tier` | `d416a047f3` | 2026-10-31 | Claude | +0/-806 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/10-ultra-closure` | `9a0f86f0b3` | 2026-10-31 | Claude | +0/-800 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/11-c1-sql-search` | `d94477bad8` | 2026-10-31 | Claude | +0/-793 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/12-d1-d2-business-foundation` | `91b09ee7e2` | 2026-11-01 | Claude | +0/-788 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/13-integration-preflight` | `fe1c233969` | 2026-11-01 | Claude | +0/-725 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/connect-01-modes` | `7d42dd015b` | 2026-11-06 | Claude | +0/-517 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/connect-store-payment-link` | `6b62656a35` | 2026-11-27 | Claude | +0/-155 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/core-readiness` | `a8f7aee749` | 2026-12-06 | Claude | +0/-37 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/deal-payment-agreement` | `65d0b3c2ce` | 2026-11-28 | Claude | +0/-143 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-ai-final-candidate` | `995d2e57b9` | 2026-11-07 | Claude | +0/-454 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-draft-editing` | `3229de0d4b` | 2026-11-10 | Claude | +0/-425 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-google-signin` | `db9ec28386` | 2026-11-09 | Claude | +0/-445 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-maps-delivery-tracking` | `6bb2ce00a5` | 2026-11-09 | Claude | +0/-447 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-next-intelligence` | `974fb1e2f6` | 2026-11-06 | Claude | +0/-502 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/dinar-next-unified` | `00fde928e6` | 2026-11-12 | Claude | +0/-285 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/fix-xss-test-locale` | `b012116b74` | 2026-11-27 | Claude | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `claude/google-agent-brief` | `f21a68e055` | 2026-11-27 | Claude | +5/-156 | 5 | 5 | UNIQUE | Unique files not in integration; review before any action. |
| `claude/integration-visual` | `b484493a7d` | 2026-11-28 | Claude | +0/-124 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-ads-audit` | `4f1cd569cd` | 2026-11-27 | Claude | +5/-155 | 5 | 10 | UNIQUE | Unique files not in integration; review before any action. |
| `claude/jassim-ads-closure` | `030c26758e` | 2026-11-28 | Claude | +0/-130 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-ads-phase1` | `ca942a87fc` | 2026-11-27 | Claude | +0/-154 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-ads-phase2` | `07d9e09cfe` | 2026-11-27 | Claude | +0/-147 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-ads-phase2-evidence` | `5a68d5680f` | 2026-11-27 | Claude | +1/-147 | 1 | 11 | UNIQUE | Unique files not in integration; review before any action. |
| `claude/jassim-ads-phase2-rollback-l1` | `0ddc28dadb` | 2026-11-27 | Claude | +1/-154 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `claude/jassim-ads-simplified` | `499dcd556f` | 2026-11-28 | Claude | +0/-137 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-arab-markets` | `c9477f5fec` | 2026-11-27 | Claude | +0/-156 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-connect-universal-engine` | `ca942a87fc` | 2026-11-27 | Claude | +0/-154 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassim-smart-ads` | `508a7fd7f9` | 2026-11-26 | Claude | +5/-163 | 1 | 3 | UNIQUE | Unique files not in integration; review before any action. |
| `claude/jassimai-1.0-g03-card-engine` | `507cb3ca0b` | 2026-12-07 | Claude | +0/-12 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-1.0-integration` | `33f49266c6` | 2026-12-07 | Claude | +0/-0 | 0 | 0 | AUTHORITATIVE | Most complete codebase; Google starts from 33f4926. Keep. |
| `claude/jassimai-ads-connect-closure` | `ddfa15d83f` | 2026-11-14 | Claude | +0/-238 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-brand-polish` | `bbfe8f3be7` | 2026-11-13 | Claude | +0/-269 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-feature-recovery` | `0510b41fe9` | 2026-11-18 | qurankream0987-eng | +0/-198 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-fix-compare-sale-misreads` | `57de635dfb` | 2026-11-13 | Claude | +0/-279 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-general-agent-evolution` | `a00f946ae9` | 2026-11-13 | Claude | +0/-254 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-google-oauth-readiness` | `a40d341e67` | 2026-11-13 | Claude | +0/-277 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-phase1-intelligent-ui-foundation` | `453935b953` | 2026-11-12 | Claude | +0/-284 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-phase2-model-driven-display` | `9fc2820307` | 2026-11-12 | Claude | +0/-282 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-phase3-interactive-experience` | `da2468f5db` | 2026-11-12 | Claude | +0/-280 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-premium-product-evolution` | `5b121e673b` | 2026-11-14 | Claude | +0/-241 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-premium-visual-restore` | `f24a249b9d` | 2026-11-15 | Claude | +0/-201 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-release-candidate` | `1abb69e772` | 2026-11-14 | Claude | +0/-219 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-release-candidate-2` | `7949082ce0` | 2026-11-15 | Claude | +0/-203 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-responsive-ui-consent` | `5002bded95` | 2026-11-13 | Claude | +0/-263 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/jassimai-whop-payments` | `55dd3a8f7d` | 2026-11-16 | Claude | +0/-198 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/merchant-policies-m1` | `4e4e20632b` | 2026-11-28 | Claude | +0/-139 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/pdf-catalog-import-cards` | `187d106ec0` | 2026-12-05 | Claude | +0/-34 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/pdf-catalog-import-review` | `050ca88975` | 2026-12-05 | Claude | +0/-37 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/rc1-intelligence-sellbuy` | `cf28c94a7f` | 2026-12-05 | Claude | +0/-40 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/smart-card-engine` | `d365e0cb0a` | 2026-11-28 | Claude | +0/-123 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `claude/staging-integration` | `f1b3874024` | 2026-11-12 | Claude | +0/-408 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `codex/11-c1-sql-search` | `f351f5d20d` | 2026-10-31 | qurankream0987-eng | +7/-800 | 7 | 8 | UNIQUE-REVIEW | Codex C1 search; its 0045_c1_numeric_compat collides with integration 0045_c1_sql_search. Review numeric fixes, then archive. |
| `codex/advanced-general-ai` | `9406f5dc11` | 2026-11-11 | Saloom Ghalih | +0/-310 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `codex/dinar-next-functional-audit` | `0990a7ed46` | 2026-11-07 | Saloom Ghalih | +0/-504 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `codex/dinar-next-unified-development` | `ab196c5596` | 2026-11-06 | Saloom Ghalih | +0/-518 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `codex/dinar-premium-visual` | `50898ec8c7` | 2026-11-10 | Saloom Ghalih | +0/-499 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `codex/dinar-railway-s3-url-style-microfix` | `757a704fa2` | 2026-11-08 | qurankream0987-eng | +0/-451 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `docs/dinar-ai-integrations-staging-audit` | `5539e4ce20` | 2026-11-08 | qurankream0987-eng | +1/-454 | 1 | 6 | UNIQUE | Unique files not in integration; review before any action. |
| `fork/d33eb4ba` | `c9477f5fec` | 2026-11-27 | Claude | +0/-156 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `freebuff/jassim-connect-universal` | `d9704676e3` | 2026-12-02 | qurankream0987-eng | +7/-154 | 7 | 112 | UNIQUE-DEFERRED | Free: artifacts/connect-universal (112 files). Live Connect is deferred. Preserve. |
| `freebuff/product-options` | `83041cc91a` | 2026-12-07 | qurankream0987-eng | +6/-40 | 6 | 38 | UNIQUE-ACTIVE | Free: options 1c/1d + PDF price list. Its 0087_catalog_pdf_ocr collides with integration 0087_catalog_imports. Integrate only by a planned, renumbered migration. |
| `google-development` | `b1b20e513e` | 2026-10-26 | DINAR Export | +0/-903 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/ai-01-token-streaming` | `8ccd2f3f4f` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-02-model-first-routing` | `c39c94f16f` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-03-context-compression` | `85220f580f` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-04-readonly-react-loop` | `4682770ccb` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-05-hybrid-search` | `ba9f087201` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-06-infinite-card-adapter` | `8730699813` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-07-prompt-cache-evals` | `bc660ec8b4` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ai-brain-v2-complete` | `80b2ff97d0` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/connect-universal-any-site` | `3969e71ed8` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/connect-v2-upgrades` | `a2d2e6757a` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/g-ux-01-unified-conversation` | `c11b122fe7` | 2026-12-02 | Jassim Build Agent | +0/-106 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g-ux-02-intelligent-search` | `abdfdba8d5` | 2026-12-02 | Jassim Build Agent | +0/-105 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g-ux-03-commerce-experience` | `428f622881` | 2026-12-02 | Jassim Build Agent | +0/-104 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g-ux-05-performance-motion` | `9161467f44` | 2026-12-02 | Jassim Build Agent | +0/-103 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g-ux-06-final-frontend-handoff` | `2393631356` | 2026-12-02 | Jassim Build Agent | +0/-102 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g1-unified-card-shell` | `e6c811df95` | 2026-12-01 | Jassim Build Agent | +0/-122 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g2-smart-cards-options` | `17e39aded1` | 2026-12-01 | Jassim Build Agent | +0/-121 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g3-conversation-streaming-ux` | `4fa712d7bf` | 2026-12-01 | Jassim Build Agent | +0/-120 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g4-deal-agreement-cards` | `329615e11e` | 2026-12-01 | Jassim Build Agent | +0/-119 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g5-arabic-glossary-copy` | `78579b2bf6` | 2026-12-01 | Jassim Build Agent | +0/-118 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/g6-final-quality-gate` | `2cde0601e0` | 2026-12-01 | Jassim Build Agent | +0/-117 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/jassim-ads-go-sell-engine` | `840a6b5152` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/jassim-apple-master-edition` | `daebe5ef8d` | 2026-11-28 | qurankream0987-eng | +0/-146 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/jassim-apple-performance-remediated` | `b1f9bfcb66` | 2026-11-28 | qurankream0987-eng | +0/-145 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/jassim-intelligent-commerce-payment-engine` | `0236e5086c` | 2026-11-28 | qurankream0987-eng | +1/-141 | 0 | 2 | UNIQUE-DEFERRED | Payment brain; 2 files absent from integration. Payments deferred. |
| `google/jassim-universal-os-v1` | `b074a0c73b` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/jassimai-g1-g6-final-handoff` | `aaf2340ecb` | 2026-12-01 | Jassim Build Agent | +0/-116 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/jassimai-smart-stores-implementation` | `1d48e59c88` | 2026-12-02 | Jassim Build Agent | +0/-107 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `google/ui-01-interface-audit` | `1ed3b0fa15` | 2026-11-27 | qurankream0987-eng | +2/-156 | 2 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-02-design-tokens` | `ff5e62f677` | 2026-11-27 | qurankream0987-eng | +2/-156 | 2 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-03-auth-experience` | `f0012fc878` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-04-chat-experience` | `f624b97c93` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-05-chat-cards` | `418484cd0c` | 2026-11-27 | qurankream0987-eng | +2/-156 | 2 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-06-smart-store-card` | `c9cc22f237` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-07-home-welcome` | `6f91bfac5d` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-08-commerce-pages` | `bd09935b5f` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-09-market-status-plans` | `4cc0a211c9` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-10-account-connect` | `4825c25f3f` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-11-admin-panel` | `e024968545` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-12-accessibility` | `7bae1a9161` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-13-performance` | `3887e8f0bd` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-14-copy-pass` | `3a0be577b5` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-15-universal-infinite-cards` | `b16c242e51` | 2026-11-27 | qurankream0987-eng | +1/-156 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `google/ui-foundation` | `1bcbf97f66` | 2026-11-26 | qurankream0987-eng | +5/-166 | 4 | 2 | UNIQUE | Unique files not in integration; review before any action. |
| `google/universal-smart-card-engine` | `4db5d5634c` | 2026-12-06 | Jassim Build Agent | +0/-101 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `main` | `b1b20e513e` | 2026-10-26 | DINAR Export | +0/-903 | 0 | 0 | MAIN | Single sanitized export commit (2026-10-26); root of all history; never advanced. Keep untouched until an owner-approved promotion. |
| `qoder/04-sc02` | `f0a3c77fc1` | 2026-10-27 | qurankream0987-eng | +0/-879 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/05-sc06` | `56138dc97f` | 2026-10-27 | qurankream0987-eng | +0/-874 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/06-general-specs` | `6335603bfb` | 2026-10-28 | qurankream0987-eng | +0/-871 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/07-stock` | `a80bbe32fd` | 2026-10-28 | qurankream0987-eng | +3/-874 | 0 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `qoder/08-integration` | `5dda1466cc` | 2026-10-28 | qurankream0987-eng | +0/-860 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/09-launch-gates` | `5a00500522` | 2026-10-28 | qurankream0987-eng | +2/-860 | 2 | 1 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/10-security-deps` | `2b0649066a` | 2026-10-28 | qurankream0987-eng | +0/-854 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/11-wave01-security-close` | `772cda7193` | 2026-10-28 | qurankream0987-eng | +0/-851 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/12-wave02-card-reliability` | `2da7f9721c` | 2026-10-28 | qurankream0987-eng | +0/-845 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/12-wave02-red-evidence` | `92aeb0c285` | 2026-10-28 | qoder | +1/-850 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `qoder/13-wave03-card-envelope` | `c6e45942cf` | 2026-10-29 | qurankream0987-eng | +0/-834 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/14-w02u3-canonical-reliability` | `6687df2d03` | 2026-11-01 | qurankream0987-eng | +0/-773 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/15-d3a-native-business` | `939930d103` | 2026-11-01 | qurankream0987-eng | +13/-793 | 3 | 1 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/17-unified-integration-candidate` | `4e60a56e3d` | 2026-11-01 | qurankream0987-eng | +41/-790 | 25 | 10 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/17-whop-platforms` | `beb5fadbad` | 2026-11-13 | qurankream0987-eng | +0/-650 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/a01-baseline-audit` | `f107dd3298` | 2026-11-02 | qurankream0987-eng | +5/-692 | 5 | 1 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/a02-d4-d5-security` | `8f9f6ad230` | 2026-11-02 | qurankream0987-eng | +5/-692 | 5 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `qoder/closure-12-executing-recovery` | `2e0cca1345` | 2026-11-02 | Qoder Agent | +3/-685 | 0 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `qoder/d12-replit-integration` | `5d9bca1305` | 2026-11-03 | qurankream0987-eng | +0/-680 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/parallel-w07-w12-ultra` | `af89cb340b` | 2026-11-01 | qurankream0987-eng | +20/-830 | 7 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `qoder/temp-principal-sixwave-closure` | `44dfbf639f` | 2026-11-04 | qurankream0987-eng | +16/-560 | 7 | 7 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/wave01-d1-d3-closure` | `adf5a5f86e` | 2026-11-03 | qurankream0987-eng | +0/-673 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/wave02-d4-d6-closure` | `845b0a48cf` | 2026-11-03 | qurankream0987-eng | +0/-666 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/wave03-d7-d9-closure` | `c1e0a010c5` | 2026-11-03 | qurankream0987-eng | +0/-660 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/wave04-d10-d12-closure` | `fd8215e8af` | 2026-11-03 | qurankream0987-eng | +0/-648 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/wave05-d13-d15-closure` | `0f50dc65bb` | 2026-11-03 | qurankream0987-eng | +0/-652 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `qoder/wave06-d16-d17-closure` | `891c37d6a9` | 2026-11-03 | qurankream0987-eng | +23/-675 | 16 | 10 | UNIQUE | Unique files not in integration; review before any action. |
| `qoder/wave06b-d16-d17-closure` | `d341917ec4` | 2026-11-03 | qurankream0987-eng | +14/-675 | 10 | 8 | UNIQUE | Unique files not in integration; review before any action. |
| `recovery/dinar-railway-hobby` | `acc7c6785f` | 2026-11-09 | Replit Agent | +0/-450 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `release/jassimai-1.0` | `0d781aab2c` | 2026-12-07 | Jassim Build Agent | +0/-28 | 0 | 0 | RELEASE | Google G-00..G-02. 28 commits behind integration. Keep; fast-forward only after approval. |
| `replit/d16-legal-privacy-compliance` | `c196a9bf89` | 2026-11-02 | qurankream0987-eng | +1/-680 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
| `replit/dinar-next-complete-development` | `11d7fbe332` | 2026-11-03 | qurankream0987-eng | +0/-675 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/dinar-next-six-wave-unification` | `ebdd2d7a68` | 2026-11-04 | qurankream0987-eng | +0/-560 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/dinar-pre-staging-hardening-post-review-microfix` | `066bc7faa7` | 2026-11-08 | qurankream0987-eng | +0/-452 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/dinar-pre-staging-hardening-review-noreply` | `ff09f6bb54` | 2026-11-08 | qurankream0987-eng | +0/-453 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/jassimai-codex-continuation` | `e04b1aafe2` | 2026-11-13 | qurankream0987-eng | +0/-307 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/jassimai-model-continuity-stabilization` | `4d1cec0acc` | 2026-11-14 | qurankream0987-eng | +0/-235 | 0 | 0 | MERGED | Fully contained in integration. Archive candidate (tag first) after approval. |
| `replit/railway-complete-infrastructure-readiness` | `21e8562a1b` | 2026-11-03 | qurankream0987-eng | +6/-675 | 6 | 16 | UNIQUE | Unique files not in integration; review before any action. |
| `replit/railway-integrations-readiness` | `75d5937088` | 2026-11-03 | qurankream0987-eng | +3/-675 | 3 | 1 | UNIQUE | Unique files not in integration; review before any action. |
| `replit/wave03-intent-integration` | `76a7e40311` | 2026-11-03 | qurankream0987-eng | +2/-655 | 1 | 0 | CONTENT-PRESENT | Not an ancestor, but every added file exists in integration (re-landed). Diff content, then archive. |
