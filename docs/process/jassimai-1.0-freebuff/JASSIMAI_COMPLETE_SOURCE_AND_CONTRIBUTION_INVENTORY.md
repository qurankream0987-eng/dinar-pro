# JassimAI 1.0 — Complete Source and Contribution Inventory

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Method | Read-only git inspection: `for-each-ref`, `merge-base --is-ancestor`, `ls-tree`, `git grep <ref>`, `git show <ref>:path`, `git ls-remote` |
| Repository | `product-options-v1`, remote `origin` = `qurankream0987-eng/dinar-pro` |

Every row below was read from a git object in this clone. Nothing is quoted from memory.

---

## 1. Anchor commits

| Role | Ref | SHA | Date | Note |
|---|---|---|---|---|
| GitHub `main` | `origin/main` | `b1b20e513ed25952bc086778fb71af88adcc54ba` | 2026-10-26 | "chore: create sanitized DINAR source export". **One commit, no history.** Migrations stop at `0039`. **[V]** |
| Integration base used by Claude | `origin/claude/pdf-catalog-import-cards` | `187d106ec057e52848f9d920b24804e07a2f7bf1` | 2026-12-05 | Migrations through `0087_catalog_imports`. **[V]** |
| 1.0 release line | `origin/release/jassimai-1.0` | `0d781aab…` | 2026-12-07 | G-02 merge: `0088` + entity cards + `0087` catalog import. **[V]** |
| Google 1.0 handoff package | `origin/audit/jassimai-unification-2026-12-07` | `540f0ecd…` | 2026-12-07 | `docs/process/jassimai-1.0-google/*`, evidence `G-00`..`G-18A`. **[V]** |
| Google card engine | `origin/google/universal-smart-card-engine` | `4db5d563…` | 2026-12-06 | 1 commit, 16 files, on `2393631`. **[V]** |
| FreeBuff base | `origin/freebuff/product-options` | `83041cc91a0091874fd7595198841d8de0ec84cf` | 2026-12-07 | Last pushed FreeBuff commit. **[V]** |
| FreeBuff integration layer | `freebuff/integrations-1.0` | `97ed0221…` | 2026-12-10 | Local only. **[V]** |
| FreeBuff verification round | `freebuff/integrations-1.0` | `13d5bb81f4a16c25056b288f1d66626936d98af9` | 2026-12-10 11:50 +0300 | Local only. **[V]** |
| FreeBuff Connect engine (deferred) | `origin/freebuff/jassim-connect-universal` | `d9704676…` | 2026-12-02 | 7 ahead / 120 behind base. **[V]** |

### 1.1 Verified availability of `13d5bb81`

```
git cat-file -t 13d5bb81            -> commit
git branch -a --contains 13d5bb81   -> freebuff/integrations-1.0   (local only)
git ls-remote origin 'refs/heads/freebuff/*'
  d9704676…  refs/heads/freebuff/jassim-connect-universal
  83041cc9…  refs/heads/freebuff/product-options
```

**Result:** `13d5bb81` and its parent `97ed0221` are **not available remotely**. Google, Claude and the owner cannot fetch them. The missing access is an owner action (push approval). No claim in any FreeBuff report should be treated as reviewable by another agent until that push happens. **[V]**

### 1.2 Ancestry

```
merge-base(freebuff/integrations-1.0, origin/release/jassimai-1.0) = cf28c94a
commits on freebuff since 83041cc9: 13d5bb81, 97ed0221
commits on release missing from freebuff: 11
```

The 11 missing commits, oldest first: `a15b6875`, `8f7d9066`, `050ca889`, `23d1b4ec`, `c8b44ca4`, `187d106e`, `ae64cef2`, `067eb619`, `a8f7aee7`, `5c6fa1e2`, `c8ad6e77`, `0d781aab`. **[V]**

Consequence: FreeBuff's tree has **no** `lib/api-zod/src/entity-card.ts`, **no** `0088_contact_first_readiness.sql`, and **no** `lib/catalog-import/*`. It has its own `src/catalog/*` and `0087_catalog_pdf_ocr.sql`. Diff against release: 428 files, +16,795 / −12,340. **[V]**

