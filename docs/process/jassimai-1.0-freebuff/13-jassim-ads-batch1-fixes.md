# Jassim Ads — Batch 1 fixes (D1–D8), evidence matrix

Branch: `freebuff/jassimai-1.0-build`, baseline `9a2cae78`.
Scope: D1–D8 only. No migration, no database change, no payment, no production change.

## What changed

| ID | Previous defect | Actual code change | Files |
| --- | --- | --- | --- |
| D1 | The Drizzle schema and migration `0089` disagreed: the schema refused `TOP_BAR` on `listing_promotions` and `store_promotions` while the database accepted it. | The two CHECKs now list the same values as `0089`. The migration is not edited. | `lib/db/src/schema/index.ts` |
| D2 | A store could be sold `TOP_BAR`, because `0089` widened `subject_kinds` and `store_promotions` to accept it. | One owner rule in one pure module: `TOP_BAR` sells listings only, `HERO`/`SIDEBAR` sell both. The conversational quote, the paid catalog, the default slot and the store serving read (`servingStoreItems`, `storeEngagement`) all read it, so a legacy `STORE`+`TOP_BAR` row is not sold, not shown and not clickable. A catalog row that claims more is still refused. The dev seed already sold `TOP_BAR` to listings only. | `artifacts/api-server/src/lib/ads/placement-policy.ts` (new), `lib/ads/conversational-campaign.ts`, `lib/promotion-campaigns.ts`, `ai/task-session/ads-campaign-service.ts` |
| D3 | The conversation used one word list for campaign lifecycle and review, and implied a review existed. | The draft/preparation state is now its own type with three values, and the six stored campaign statuses are named separately. The review lifecycle stays in `moderation.ts` and is documented as not persisted. | `lib/ads/conversational-campaign.ts`, `ai/task-session/ads-campaign-turn.ts` |
| D4 | A missing or short wallet blocked the non-financial review step. | `prepare` and `approve` walk the review stages whenever the campaign is priced. The campaign stays `AWAITING_PAYMENT_INTEGRATION`, never `ACTIVE`, and no financial action is offered. | `ai/task-session/ads-campaign-turn.ts` |
| D5 | A `DAY` row won over an exact `PERIOD` row for the same placement. | An exact `PERIOD` cell is chosen first; the `DAY` row is the fallback. Two active cells for one placement and duration are refused as `PRICING_AMBIGUOUS`: the server never takes the first row the database returns, and an unavailable exact cell is not replaced by the `DAY` row. | `lib/ads/conversational-campaign.ts` |
| D6 | A `PAUSED` campaign was listed and counted as active. | Active means a placement is `ACTIVE` now. `PAUSED` is not active and is not offered as the stop target. | `lib/ads/conversational-campaign.ts`, `ai/task-session/ads-campaign-service.ts` |
| D7 | A stop confirmation never expired and was not bound to its conversation; two confirmations could both stop; store placements were not stopped. | A new bound record: conversation id, campaign id, and a 10-minute TTL. An older confirmation is reported as expired, and a record without a conversation id is refused. The stop consumes the confirmation it authorizes: a replay is refused as used, and a stop that changed nothing consumes nothing. The confirmation is claimed in one conditional database update before any row changes, so two simultaneous confirmations cannot both stop. Store placements of the same campaign are stopped in the same turn by one conditional statement that names the seller, the campaign, the market and the live status; a failure to stop store placements is reported and does not hide the listing result. | `ai/task-session/ads-stop-confirmation.ts` (new), `ai/task-session/ads-campaign-service.ts`, `lib/promotion-campaigns.ts` |
| D8 | The Ads modules had no caller. | The payment contract is wired into the seller card and the conversation text. Moderation, invalid-click protection and reporting stay deferred, with the exact missing dependency named below. | `ai/task-session/ads-campaign-turn.ts`, `ai/task-session/ads-campaign-service.ts` |

## D1 and D2 are different

- D1 is a database/schema drift fix: the Drizzle schema and migration `0089` now list the same values. No rule about who may buy `TOP_BAR` is added here; the database still accepts `STORE` + `TOP_BAR`.
- D2 is an application rule: `TOP_BAR` is sold to listings only. It is read by the quote, the catalog, the default slot, the store serving read and the store click. The database still accepts a store row on `TOP_BAR`; only a direct SQL write can create one.

## Tests executed

Pure unit tests only (no database, no HTTP, no payment). Command:

