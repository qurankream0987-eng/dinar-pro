# Jassim Ads — unified completion report (2026-12-16)

Branch `claude/jassim-ads-unified-completion-2026-12-16`, started from the Phase 1 baseline
`claude/jassim-ads-phase1-integration` @ `88a081903f181440336c71178f2a83d8182bc6e4`.
Nothing was merged, deployed or run against a shared database. Every database command ran on a
disposable PostgreSQL 18.7 on 127.0.0.1:55432 inside the build machine. No real payment provider was
configured and no real money moved: the ad wallet runs in sandbox only. Jassim Connect is not
imported, wrapped or depended on anywhere in this work.

## Commits

| Commit | Slice | Content |
|---|---|---|
| c78bdcd | 1 | Listing references resolved on the server («المنتج الذي نشرته قبل يومين», «الأخير», «الأسبوع الماضي», «هذا المنتج», «نفس المنتج السابق»); migration 0100 `offers.published_at` |
| 480e248 | 2 | Product Boost is its own placement (never FEATURED, never the sidebar); migration 0101 |
| d26b42d | 3 | Sandbox ad wallet pays a campaign once after the seller's «موافق»; authorisation ≠ creative approval |
| 5275dd5 | 4 | Configurable season registry; one sponsor per category (concurrency-safe); shelf placement persisted |
| 444a3cc | 5 | Campaign linked to its conversation (migration 0102); hide/restore the card without touching the campaign; renewal; stop picks this conversation's campaign |
| 45c60c9 | 6 | Per-click campaigns (contextual card 0.12, Sponsored Search 0.10) reserved from the wallet as a daily budget; invalid-traffic verdict before any charge; welcome-card click gap closed |
| 6cff5e6 | 7 | Paid subscribers see no ads on any serving path; frequency cap; viewer switch honoured in search and recommendations; store clicks scoped to market and placement |

## Migrations (additive only, numbered after 0099)

- `0100_offer_published_at` — nullable column, first-publication trigger, partial index. No row rewritten.
- `0101_product_boost_placement` — adds the pair (PRODUCT_BOOST, PRODUCT_BOOST) to the product/placement check; the legacy pair stays valid.
- `0102_promotion_campaign_conversation` — nullable `promotion_campaigns.conversation_id` and a partial index.

Each is registered in `drizzle/release-manifest.json`, `REVIEWED_PENDING_MIGRATIONS`, the reviewed-journal
test and the readiness head tag.

Rehearsals, both with the release migrator (`lib/db/scripts/migrate-release.mjs`, target `disposable`):

1. **Fresh database** `dinar_test_local_rehearsal_fresh`: `appliedBefore 0`, `applied 103`, `status MIGRATED`; both new columns present.
2. **Acceptance-like database** `dinar_test_local_rehearsal_acc`: baseline migrations 0000–0099 applied from commit 88a0819, then data written the old way (a published listing, a draft, a legacy Product Boost row on FEATURED, a sidebar product, a campaign). Before the upgrade the database refused a (PRODUCT_BOOST, PRODUCT_BOOST) product. Upgrade: `appliedBefore 100`, `pending 0100–0102`, `applied 3`, `status MIGRATED`. After it: the same row counts, `published_at` NULL on old rows (no rewrite), `conversation_id` NULL, the legacy pair still loads, the new pair is accepted, (PRODUCT_BOOST, SIDEBAR) is still refused, publishing the draft stamps `published_at`. A second run: `applied 0`, `status CURRENT`.

## Commands and outcomes (final state, commit 6cff5e6)

| Check | Command | Result |
|---|---|---|
| Typecheck, all packages | `pnpm run typecheck` | exit 0 (scripts, mockup-sandbox, dinar, api-server) |
| Web build | `pnpm --filter @workspace/dinar run build` | exit 0 (chunk-size warning only) |
| API build | `pnpm --filter @workspace/api-server run build` | exit 0 |
| Regression, 42 suites, one fresh disposable database each | `test/isolation/local-suite.sh <suite>.test` | 42/42 exit 0 — 373 tests, 372 pass, 0 fail, 1 skipped (live TLS check in development-tls, skipped by design and not counted as passing) |
| Browser suites (batch1-ads-browser-journey, jassim-ads-plan-browser-journey, welcome-ads-browser) | GitHub Actions `claude-jassim-ads-browser` on this branch (run 49670779449, commit cdf1a1a, Chromium, disposable PostgreSQL 18, outbound=0) | batch1-ads-browser-journey 1/1 pass (390 and 1440 px, RTL); jassim-ads-plan-browser-journey 1/1 pass (mobile and desktop); welcome-ads-browser 0 pass, 3 skipped by design since the baseline (owner removed ads from the empty start screen on 2026-12-13), not counted |

Baseline before any change: 32 suites, 281 tests, 281 pass.

New suites (all in the 42): ads-listing-reference 15/15, jassim-ads-reference-scenarios 7/7,
product-boost-placement 7/7, jassim-ads-wallet 7/7, jassim-ads-season-category 8/8,
jassim-ads-card-continuity 8/8, jassim-ads-cpc-wallet 9/9, ads-audience-serving 7/7.

