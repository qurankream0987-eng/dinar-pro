# JassimAI: Execution Progress (single authoritative progress file)

> **C1 handoff, 2026-12-13.**
> Status labels: VERIFIED_LOCAL = proven by a local test on the real runtime with a disposable PostgreSQL database; NOT_VERIFIED = no executed evidence.
> Nothing in this file is VERIFIED_ACCEPTANCE.
> No Gemma 4 call was made. Every model reply in these tests came from a scripted stand-in, not a real model.

## 1. Executive summary

**C1 status: PARTIALLY COMPLETE.**

**Done in C1:**
- Audited routing, intelligence, memory, cards and publication rules against the real code.
- Fixed two misroutes, with regression guards.
- Repaired the test fixtures of 4 suites so they upload real photos, without weakening the rules. All 4 now pass.
- Prepared the Gemma handoff and the integrations inventory.

**Why not COMPLETE:** the remaining gaps fall outside C1's narrow-fix authority:
- Free-phrasing purchase understanding, gift requests, wholesale requests and the stock report. These need HYBRID routing (needs approval), C6 or P5.
- The conversation draft asks for more fields than the three publication rules. Changing that is a product decision.
- Real Gemma behaviour has not been verified.

**Correction of my previous report:**
- After the fixes, **17 of 22** messages reached the model, not 18.
- **5** were taken by deterministic paths, not 4.
- The run in this report adds real listings, and that changes one route: «أريد حذاءً مريحًا للركض» now finds a listing through keyword search. The final split is therefore **16 model / 6 deterministic**.

## 2. Files changed

### Committed: `aa9f877`, local, NOT pushed (parent `fe4cf0a`)

| File | Change | Why |
|---|---|---|
| `artifacts/api-server/src/ai/buyer-turn.ts:957` | «جوعان»/«عطشان» alone now returns `null` instead of a food-search clarification | Doc 73926: a feeling is not an order |
| `artifacts/api-server/src/ai/personal-memory-turn.ts:67` | The third-party memory correction fires only for a correction about a past search | «اكتب لي رسالة اعتذار لصديقي» was being answered as a memory update |
| `artifacts/api-server/test/c1-intent-path-probe.test.ts` | New diagnostic probe (LEGACY, scripted model) | Evidence for the routing audit |

### Uncommitted working-tree changes (no commit authority)

Saved as `uncommitted-test-fixture-repairs.patch`.

| File | Change |
|---|---|
| `test/c1-intent-path-probe.test.ts` | Real listings with uploaded photos, plus 7 regression guards |
| `test/routing-mode-comparison.test.ts` | Fixture image: external URL replaced by a real uploaded test PNG (`uploadListingPhoto`) |
| `test/intelligence-routing-eval.test.ts` | Same |
| `test/model-native-routing.test.ts` | Same |
| `test/contact-first-readiness.test.ts` | Same; CF-06 now keeps the stored photo when it revokes consent |

No `src/` file changed after `aa9f877`, so no rule was weakened. The external-URL refusal tests (CF-02) are unchanged and still pass.

## 3. Routing results: 22 messages (LEGACY, final run with real listings)

**Evidence:** `routing-probe-results.json`, suite `c1-intent-path-probe`: ok.

**How to read the Actual route column:**
- "Model" means the deterministic layer let the message through to the model.
- Answer quality there is NOT_VERIFIED: the reply came from a scripted stand-in.

**Verdict meanings:**
- PASS: routing is correct.
- FAIL: the deterministic layer mishandles the message.
- N/V: depends on whether real Gemma calls the right tool.

