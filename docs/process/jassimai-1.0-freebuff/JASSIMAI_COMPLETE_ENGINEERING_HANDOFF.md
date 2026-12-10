# JassimAI 1.0 — Complete Engineering Handoff

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Audience | Owner, Claude (review), Google |
| Revision | 2 — owner review applied: FreeBuff owns the complete product including Jassim Ads; Connect frozen |
| Status | Documents revised. Implementation started on `freebuff/jassimai-1.0-build` (Phase 0 and the first Ads step). |
| Reports | 9 companion documents in this folder |

---

## 1. What was done in this assignment

A read-only audit of the real repository, then a buildable proposal.

| Work | Evidence |
|---|---|
| Anchor commits and ancestry verified | `git cat-file`, `merge-base --is-ancestor`, `ls-tree` |
| FreeBuff's `13d5bb81` checked for remote availability | `git ls-remote origin 'refs/heads/freebuff/*'` → **absent** |
| 152 remote branches inventoried by contributor | `for-each-ref` |
| Contributor counts | `git log --all --format=%an` |
| Duplication register (10 items) | file-level comparison of both trees |
| Migration collision proven | `0087_catalog_pdf_ocr.sql` vs `0087_catalog_imports.sql` |
| 31 scenarios mapped to real code | routes, turns, registries |
| 15 integrations with all required columns | `src/integrations/*`, routes, gates |
| 10 deliverables written | this folder |

No file outside this folder was changed. No provider was called. No service was activated. No secret appears anywhere.

---

## 2. The findings that matter

1. **`origin/main` is not the project.** It is one commit from 2026-10-26, migrations through `0039`, 869 commits behind. Never a base.
2. **The release line is the only correct base.** `origin/release/jassimai-1.0` `0d781aab` carries `0088`, the conversation-native PDF import and entity cards.
3. **FreeBuff built on a pre-release base.** `cf28c94a`, missing 11 commits. It has the integration layer and Maps, but not the entity-card layer, not `0088`, and it uses a different `0087`.
4. **FreeBuff's commits are not on GitHub.** `13d5bb81` and `97ed0221` are local only. Nobody else can review them. This is the first blocker to clear, and only the owner can clear it.
5. **The three implementations are complementary, not competing.** Base: runtime, cards, Connect. Google: streaming, cancellation, search providers, card shell, accessibility. FreeBuff: provider boundary, Maps in conversation, OCR port, push transport, readiness contract.
6. **Two things are genuinely duplicated and must be merged, not kept:** web search (two stacks) and the catalog pipeline (two trees, two `0087` files).
7. **Three things are truly missing:** `push_tokens`, a diagram primitive, durable counters and traces.
8. **Nothing is runtime verified.** No live model, no live provider, no browser, no staging database. Every "passes" in this project means "a deterministic test passed".

---

## 3. Decisions the owner must make

| # | Decision | Why it blocks | FreeBuff's recommendation |
|---|---|---|---|
| D-1 | ~~Push FreeBuff's branch to GitHub~~ **cleared** | review was impossible otherwise | the docs branch `freebuff/jassimai-1.0-docs` was pushed on owner instruction; the build branch is pushed too |
| D-2 | Rebase FreeBuff onto `0d781aab` | prevents a second integration line | approve |
| D-3 | Withdraw `0087_catalog_pdf_ocr`, introduce `0089` and `0090` | one linear schema is required | approve |
| D-4 | One search stack (recommend Google's, keep FreeBuff's quota discipline) | avoids double spend and double maintenance | approve |
| D-5 | One voice path | a second microphone path confuses users | approve |
| D-6 | Enable `DINAR_CATALOG_IMPORT` in isolated staging only | the feature is off everywhere | approve staging only |
| D-7 | Approve staging database and keys with their own caps | no verification is possible without them | approve |
| D-8 | Approve or refuse Vercel AI Gateway spend | fail-closed by design | refuse until needed |
| D-9 | Scoped chat location grant for Maps directions | no origin exists today | decide later |
| D-10 | Accept the multi-integration limit, or allow a server-side comparison step | affects scenario 16 | allow a server-side step that reads typed results |
| D-11 | Diagram primitive for scenarios 20–21 | no such capability exists | approve a declarative node/edge primitive |
| D-12 | Keep A2UI as inspiration, not as the wire format | a replacement would touch 49 surfaces | keep the current contract |
| D-13 | Who may be an advertiser (any authenticated seller, or only a published store) | it decides AD-01 | published store, matching the existing campaign rules |
| D-14 | The prohibited-claims list for ad text | validation stays empty without it | supply the policy; the code already accepts it as data |
| D-15 | Who moderates ads, and the rejection reasons | AD-06 needs a queue owner | a named admin role; reasons from a fixed vocabulary |
| D-16 | Invalid-traffic thresholds (burst size, click window) | AD-10 rules need numbers | start strict, record, then tune with the owner |
| D-17 | Ads budget and wallet interfaces before Claude's financial phase | the shapes become a contract | approve interfaces with the payment gate off |

---

## 4. Blockers, stated plainly

| Blocker | Type | Who clears it |
|---|---|---|
| Commits not on GitHub | access | owner |
| No staging database with `0088` | environment | owner |
| No provider keys | access | owner |
| OCR models absent | provisioning | owner or operator |
| `push_tokens` missing | schema | owner approval, then FreeBuff |
| No browser session | tooling | this environment |
| No live model budget | cost | owner |
| Multi-integration trust limit | design | owner decision |

---

## 5. The final question, answered

> **If I were personally responsible for delivering the best possible JassimAI 1.0, using the best work from Google, FreeBuff, Claude and every previous contributor, exactly how would I build it from the first user message to the successful completion of every supported task?**

### 5.1 The base I would start from

`origin/release/jassimai-1.0` at `0d781aab`. Not `main`. Not FreeBuff's branch as-is. This base already has the newest schema, the conversation-native catalog import, entity cards and Google's UX work.

### 5.2 The components I would preserve unchanged

| Component | Why |
|---|---|
| `ai/smart-turn.ts` + `ai/conversation-runtime.ts` | the only runtime; one place where a turn happens |
| `ai/tool-registry.ts` + `MODEL_LOOP_TOOL_ALLOWLIST` | the only tool gate |
| `ai/model-gateway.ts` | fail-closed paid switch, breakers, fallback |
| `ai/action-foundation.ts` + `ai/action-receipts.ts` | the only authority path; model text cannot claim a write |
| `surface-composition.ts` + `card-envelope.ts` + `ComposedSurfaceView` | the only card contract and renderer |
| `src/connect/*` | the only Connect framework |
| `lib/catalog-import/*` | the only PDF journey with retention and review |
| `ai/arabic-normalization.ts` + reference resolution | the Arabic understanding that makes «الثاني» work |

### 5.3 The components I would improve

| Component | Change |
|---|---|
| `src/integrations/*` | keep as the provider boundary; add durable counters and traces |
| `ai/maps-turn.ts` | keep; add a scoped location grant when the owner allows it |
| `integrations/push.ts` | keep the sender; give it a table (`0090`) |
| `dinar/src/features/ai/surface` | keep `ComposedSurfaceView`; keep Google's shell as an inner adapter |
| `routes/ai.ts` | import the existing streaming module; one voice endpoint |
| admin | read the existing readiness JSON in a panel; add revoke |

### 5.4 The components I would build

1. `0089_catalog_intake_ocr` — FreeBuff's OCR and layout content, rebased onto the release row shape.
2. `0090_push_tokens` — token, user, device, consent time, last seen, invalidated-at.
3. A durable usage and trace store, with a periodic flush.
4. A declarative `DIAGRAM` primitive (typed nodes and edges only) for scenarios 20 and 21.
5. A section-patch update path so «بسّط الرسم» edits the current card.
6. A file-processing queue with per-import progress.
7. A server-side comparison step that reads typed search results (scenario 16).

### 5.5 The build sequence

1. Push the branch. 2. Rebase onto `0d781aab`. 3. Reconcile migrations. 4. One provider stack per need. 5. Bring up isolated staging. 6. Verify each capability with a real key and a trace: routing, search, maps, voice, email, push, catalog, OCR, connect. 7. Close the UI gaps. 8. Make admin durable. 9. Run the 31 scenarios with the owner's sign-off.

This is the roadmap in `JASSIMAI_IMPLEMENTATION_ROADMAP.md`, with its stop conditions.

### 5.6 The acceptance criteria I would hold myself to

- A turn either completes with data the server can prove, or says plainly that it could not. No invented product, price, rating, place or delivery time.
- A written action is visible in the ledger and in a receipt before any text claims it happened.
- A guest is told what needs an account, at the moment the action is attempted.
- Every card is built by the server from typed fields, validated, and rendered by one component.
- Every provider call has a gate, a cap, a typed error and a trace.
- No capability is called verified until a real call in staging produced the evidence and a named person accepted it.

### 5.7 What I would refuse to do

- Merge into `main`, deploy, or activate a paid service without approval.
- Add a second conversation engine, a second card renderer, a second Connect framework, or a second search stack.
- Weaken the tool allowlist to make a demo look better.
- Renumber or rewrite a migration.
- Claim that a build proves the product works.

---

## 6. Document index

| # | File |
|---|---|
| 1 | `FREEBUFF_VS_GOOGLE_CAPABILITY_COMPARISON.md` |
| 2 | `JASSIMAI_COMPLETE_SOURCE_AND_CONTRIBUTION_INVENTORY.md` |
| 3 | `JASSIMAI_COMPLETE_END_TO_END_ARCHITECTURE_PROPOSAL.md` |
| 4 | `JASSIMAI_31_SCENARIOS_ACCEPTANCE_MATRIX.md` |
| 5 | `PDF_OCR_CATALOG_ACCEPTANCE_REPORT.md` |
| 6 | `JASSIMAI_UNIFIED_CONVERSATION_AND_SMART_UI_REPORT.md` |
| 7 | `JASSIMAI_ADMIN_AND_INTEGRATIONS_READINESS.md` |
| 8 | `JASSIMAI_SECURITY_PERFORMANCE_AND_RELIABILITY_PLAN.md` |
| 9 | `JASSIMAI_IMPLEMENTATION_ROADMAP.md` |
| 11 | `JASSIM_ADS_SOURCE_PRESERVATION_AND_BUILD_MAP.md` |
| 12 | `IMPLEMENTATION_EVIDENCE_LOG.md` |

**Implementation has started.** Phase 0 (isolated build branch and baseline) and the first Ads step (creative validation, AD-03) are on `freebuff/jassimai-1.0-build`; the evidence is in `IMPLEMENTATION_EVIDENCE_LOG.md`. Nothing is merged, deployed or charged. Claude's independent review and the owner's approval still gate integration, production, paid services and release.
