# Jassim Ads — conversational layer, evidence and limits

Branch: `freebuff/jassimai-1.0-build`. This note covers the work added after commit `13078fd`.
It lists what runs, what is tested, what is not connected, and why. Nothing here is marked
VERIFIED without a run that was actually made.

## 1. What was added (reuse first)

| File | Job | Reuses |
| --- | --- | --- |
| `artifacts/api-server/src/lib/ads/conversational-campaign.ts` | One campaign draft built over turns: type, subject, slot, days, products; quote, budget, state, servability, fingerprint, audit events | `promotion_products` catalog rows (server-read), `CampaignState` vocabulary |
| `artifacts/api-server/src/lib/ads/payment-contract.ts` | Typed payment and wallet ports, provider-return verifier, payment card, test-only adapter | Existing provider/billing seam (`promotion-billing.ts`) concepts; no new financial engine |
| `artifacts/api-server/src/ai/task-session/ads-campaign-turn.ts` | Turn bridge: draft + quote → `ADS_CAMPAIGN` task events; restore from stored snapshot; seller card view | `task-session.ts` engine, `task-session-store.ts` jsonb snapshot |
| `artifacts/api-server/test/ads-*.test.ts` (3 files) | 41 tests: draft, quote, budget, payment, task turn, restore | `node:test`, no database |

No second card engine, no second action system, no price literal, no new table, no migration.

### Placement mapping (read from the serving catalog, not invented)

| Conversational slot | Catalog placement | State |
| --- | --- | --- |
| `MAIN` (الرئيسي) | `HERO` | mapped |
| `SIDEBAR` (الجانبي) | `SIDEBAR` | mapped |
| `IN_CONVERSATION` (سياقي) | `SPONSORED_RECOMMENDATION` | mapped |
| `TOP_BAR` (فوق المحادثة) | — | **not configured**: no placement product exists |
| `BELOW_ANSWER` | — | **not configured** |

The top bar is not priced from code. Its owner-approved cells (3/6/10/18) stay catalog data; until a
`TOP_BAR` placement product exists, the turn answers `SLOT_NOT_CONFIGURED` with the available slots.
A price is never guessed and an unavailable slot is never swapped silently.

### Pricing and money rules held in code

- every amount comes from catalog rows the server read; `CatalogRow` is the only price input;
- `PLACEMENT_NOT_SOLD` when the catalog holds no row, `DURATION_NOT_PRICED` when the days are outside
  the product's own limits, `SUBJECT_NOT_ELIGIBLE` when the catalog's `subjectKinds` or its own
  availability reason refuses the subject, `PRICE_CURRENCY_MISMATCH` when wallet and price currencies differ;
- `campaignStateAfterQuote` never returns `ACTIVE`; the highest state is `READY_FOR_OWNER_APPROVAL`;
- `verifyProviderReturn` returns `PROVIDER_NOT_LIVE` for the mock adapter, and refuses a different
  amount, currency or intent; a repeated provider event is `DUPLICATE`, never a second charge;
- `isCampaignServable` refuses an ended, paused, scheduled-in-the-future or expired campaign.

### Continuity

`pullDraft`-free design: a choice change is one `applyDraftChoice` call that keeps every other
field. The task keeps the choices as string facts, so the newest assistant message's jsonb snapshot
restores them (`restoreAdsTurn`). A snapshot from another conversation is refused.

## 2. Tests run

Command (from `artifacts/api-server`):

```
node --test test/task-session.test.ts test/task-session-store.test.ts \
  test/task-session-scenarios.test.ts test/ads-workflow.test.ts \
  test/ads-creative-validation.test.ts test/ads-conversational-campaign.test.ts \
  test/ads-payment-contract.test.ts test/ads-campaign-turn.test.ts
```

Result: **98 tests, 98 pass, 0 fail** (41 of them new).

`tsc -p artifacts/api-server/tsconfig.json --noEmit`: 0 errors.

## 3. The 25 required scenarios — honest status

