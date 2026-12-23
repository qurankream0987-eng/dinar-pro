# JassimAI Master Execution Plan

Owner's plan, 2026-12-23. This is the working summary of the owner's text; it replaces the earlier
eight-item list. Search and intelligence are the heart of JassimAI, not add-ons.

## Rules for every phase

- **Closing a task** needs a real implementation, a passing appropriate test, reviewable evidence and
  a check that nothing else was affected.
- **Cost and scale** are acceptance criteria in every phase: report cost per chat and per operation,
  behaviour under load, and what scaling needs. Jassim must be very economical on server costs.
- **Reuse first:** do not rebuild what exists or repeat work that adds nothing.
- No merge and no production deploy without the owner's explicit approval.

## Order

Phases 0–4, then 6–9, then 5 (visual quality comes last, after everything else is finished), then 10.

| Phase | Scope | Accepted when |
|---|---|---|
| 0. Audit | Branches, environments, migrations, integrations, tests; each feature VERIFIED / IN PROGRESS / BLOCKED / DEFERRED | One unified status report |
| 1. Connect and commerce | Store-registration status; ownership, official auth, partner and connector approval, each separately; Shopify and Salla by their official mechanisms; TopTrend on acceptance; MCP/UCP/OpenAPI per provider; catalog read and sync; unlink and re-link; search, pick, cart, orders; COD and CliQ; tracking, cancel and edit per store policy; bookings and services | A real connected store, a real catalog and proven operations on acceptance |
| 2. Unified smart search | Semantic plus keywords, filters, specs and ranking; connected stores, services and permitted sources, with source and freshness shown; refinement across messages; deduplication, price and stock respected, sensible alternatives, no preference for payment; a growing Arabic and dialect test set; indexing, re-index on change, caching, latency and accuracy; cost check before Workers Paid | Realistic Arabic search tests, relevance metrics, real results |
| 3. Intelligence and tasks | Intent evaluation set; memory and context; planning, tool choice and result checks; long multi-message tests; partial edits; no invented results, no duplicate operations, approval before sensitive ones | Intent accuracy, long-conversation success, task completion reports |
| 4. Speed | Streaming, time to first token, p50/p95, less repeated input, faster search and tools, cancel and retry, voice and files within approved scope. No local model server now; Gemma stays primary | Documented before and after |
| 6. Lifecycle and notifications | Order follow-up, cancel and refund per provider policy, customer and merchant notifications (two-account test), store management and permissions, merchant activity log, pause and re-enable a link | Tested with two accounts |
| 7. Infrastructure and security | Monitoring, outage alerts, daily health report, timeouts, webhook protection, secrets and permissions, idempotency, OWASP review, recovery tests, test/production separation | Evidence for each |
| 8. Metrics | Intent accuracy, search quality, time to first token, full reply time, tool, Connect and order success, long-conversation errors, cost per chat and per operation | Used to pick the next improvements |
| 9. Full acceptance | Playwright, API, integrations, database, security and performance for every role and path; simulated and real-service tests marked apart; tests never disabled to hide a failure | Critical paths pass before every deploy |
| 5. Cards and UI | One card library, brand identity, RTL, responsive, loading/success/failure states, real data only | Real interactions on real data |
| 10. Review and launch | Independent review, fixes, backups, migration review, rollback test, final release report | The owner's explicit approval |

## Out of scope for the base launch unless the owner says otherwise

Running Jassim Ads wallet and campaigns, a local model server, and new unapproved financial services.
