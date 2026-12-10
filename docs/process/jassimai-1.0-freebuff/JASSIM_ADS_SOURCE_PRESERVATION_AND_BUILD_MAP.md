# Jassim Ads — Source Preservation and Build Map

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Base inspected | `origin/release/jassimai-1.0` `0d781aab` |
| Method | `git ls-tree`, `git log`, `git diff --name-status`, `git grep` on the real repository. Read-only. |
| Status | Inventory complete for the Ads branches that exist. No Ads code was deleted or changed. |

Owner decision recorded here: Jassim Ads is in FreeBuff's implementation scope as a **technical product**. Live payments, charging, collection, subscriptions and financial operations stay with Claude and are **not** activated.

---

## 1. What already exists on the release line

Everything below is on `0d781aab` today. It is the base for the Ads product. It is not a greenfield build.

| Area | File | Lines | What it does |
|---|---|---|---|
| Placement catalog and pricing | `lib/api-server/src/lib/promotions.ts` | — | Products per market and currency, versions, audit |
| Campaign lifecycle | `artifacts/api-server/src/lib/promotion-campaigns.ts` | 951 | Multi-placement campaign, quote, confirm, per-placement window, capacity, disputes |
| Campaign payment state | `artifacts/api-server/src/lib/promotion-payments.ts` | 367 | Provider-neutral payment record; simulation and live modes separated |
| Billing | `artifacts/api-server/src/lib/promotion-billing.ts` | 85 | Amount source of truth |
| Serving policy | `artifacts/api-server/src/lib/promotion-policy.ts` | 113 | Which payment mode and status may serve; placement allowlist |
| Delivery and attribution | `artifacts/api-server/src/lib/promotion-attribution.ts` | 314 | Impressions and engagements, HMAC viewer key, never an identity |
| Sponsored welcome | `artifacts/api-server/src/lib/welcome-ads.ts` | 336 | Welcome placements, dismissal, caps |
| Ads in conversation | `artifacts/api-server/src/ai/promotion-turn.ts` | 38,391 bytes | Seller campaign builder and promotion surface in chat |
| Ads assistant | `artifacts/api-server/src/ai/ads-assistant-turn.ts` | 10,257 bytes | Conversational marketing guidance |
| Go Sell for Me | `artifacts/api-server/src/ai/jassim-go-sell-engine.ts` | — | Google's engine, merged |
| Placement API | `artifacts/api-server/src/routes/promotions.ts` | — | Product list, quote, confirm, campaign list and detail, actions, placements, admin patch |
| Placement and demand API | `artifacts/api-server/src/routes/advertising.ts` | 89 | `/ads/placements`, engagement, `/ai/welcome-sponsored`, demand requests, demand reach |
| Seller builder UI | `artifacts/dinar/src/features/ai/CampaignBuilder.tsx`, `PromotionSurface.tsx`, `promotion-types.ts` | — | Conversational campaign creation and preview |
| Admin placements | `artifacts/dinar/src/pages/admin/AdminAdPlacements.tsx` | 129 | Placement catalog per market; add version; enable/disable |
| Admin promotions | `artifacts/dinar/src/pages/admin/AdminPromotions.tsx` | — | Promotion administration |
| Schema | `lib/db/src/schema/advertising.ts` | 86 | Welcome exposures, buyer demand, demand match notices |
| Campaign schema | `lib/db/src/schema/promotions.ts` and 0084 tables | — | `promotion_products`, `promotion_campaigns`, `listing_promotions`, `store_promotions`, `store_promotion_events` |
| Migration | `lib/db/drizzle/0084_ad_placement_campaigns.sql` | — | Additive; HERO/SIDEBAR, per-day pricing, capacity, subjects |
| Tests | `jassim-ads-campaigns` (508), `jassim-ads-phase1` (169), `jassim-ads-phase2` (341), `jassim-ads-plan` (216), `jassim-ads-plan-browser-journey` (154), `promotion-provider-neutral` (179), `promotion-intent` (57), `welcome-ads-browser` (200), `advertising-acceptance` (263) | 2,087 | Deterministic; no live money |

Test names on the release line (verified): CMP-01 catalog, CMP-02 quote, CMP-03 per-market price, CMP-04 confirm, CMP-05 one payment, CMP-06 wrong amount, CMP-07 partial placement failure, CMP-08 listing removed, CMP-09 capacity, CMP-10 store promotion, CMP-11 services, TGT-01..05 targeting, GSFM-01/02 Go Sell, IMG-01 photo required, CTX-01 sidebar context.

---

## 2. Ads branches and their state

All counts are `git diff --name-only origin/release/jassimai-1.0...<branch>`.

