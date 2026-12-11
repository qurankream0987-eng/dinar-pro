# Jassim Ads — conversational layer, final evidence and limits

Branch: `freebuff/jassimai-1.0-build`. Code commit under test: `5cd4c31`. Only this note changed
after that commit. Nothing here is marked VERIFIED without a run that was actually made.

## 1. What is wired (reuse first)

| File | Job | Reuses |
| --- | --- | --- |
| `src/lib/ads/conversational-campaign.ts` | One draft over turns: type, subject, slot, days, products; quote, budget, state, servability, fingerprint, audit events | `promotion_products` rows read by the server; the existing `CampaignState` vocabulary |
| `src/lib/ads/payment-contract.ts` | Typed payment and wallet ports, provider-return verifier, payment card, test-only adapter | The existing provider/billing seam; no new financial engine |
| `src/ai/task-session/ads-conversation-intent.ts` | One deterministic reading of the seller's sentence into at most one choice | Arabic folding (`arabic-normalization.ts`), the slot and type lists |
| `src/ai/task-session/ads-campaign-service.ts` | Turn service: restore the stored task, apply the one change, read the catalog, quote, build the card, list/detail/stop | Task session engine, `promotion_products`, the existing promotion lifecycle (`changePromotion`) |
| `src/ai/task-session/ads-campaign-turn.ts` | Turn bridge: draft + quote → `ADS_CAMPAIGN` task events; restore from the stored snapshot; seller card view | `task-session.ts`, `task-session-store.ts` jsonb snapshot |
| `src/ai/conversation-runtime.ts` | One early gate: a sentence the Ads layer reads deterministically is answered by it, not by search or advice | Runtime routing, unchanged for every other sentence |
| `src/routes/ai.ts` | Stores and serves the Ads block: `payload.adsCampaign` beside `resultSetId`, surface token `PROMOTION` | Existing `SURFACE` block, `CardEnvelope` |
| `lib/api-zod`, `lib/api-spec/openapi.yaml` | The history response and the block schema carry `adsCampaign` and the `PROMOTION` surface token | Generated schema, one optional field |
| `lib/db/drizzle/0090_top_bar_placement.sql (renumbered from 0089 on integration: 0089 is push_tokens)` | Widens the placement and promotion-type checks so `TOP_BAR` / `TOP_BAR_AD` are legal rows | Existing constraints, widening only |
| `src/scripts/seed-dev-ad-catalog.ts` | Seeds the approved price cells as `promotion_products` rows (PERIOD rows, one per duration) | The catalog table, no price in code |

No second campaign engine, no second action system, no price literal, no new table.

### Placement mapping (read from the serving catalog, not invented)

| Conversational slot | Catalog placement | State |
| --- | --- | --- |
| `MAIN` (الرئيسي) | `HERO` | mapped |
| `SIDEBAR` (الجانبي) | `SIDEBAR` | mapped |
| `IN_CONVERSATION` (سياقي) | `SPONSORED_RECOMMENDATION` | mapped |
| `TOP_BAR` (فوق المحادثة) | `TOP_BAR` | **mapped**; listing subjects only; rows 3/3, 7/6, 14/10, 30/18 JOD |
| `BELOW_ANSWER` | — | not configured; `SLOT_NOT_CONFIGURED` with the open slots |

Approved HERO cells: 3/8, 7/15, 14/27 JOD. Every amount comes from a `promotion_products` row the
server reads. A missing row, an unapproved duration or a refused subject gives no amount.

### Routing guards held in code

- a slot, a duration or a budget sentence is an Ads turn only inside a campaign this conversation
  already holds; otherwise the other handlers keep their routing;
- a store sentence (`أريد ترويج متجري`) keeps the existing store plan (HERO/SIDEBAR options and
  commerce analytics); this builder serves listing subjects only;
- `كيف تسير حملاتي` / `نتائج` / `تقرير` keep the commerce analytics view; `حملاتي` / `حملاتي النشطة`
  open the Ads list;
- the signed-in actor is the only owner; no client-sent id is trusted (`ownedConversation`, task
  owner checks, `ownSubject`).

### Lifecycle

A campaign never reaches `ACTIVE`. The highest state is `READY_FOR_OWNER_APPROVAL`, or
`AWAITING_PAYMENT_INTEGRATION` when the wallet is unavailable or the amount is not covered. Stop
needs an explicit confirmation and then uses the existing promotion lifecycle (`changePromotion`
CANCEL); a stop request without a campaign changes nothing.

## 2. Tests run (exact commands, exact results)

