# JassimAI 1.0 — Complete End-to-End Architecture Proposal

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Revision | 2 — scope corrected by owner review: the complete product, including Jassim Ads |
| Status | Proposal for owner review. Implementation follows the roadmap in controlled phases. |
| Scope | Unified Arabic conversation, context, routing, tools, search, maps, voice, files, PDF and OCR, seller and buyer journeys, smart cards, administration, security, and the **complete Jassim Ads technical product** |
| Out of scope | payments, charging, collection, refunds, subscriptions, settlements (Claude's phase) and Jassim Connect (frozen) |
| Base proposed | `origin/release/jassimai-1.0` `0d781aab` |
| Contribution merged on top | `freebuff/integrations-1.0` `13d5bb81`, plus Google `4db5d563` |

This is the architecture FreeBuff would deliver. It reuses the existing conversation runtime, the existing tool registry and the existing card contract. It adds no second engine, no second renderer and no second permission system.

---

## A. Architecture map

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ 1. CLIENT — artifacts/dinar (React 19 + Vite)                                │
│    Ai.tsx · ConversationContent.tsx (1,771) · ChatComposer.tsx               │
│    surface/ComposedSurface.tsx (154) + UnifiedCardShell (270)                │
│    features/ai/* 76 files · streaming, cancel, draft restore                 │
└───────────────────────────┬──────────────────────────────────────────────────┘
                            │ HTTP + SSE  (POST /ai/conversations/:id/turns)
┌───────────────────────────▼──────────────────────────────────────────────────┐
│ 2. TRANSPORT — routes/ai.ts (3,060)                                          │
│    auth → turn guard → SSE frames → SURFACE block → buildCardEnvelope        │
└───────────────────────────┬──────────────────────────────────────────────────┘
┌───────────────────────────▼──────────────────────────────────────────────────┐
│ 3. CONVERSATION RUNTIME — ai/conversation-runtime.ts (2,304)                 │
│    executeAiConversationTurn → executeSmartTurn (smart-turn.ts 3,223)        │
│    conversation state, memory (conversation-memory 455), context compression │
└───────┬───────────────┬────────────────────┬─────────────────────────────────┘
        │               │                    │
┌───────▼──────┐ ┌──────▼─────────┐  ┌───────▼──────────────────────────────┐
│ 4. DOMAIN    │ │ 5. MODEL LOOP  │  │ 6. CAPABILITY / TOOL REGISTRY        │
│ TURNS        │ │ model-gateway  │  │ tool-registry (1,350)                │
│ buyer 1,553  │ │ (1,398)        │  │ capability-registry (746)            │
│ seller 1,719 │ │ routing        │  │ model-capability-tools (767)         │
│ commerce 1,740│ │ breakers       │  │ MODEL_LOOP_TOOL_ALLOWLIST            │
│ negotiation  │ │ fallback       │  │ + read-only tools: searchWeb,        │
│ 1,011        │ │ usage meter    │  │   readPage, findNearbyPlaces         │
│ business 1,868│└──────┬─────────┘  └───────┬──────────────────────────────┘
│ delivery 1,012│       │                    │
└───────┬───────┘       │                    │
        │        ┌──────▼──────────┐  ┌──────▼──────────────────────────────┐
        │        │ 7. AI GATEWAY   │  │ 8. PERMISSION AND AUTHORITY ENGINE   │
        │        │ OpenRouter      │  │ lib/auth.ts (server checks)          │
        │        │ Vercel AI GW    │  │ lib/auth-rate-limiter.ts             │
        │        │ Groq (default)  │  │ ai/action-foundation.ts (pending     │
        │        │ Gemma :free     │  │   action + fact resolution)          │
        │        └─────────────────┘  │ ai/action-receipts.ts (ledger,       │
        │                             │   enforceModelAuthority)             │
        │                             └──────┬───────────────────────────────┘
┌───────▼────────────────────────────────────▼────────────────────────────────┐
│ 9. INTEGRATION ADAPTERS — src/integrations/* (11 modules, 1,666)            │
│    contracts · registry · http · web-search · google-maps · voice · push     │
│    vercel-ai-gateway · tracing · usage-counters · abuse-guard                │
└───────┬───────────────┬───────────────┬──────────────┬──────────────────────┘
        │               │               │              │
┌───────▼──────┐ ┌──────▼───────┐ ┌─────▼──────┐ ┌─────▼──────────────────┐
│10. MARKET    │ │11. FILES /   │ │12. CONNECT │ │13. NOTIFICATIONS       │
│PLACE        │ │MEDIA         │ │src/connect │ │in-app (lib/notifications)│
│routes/      │ │objectStorage │ │19 modules  │ │email (Resend outbox)   │
│marketplace  │ │catalog-import│ │7,918 lines │ │push (FCM HTTP v1)      │
│1,547        │ │src/catalog   │ │+ scopes    │ │                        │
│product-opt  │ │(OCR, layout) │ │+ audit     │ │                        │
└───────┬──────┘ └──────┬───────┘ └─────┬──────┘ └─────┬──────────────────┘
        │               │               │              │
┌───────▼───────────────▼───────────────▼──────────────▼──────────────────────┐
│ 14. SMART UI GENERATION                                                      │
│     ComposedSurface builders (per turn) → parseComposedSurface (16 KB cap)   │
│     → buildCardEnvelope (identity, role, lifecycle, refresh)                 │
│     → CONVERSATION_SURFACE_REGISTRY (token → semantic surface)               │
│     → ComposedSurfaceView (primitives only, allowlisted)                     │
└───────────────────────────────┬─────────────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────────────┐
│ 15. DATA — PostgreSQL 16/18, lib/db (drizzle), migrations 0000..0088         │
│     object storage (S3-compatible) · ai_usage / ledger / audit tables        │
└───────────────────────────────┬─────────────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────────────┐
│ 16. ADMIN AND OBSERVABILITY                                                  │
│     routes/admin-* · /admin/integrations/readiness · /admin/integrations/    │
│     catalog · tracing · usage counters · monitoring · security incidents     │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Request and response flow (one turn, concrete)

1. `POST /ai/conversations/:id/turns` — `routes/ai.ts`. Auth, market resolution, turn guard.
2. `executeAiConversationTurn` — `ai/conversation-runtime.ts`. Loads the conversation, the active draft/action set, the last result set, and the memory summary.
3. Deterministic pre-router: `ai/intent.ts`, `ai/marketplace-intent.ts`, `ai/arabic-normalization.ts`. A recognised marketplace or domain intent goes to a **domain turn** (`buyer-turn`, `seller-management`, `commerce-turn`, `negotiation-turn`, `business-turn`, `delivery-turn`, `connect/conversation.ts`).
4. Otherwise the **model loop** runs (`smart-turn.ts`). The model receives a tool list from `tool-registry.ts`, filtered by `MODEL_LOOP_TOOL_ALLOWLIST` and by turn role.
5. A tool call goes to `executeModelTool`. Read-only tools (`searchWeb`, `readPage`, `findNearbyPlaces`) execute inside the turn and return compact feedback; the card is built by the domain module, not by the model.
6. Every write is a server action: `ai/action-foundation.ts` creates a pending action, the ledger executes it, `ai/action-receipts.ts` verifies it. Model text that claims an unrecorded action is stripped by `enforceModelAuthority` (`:502`).
7. Result → `ComposedSurface` object → `parseComposedSurface` (bounds: 16,384 bytes, tables 8×30, series 24 points) → `buildCardEnvelope` (identity, role, lifecycle, refresh policy) → SURFACE block in the message.
8. SSE frames stream to the client. `ConversationContent.tsx` renders the surface through `ComposedSurfaceView` (adapter: `UnifiedCardShell`).
9. The conversation row keeps the block, the result set id and the surface payload. A follow-up turn resolves references against that stored set (`ai/action-foundation.ts:240`, `arabic-normalization.ts:209-311`).
10. Traces and usage counters are written by `integrations/tracing.ts` and `usage-counters.ts` (today in-process; persistence is a roadmap item).

---

## B. Component ownership and decisions

| # | Component | Current source | Current owner | Final implementation | Decision | Required changes | Expected tests |
|---|---|---|---|---|---|---|---|
| 1 | Conversation entry and SSE | `routes/ai.ts` (3,060) | Claude | same file | **Reuse** | wire streaming (G-05) and cancellation (G-06) that already exist in base | existing route suites |
| 2 | Turn runtime | `ai/conversation-runtime.ts` | Claude | same | **Reuse** | one call site for the new tool list | `block-f5-unified` |
| 3 | Model loop | `ai/smart-turn.ts` | Claude | same | **Reuse** | keep tool withdrawal after provider text | `ai-authority-boundary` |
| 4 | Tool registry | `ai/tool-registry.ts`, `ai/capability-registry.ts` | Claude + FreeBuff | same | **Reuse, extend** | add catalog and vision tools later, by the same pattern as `findNearbyPlaces` | `integrations-maps-wiring` |
| 5 | Model gateway | `ai/model-gateway.ts` | Claude | same | **Reuse** | add Vercel gateway as explicit fallback (owner approval) | GM-10, routing eval |
| 6 | Provider boundary | `src/integrations/*` | FreeBuff | same | **Reuse, extend** | adapters for search already merged by Google: keep one stack | 6 FreeBuff suites |
| 7 | Maps read | `ai/maps-turn.ts` | FreeBuff | same | **Keep** | scoped location grant later | C-01..C-09, W-01..W-03 |
| 8 | Voice | `routes/voice.ts` vs `routes/ai.ts:950` | FreeBuff / Claude | one path | **Consolidate** | composer calls one endpoint | voice test |
| 9 | PDF pipeline | `lib/catalog-import/*` + `src/catalog/*` | Claude + FreeBuff | one pipeline | **Merge** | see `PDF_OCR_CATALOG_ACCEPTANCE_REPORT.md` | catalog suites |
| 10 | Cards | `surface-composition.ts`, `card-envelope.ts`, `ComposedSurfaceView` | Claude | same | **Reuse** | add surfaces only | `composed-surface`, safelist |
| 11 | Card shell and continuity | `surface/UnifiedCardShell.tsx`, `card-continuity.tsx` | Google | same | **Reuse as adapter** | none | g1 tests |
| 12 | Universal card engine | `4db5d563` | Google | merge after G-03 conflict review | **Include, adapted** | 3 conflicts | card-engine-integrity |
| 13 | Connect | `src/connect/*` | Claude | unchanged, **frozen** | **Preserve only** | none; no development, no activation, no integration into the conversation, no acceptance run | connect suites are not run in this assignment |
| 14 | Push | `integrations/push.ts` + G-15 `0089` | FreeBuff + Google | one sender, one table | **Merge** | add `push_tokens`, call from `lib/notifications.ts` | push, notifications |
| 15 | Usage and tracing | `integrations/usage-counters.ts`, `tracing.ts` | FreeBuff | same + table | **Extend** | durable store | usage tests |
| 16 | Admin | `routes/integrations.ts`, `routes/admin-*` | Claude + FreeBuff | same | **Reuse** | add traces view | admin tests |

---

## B.2 Jassim Ads — the product layer on the existing campaign engine

Ads is not a new system. It is the **advertiser-facing product** on top of the campaign engine that already exists on the release line.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ ADVERTISER — one page + the conversational builder                         │
│ onboarding · dashboard · campaign list · creative editor and preview       │
└───────────────────────────┬────────────────────────────────────────────────┘
┌───────────────────────────▼────────────────────────────────────────────────┐
│ ADS SERVICE — src/lib/ads/* (new, thin)                                    │
│ advertiser profile · creative validation · moderation state · reporting    │
│ budget contract (interfaces only) · invalid-traffic rules                   │
└───────┬───────────────────────────────┬────────────────────┬───────────────┘
        │ REUSE                         │ REUSE              │ REUSE
┌───────▼───────────────┐ ┌─────────────▼──────────┐ ┌───────▼───────────────┐
│ promotion-campaigns   │ │ promotion-attribution   │ │ AdminAdPlacements     │
│ quote · confirm ·     │ │ impressions · clicks ·  │ │ AdminPromotions       │
│ windows · capacity    │ │ HMAC viewer key         │ │ placement pricing     │
└───────┬───────────────┘ └─────────────┬──────────┘ └───────┬───────────────┘
┌───────▼───────────────┐ ┌─────────────▼──────────┐ ┌───────▼───────────────┐
│ promotion-payments    │ │ promotion-policy        │ │ lib/db schema +       │
│ (simulation only)     │ │ what may serve          │ │ 0084 tables           │
└───────────────────────┘ └─────────────────────────┘ └───────────────────────┘
```

| Piece | Decision | Reason |
|---|---|---|
| Campaign engine, quote, confirm, capacity, per-placement window | **Reuse** `promotion-campaigns.ts` (951) | already proven by CMP-01..CMP-11 |
| Placement catalog and pricing | **Reuse** `promotion_products`, `AdminAdPlacements` | prices are data per market and version; nothing is hard-coded |
| Attribution | **Reuse** `promotion-attribution.ts` | HMAC viewer key, never an identity |
| Advertiser profile | **Build new, thin** | no advertiser concept exists today; it sits on the account and business profile, not a second account system |
| Creative validation | **Build new** `lib/ads/creative-validation.ts` | pure rules; no policy or price invented; the prohibited-claims list is supplied by the owner and is empty by default |
| Moderation | **Build new state, reuse rows** | no ad moderation queue exists; the queue reads existing campaign and creative rows |
| Reporting | **Build new read models** | events exist; aggregates do not |
| Invalid traffic | **Build new rules** | no IVT code exists; deterministic rules first |
| Wallet and budget | **Interfaces only** | Claude owns money; FreeBuff delivers typed contracts plus fail-closed stubs, gate off |

Boundary conditions: no second campaign engine, no second billing source, no second ledger, no live payment in any environment FreeBuff controls, no invented commercial term.

---

## C. Database and migration strategy

### Current facts

| Fact | Evidence |
|---|---|
| Migrations `0000`..`0088` on the release line; the journal has 89 entries and the last is `0088_contact_first_readiness` | `meta/_journal.json` parsed from the release tree |
| FreeBuff's tree has `0087_catalog_pdf_ocr.sql` instead of `0087_catalog_imports.sql` | `ls lib/db/drizzle` on branch |
| `0088` writes: `business_profiles.photos` (jsonb, ≤6), `driver_profiles.public_phone` + consent + price note, table `sale_reports` with checks | file content |
| Production runs through `0079` | Claude branch map §1 **[R]** |
| `_journal.json` differs by ~1,251 lines between the two trees | `git diff --stat` |

### The collision

Two different files claim `0087`. If FreeBuff merges by number, one of them silently disappears and the journal points at a file that does not exist, or worse, the wrong DDL runs on a database that already applied the other one.

### Reconciliation (no history rewrite, no renumbering)

1. **FreeBuff's `0087` is withdrawn, not renamed.** Its content (catalog intake tables, OCR provenance) is re-expressed as **`0089_catalog_intake_ocr.sql`**, written against the release line's `catalog_imports` row shape, not as a parallel table set.
2. `0088` stays exactly as merged. `0089` is the next free number; Google's G-15 push table becomes **`0090_push_tokens.sql`** so ordering stays linear.
3. `meta/_journal.json` gets **one appended entry per new migration**, with a `when` that sorts after `0088`. The journal is never re-sorted and never re-generated over the release line.
4. The release manifest is regenerated from the journal, then diffed; a change in any pre-existing entry is a stop condition.
5. Every new statement is additive and idempotent: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`. No `DROP`, no `ALTER TYPE ... USING`, no backfill that rewrites seller data.
6. A rehearsal runs against a fresh PostgreSQL 16 and 18 clone (the G-17 pattern): apply `0000..0088`, snapshot, apply `0089`, `0090`, snapshot, compare table and constraint names.
7. If a database already has FreeBuff's `0087_catalog_pdf_ocr` applied out of band, the repair is a **forward** migration that creates the missing release-line tables and copies rows, guarded by an existence check. Nothing is dropped.

**Stop conditions:** a journal entry changes; a constraint name collides; a migration needs `DROP`; a rehearsal differs between PG16 and PG18.

---

## D. Frontend and backend integration

| Concern | Current wiring | Issue | Proposal |
|---|---|---|---|
| Turn submission | `ChatComposer` → `/ai/conversations/:id/turns` | none | keep |
| Card render | `ConversationContent.tsx:1072,1128` → `ComposedSurfaceView` | none | keep; do not add a second renderer |
| Streaming | SSE route exists; `dual-channel-stream.ts` unused | one `delta` today | wire G-05 module; keep server text final |
| Stop | G-06 in base | verified by unit test only | expose in acceptance |
| Voice | `ChatComposer.tsx:209` → `/ai/voice-transcription` | new `/ai/voice/*` unused | one endpoint, one adapter |
| PDF attach | `ChatComposer` accepts PDF behind `DINAR_CATALOG_IMPORT` (G-13) | flag off | turn on in staging only |
| Maps | card only, no client change | none | keep |
| Connect | `routes/connect.ts` + `universal-cards` surface | none | keep |
| Admin integrations | `/admin/integrations/*` JSON only | no UI | admin panel reads the same JSON |
| Draft restore | conversation rows + `active-conversation-context.ts` | browser-only state not saved | state honestly in UI what is server-side |

**Duplicated frontends to avoid:** there must be exactly one `ComposedSurfaceView`, one `buildCardEnvelope`, one turn endpoint. Google's `UnifiedCardShell` is allowed only as an inner adapter.

---

## E. Performance strategy

| Lever | Mechanism | Status |
|---|---|---|
| Streaming | G-05 provisional drafts, final server text | implemented, not imported |
| Latency budget | per-turn timers in `tracing.ts`; provider breakers | in-process |
| Caching | prompt-cache layout (G-07); browser-key maps views cached client-side | partial |
| Context compression | `conversation-memory` summary; token budget per turn | implemented |
| File processing | PDF intake is request-bound today; move to a queue with progress rows | missing |
| Batch import | batch size per catalog page, resumable per item status | partial (`catalog_imports.items`) |
| Cancellation | G-06 closes the model call on Stop | implemented, not live-tested |
| Retry | retryable status set in `contracts.ts`; breakers in gateway | implemented |
| Provider fallback | second model only after a non-timeout failure | implemented |
| Resource limits | 16 KB surface cap, 8×30 table, 24 series points, per-user quotas | implemented |

---

## F. Security strategy (trust boundaries)

1. **Client → server**: every mutation is a server action with a permission check (`lib/auth.ts`). No model output can call an endpoint directly.
2. **Model → tool**: tools are allowlisted and typed. Read-only tools return data, never an instruction. After untrusted provider text, the tool list is emptied (`smart-turn.ts:1751`) so a web page cannot steer a second tool.
3. **Server → provider**: adapters enforce gates (`DINAR_*_ENABLED`), caps and a fixed error vocabulary. `IntegrationError` carries no message, URL or key.
4. **Provider → card**: provider text is data. The card is built by server code from typed fields; unknown values are `null` and render «غير متوفر».
5. **File → model**: OCR output is bounded, carries per-field confidence, and cannot invent a price. External OCR is structurally impossible (`assertLocalOcrEngine`).
6. **Connect → store**: scopes are checked per action; discovery is never authorization.

---

## G. Deployment and environment strategy

| Environment | Purpose | Rules |
|---|---|---|
| Local | development and mock tests | no provider keys with spend |
| Isolated Acceptance/Staging | real integration checks | separate database, separate secrets, separate bucket prefix, `DINAR_*_ENABLED` set per provider |
| Production | customers only | untouched by this proposal |

- Staging and Production are **not** isolated merely by domain. Isolation needs: a distinct database, distinct object-storage prefix, distinct provider keys with their own caps, and a distinct webhook signing secret. Verify each before any staging test.
- Production today runs code through migration `0079`; it is 120 commits behind the release line. Any deploy is an owner decision with a rollback plan (Claude's `PRODUCTION_RELEASE_AND_ROLLBACK_PLAN.md`).
- No paid provider is enabled in any environment without explicit owner approval for that provider and that cap.

---

## H. What this architecture deliberately does not do

- It does not replace `smart-turn.ts`.
- It does not add a second card contract or a second renderer.
- It does not add a second Connect framework.
- It does not implement payment, checkout, wallet, subscription or advertising charging; the Ads budget and ledger work stops at typed interfaces with the payment gate off.
- It does not activate, extend or integrate Jassim Connect.
- It does not replace the existing advertising stack with a second one.
- It does not activate any paid provider.
- It does not change `origin/main`.