| Branch | Head | Merged into release | Files | Decision |
|---|---|---|---|---|
| `claude/jassim-ads-phase1` | `ca942a87` | yes | — | Already in the base. Do not re-apply. |
| `claude/jassim-ads-phase2` | `07d9e09c` | yes | — | Already in the base. |
| `claude/jassim-ads-simplified` | `499dcd55` | yes | — | Already in the base. |
| `claude/jassim-ads-closure` | `030c2675` | yes | — | Already in the base. |
| `claude/jassimai-ads-connect-closure` | `ddfa15d8` | yes | — | Already in the base. Connect part stays frozen. |
| `claude/jassim-ads-audit` | `4f1cd569` | **no** (5 commits ahead) | 10, +424 | **Keep as reference.** Docs only: `STUDY-AR.md`, `DESIGN-SCOPE-AR.md`, `PHASE2-WHOP-REVIEW-AR.md`, `REPORT.md`, owner design image, screenshots, TAP results. Harvest the requirements; do not merge the images. |
| `claude/jassim-smart-ads` | `508a7fd7` | **no** (5 ahead) | 17, +526/−12 | **Harvest carefully.** Adds ad interest personalisation, a settings screen, welcome-ads changes, `0078_ad_personalization.sql`. That migration number is **taken** on the release line by `0078_arab_market_technical_readiness`. Re-express the DDL as a new additive migration. Never renumber history. |
| `google/jassim-ads-go-sell-engine` | `840a6b51` | **no** (1 ahead) | 6, +322 | **Mostly already merged.** `external-ads-contract.ts`, `jassim-go-sell-engine.ts`, its test and the study doc are on the release line. Only `JassimGoSellCard.tsx` differs (4 lines). Diff it, then take or drop that one hunk. |
| `claude/jassim-ads-phase2-evidence` | `5a68d568` | **no** (1 ahead) | 11, +2,257 | **Keep as evidence.** Includes `02-migration-0080.sql`, rehearsal output, truth table, rollback `04-rollback-0080.sql`. Reuse the truth-table and rollback pattern for the new Ads migrations. |
| `claude/jassim-ads-phase2-rollback-l1` | `0ddc28da` | **no** (1 ahead) | 8, +46/−9 | **Keep as rollback reference.** Prepared Production rollback with `0080_promotion_whop_direct.sql`. Not to be applied. |

Branches are preserved as-is. Nothing was reset, rewritten or deleted.

---

## 3. Gap analysis against the owner's Ads scope

| Owner requirement | State on release | Verdict |
|---|---|---|
| Advertiser onboarding | No `advertiser` concept found by `git grep -il advertiser` in `api-server/src`, `dinar/src`, `db/src` | **BUILD NEW** (a role and a profile on top of the existing seller and business profile — not a second account system) |
| Advertiser dashboard | No seller-facing ads page; the flow is conversational (`CampaignBuilder`) | **BUILD NEW** page; **REUSE** the existing campaign APIs |
| Campaign creation and management | `promotion-campaigns.ts`, `/promotions` routes, CMP-01..CMP-11 | **REUSE** |
| Creative creation, preview, validation | No creative module found (`git grep -il creative` → none) | **BUILD NEW**, pure validation first |
| Placements and delivery | `promotion_products`, `promotion-policy`, `promotion-attribution`, welcome ads | **REUSE** |
| Campaign lifecycle and moderation | Lifecycle states and per-placement flags exist; no ad moderation queue found | **COMPLETE**: add a moderation state and an admin queue that reads existing campaign rows |
| Impressions, clicks, reporting, analytics | Events and HMAC viewer keys exist; no reporting endpoint | **COMPLETE**: read-only aggregates over existing event tables |
| Admin advertising management | `AdminAdPlacements`, `AdminPromotions`, `/admin/commercial-products` | **REUSE, extend** with moderation and reporting views |
| Fraud and invalid traffic | No IVT module found | **BUILD NEW**, deterministic rules first (rate, duplicate viewer key, impossible click timing) |
| Wallet interfaces, budget controls, ledger architecture | Payment state and simulation exist; `deal-payments` has wallet-adjacent code owned by Claude's financial phase | **BUILD INTERFACES ONLY** — typed budget and ledger contracts, no charge, no capture, no provider call |
| Commercial prices and policies | Existing pricing is per market and per version in the DB, never hard-coded | **Preserve.** No new price, refund term or policy is invented in code or docs. |

Rules for every new piece above: one campaign engine (existing), one billing source (existing), one attribution path (existing), one ledger (existing action ledger). No second advertising system.

---

## 4. Build order for Ads

| Step | Work | New files | Schema |
|---|---|---|---|
| A0 | Advertiser identity on the existing account and business profile | service + route read/write | one additive table |
| A1 | Creative validation (lengths, allowed characters, URL host, image rules, prohibited claims list kept empty until the owner supplies policy) | `lib/ads/creative-validation.ts` | none |
| A2 | Campaign moderation states and admin queue | state machine + admin route | additive columns |
| A3 | Reporting aggregates (impressions, clicks, CTR, spend-free) | read service + route | indexes only |
| A4 | Invalid traffic rules | `lib/ads/traffic-integrity.ts` | none |
| A5 | Budget and wallet **interfaces** with no activation | typed contracts, fail-closed | additive tables |
| A6 | Advertiser dashboard UI | one page + components | none |

Every step is gated, additive and reversible. No step calls a payment provider. `DINAR_JASSIM_ADS_PAYMENTS` stays off in every environment under FreeBuff's control.

---

## 5. Migration statement for Ads

- The journal on `0d781aab` has 89 entries. The last entry is `0088_contact_first_readiness`. Evidence: `meta/_journal.json` parsed from the release tree.
- **Next free number is `0089`.** This is a fact about the journal, not an approval to use it.
- The Ads DDL will be prepared as an additive file, applied to a fresh PostgreSQL 16 and 18 database, diffed, and rolled back with a paired rollback file. It is proposed as `0091_ads_advertiser_creative_moderation.sql` only after `0089` and `0090` are accepted, because `0089` (catalog intake OCR) and `0090` (push tokens) come first in the delivery order.
- `claude/jassim-smart-ads` proposes `0078_ad_personalization.sql`. That number is occupied. Its content will be re-expressed against the then-current tip.
- Never renumber, never edit an applied migration, never `DROP`.

---

## 6. What is frozen

- **Jassim Connect**: no development, no activation, no integration into the conversation, no acceptance run. Code and docs stay untouched.
- **Payments, charging, collection, refunds, subscriptions, settlements**: Claude's phase. FreeBuff writes types and tests only.
- **Production and `main`**: not touched.