```
cd artifacts/api-server
node --test test/ads-conversational-campaign.test.ts test/ads-campaign-turn.test.ts \
  test/ads-schema-placement.test.ts test/ads-stop-confirmation.test.ts \
  test/ads-module-wiring.test.ts test/ads-workflow.test.ts \
  test/ads-payment-contract.test.ts test/ads-creative-validation.test.ts
```

Result: 101 tests, 101 pass, 0 fail.

Isolated database/HTTP tests (new, owner-authorized, disposable PostgreSQL 17.7 on 127.0.0.1:55432, database `dinar_test_adsstop`, 89 migrations applied, development seed). Command:

```
cd artifacts/api-server
NODE_ENV=development BDINAR_TEST_DATABASE=development BDINAR_DISPOSABLE_ACCEPTANCE_DB=1 \
  BDINAR_DISPOSABLE_TEST_DATABASE=1 BDINAR_PROMOTIONS_ENABLED=true DINAR_JASSIM_ADS=true \
  DINAR_JASSIM_ADS_PAYMENTS=true BDINAR_BLOCK_MODEL_CALLS=1 \
  node test/run.mjs jassim-ads-stop-concurrency.test
```

Result: 3 tests, 3 pass, 0 fail. Suite: `jassim-ads-stop-concurrency.test.ts`.

- `STOP-RACE-01`: six simultaneous confirmations stopped the campaign exactly once; five were reported as already used; the placement is `CANCELLED` once.
- `STOP-STORE-01`: a store campaign stopped its own placement; a stranger's placement did not move.
- `STOP-NOP-01`: a stop that changed nothing reported "nothing changed" and a second confirmation still ran (claim released).

New regression tests: `ADS-CQ-20` (D5), `ADS-CQ-21` (D2), `ADS-CQ-22` (D3), `ADS-CQ-23` (D6),
`ADS-CQ-24..26` (D5 duplicates, unavailable cell, day fallback), `ADS-CQ-27` (D2 serving rule),
`ADS-TASK-09` (D4), `ADS-STOP-01..07` (D7), `ADS-STOP-08..13` (D7 consumption, replay, binding,
failure, expiry), `SCHEMA-0089` (D1), `ADS-WIRE-01..04` (D8), `ADS-WIRE-05..06` (D2 serving, D7 use).

## Verified and not verified

Verified:

- The schema value lists equal the `0089` value lists for the seven constraints the migration replaces (text comparison of both files).
- A store campaign on `TOP_BAR` is refused, even when the catalog row claims `STORE`.
- An exact `PERIOD` price is used over a `DAY` price for the same placement.
- The review steps run without a wallet; the campaign state stays `AWAITING_PAYMENT_INTEGRATION`.
- A `PAUSED` campaign is not active.
- A stop confirmation from another conversation, older than the TTL, or without a conversation id changes nothing.
- The payment card is built from `payment-contract.ts` and claims no charge.

Not verified in this batch (still):

- No production database was used; the DB tests ran on a disposable local cluster only.
- The schema/migration comparison is a text comparison, not a `drizzle-kit generate` diff.
- The store-stop failure path (a thrown store stop) was not forced at runtime; it is code-verified only.
- No browser journey was run.

Verified in the isolated DB/HTTP run:

- Six simultaneous confirmations stopped the campaign exactly once.
- A store campaign stopped only its own placement; no stranger placement moved.
- A stop that changed nothing released the claim and reported nothing stopped.
- `0089` was applied in the disposable cluster; the schema value lists equal the migration value lists.

## Remaining blockers (need a future migration or a later batch)

- `TOP_BAR` for stores is refused in the application only: the sale, the store serving read and the store click. The database still accepts the row, because tightening the CHECK needs a new migration; only a direct SQL write can create it. Proposed: a `0090`-class migration that removes `TOP_BAR` from `store_promotions.placement_snapshot` and from `subject_kinds` for stores.
- Review decisions (moderation) need a stored record: a decisions table with reviewer, reason and version. Without it no review state may be shown as saved.
- Invalid clicks need a stored click event with a daily cap. `store_promotion_events` and `promotion_attributions` have no `CLICK` type.
- Campaign reporting needs per-day rows in the market's time zone; the conversation has no such read yet.
- Campaign versioning and `PATCH` with `If-Match`, and the atomic daily click cap, remain in Batch 2 and are blocked by the same migration decision.

## Status

Batch 1 remains NOT ACCEPTED / NOT CLOSED. The owner accepted the D7 atomic design in principle and authorized the isolated DB/HTTP evidence above. No migration was applied to any shared database. No commit, push, merge or deploy was made.