## Acceptance scenarios

| Scenario | Status | Evidence |
|---|---|---|
| A previously published product, no re-entry | VERIFIED | REF-01, REF-DB-02 |
| B several products | VERIFIED | REF-04, REF-DB-03 |
| C ambiguous reference asks, never guesses | VERIFIED | REF-05, REF-DB-04, CE-07 |
| D store | PARTIAL | Store campaigns, serving and clicks verified (jassim-ads-campaigns); a store campaign is not paid from the ad wallet in the conversation |
| E category sponsorship, one sponsor | VERIFIED | SC-05, SC-06, SC-07 |
| F seasonal | VERIFIED | SC-01..04, SC-08 (lunar-calendar season dates in the default registry are approximate) |
| G GO_SELL | PARTIAL | Aggregated demand and privacy threshold verified (ads-go-sell, jassim-go-sell); wallet payment for GO_SELL not tested |
| H editing | PARTIAL | Renewal with nothing re-entered (CE-06, CE-08); a live campaign's window cannot be stretched in place (database rule), and raising a live click budget is not implemented |
| I hide/restore card | VERIFIED | CE-03, CE-04, CE-05 |
| J financial (sandbox) | VERIFIED | W-01..07, CP-03..08 |
| K paid subscribers see no ads | VERIFIED | AU-01..05 — see the owner decision below |
| L organic separation | VERIFIED | organic-ads-separation, PB-03, AU-03, AU-04 |

## Requirements

| Requirement | Status |
|---|---|
| Ads inside the unified conversation, no separate app | VERIFIED |
| Server-side reference resolution with ownership | VERIFIED |
| Progressive flow, one question at a time, Smart Cards | VERIFIED (API level); browser: the Phase 1 ads-plan and BATCH1 journeys pass, new slice behaviour has no browser test |
| Catalog prices as specified | VERIFIED (catalog suites, CP-02, CP-09, PB-01) |
| Product Boost separate type | VERIFIED |
| Store Boost route and auth | PARTIAL — click route now scoped to market and placement; no wallet payment |
| Sponsored Search 0.10/click, min 1/day | VERIFIED (quote and reserve); serving of a SEARCH-placement campaign in search results not separately tested |
| Contextual card 0.12/click, min 2/day, end to end | VERIFIED (CP-02..08) |
| Merchant authorisation ≠ creative approval | VERIFIED (W-06, CP-04) |
| Lifecycle, idempotency, concurrency, audit | VERIFIED for wallet, category exclusivity, stop; extend-in-place PARTIAL |
| Paid subscribers see no ads | VERIFIED |
| Frequency caps | VERIFIED for listing campaigns (AU-07); store cards are not capped |
| Invalid traffic never charged | VERIFIED (CP-05, CP-06, ads-ivt-click) |
| Independent ad wallet and ledger, sandbox, provider abstraction | VERIFIED; no live provider (by instruction) |
| Store-click invalid-traffic check | PARTIAL — store clicks are never charged and are deduplicated per viewer per day, but are not run through the click store (its table requires a listing) |
| Reporting on a real data path | PARTIAL — campaign results read recorded events; `aggregateCampaignReport` has no caller |
| Daily pacing | PARTIAL — clicks over the daily cap are not charged, but display serving does not stop at the cap |
| Refund on stop | VERIFIED for click budgets (unused part returned); a fixed-price campaign stopped early is not refunded |
| Arabic/RTL and English, mobile and desktop | VERIFIED in a browser for the BATCH1 journey (RTL, 390 and 1440 px) and the ads-plan journey (mobile and desktop); the new slice 1–7 behaviour is verified at API level only |

## Owner decision (confirmed 2026-12-16)

`lib/ads/ad-preferences.ts` records an owner decision of 2026-12-13: a subscriber is not hidden from
every ad automatically. The 2026-12-16 completion spec says paid subscribers see no ads. This branch
implements the newer spec (any live paid plan in the market: Go, Pro, or verified Business).

The owner confirmed on 2026-12-16 (02:05 Asia/Riyadh) that the newer rule stands: paid subscribers
see no ads at all. The 2026-12-13 note is superseded by this decision.

## How to review

```sh
git fetch origin claude/jassim-ads-unified-completion-2026-12-16
git diff 88a081903f181440336c71178f2a83d8182bc6e4..origin/claude/jassim-ads-unified-completion-2026-12-16 --stat
# one suite on a loopback disposable server:
DINAR_LOCAL_PG=postgres://postgres@127.0.0.1:<port> artifacts/api-server/test/isolation/local-suite.sh ads-audience-serving.test BDINAR_PROMOTIONS_ENABLED=true BDINAR_TEST_DATABASE=development
```

## Browser evidence

The cloud build machine blocks the Playwright browser download, so the three browser suites ran in
GitHub Actions on this branch only (`.github/workflows/claude-jassim-ads-browser.yml`, push-triggered
for this branch, same runner script and net guard as local runs). Run 49670779449 passed; screenshots
are in its `jassim-ads-browser-evidence` artifact (kept 14 days).