| # | Scenario | Status |
| --- | --- | --- |
| 1 | Seller starts a campaign from conversation | ENGINE TESTED (draft → quote → task) |
| 2 | Jassim suggests a campaign in context | IMPLEMENTED earlier (`adsOpportunities`), not re-tested here |
| 3 | Seller chooses product promotion | UNIT TESTED (ADS-CQ-03, ADS-TASK-10) |
| 4 | Seller chooses store promotion | UNIT TESTED (ADS-CQ-01, ADS-TASK-01) |
| 5 | Seller chooses the sidebar | UNIT TESTED (ADS-TASK-01) |
| 6 | Seller changes placement after creation | UNIT TESTED (ADS-CQ-02, ADS-TASK-02) |
| 7 | Seller changes duration | UNIT TESTED (ADS-CQ-03) |
| 8 | Jassim checks the balance | UNIT TESTED (ADS-CQ-09/10/11) |
| 9 | Balance sufficient | UNIT TESTED (ADS-CQ-09) |
| 10 | Balance insufficient | UNIT TESTED (ADS-CQ-10, ADS-TASK-08) |
| 11 | Product does not belong to the seller | UNIT TESTED (ADS-TASK-05) |
| 12 | Access another seller's campaign | UNIT TESTED (ADS-TASK-06) |
| 13 | Placement unavailable | UNIT TESTED (ADS-CQ-07) |
| 14 | Price not approved | UNIT TESTED (ADS-CQ-05/06) |
| 15 | Campaign not eligible | UNIT TESTED (ADS-CQ-08) |
| 16 | Restore draft after reload | UNIT TESTED (ADS-TASK-07, ADS-TASK-12) |
| 17 | Continue without losing choices | UNIT TESTED (ADS-CQ-14, ADS-TASK-12) |
| 18 | No activation without explicit approval | UNIT TESTED (ADS-TASK-03/04/09) |
| 19 | Ended campaign is not shown | UNIT TESTED (ADS-CQ-17) |
| 20 | Ineligible viewer sees no ad | **NOT TESTED HERE** — plan-based eligibility lives in `welcome-ads.ts` and needs a database |
| 21 | Organic results separate from paid | **NOT TESTED HERE** — needs the search path and a database |
| 22 | Payment provider failure | UNIT TESTED (ADS-PAY-02/04/07) |
| 23 | Repeated campaign request | UNIT TESTED (ADS-CQ-15, ADS-PAY-06) |
| 24 | Stop a campaign | **NOT WIRED** — the live stop uses the existing promotion lifecycle tool; the Ads task close is engine-level only |
| 25 | Active and past campaigns | **NOT WIRED** — `campaignsForSeller` exists but needs a database |

## 4. Not connected (no claim made)

| Piece | Why it is not done | Where it goes next |
| --- | --- | --- |
| Route call of the bridge | `routes/ai.ts` (~702, 785, 2184, 2569, 2850 envelope builds; 2588/2884 assistant inserts) cannot be run without PostgreSQL and a model key | one call to `applyAdsCampaignTurn` after the Ads tool result, and `withTaskSessionMetadata` on the assistant insert |
| `taskId` on card envelopes | `buildCardEnvelope` accepts `taskId`; no caller passes it yet | pass `taskSessionTaskId(conversationId)` at the five sites |
| Free-text placement/duration parsing | needs the Arabic parser and a model turn to test | extend `ads-assistant-turn.ts` intents with slot/duration captures |
| Top bar placement product | no catalog row, and no migration is written for it | owner decision plus a catalog row (admin), then map `TOP_BAR` |
| Wallet read | no Jassim Ads wallet service exists in this repo | implement `WalletPort` against it; until then `WALLET_UNAVAILABLE` is shown |
| Real payment | deferred to the Claude stage by owner decision | live `PaymentProviderPort` implementation; the mock adapter stays test-only |
| Browser run | no browser and no running API in this session | after a database is available |

## 5. What a reviewer should not conclude

- The mock adapter is not proof that a payment works.
- A passing engine test is not acceptance: nothing here ran through the HTTP conversation API or a browser.
- The HERO and top-bar prices stay owner data. This work moves no price into code.