Disposable local PostgreSQL 19 on `127.0.0.1:55432`. Database `dinar_test_final2`, created empty,
90/90 checked-in migrations applied, development seed plus the ad catalog rows (`inserted: 7`).
No model key is present; the runner blocks model calls.

```
cd artifacts/api-server
NODE_ENV=development SESSION_SECRET=... \
DINAR_DEV_DATABASE_URL=postgres://postgres@127.0.0.1:55432/dinar_test_final2 \
BDINAR_DISPOSABLE_TEST_DATABASE=1 BDINAR_TEST_DATABASE=development \
BDINAR_DISPOSABLE_ACCEPTANCE_DB=1 BDINAR_PROMOTIONS_ENABLED=true BDINAR_BLOCK_MODEL_CALLS=1 \
node test/run.mjs <suite>.test
```

| Suite | Tests | Pass | Fail | Kind |
| --- | --- | --- | --- | --- |
| `jassim-ads-conversation-integration` | 13 | 13 | 0 | real HTTP route, real signup, real listings, real catalog rows, real task snapshot |
| `jassim-ads-campaigns` | 16 | 16 | 0 | HTTP route, database, display placements, contextual targeting, store plan |
| `ads-conversational-campaign` | 19 | 19 | 0 | pure engine: draft, quote, budget, state |
| `ads-campaign-turn` | 14 | 14 | 0 | task engine: open, change, prepare, approve, restore, ownership |
| `ads-payment-contract` | 8 | 8 | 0 | typed payment seam: refusal, amount, currency, intent, duplicate, mock is TEST_ONLY |
| `promotion-intent` | 6 | 6 | 0 | promotion intent reading |
| `promotion-provider-neutral` | 4 | 4 | 0 | provider-neutral promotion billing |
| **Total** | **80** | **80** | **0** | |

`tsc -p artifacts/api-server/tsconfig.json --noEmit`: 0 errors on this commit.

`jassim-ads-campaigns` holds display-placement tests that fill the limited HERO/SIDEBAR slots. They
pass on a freshly seeded database and fail if the same database already holds paid campaigns from an
earlier run (CMP-10, TGT). This is test data residue, not a code path: each run below used a freshly
seeded database.

### Four tests that failed earlier in this round, and why

All four failed after the wiring and TOP_BAR changes of this round. None of them failed before the
round started. Each was fixed; none is skipped or hidden.

| Suite | Test | Error seen | Cause | Fix |
| --- | --- | --- | --- | --- |
| `ads-conversational-campaign` | ADS-CQ-05: a slot with no serving product is reported, never priced by guess | `'TOP_BAR' !== null` | the test asserted TOP_BAR had no catalog placement; the round maps it to a sold placement | the test now checks `BELOW_ANSWER` (no placement) and asserts TOP_BAR is mapped |
| `ads-conversational-campaign` | ADS-CQ-08: a listing slot does not silently take a store campaign | `'DURATION_NOT_PRICED' !== 'SUBJECT_NOT_ELIGIBLE'` | the engine now picks a PERIOD row by the draft's days, so 3 days on a 7-day row is refused before the subject rule is read | the fixture uses 7 days on the listing-only TOP_BAR row, so the subject rule is the one under test |
| `jassim-ads-campaigns` | GSFM-01: Jassim Go Sell for Me in the conversation | `undefined !== 'CAMPAIGN_ANALYTICS'` for `report.commerce.view` | the new route gate read «كيف تسير حملاتي» as an Ads list turn | report phrasing (`كيف تسير`, `تسير`, `أداء`) is excluded from the Ads list intent; commerce analytics keeps that turn |
| `jassim-ads-campaigns` | GSFM-02: a store owner: «روّج لمتجري» opens the store builder | body did not match `/خطة ترويج متجر/` | the new bridge took the store sentence | the bridge declines `STORE`; the existing store plan keeps its routing |

`CMP-10` and `TGT-01..05` also appeared in one run on a reused database (after earlier runs had
filled the display slots). They pass on a freshly seeded database and were not changed.

### The 25 required scenarios — honest status

