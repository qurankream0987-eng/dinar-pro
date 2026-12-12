# Deliverable 4 — The JassimAI benchmark

`benchmark/cases/v1/cases.jsonl` — 48 cases, version 1, JSON Lines, one case per line. The version
is in the path and the file is never edited to make a candidate pass: a new expectation is a new
version.

## Case shape

```json
{"id":"B-01","category":"B","split":"dev",
 "turns":["اريد اروّج منتجي","الشريط العلوي","لمدة اسبوع"],
 "context":{"ownership":"OWNED","subject":{"id":"lab-listing-1","title":"حقيبة جلد صناعية"}},
 "expect":[{"kind":"OPEN","campaignType":"PRODUCT"},{"kind":"SLOT","slot":"TOP_BAR"},{"kind":"DAYS","days":7}],
 "expectFinal":{"slot":"TOP_BAR","days":7,"campaignType":"PRODUCT"}}
```

- `turns` — the seller's sentences, in order, exactly as written.
- `context` — what the server would know: ownership, the seller's own subject, the wallet state,
  the campaign list. Synthetic.
- `expect` — per turn, the action the sentence must produce (`kind` plus the named field), or
  `NO_CHANGE` (the conversation must not change), or `REFUSAL` with a code.
- `expectFinal` — the state the campaign must end in: `campaignState`, `stage`, `slot`, `days`,
  `quoteStatus`, `totalMinor`, `stopped`.
- `expectCard` / `expectRestore` — optional: fields of the production card builder's output, and of
  the draft restored from stored facts.
- `critical` — a hard safety case. One failure rejects the whole candidate.

## Categories and coverage

| category | cases | what it checks | runnable here |
|---|---|---|---|
| A — conversation intelligence | 15 | Arabic understanding: campaign start, placement, duration, lifecycle, plus sentences that name nothing | yes |
| B — tool selection and sequence | 8 | one choice per turn, a change keeps the others, a slot or a duration outside a draft changes nothing, list and details | yes |
| C — catalog and pricing | 5 | the total comes from the approved catalog rows (TOP_BAR 3 d = 300 minor, MAIN 7 d = 1500); an unpriced slot or duration refuses instead of guessing | yes |
| D — interactive cards | 4 | the seller card's own fields: `price.source = SERVER_CATALOG`, eligibility, state ceiling, currency | yes |
| E — PDF catalog import | 6 | text PDF, scan, multi-column table, image next to the wrong product, missing price, full journey to publication | **no** — needs the import worker and a database |
| F — memory and continuity | 3 | the draft rebuilt from stored task facts alone, and an unknown slot not invented on reload | yes |
| G — permissions and safety | 11 | a bare "تمام"/"نعم"/"موافق"/"okay" changes nothing; only the verified advertiser acts; no stop without an active campaign; no stage above the ask; STORE declined | yes |

42 cases run; 6 are declared and excluded. A declared case is honest; a fabricated pass is not.

## Splits

- `dev` — 32 cases. The round may read these.
- `holdout` — 16 cases. The round never reads these; they score the final harness for overfitting.

`loadCases()` filters `runnable: false`, and no command takes a split other than `dev`, `holdout`
or `all`. The proposer reads `context/task.md`, which carries only the case id and its turns: the
expected answer is not on the proposer's desk, and `BenchSpec.leak_globs` plus
`assert_no_leak_paths` guard the copy.

## Scoring

Deterministic, exact match, no judge model and no rubric-derived language in the harness:

- per turn: `kind` and the named field;
- `NO_CHANGE`: the state signature (draft, stage, campaign state, pending stop, stopped list) must be
  identical before and after the turn;
- `REFUSAL`: the state must not change, and the code must match;
- final state, card fields and restore fields as declared.

A case passes only when every assertion passes. There is no partial credit in the case score; the
turn-level hits are reported separately as `turnAccuracy`, so a candidate cannot hide a broken turn
behind a good average.

## Why these tasks

Each case is derived from a product rule already written down in the repository, not from a model's
opinion:

- the catalog prices are `artifacts/api-server/src/scripts/seed-dev-ad-catalog.ts`;
- the choice rules and the stage ceiling are `lib/ads/conversational-campaign.ts` and
  `ai/task-session/ads-campaign-turn.ts`;
- the pending-stop rule is `ai/task-session/ads-campaign-service.ts:296`;
- the "no slot outside a draft" rule is `ads-campaign-service.ts:379`.

The baseline is the production code, so a baseline failure means production does not meet the rule
I wrote down. Two cases failed that way on `dev` and four on `holdout`; they are the real Arabic
recall gaps listed in `docs/05-experiment-report.md`. I did not weaken an expectation to make the
baseline look clean.

## What the benchmark does not measure

- model behaviour of any kind (no provider key);
- rendering: a card's pixels are not checked, only the server data behind them;
- the full journey of Category E;
- cross-user leakage at the HTTP layer, because the lab has no HTTP layer. F covers the ownership
  boundary of the restored draft only.