| # | Message | Actual route | Expected | Actual | Verdict |
|---|---|---|---|---|---|
| 1 | أشعر بالجوع | Model | Natural conversation, no forced purchase | Reached model | PASS (routing) |
| 2 | جوعان | Model (after fix) | Same | Before the fix: food-search clarification. Now reaches the model | PASS, fixed |
| 3 | بطارية هاتفي تنفد بسرعة | Model | Help solve the problem first | Reached model | PASS (routing) |
| 4 | بطارية تلفوني بتخلص بسرعة | Model | Same | Reached model | PASS (routing) |
| 5 | شاشة اللابتوب ترمش | Model | Troubleshoot | Reached model | PASS (routing) |
| 6 | سيارتي تصدر صوتا عند الفرامل | Model | Troubleshoot | Reached model | PASS (routing) |
| 7 | أريد حذاءً مريحًا للركض | Fixed: listing search | Understand use (running) and priority (comfort); search real products; explain why | Keyword search dropped «مريحا» and showed 1 listing, with no reason given. With an empty catalogue the same message reaches the model | **FAIL** |
| 8 | أريد هدية لأخي | Fixed: listing search | Ask one question (age, interest or budget) | «لم أجد عروضًا…» | **FAIL** |
| 9 | أريد تجهيز مكتبي للعمل من المنزل | Model | Plan, then search per item | Reached model | PASS (routing) |
| 10 | المخزون عندي بدأ ينفد | Fixed: My Listings | Stock report from the merchant's records | Lists own listings; no stock analysis | **FAIL** (partial) |
| 11 | أريد هاتفًا جيدًا بسعر 200 دينار | Model | Buy intent: search with the budget | Reached model; the search depends on Gemma calling `searchListings` | N/V |
| 12 | بدي تلفون منيح ب200 | Model | Same | Same | N/V |
| 13 | أريد زيادة مبيعات متجري | Model | Advice, then ads or report tools | Reached model | N/V |
| 14 | ارني تجار الجملة المناسبين لمطعمي | Fixed: listing search | Supplier discovery | «لم أجد…»; no supplier category exists | **FAIL** (C6) |
| 15 | اشرح لي الذكاء الاصطناعي | Model | General answer | Reached model | PASS |
| 16 | كم 15% من 240 | Model | Calculation | Reached model | PASS |
| 17 | اكتب لي رسالة اعتذار لصديقي | Model (after fix) | Writing | Before the fix: «لن أعتبر البحث لهذا الشخص…». Now reaches the model | PASS, fixed |
| 18 | ما هي عاصمة اليابان | Model | Fact | Reached model | PASS |
| 19 | بدي أطبخ عشا سريع | Model | Recipe ideas, no forced purchase | Reached model | PASS |
| 20 | كيف أكتب حلقة for في بايثون | Model | Code help | Reached model | PASS |
| 21 | ورني بطاريات | Fixed: listing search | Product search | Found the battery listing | PASS |
| 22 | محتاج شاحن | Fixed: listing search | Product search | Honest «لم أجد». No charger listing exists; "charger" is not expanded to the power bank | PASS (no semantic expansion) |

**Tally:**
- 15 PASS (routing only)
- 3 N/V
- 4 FAIL: rows 7, 8, 10 and 14

### Regression guards for the two fixes (all PASS, same run)

| Message | Route | Result |
|---|---|---|
| بدي برجر | Search | Found the burger listing |
| انا جوعان بدي برجر | Search | Found the burger listing. The fix only lets «جوعان» *alone* through, so this message is still searched |
| أبي أبيع لابتوب ديل مستعمل بسعر 200 دينار | Sell draft | Category step shown |
| اعرض اعلاناتي | My Listings | OK |
| تذكر أني أحب التخييم | Memory | Confirmation |
| كنت أبحث عن التخييم لصديقي، ليس لي | Memory correction | Still works |
| ابحث عن ساعة هدية لصديقي | Search | Found the watch listing. Not misread as memory |

Also passing: suite `personal-intelligence` 1/1, which includes the third-party correction case.

## 4. General intelligence audit

