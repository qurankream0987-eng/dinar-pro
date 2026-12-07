# JassimAI — Agent contribution map (2026-12-07)

## Attribution method and limits
- Git author names do **not** identify agents reliably.
  - Most non-Claude agents committed as `qurankream0987-eng`, the owner's GitHub account (275 commits in integration).
  - `Saloom Ghalih` has 152 commits (2026-11-04 to 11-11, AI engine/evidence work). The agent behind them is UNVERIFIED (likely Replit or Qoder sessions).
  - `Jassim Build Agent` has 25 commits and is the identity used by Google's G-00–G-02 and the universal-card engine.
- Attribution below uses branch prefixes, commit messages, task docs (`docs/agent-handoff/`, `docs/process/`) and the merge graph.
- "Tests passed" is stated only where a log in the repo or this session proves it.

| Agent | Branches (total / merged into integration) | What actually landed in integration | Not integrated | Evidence of tests |
|---|---|---|---|---|
| **Claude** (cloud + desktop sessions) | 57 / 50 | 437 authored commits: Connect stages, smart store cards, card engine 1A, sell/buy lifecycle, contact-first core readiness, product options 1B (0086), PDF import 0087 (off), G-03–G-18A, G-15 push 0089, G-16, complements fix | Ads phase-2 docs, smart-ads `ad-interests.ts`, google-agent-brief docs | Handoff run: 313/345 suites pass at `afbf902`; 32 failing (handoff section 4) |
| **Google / Gemini** (`google/*`, `Jassim Build Agent`) | 45 / 16 | UI-01–UI-15 and AI-01–07 "Brain v2" (single-commit branches; files re-landed in integration), smart stores, universal smart-card engine (`4db5d56`), G-00–G-02 on `release/jassimai-1.0` | Payment-engine brain (2 files), ui-foundation FCM spec docs | Google's own reports; Claude's earlier frontend review found claimed numbers needing re-runs (task #33/#34). G-00–G-02 verified as ancestors |
| **Qoder** (`qoder/*`) | 28 / 16 | Waves 02–12, D-series security/closure, launch gates, stock fixes (Oct–Nov) | 9 branches with docs and an older parallel migration numbering (0042/0043/0051 variants), superseded | Evidence docs in those branches; not re-run |
| **Codex** (`codex/*`) | 6 / 5 | C1 SQL search (`0045_c1_sql_search`) | `codex/11-c1-sql-search` numeric-compat fix with a colliding 0045 | Not re-run |
| **Replit** (`replit/*`) | 10 / 6 | D16 legal/privacy intake (re-landed), wave03 intent, Railway readiness | Railway readiness docs (16 files) | Not re-run |
| **Free / Freebuff** | 2 / 0 | Nothing merged directly. Claude's 1B options were built in parallel | `freebuff/product-options` (options 1c/1d, PDF price list, **active today**); `freebuff/jassim-connect-universal` (112 files) | Free's own reports claim a browser journey executed; UNVERIFIED by Claude |
| **Antigravity** | 1 / 0 | — | `antigravity/qa-campaign` (QA docs and evidence) | Docs only |
| **Jassim Build Agent, non-G** | `agent/commerce-build` | — | Store checkout and ads 4E (colliding 0084) | — |

## Overlaps and contradictions found
1. **Product options.** Claude 1B (0086, in integration) overlaps Free 1c/1d (`freebuff/product-options`, based on Claude's `cf28c94`). Free builds *on* Claude's work rather than competing, but the PDF parts collide (0087).
2. **Universal Connect.** `claude/jassim-connect-universal-engine` (in integration, **and what Production runs**) overlaps `freebuff/jassim-connect-universal` (a separate artifact, not integrated) and `google/connect-*` (re-landed).
3. **Ads / store checkout.** Claude's ads closure (0084_ad_placement_campaigns) overlaps `agent/commerce-build` (0084_store_checkout_sessions).
4. **Card engines.** Claude card engine 1A, Google UI-15 "Universal Infinite Card Engine", and Google's universal smart-card engine are all in integration. Whether there is a duplicate renderer is UNVERIFIED and needs a focused code read: `artifacts/dinar/src/features/ai/` and `.../cards`.
5. **Agent loop.** Google AI-04 "read-only ReAct loop" (re-landed) plus Claude G-08 `read-only-agent-loop.ts` and `smart-turn.ts`. Possible duplication (UNVERIFIED).
6. **Search.** Google AI-05 hybrid RRF search alongside Codex C1 SQL search. Which one is on the live path is UNVERIFIED.

## Valuable work never integrated
- `freebuff/product-options`: 1.0 scope.
- `freebuff/jassim-connect-universal`: deferred.
- `agent/commerce-build`: deferred.
- `codex/11-c1-sql-search` numeric fix: review.
- `antigravity/qa-campaign`: evidence.
