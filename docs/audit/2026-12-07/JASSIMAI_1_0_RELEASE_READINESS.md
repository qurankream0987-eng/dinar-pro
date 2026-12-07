# JassimAI 1.0 — Release readiness matrix (2026-12-07)

**Verdict: NOT release-ready.** The evidence base is the handoff at `33f4926`.

**Google progress since then: no new commits on any remote branch** (the newest Google push is `0d781aa`). Google's five stages are therefore **not evidenced on GitHub**. Work may exist only locally (UNVERIFIED). Ask Google to push its progress.

Legend: **V** verified by automated tests (mocked providers); **B** browser-accepted; **R** real-provider verified; **✗** missing or failing.

| 1.0 requirement | Status | Evidence | Blocker |
|---|---|---|---|
| General intelligent conversation | V | g2-smart-conversation, multiturn suites (mocked model) | No real-model run |
| Gemma 4 via OpenRouter | ✗ R | No key; adapter path exists through the model gateway | **Blocker**: key, then the real test |
| Streaming and cancellation | V server, ✗ B | `conversation-stream-recovery-browser-journey` fails | **Blocker** |
| Context continuity | V | multiturn-context/continuity (mock) | Real-model check |
| Tool calling and agent loop, multi-step | Partial | `smart-turn.ts` tool loop; read-only loop flag OFF; mock JIQ | **Blocker**: owner decision plus real verification |
| Smart cards / generative UI | V, ✗ B | card suites pass; `w02u3-card-accessibility`, `core-entity-cards-browser` (launcher) fail | Browser acceptance |
| Search and discovery | V | search suites; complements heuristic | Complements limits (handoff, section 5) |
| Catalogs and smart stores | V | | Possible duplicate card engines to review |
| Seller workflow (draft → publish) | V server | g16 | **Browser journey missing** |
| Buyer workflow, contact-first | V server | g11-g12, seller-contact-consent | Browser journey did not run (launcher) |
| Product options (conversation-managed) | Partial | Claude 1B in integration; Free 1c/1d **not integrated** | Integrate Free's branch |
| Guest-first / in-chat auth | ✗ | `experience-upgrade-acceptance` in-chat sign-in fails | Investigate |
| Google Sign-In | V | google-oauth suites; policy-version mismatch failing | Fix the version expectation |
| Resend email verification | V (mocked transport) | | Real test-mode send |
| Firebase push | Server V; UI ✗ | g15 7/7 | Dependency, settings UI, web token, real device |
| PostgreSQL / migrations | V on disposable DBs | 0086–0089 chain verified | **Production is 10 migrations behind; rehearsal needed** |
| Arabic RTL / English LTR, responsive | V partly | premium-ux intermittent; command-e-ui motion fails | |
| Security | Partial | CSP inline-handler candidate on the welcome page | Fix and run a full security pass |
| Performance | ✗ | wave05-d13 load baseline fails | Investigate |
| Release infrastructure | ✗ | Production deploys from a feature branch; one unverified backup | Owner decisions (Railway audit, section 5) |

## Real blockers (ordered)
1. Real model: OpenRouter key approval, then Gemma 4 tool calling, streaming and continuity tests.
2. Agent-loop scope decision and implementation acceptance.
3. Browser acceptance: stream recovery, card accessibility, seller and buyer journeys, in-chat sign-in. First fix the runner's Playwright path.
4. The 14 executed test failures (handoff, section 4.1.C).
5. Firebase completion (dependency, UI, credentials).
6. Integrating Free's product options without migration collision.
7. Production path: backup restore test, rehearsal of 0080–0089 on a Production copy, deploy-source change.