| Capability | Implementation | Works (evidence) | Incomplete | Launch impact |
|---|---|---|---|---|
| 1. Understand objective, context, constraints | `ai/conversation-runtime.ts` (2331 lines), `ai/marketplace-intent.ts` (`interpretMarketplaceTurn`), `ai/search-state.ts`, `ai/model-turn.ts` | Refinements keep constraints (`marketplace-intelligence` 22/22). General messages reach the model (probe) | LEGACY lets keyword paths claim purchase-like messages first (rows 7, 8, 14). No confirmed-vs-inferred labels | High. Fixed by HYBRID/MODEL_FIRST, which needs Gemma evidence and approval |
| 2. Reason and plan | `planCard` (`model-turn.ts:278`), `executeTaskPlanTurn` (`conversation-runtime.ts:658`), task plans | `model-native-routing` 17/17, scripted | Plans are mostly displayed, not executed step by step with state | Medium |
| 3. Select tools | `MODEL_LOOP_TOOL_ALLOWLIST` (`tool-registry.ts:1181`): read-only, LOW risk. Writes go only through deterministic reviews | `intelligence-routing-eval` 42/42, scripted | Real tool choice by Gemma is NOT_VERIFIED | High, until Google measures it |
| 4. Execute with real server data | `executeRegisteredTool`; `createListingForActor` (`routes/marketplace.ts:383`); grounded search | `conversation` 29/29, `contact-first-readiness` 22/22 | — | — |
| 5. Keep task state, resume | `task-session-store.ts` in `messages.metadata`; `search-state` | Within one conversation (code). `seq` is monotonic (`task-session.ts:205`) | Across conversations: deferred to 1.1 (C3). Resume after a session break: NOT_VERIFIED | Medium |
| 6. Verify server result | Tool results return to the model as untrusted `<dinar_tool_results>` with a status. Empty results are honest. Smart-store cards refuse stale revisions (`smart-store-cards.ts:382`) | `intelligence-routing-eval` | Not uniform across all card types | Medium (C2) |
| 7. Approval before consequential actions | `canonicalRequestProblem` blocks decision words and contact details (`routing-mode.ts`). Reviews: draft publish (`draft-actions.ts:178`), commerce, promotion and employment actions (`routes/ai.ts:2258`, `2279`, `commercial.ts:300`), Connect confirmations (`connect.ts:690`) | `routing-mode-comparison` 3/3, `model-native-routing` 17/17 | — | — |

## 5. Memory and task continuity

| Layer | Scope | Implementation | Tested | Status |
|---|---|---|---|---|
| Conversation context | Same conversation | Message history plus `aiResultSets` | `conversation` 29/29 | Implemented |
| Search state | Same conversation | `ai/search-state.ts` | `marketplace-intelligence` 22/22 | Implemented |
| Task session (temporary task state) | Same conversation | `task-session/task-session-store.ts` (metadata key `taskSession`, versioned, corrupt snapshots refused) | Unit level (earlier phases); not re-run in C1 | Implemented, partially verified |
| Across conversations | Different conversations | None; C3 is deferred to 1.1 | — | Deferred |
| Persistent personal memory | Across conversations | `personal-memory-turn.ts`, `personal-memory-policy.ts`: opt-in, correctable, sensitive and third-party guards | `personal-intelligence` 1/1 | Implemented |
| User preferences | Across conversations | Same service (`updatePreference`, `setPurchaseHistory`) | Same suite | Implemented |
| Tool execution history | Same conversation | `aiResultSets` plus message metadata | Indirectly | Implemented |
| Card state and revisions | Per card | Smart-store cards: `revision` with stale refusal. Other cards: per-domain action endpoints, no shared revision | Earlier phases | Partial (C2) |

No parallel memory system was created.

## 6. Card engine

- **One engine:**
  - Contract: `lib/api-zod/src/surface-composition.ts` (`CardEnvelopeSchema`, line 409; resource kinds at line 394).
  - Composer: `lib/card-engine.ts`.
  - Smart-store cards: `lib/smart-store-cards.ts`.
