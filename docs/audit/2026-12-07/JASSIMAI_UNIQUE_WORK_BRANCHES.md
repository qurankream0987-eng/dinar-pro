# JassimAI — Branches with unique work (for the owner's preservation decision)

Evidence: `git fetch` of 2026-12-07 against the baseline `33f49266c64173685b25fa11f60b9df98c99cafe`. "Unique files" means files the branch **added** that do not exist in the baseline. Changes the branch made to shared files are not counted here.

**Correction.** Earlier reports said "25". The exact count is **22**. The figure of 25 wrongly counted `main`, `release/jassimai-1.0` and the baseline itself, which are not candidates.

A second group of **23 branches** have no unique *files* but carry *file versions* that never existed in the baseline (Google UI-01–UI-15 polish and old Qoder/Replit edits). They are listed at the end.

**Preservation methods:**
- **TAG**: annotated `archive/<name>` tag on the exact SHA. Immutable; keeps full history.
- **KEEP**: leave the branch as it is (active or deployed).
- **PORT LATER**: valuable for 1.0; integrate through a planned task branch.

Nothing is executed until the owner approves.

## A. Code with functional value

| # | Branch | Full SHA | Attribution (evidence) | Unique work | Useful? | Represented elsewhere? | Recommended |
|---|---|---|---|---|---|---|---|
| 1 | `freebuff/product-options` | `83041cc91a0091874fd7595198841d8de0ec84cf` | Free (branch name and handover docs; git author is the owner account) | Options 1c/1d: `ai/option-turn.ts`, `ai/options-draft.ts`, `ProductOptionsReviewCard.tsx`. PDF price list: `src/catalog/*` (pdf-intake, parse, ocr-port), `routes/catalog.ts`, **migration `0087_catalog_pdf_ocr`** | **Yes: 1.0 scope** (options); PDF deferred | Options build on Claude 1B (0086), which is in the baseline. PDF overlaps Claude's `catalog-import` (different design) | **KEEP** (active) + **PORT LATER** (options only, after Google clears shared files) |
| 2 | `freebuff/jassim-connect-universal` | `d9704676e3108c9c2fc03ac5a18b75c15a0bd96d` | Free | Self-contained `artifacts/connect-universal/` (112 files: discovery, commerce, adapters, docs, tests) | Deferred (live Connect) | No (the baseline's Connect engine is a different implementation) | TAG |
| 3 | `agent/commerce-build` | `c91f9127afed53a76fb3cb580c50f0aa57ea6622` | Jassim Build Agent = Google identity (same author as G-00–G-02) | `lib/store-checkout/*`, `routes/store-checkout.ts`, merchant-policy `payment-options.ts`, `StorePaymentPanels.tsx`, migration `0084_store_checkout_sessions` (number conflict) | Deferred (checkout) | Partly: merchant policies exist in the baseline (G-12) | TAG |
| 4 | `google/jassim-intelligent-commerce-payment-engine` | `0236e5086c4a1c9a770a16b361dc4411e01752f7` | Google (branch, commit style) | `ai/jassim-commerce-policy-brain.ts` and its test | Deferred (payments) | Partly (seller classification, merchant policies) | TAG |
| 5 | `claude/jassim-smart-ads` | `508a7fd7f9e870a2c30323c6915f203a604febcb` | Claude | `lib/ad-interests.ts`, `AdPersonalizationSettings.tsx`, migration `0078_ad_personalization` (**number conflict** with the baseline's `0078_arab_market_technical_readiness`) | Deferred (Ads) | No | TAG |
| 6 | `codex/11-c1-sql-search` | `f351f5d20d52d77b69bdcff66e2412796e53aa39` | Codex (branch, message style) | `marketplace-search-cursor.ts`, `c1-sql-search.test.ts`, C1 CI workflows, `0041_search_foundation`, `0045_c1_numeric_compat` | Low: the baseline has its own C1 (`0045_c1_sql_search`, `marketplace-search-index.ts`) | Superseded | TAG |
| 7 | `qoder/15-d3a-native-business` | `939930d1037387f39f1a2c64ac5b2ae61146b251` | Qoder | `0042_d3a_native_business.sql` (old numbering) | Low | The baseline has D1/D2 business (`0046`); D3a equivalence UNVERIFIED | TAG |
| 8 | `qoder/17-unified-integration-candidate` | `4e60a56e3d21defea4c2d580c35fd3b198e52b5e` | Qoder + Claude | Old-numbered wave 07–10 migrations (`0043`–`0046`), migration upgrade fixture test, W12.2 reports | Historical | Yes: renumbered as `0041`–`0044` in the baseline | TAG |
| 9 | `qoder/wave06-d16-d17-closure` | `891c37d6a904c4ba8809e4531040c63f030bed99` | Qoder | Old-numbered `0051`–`0055` (legal readiness, conversation memory), wave-06 reports | Historical | Largely, as `0051_d16_legal_readiness_incidents`, `0055_d16_incident_integrity` and personal memory | TAG |
| 10 | `qoder/wave06b-d16-d17-closure` | `d341917ec4a34ade3c1bdde8366a44dbbca9f35d` | Qoder | Same migrations as #9 plus the D16/D17 report | Historical | As #9 | TAG |
| 11 | `qoder/09-launch-gates` | `5a005005224cf5ac05f72c8328258dd061a9846b` | Qoder | `.github/workflows/qoder-security-audit.yml` (dependency audit, credential-pattern scan) | **Possibly useful** for the 1.0 security pass | No | TAG; consider porting the workflow later |

## B. Documentation and evidence only

| # | Branch | Full SHA | Attribution | Content | Recommended |
|---|---|---|---|---|---|
| 12 | `antigravity/qa-campaign` | `60b9f73d860dfd556293555b5e95dc35a9a21eef` | Antigravity + Claude review | `qa/`: mission, run-1 report, isolation proof, results | TAG |
| 13 | `claude/google-agent-brief` | `f21a68e0552eadf958df7ef947bd4d7eb47ec3a7` | Claude | Google UI mission briefs, ads design scope, owner design image | TAG |
| 14 | `claude/jassim-ads-audit` | `4f1cd569cdf0a41a4cb9157cbcb5e8a809b142a8` | Claude | Ads study, Whop review, screenshots | TAG |
| 15 | `claude/jassim-ads-phase2-evidence` | `5a68d5680f7312dfd4d1614c9144b6e845238110` | Claude | Ads phase-2 Production evidence, rollback SQL | TAG |
| 16 | `claude/06-w02-ultra` | `8f4662b8a8d0c1ebc90bec06cd17c89795d8a480` | Claude | W02 stage report | TAG |
| 17 | `docs/dinar-ai-integrations-staging-audit` | `5539e4ce20de4faf74b61c201fcf8e6069fd30de` | UNVERIFIED (owner account) | AI integrations capability, cost and provider comparison | TAG. **Useful input** for the OpenRouter/integration work |
| 18 | `google/ui-foundation` | `1bcbf97f66e8c4f95e203aa27b15dfbed0f0e668` | Google | `docs/google/FIREBASE_FCM_PREP.md`, `UI_AUDIT.md` | TAG. **Useful input** for Firebase |
| 19 | `qoder/a01-baseline-audit` | `f107dd32984cbdcb8e7dce3602ea26d99d9af9b5` | Qoder | A01 baseline audit report | TAG |
| 20 | `qoder/temp-principal-sixwave-closure` | `44dfbf639fda27d4b8de7908c0aea8df25ab50ef` | Qoder | Six-wave closure reports | TAG |
| 21 | `replit/railway-complete-infrastructure-readiness` | `21e8562a1b640ebcdd4a270146e7cf56c37f053b` | Replit (branch name) | 11 Railway docs: backup/restore, secrets matrix, runbook | TAG. **Useful input** for the restore test |
| 22 | `replit/railway-integrations-readiness` | `75d59370884d8799df860d35895f19d987e93d17` | Replit | Railway readiness summary | TAG |

## C. Branches whose file versions never landed (23; no unique files)

| Branch | Never-landed files | Assessment |
|---|---|---|
| `google/ui-04-chat-experience` | `InteractiveCircuitBg.tsx`, `WelcomeSponsored.tsx`, `Ai.tsx`, `AiChat.css` | Possible visual polish. **UI review U1** |
| `google/ui-05-chat-cards` | `AiChat.css`, `SmartStorePreview.tsx` | U1 |
| `google/ui-06-smart-store-card` | `SmartStoreCardView.tsx` | U1 |
| `google/ui-09-market-status-plans` | `WhopPayment.tsx` | Deferred surface |
| `google/ui-10-account-connect`, `google/connect-universal-any-site`, `google/connect-v2-upgrades` | `Connect.tsx` | Deferred surface (Connect) |
| `google/ui-15-universal-infinite-cards` | `LayeredStage.tsx`, `UniversalCardEngine.tsx`, `SmartStorePreview.tsx` | U1 (card engine; dev-only today) |
| `google/jassim-ads-go-sell-engine`, `google/jassim-universal-os-v1` | `JassimGoSellCard.tsx`, `LiveDeliveryTrackerCard.tsx`, `SmartStorePreview.tsx` | Deferred surfaces (ads, delivery) |
| `google/ui-01`, `-02`, `-03`, `-07`, `-08`, `-11` | `docs/ui-progress.md` only | Docs |
| `claude/fix-xss-test-locale` | `security-xss-acceptance.mjs` | Test fix. Check whether the baseline's test still needs it |
| `qoder/12-wave02-red-evidence`, `qoder/a02-d4-d5-security`, `qoder/parallel-w07-w12-ultra`, `replit/d16-legal-privacy-compliance`, `replit/wave03-intent-integration` | CI workflow and shared files on a base 650–850 commits old | Superseded |

Recommended: TAG all 23 before any future cleanup. Run the U1 UI review after Google's UI work is known.

## D. Keep live (not preservation candidates)
- `main`, `release/jassimai-1.0`, the baseline.
- `freebuff/product-options` (active).
- **`claude/jassim-connect-universal-engine` (Production deploys from it).**
