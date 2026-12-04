# Routing modes: LEGACY vs SHADOW vs MODEL_FIRST (comparison, 04/12)

Owner decision 04/12: run SHADOW on qa-lab first, report, and do not enable MODEL_FIRST without approval.
Nothing in this report changed any environment. Production, staging and qa-lab were not touched.

## Why the comparison ran locally, not on qa-lab

1. **SHADOW as written compares almost nothing.** In `conversation-runtime.ts`, SHADOW serves LEGACY.
   It logs the model's reading only on turns where LEGACY already called the model (its fallback).
   On the turns Jassim answers by rule (search, selling, orders, usage, plans), the model is never
   asked, so qa-lab logs would hold no comparison for exactly the turns that matter.
2. **qa-lab runs code from a GitHub branch.** Running this branch there needs a push and a deploy,
   which are not approved yet.
3. **qa-lab has no traffic.** No real users means any comparison there is a scripted corpus anyway.

So the same comparison runs on a disposable local database with the real runtime:
`artifacts/api-server/test/routing-mode-comparison.test.ts` (no outbound, `outbound=0`).

## Results (scripted gateway, 18-case Arabic corpus)

| | LEGACY (= what SHADOW users get) | MODEL_FIRST |
|---|---|---|
| Turns that reach the model | 8 / 18 (44%) | 18 / 18 (100%) |
| Model calls | 8 | 18 (2.25×) |
| Answer kind per case | — | same as LEGACY in 18/18 |
| Decision words («نعم», «إلغاء») | ordinary conversation, 1 call each | same: no model-first read |

What it shows: **MODEL_FIRST changes the cost, not the answers**, on this corpus. Every turn Jassim
answers by rule (search, compare, sell draft, usage, orders, plans) costs one extra model call and
returns the same answer kind. The gain would come only from turns the rules misread, which a
scripted model cannot measure.

What it does not show: language quality and real latency. The gateway answers instantly and
"correctly"; real Gemma quality and latency need a live run (below).

Finding for P2: «وين وصلت صفقة السماعة؟» is answered by the orders list in both modes, not by
the open deal. Deal recall in the unified conversation is fixed in P2 item 3.

## OpenRouter free limits (published policy; account eligibility not checked)

- Accounts below $10 lifetime credits: 20 requests/minute, **50 requests/day**.
- Accounts at or above $10: 20 requests/minute, 1,000 requests/day.
- One turn can take up to 4 calls (3 bounded reads + the answer).

| Daily turns the platform can serve before the free limit | LEGACY (44% reach model) | MODEL_FIRST (100%) |
|---|---|---|
| 50 calls/day, 1 call per model turn | about 113 | about 50 |
| 50 calls/day, worst case 4 calls per model turn | about 28 | about 12 |
| 1,000 calls/day, 1 call per model turn | about 2,270 | about 1,000 |

At 50/day the limit is reached by a handful of active users in either mode. When it is reached,
MODEL_FIRST falls back to LEGACY (tested), and LEGACY's model-only turns (general questions,
plans, calculations) fail visibly. No paid fallback exists or should be added without approval.

Privacy note from `docs/dinar-next/openrouter-free-model-audit-2026-11-13.md`: the Gemma free
endpoints (Google AI Studio) disclose 55-day prompt retention. That audit did not approve them for
real user content.

## Effect of moving to MODEL_FIRST later

- Calls per day: about 2.25 times LEGACY on this corpus.
- Latency: every rule-handled turn waits for one model call first (with real Gemma, its round trip).
- Safety: unchanged. Decisions never get a model-first read, and the model's restatement re-enters the same handlers and reviews.
- Outage: falls back to LEGACY.

## Recommendation and what needs approval

1. Keep LEGACY as the default (no change made).
2. Run this harness against real Gemma, locally on a disposable database, with
   `DINAR_AI_ROUTING_MODE` LEGACY then MODEL_FIRST. That is about 26 calls, within one day's free 50.
   It needs the owner's OpenRouter key added through the environment's secure credential form
   (never in chat), and approval to send synthetic Arabic test messages to OpenRouter.
3. qa-lab SHADOW stays useful only after (a) push and deploy are approved and (b) SHADOW is changed
   to read the model on rule-handled turns too, which is the same call cost as MODEL_FIRST, without
   serving it.
