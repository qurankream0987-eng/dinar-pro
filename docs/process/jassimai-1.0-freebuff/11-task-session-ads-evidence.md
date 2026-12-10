# JassimAI 1.0 — task session and Ads rules: evidence after ba984f0

Branch: `freebuff/jassimai-1.0-build` (worktree at `%TEMP%\jassim-build`).
This page records what is built, what is tested, and what is still open. It makes no claim about
the HTTP route, the browser or a database: none of those ran in this environment.

## Environment limits

- No PostgreSQL, no `DATABASE_URL`, no `.env` for the API: the server cannot start.
- No model provider key: no live conversation turn can run.
- No browser: nothing can be checked in a page.

So: IMPLEMENTED and UNIT TESTED are supported here. WIRED to the HTTP route, RUNTIME VERIFIED
and ACCEPTANCE VERIFIED are not.

## Task session engine

| Capability | State |
| --- | --- |
| One task session per conversation: stage, facts, results, refusals, multiple tasks | IMPLEMENTED, UNIT TESTED (TS-01…TS-20) |
| Stored snapshot shape (jsonb, `messages.metadata`) | IMPLEMENTED, UNIT TESTED (STORE-01…STORE-04) |
| Trusted actor: `TaskActor` is a separate argument; events carry no actor fields | IMPLEMENTED, UNIT TESTED (TS-16, TS-20) |
| Registry `requiresOwner` enforced centrally | IMPLEMENTED, UNIT TESTED (TS-05, TS-12, TS-18) |
| Seller listing: review only from PREVIEW, by the verified owner | IMPLEMENTED, UNIT TESTED (TS-05) |
| Gated stages (AWAITING_OWNER, PUBLISHED, COUNTEROFFER, AGREEMENT) unreachable by a stage event | IMPLEMENTED, UNIT TESTED (TS-05, TS-18) |
| Seller accepts the buyer's original offer directly | IMPLEMENTED, UNIT TESTED (TS-08) |
| Participant check: no action or switch by a stranger | IMPLEMENTED, UNIT TESTED (TS-10, TS-17, TS-19) |
| Card envelope carries the task id | IMPLEMENTED; compile-checked only |

## Wiring — NOT DONE

The card envelope accepts `taskId`, but no route passes it yet. The conversation route
(`routes/ai.ts`, `ai/conversation-runtime.ts`) has no seam that turns a finished tool result into
task events, and the assistant message write has no session patch. Both changes touch the live
turn, which cannot be started here. They need a runnable database and model before they can be
written and checked safely.

## Ads rules

| Capability | State |
| --- | --- |
| Creative validation | IMPLEMENTED, UNIT TESTED (ADV-01…ADV-10) |
| Moderation state machine, no self review, typed reasons | IMPLEMENTED, UNIT TESTED (ADM-01…ADM-06) |
| Reporting: integers only, CTR on valid clicks, bad rows refused | IMPLEMENTED, UNIT TESTED (RPT-01, RPT-02) |
| Invalid-click scope: one campaign, past clicks only, order-independent | IMPLEMENTED, UNIT TESTED (IVT-01…IVT-07) |
| Thresholds and claims list come from the owner; no default policy | IMPLEMENTED, UNIT TESTED (IVT-01, ADV-09) |
| Payment, wallet, charging, refunds | Out of scope, not built |

## Commands

```
cd artifacts/api-server
node --test test/task-session.test.ts test/task-session-store.test.ts \
  test/task-session-scenarios.test.ts test/ads-workflow.test.ts test/ads-creative-validation.test.ts
node src/scripts/task-session-demo.ts
cd ../.. && ./node_modules/.bin/tsc -p artifacts/api-server/tsconfig.json --noEmit
```

The scenario file drives the eight required flows through the engine and restores the session
from the stored snapshot on every turn. It is an engine and storage test, not an HTTP test.

## Owner decisions still open

- D-13 advertiser identity, D-14 prohibited claims, D-15 ad referral rules,
  D-16 moderation reasons and outcomes, D-17 invalid-click thresholds.