---

## 2. Contributors

`git log --all --format=%an | sort | uniq -c`:

| Author string | Commits | Interpretation |
|---|---|---|
| `Claude` | 471 | Claude's branches: runtime, cards, PDF, core readiness, 1.0 tasks G-00..G-18A |
| `qurankream0987-eng` | 466 | Owner account; includes FreeBuff commits (author string is the local git identity) |
| `Saloom Ghalih` | 152 | Earlier application work |
| `Jassim Build Agent` | 30 | Google-side build agent |
| `Qoder`, `Qoder Agent`, `qoder` | 29 | Qoder waves D1–D17 |
| `Replit Agent` | 1 | Replit hardening |
| `DINAR Export` | 1 | The sanitized export |

**Limitation to state openly:** the FreeBuff commits carry the owner's author string, so authorship is proven by branch name and commit message, not by the author field. **[V]**

---

## 3. Branch inventory by contributor prefix

| Prefix | Remote branches | Newest | Representative content |
|---|---|---|---|
| `google/` | 46 | `google/universal-smart-card-engine` 2026-12-06 | AI slices `ai-01..07`, UX `g-ux-01..06`, cards `g1..g6`, Connect, Ads, smart stores |
| `claude/` | 58 | `claude/jassimai-1.0-stabilization` 2026-12-07 | 1.0 G-03..G-18A, core readiness, PDF import, Connect engine, Ads, payments |
| `codex/` | 6 | `codex/advanced-general-ai` 2026-11-11 | general AI, functional audit, Railway fixes |
| `replit/` | 10 | `replit/dinar-pre-staging-hardening-*` 2026-11-08 | pre-staging hardening |
| `qoder/` | 8 | `qoder/temp-principal-sixwave-closure` 2026-11-04 | waves D1–D17 evidence |
| `freebuff/` | 2 remote (+1 local) | `freebuff/product-options` 2026-12-07 | product options, integrations 1.0 (local), Connect (deferred) |
| `release/`, `audit/`, `agent/`, `docs/`, `antigravity/`, `recovery/`, `fork/` | 8 | `release/jassimai-1.0` 2026-12-07 | release line, audit package, commerce build |