| # | Scenario | Status |
| --- | --- | --- |
| 1 | Seller starts a campaign from conversation | HTTP TESTED (JC-01) |
| 2 | Jassim suggests a campaign in context | IMPLEMENTED earlier (`adsOpportunities`), not re-tested here |
| 3 | Seller chooses product promotion | HTTP TESTED (JC-01) |
| 4 | Seller chooses store promotion | HTTP TESTED (GSFM-02, CMP-10) through the store plan |
| 5 | Seller chooses the sidebar | HTTP TESTED (GSFM-02, CMP-10) |
| 6 | Seller changes placement after creation | HTTP TESTED (JC-03) |
| 7 | Seller changes duration | HTTP TESTED (JC-02, JC-07) |
| 8 | Jassim checks the balance | HTTP TESTED (JC-08) |
| 9 | Balance sufficient | ENGINE TESTED (ADS-CQ-09) |
| 10 | Balance insufficient | ENGINE TESTED (ADS-CQ-10, ADS-TASK-08) |
| 11 | Product does not belong to the seller | HTTP TESTED (JC-13), engine ADS-TASK-05 |
| 12 | Access another seller's campaign | HTTP TESTED (JC-06), engine ADS-TASK-06 |
| 13 | Placement unavailable | ENGINE TESTED (ADS-CQ-07) |
| 14 | Price not approved | HTTP TESTED (JC-04), engine ADS-CQ-05/06 |
| 15 | Campaign not eligible | ENGINE TESTED (ADS-CQ-08) |
| 16 | Restore draft after reload | HTTP TESTED (JC-05; the reload carries the stored card) |
| 17 | Continue without losing choices | HTTP TESTED (JC-03, JC-05) |
| 18 | No activation without explicit approval | HTTP TESTED (JC-07: `AWAITING_PAYMENT_INTEGRATION`, stage `CREATIVE_DRAFT`) |
| 19 | Ended campaign is not shown | ENGINE TESTED (ADS-CQ-17) |
| 20 | Ineligible viewer sees no ad | HTTP TESTED in `jassim-ads-campaigns` (welcome/display eligibility) |
| 21 | Organic results separate from paid | HTTP TESTED in `jassim-ads-campaigns` (labelled cards) |
| 22 | Payment provider failure | ENGINE TESTED (ADS-PAY; `PROVIDER_NOT_LIVE`) |
| 23 | Repeated campaign request | ENGINE TESTED (ADS-CQ-15, ADS-PAY-06) |
| 24 | Stop a campaign | HTTP TESTED (JC-09); with a campaign the stop needs explicit confirmation and uses `changePromotion` |
| 25 | Active and past campaigns | HTTP TESTED (JC-09: honest empty list); past list engine ADS-TASK |

## 3. Deferred capabilities stay closed

| Seam | Finding |
| --- | --- |
| Payment simulation routes (`src/routes/payments.ts`) | `paymentSimulationEnabled()` needs `NODE_ENV=development` **and** `BDINAR_WAVE4_ACCEPTANCE=development` **and** no `REPLIT_DEPLOYMENT`; every simulated route answers 404 otherwise. Refund and order routes are additionally admin-only and idempotency-keyed. |
| Promotion collection (`src/lib/promotion-payments.ts`) | A campaign starts only from the provider's signed event after the server re-reads the payment; a browser return grants nothing; every event is deduplicated by provider event id. |
| Ads payment contract (`src/lib/ads/payment-contract.ts`) | The only adapter in the repo is `TEST_ONLY`; `verifyProviderReturn` returns `PROVIDER_NOT_LIVE` for it. No module in `src/lib/ads` or `src/ai` imports it, so a conversational turn cannot start a checkout. |
| Wallet | No wallet service exists; the card reports `WALLET_UNAVAILABLE` and never shows a balance number. |
| Campaign activation | `campaignStateAfterQuote` never returns `ACTIVE`; the Ads turn stores `AWAITING_PAYMENT_INTEGRATION` and says that payment and activation are off in this release. |
| Checkout, orders, delivery, Universal Connect | Not called from any Ads turn; the Ads block payload carries only the builder card. |

No paid service was activated and no credit was consumed in this work.

## 4. What is not verified, and why

| Piece | Why | Next step |
| --- | --- | --- |
| Browser journey | no web app was started and no browser session was opened in this environment | start the `dinar` web app against a seeded database and walk JC-01..JC-09 |
| Model-driven turns | no model provider key is present; `BDINAR_BLOCK_MODEL_CALLS=1` | run the same journeys with a model key to check model plus deterministic routing together |
| Live wallet | no wallet service in this repo | implement `WalletPort`; until then `WALLET_UNAVAILABLE` stays |
| Live payment | deferred by owner decision | a real `PaymentProviderPort`; the mock adapter stays test-only |
| Production database | never used | the owner decides migration and deployment |

## 5. What a reviewer should not conclude

- A passing engine test is not acceptance by itself; the HTTP acceptance run above is the evidence
  for the wired journeys, and the browser journey is still open.
- The mock adapter is not proof that a payment works.
- HERO and TOP_BAR prices stay owner data. This work moves no price into code.