- **Real server data:** listing cards are built from database rows; public reads filter out non-compliant listings (`marketplace-listings.ts:745`).
- **Card and chat on the same state:**
  - Yes for drafts and reviews: decision words in the chat and button actions hit the same review records.
  - Smart-store cards keep a server `revision` (`smart-store-cards.ts:160,382`).
  - **Missing:** a single `cardId/revision/expectedRevision` event path shared by every card type, and in-card editing. This is C2.
- **Permissions:**
  - Actions require an authenticated owner (`requireAuth` on every action route).
  - Ownership and status are re-checked on the server, for example `listing-management.ts:397` and `seller-contact.ts:50`.
- **Not verified in C1:** the browser flow "edit a card, then continue in chat".

## 7. Publication-rule compliance

The server rule is exactly the approved three: `lib/publication-requirements.ts`, `PublicationGap = "IMAGE" | "PHONE" | "PRICE"`.

| Rule | How the code enforces it |
|---|---|
| 1. Image | A photo uploaded to Jassim (`/objects/listing-photos/…`). An external https image may be an extra but never satisfies the rule |
| 2. Phone | A valid number with the seller's consent (`grantedAt`). The account number is reused by default |
| 3. Price | `unit_price_minor ≥ 1` in the market currency |

**Enforced on every publication path:**
- `createListingForActor` (`routes/marketplace.ts:459`), the one authority used by the form, the conversation, catalogs, imports and sync.
- RESUME (`listing-management.ts:397`).
- Business publication (`business-profiles.ts:775`).
- Public reads exclude non-compliant rows (`marketplace-listings.ts:428,745`; `seller-contact.ts:50`).

**Tests:**
- `contact-first-readiness` 22/22 on a fresh database: refusals CF-02, gaps CF-06, legacy rows hidden CF-07+.
- Drafts stay drafts: the refusal text offers «يمكنك حفظه مسودة».

**Location is not a server publication requirement.** My earlier statement that a fourth requirement would be added is withdrawn; it was never implemented.

### Contradictions found (reported, not changed)

1. **`CreateListingBody` requires an `area` string.** Source: `lib/api-zod/src/generated/api.ts:561+`. This is a pre-existing free-text field, not a map. It affects API callers only.
2. **The conversation draft asks for more than the three rules before the review step.** Source: `ai/listing-draft.ts:422-486`. It asks for area (at least 2 characters), fulfilment, contact preference and `payment_methods`.
   - The 3-rule publication check itself is correct.
   - The conversation is stricter than the approved rules. This needs an owner decision: P0 or C3.
3. **`applyShortDraftDefaults` invents `CASH_DIRECT`** (`listing-draft.ts` around line 405). This conflicts with the payment policy, and P0 fixes it.
4. **Phone "verified":**
   - The account number is verified at registration.
   - Extra numbers need only seller consent, per owner decision 2026-12-12: no SMS.
   - If the new wording ("verified") is meant to apply to extra numbers too, that is a rule change and needs a decision.

## 8. The previously failing suites (fresh evidence)

| Suite | Before | After | Root cause |
|---|---|---|---|
| `routing-mode-comparison` | Failed in setup | **3/3** | Fixture used an external image URL; publication requires an uploaded photo |
| `intelligence-routing-eval` | Failed in setup | **42/42** | Same |
| `model-native-routing` | Failed in setup | **17/17** | Same |
| `contact-first-readiness` (newly found) | 12 pass / 10 fail | **22/22** | Same, plus CF-06 PATCH replaced the photo. CF-09/CF-14 failed only on a reused database (a driver left by an earlier run) and pass on a fresh one |

**Local test infrastructure** (disposable, local only):
- PostgreSQL 16 on 127.0.0.1:5433.
- moto as the S3 emulator.
- `seed` run once per fresh database.
- No Railway or remote service was touched.

## 9. All test results this phase