Total remote branches at inspection: **152** (matches Claude's branch map). **[V]**

---

## 4. Capability matrix

Classifications: VERIFIED_IMPLEMENTATION, IMPLEMENTED_NOT_WIRED, WIRED_NOT_VERIFIED, UNIT_TESTED, INTEGRATION_TESTED, RUNTIME_VERIFIED, ACCEPTANCE_VERIFIED, DUPLICATED, REGRESSION, INCOMPLETE, MOCK_ONLY, DOCUMENTED_ONLY, DEFERRED, BLOCKED, NOT_FOUND.

### 4.1 Conversation runtime

| Capability | Author | Branch / commit | Files | Connected | Duplicated | Tested | Runtime | Safe to reuse | Classification |
|---|---|---|---|---|---|---|---|---|---|
| Turn execution | Claude | base `0d781aab` | `ai/conversation-runtime.ts` (2,304), `ai/smart-turn.ts` (3,223) | yes, `routes/ai.ts` | no | 391 suites | never with a live model | yes | VERIFIED_IMPLEMENTATION (mock-verified only) |
| Intent and Arabic | Claude | base | `ai/intent.ts` (448), `ai/arabic-normalization.ts` (543) | yes | no | yes | no live evidence | yes | UNIT_TESTED |
| Context and references | Claude | base | `ai/conversation-memory.ts` (455), `ai/action-foundation.ts:240` | yes | no | yes | no | yes | UNIT_TESTED |
| Model routing | Claude | base | `ai/model-gateway.ts` (1,398) | yes | no | GM-10 etc. | no | yes | IMPLEMENTED + UNIT_TESTED |
| Token streaming | Google | G-05 in base | `ai/dual-channel-stream.ts` (22) | **no importer** | no | route test only | no | yes | IMPLEMENTED_NOT_WIRED |
| Cancellation on Stop | Google | G-06 `5861d247` | `routes/ai.ts` | yes (base) | no | yes | no | yes | WIRED_NOT_VERIFIED |
| Agent loop | Google | G-08 `a9acea12` | `ai/model-turn.ts`, flag `DINAR_AI_AGENT_LOOP` | behind flag, off | no | mock | no | yes | IMPLEMENTED_NOT_WIRED |
| Live-quality harness | Google | G-08b | `evidence/G-08b-JIQ-1.0-mock.jsonl` | n/a | no | 330 scenarios, 328/330 | mock | yes | MOCK_ONLY |

### 4.2 Cards and Generative UI

| Capability | Author | Files | Connected | Tested | Classification |
|---|---|---|---|---|---|
| Composed surface contract | Claude | `lib/api-zod/src/surface-composition.ts` | yes | `composed-surface.test.tsx`, safelist tests | VERIFIED_IMPLEMENTATION (mock) |
| Token + semantic registry | Claude | `lib/api-zod/src/conversation-runtime.ts` (49 surfaces, 29 core tokens, 13 families) | yes | registry tests | VERIFIED_IMPLEMENTATION |
| Card envelope | Claude | `ai/card-envelope.ts` (309), `buildCardEnvelope:223` | yes, 5 call sites in `routes/ai.ts` | yes | INTEGRATION_TESTED |
| Renderer | Claude | `dinar/src/features/ai/surface/ComposedSurface.tsx` (154) | yes, `ConversationContent.tsx:1072,1128` | yes | VERIFIED_IMPLEMENTATION |
| Unified card shell | Google | `surface/UnifiedCardShell.tsx` (270) | yes (adapter) | g1 tests | INTEGRATION_TESTED |
| Card continuity | Google | `surface/card-continuity.tsx` (265) | yes | g1 tests | INTEGRATION_TESTED |
| Universal card engine | Google | `4db5d563`, 16 files | **no** (not merged) | engine review M1–M3 | IMPLEMENTED_NOT_WIRED |
| Charts (line/donut/table) | Claude | `surface/SeriesDrawing.tsx` (63), `DataPrimitives.tsx` (127) | yes | phase1 harness | INTEGRATION_TESTED |
| Infinite-card schema (A2UI-inspired) | Claude | `infinite-cards/schema.ts` | unknown | — | INCOMPLETE |

### 4.3 Integrations (FreeBuff layer)

| Integration | Files | Connected to a route? | Connected to conversation? | State recorded |
|---|---|---|---|---|
| Vercel AI Gateway | `integrations/vercel-ai-gateway.ts` (283) | no | no | UNIT_TESTED |
| OpenRouter | `ai/model-gateway.ts`, `ai/free-model-policy.ts` | yes | yes | INTEGRATION_TESTED |
| Web search + fetch | `integrations/web-search.ts` (98), `ai/web-research.ts`, `ai/web-reader.ts` | yes (gate) | yes (`smart-turn.ts:2355`) | UNIT_TESTED |
| Google Maps | `integrations/google-maps.ts` (279), `ai/maps-turn.ts` | yes | **yes** (`findNearbyPlaces`) | UNIT_TESTED |
| Voice | `integrations/voice.ts` (179), `routes/voice.ts` (98) | yes | no client | UNIT_TESTED |
| Files / PDF / OCR | `src/catalog/*` | yes (`routes/catalog.ts` 208) | no | INTEGRATION_TESTED |
| Email | `lib/resend-*.ts`, `routes/email.ts` (355) | yes | no turn | INTEGRATION_TESTED |
| Push | `integrations/push.ts` (197) | no caller | no | IMPLEMENTED |
| Monitoring | `integrations/tracing.ts` (74) | in-process | n/a | INTEGRATION_TESTED |
| Security | `lib/auth.ts`, `abuse-guard.ts` | yes | n/a | INTEGRATION_TESTED |
| Usage and cost | `integrations/usage-counters.ts` (51), `lib/ai-usage.ts` | in-process | n/a | INTEGRATION_TESTED |
| Universal Connect | `src/connect/*` (19 files, 7,918) | yes (`routes/connect.ts` 700) | yes (`connect/conversation.ts`) | INTEGRATION_TESTED |

### 4.4 PDF, OCR and catalog

| Capability | Author | Branch | Files | Connected | Classification |
|---|---|---|---|---|---|
| PDF upload → drafts → review → publish | Claude | release `a15b6875`..`187d106e` | `lib/catalog-import/*` (5 files), `routes/catalog-imports.ts` | yes, conversation + `ChatComposer` | INTEGRATION_TESTED |
| Feature switch | Google | G-13 `ddb2f41d` | `lib/catalog-import/flag.ts` | yes, default off | VERIFIED_IMPLEMENTATION |
| Local OCR port (ara+eng) | FreeBuff | `cf28c94a` tree | `catalog/ocr-port.ts` (141) | no route consumer beyond `pdf-intake` | UNIT_TESTED |
| Table/layout reconstruction | FreeBuff | same | `catalog/text-layout.ts` (245) | yes, inside intake | UNIT_TESTED |
| Smart-catalog projection | FreeBuff | same | `catalog/smart-catalog-contract.ts` (145) | yes | UNIT_TESTED |
| Draft review model | FreeBuff | same | `catalog/catalog-draft.ts` (242) | yes | UNIT_TESTED |
| Migration | both | conflicting | `0087_catalog_pdf_ocr.sql` vs `0087_catalog_imports.sql` | — | **REGRESSION RISK** |

### 4.5 Connect

| Capability | Author | Files | Connected | Classification |
|---|---|---|---|---|
| Partner discovery | Claude | `connect/partners.ts` (1,716) | yes | VERIFIED_IMPLEMENTATION |
| Domain discovery | Claude | `connect/domains.ts` (350), `connect/conversation.ts` | yes (sandbox only) | INTEGRATION_TESTED |
| Site ingest | Claude | `connect/universal-site-ingestor.ts` (147) | yes | INTEGRATION_TESTED |
| OAuth and scopes | Claude | `connect/oauth.ts` (159), `partners.ts` | yes | INTEGRATION_TESTED |
| Finance and agreements | Claude | `connect/finance.ts` (783), `agreements.ts` (500) | yes | DEFERRED for 1.0 scope |
| Universal commerce engine | FreeBuff | `d9704676` | **no** | DEFERRED |

---

## 5. Missing work (not found on any inspected ref)

| Item | Evidence |
|---|---|
| `push_tokens` table | `git grep push_tokens` matches documents only, on both branches |
| Any live-provider integration test | all suites use a mock gateway |
| Maps directions/ETA origin grant | the only device grant is delivery (`docs/dinar-next/DINAR_MAPS_DELIVERY_TRACKING.md`) |
| Durable usage counters / traces | `integrations/usage-counters.ts` is in-process |
| `origin/main` history | one commit |
| Documents cited by earlier briefs (`STAGING_VS_PRODUCTION_AUDIT.md`, `R2-AUDIT-REPORT.md`, `UNIFIED_INTEGRATION_RECOMMENDATION.md`, `STAGING_WORK_PRESERVATION_LEDGER.md`) | exist on no branch (Claude branch map §3) |

---

## 6. Preservation rules that follow from this inventory

1. Do not merge `origin/main`. Do not use it as a base.
2. Merge FreeBuff's layer **onto** `0d781aab`; never the reverse.
3. Keep `freebuff/jassim-connect-universal`, `agent/commerce-build`, `google/jassim-intelligent-commerce-payment-engine` and the Ads branches as preserved references.
4. Never renumber `0087` or `0088`; add `0089+` only.
5. Do not delete `src/catalog/*` files until their content is ported; do not delete `lib/catalog-import/*` at all.
6. Keep every Google branch even when superseded; the owner asked for comparison to stay possible.
