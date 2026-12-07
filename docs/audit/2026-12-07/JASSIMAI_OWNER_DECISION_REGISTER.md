# JassimAI — Owner decision register

## Decided

| Date | Decision |
|---|---|
| 2026-12-07 | Baseline `claude/jassimai-1.0-integration` @ `33f4926` approved as the temporary authoritative integration baseline (not a release approval) |
| 2026-12-07 | Audit docs published on `audit/jassimai-unification-2026-12-07` (`c9b3044`) |
| 2026-12-07 | No archive tags yet. No merge of Free's product options. No Railway, database or shared-code changes |
| 2026-12-07 | Google becomes the sole primary implementation and release owner for 1.0 after handoff approval. Claude reviews on request |
| Standing | Contact-First default; deferred list stays off; no paid usage, Production change or release merge without approval |

## Pending (owner)

| ID | Decision needed | Recommendation |
|---|---|---|
| D1 | Accept `0f85d6b` (Google's two direct pushes) as the new baseline | Accept **after** B-01 and B-03 are fixed on a Google WIP branch. The commits are not harmful to data; B-01 is a safety regression |
| D2 | Approve this handoff package and Google's sole ownership | Approve |
| D3 | Archive tags for the 22 unique-work and 23 never-landed branches | Approve tags only; no deletions |
| D4 | Agent loop in Production: keep the hard-off (recommended until B-06 passes), or allow an owner-controlled flag | Keep the hard-off for now |
| D5 | Add the `firebase-admin` and `firebase` dependencies (lockfile change) | Approve |
| D6 | OpenRouter key and monthly spend cap; confirm the Gemma 4 model ID | Approve with a cap |
| D7 | Firebase **test** project; Resend test mode / sender domain | Approve |
| D8 | Restore test of the nightly backup and the 0080–0089 rehearsal on an isolated database (no Production writes) | Approve |
| D9 | Web-search provider for 1.0 (cost) | Decide |
| D10 | Later: switch the Production deploy source from `claude/jassim-connect-universal-engine` to `main`; rename the `jassimai-acceptance-app` service | After release candidate |
| D11 | Public repository exposure: make the repository private (recommended) or sanitize | Private |
| D12 | Prove Railway volume isolation (acceptance/qa-lab/production listing): read-only check of each DB service's volume instance and DB host names (names only) | Approve as read-only |