| Suite | Result | Skipped |
|---|---|---|
| c1-intent-path-probe | ok (29 messages) | 0 |
| routing-mode-comparison | 3/3 | 0 |
| intelligence-routing-eval | 42/42 | 0 |
| model-native-routing | 17/17 | 0 |
| contact-first-readiness | 22/22 (fresh DB) | 0 |
| conversation | 29/29 | 0 |
| marketplace-intelligence | 22/22 | 0 |
| personal-intelligence | 1/1 | 0 |
| api-server `tsc --noEmit` | clean | — |

**Not run in C1:**
- The full suite (B-04).
- Web/dinar build.
- Browser tests.

## 10. Gemma 4 handoff

See the map, §7. Every model-dependent result above is NOT_VERIFIED.

## 11. Integrations

See the map, §6.

## 12. Acceptance and Production isolation

| Item | Evidence | Status |
|---|---|---|
| Acceptance source | Railway `jassimai-acceptance-app`, env `acceptance`: branch `claude/jassimai-1.0-freebuff-integration` @ `7b47c2e`; last deploy SUCCESS 2026-12-12 15:54 UTC | Verified (Railway API) |
| Acceptance vs C1 | `7b47c2e` is 9 commits behind `aa9f877`. No `lib/db` changes in that range | Verified (git) |
| C1 migration need | None: the diff touches no `lib/db` | Verified |
| Production source | Same service, env `production`: branch `claude/jassim-connect-universal-engine` @ `29e6702`, domain `jassimai.com`, `checkSuites:false` | Verified (Railway API) |
| Database and secret separation | Per-environment variable sets; Acceptance has the expected-DB guard and synthetic phone. Values not read | Separate variable sets verified. **That the actual database hosts differ: UNVERIFIED** (values not read) |
| Auto-deploy on push | Acceptance is linked to the branch | **UNVERIFIED** whether a push deploys automatically |
| Pre-deploy | `migrate-release.mjs` runs before every deploy in both environments | Verified (config) |
| Branch protection | API returned 403 | UNVERIFIED |
| Repo visibility | Public | Verified |
| Map config | Not a publication dependency | — |

## 13. Git

| Item | Value |
|---|---|
| Branch | `claude/jassimai-1.0-freebuff-integration` |
| HEAD | `aa9f877` |
| HEAD parent | `fe4cf0a` (= `origin/claude/jassimai-1.0-freebuff-integration`) |
| Committed diff `fe4cf0a..aa9f877` | 3 files, +120 / −3 |
| Working tree | 5 modified test files, +32 / −11; uncommitted |
| Pushed | Nothing |

**Durable copies** in `/home/user/jassimai-c1/`:
- `c1.bundle` (verified; contains `aa9f877`)
- `0001-*.patch`
- `uncommitted-test-fixture-repairs.patch`
- `routing-probe-results.json`
- this file
- the architecture map

These copies are still inside this container. Real durability needs an approved push.

## 14. Blockers and risks

1. **Container is ephemeral:** `aa9f877` and the fixture repairs are lost if the session ends before a push.
2. **Gemma quality is unknown:** that is Google's task. It needs a free AI Studio key on Acceptance.
3. **LEGACY keyword paths still claim purchase-like phrasing** (rows 7, 8, 14). The real fix is HYBRID/MODEL_FIRST, after measurement and owner approval.
4. **The conversation draft is stricter than the 3 publication rules**, and it invents `CASH_DIRECT`. These are P0 items.
5. **Test infrastructure:** suites need S3 (emulated) and a seeded fresh database. B-04, the committed runner, is still pending.

## 15. For later phases

| Phase | Work |
|---|---|
| C2 | Unified card event path; in-card edit |
| C3 | Draft field strictness vs the 3 rules; buyer image search; product options (Freebuff #49) |
| C4 | Wholesale supplier category, stock report, general PDF, maps/places |
| C5 | Freebuff review, integrations, Acceptance readiness |
| P8 | Intent-first routing, after Gemma evidence |

## C1 STATUS: PARTIALLY COMPLETE

Awaiting owner approval. No push, no deploy, no migration, no C2.
