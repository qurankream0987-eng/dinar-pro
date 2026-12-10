# JassimAI 1.0 — Unified Conversation and Smart UI Report

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Scope | Conversation runtime, context, tool loop, card contract, Generative UI |
| Evidence rule | Read from files and git objects. No browser was opened. No live model was called. |

---

## 1. The one runtime that exists

| Layer | File | Lines | Responsibility |
|---|---|---|---|
| Route | `artifacts/api-server/src/routes/ai.ts` | 3,060 | auth, market, SSE, surface block, envelope |
| Runtime | `ai/conversation-runtime.ts` | 2,304 | turn lifecycle, conversation load, memory |
| Loop | `ai/smart-turn.ts` | 3,223 | model call, tool list, tool execution, final text |
| Registry | `ai/tool-registry.ts` | 1,350 | tool definitions, allowlist, `ToolResult` |
| Capabilities | `ai/capability-registry.ts` | 746 | capability ↔ tool mapping |
| Authority | `ai/action-foundation.ts`, `ai/action-receipts.ts` | 1,511 + 540 | pending actions, ledger, receipts, claim stripping |
| Cards | `ai/card-envelope.ts`, `lib/api-zod/src/surface-composition.ts` | 309 + ~500 | envelope, composed schema, bounds |
| Render | `dinar/src/features/ai/surface/ComposedSurface.tsx` | 154 | allowlisted primitives only |

There is **one** of each. Every proposal below extends these; none replaces them.

---

## 2. Turn lifecycle, as implemented

1. **Input arrives.** Text, voice transcript, image or file. The composer posts to `/ai/conversations/:id/turns`. Voice currently goes through `/ai/voice-transcription` (`ChatComposer.tsx:209`).
2. **Normalisation.** `ai/arabic-normalization.ts`: Arabic-Indic digits (`normalizeDigits:13`), letter folding (`foldArabicLetters:58`), agreement folding (`foldAgreement:82`), number words (`normalizeNumberWords:126`), ordinals (`findOrdinalMention:261`, `findOrdinalMentions:278`), negation (`isNegated:330`, `hasNegation:337`), numeric mentions (`parseNumericMentions:390`).
3. **Intent.** `ai/intent.ts` (448) and `ai/marketplace-intent.ts` (264). A recognised domain intent routes to a domain turn directly.
4. **Context.** `ai/conversation-memory.ts` (455) supplies a summary; `activeDisplay` (`ai/display-interaction.ts:26`) supplies the last active surface; `latestListingSet` (`buyer-turn.ts:200`) supplies the last result set.
5. **Classification.** General question → model. Marketplace task → domain turn. External search → `searchWeb`. Authorized action → pending action + ledger.
6. **Tool list.** `smart-turn.ts:2306` builds it from the registry, filtered by `MODEL_LOOP_TOOL_ALLOWLIST`.
7. **Permission.** For writes: `createPendingAction` (`action-foundation.ts:1212`), then ledger execution, then `verifyActionReceipt` (`action-receipts.ts:82`).
8. **Execution.** Read tools run in-turn (`executeModelTool`, `smart-turn.ts:2363`); writes run through the action engine.
9. **Validation.** `enforceModelAuthority` (`:502`) removes claims the ledger does not support. `parseComposedSurface` validates the card.
10. **State update.** The block, result set id and surface are stored on the message. Drafts and actions keep their own rows.
11. **Response.** SSE frames; final text is server text.
12. **Continuation.** The next turn re-reads the stored set, so «الثاني», «هذا», «قارنه بالأول» resolve to real rows.

### Edge behaviour

| Case | Behaviour | Evidence |
|---|---|---|
| Follow-up | resolved from stored result set | `buyer-turn.ts:200`, `action-foundation.ts:240` |
| Ordinal reference | ordinal parser, not model guess | `arabic-normalization.ts:261-330` |
| Correction | `parseContextualReference({correction:true})` | `:240` |
| Multi-step | planner path; agent loop exists but off | `DINAR_AI_AGENT_LOOP`, G-08 |
| Interrupted task | draft resume by id or name | `draft-actions.ts:176,377` |
| Failed tool | typed error, no invented answer | `contracts.ts` error codes |
| Streaming | module exists, **0 importers** | `ai/dual-channel-stream.ts` |
| Cancellation | G-06 closes the model call | base `5861d247` |
| Restore | server rows; browser-only state is not saved | `active-conversation-context.ts` |
| Guest | browsing works; actions require auth | `lib/auth.ts` |
| Compression | memory summary, per-turn budget | `conversation-memory.ts` |

**Guest honesty:** a guest can read and search. A guest cannot publish, message a seller, or connect a service. The UI must say so at the point of action, and the server must refuse regardless of what the model says.

---

## 3. Tool lifecycle and the two classes

| Class | Examples | Rule |
|---|---|---|
| **Read-only** | `searchWeb`, `readPage`, `findNearbyPlaces`, Connect partner search, domain lookup | May run inside a turn. Returns typed data. Never writes. After untrusted text, the model gets no more tools. |
| **Write / external** | publish draft, edit price, accept offer, connect action | Needs a pending action, an explicit user confirmation, a ledger row, an idempotency key, and a verified receipt. |

`findNearbyPlaces` is the template for a new read tool: registry entry (`tool-registry.ts:270`), allowlist membership, server-side gate, shared monthly cap, per-user hourly quota, trace, usage count, composed card, tool withdrawal. Tests: C-01..C-09, W-01..W-03.

**Why tool withdrawal matters:** after a web page or a place record enters the context, the model must not be able to call a second tool in the same turn, because provider text could steer it. This is a deliberate limit; it is also why single-turn multi-integration is blocked (see scenario H).

---

## 4. The card contract (system of record)

`lib/api-zod/src/surface-composition.ts`:

| Element | Value |
|---|---|
| Version | `COMPOSED_SURFACE_VERSION = 1` |
| Size cap | `COMPOSED_SURFACE_MAX_BYTES = 16_384` |
| Primitives | `SURFACE_PRIMITIVES` — text, table, series, image, list, action, notice… |
| States | `SURFACE_STATES`, terminal set `CONFIRMED/CANCELLED/EXPIRED/DENIED` |
| Tones | `NEUTRAL, INFO, SUCCESS, WARNING, DANGER, GOLD` |
| Tables | ≤ 8 columns, ≤ 30 rows |
| Series | ≤ 24 points |
| Envelope | identity, role (`BUYER/SELLER/GUEST/ADMIN/DRIVER/PROVIDER/EMPLOYER/CANDIDATE`), lifecycle, refresh (`SSE/REFETCH/RESTORE/NONE`) |
| Validation | `parseComposedSurface`, `parseCardEnvelope`, `applyCardEnvelope` |

`lib/api-zod/src/conversation-runtime.ts` maps tokens to semantic surfaces:

- 29 core tokens (`:199-231`, counted), including the new `NEARBY_PLACES`.
- 13 families (commercial, memory, provider, driver, employment, delivery, promotion, smart, negotiation, inquiry, control, business).
- 49 registry entries (`:282-410`, counted), each naming a component family, e.g. `NEARBY_PLACES_CARD: surface(["NEARBY_PLACES"], "nearby-places")`.
- 12 model-open tokens (`:251`). **A model may request only these.** Everything else is server-routed.

### Intent → UI selection

| Intent | Token | Surface family | Builder |
|---|---|---|---|
| Product search | `COMPARISON`, result rails | comparison, universal-cards | `buyer-turn` |
| Listing draft | `SELL` | seller-draft | `listing-draft` |
| Publish result | `SELL` | published-listing | `draft-actions` |
| Options | `CART`, `PURCHASE_REVIEW` | cart, checkout | option engine |
| Negotiation | negotiation family | negotiation | `negotiation-turn` |
| Deals | `DEAL_CARD` | deal-card | `deal-payment-turn` |
| Delivery | delivery family | delivery, tracking | `delivery-turn` |
| Business | `BUSINESS_*` | business | `business-turn` |
| Connect | `CONNECT_RESULTS` | universal-cards | `connect/conversation.ts` |
| Places | `NEARBY_PLACES` | nearby-places | `maps-turn` |
| Charts | table/series primitives | business, insights | `display-interaction`, `business-turn` |
| Error / clarify | `CLARIFY`, `UNSUPPORTED` | notice | runtime |

**The model never writes HTML, JS or a component name.** It receives validated declarative data or a typed primitive list. A `html` section in a surface is rejected by the schema and by `phase1-ui-harness.tsx:71` (the XSS case).

---

## 5. Generative UI: what is real, what is missing

| Capability | State | Evidence |
|---|---|---|
| Adaptive product cards | real | option engine + `ProductOptionsReviewCard.tsx` |
| Comparison | real | `COMPARISON` surface + comparison drawer (G-UX-02) |
| Deal / negotiation cards | real | `DealCardPanel.tsx`, negotiation surface |
| Charts (line, donut, table) | real, bounded | `SeriesDrawing.tsx`, `DataPrimitives.tsx`, phase1 harness |
| Dashboards | partial: composed surfaces with several sections | `businessSurface`, `ComposedSurfaceView` |
| Architecture diagrams / flowcharts | **not implemented** | no diagram primitive |
| File / OCR review card | real in release line behind flag | `routes/ai.ts` catalog blocks, G-13 |
| Places card | real | `NEARBY_PLACES` |
| Follow-up edits to a chart («بسّط الرسم», «حوّله جدول») | partial: display directives exist | `display-preference.ts:54` |
| Safe rendering | enforced | schema + allowlist + tests |
| RTL / LTR | base + Google glossary | `ui-copy`, G-05 bidi |
| Responsive | Google G-06/G-18A (320/390/768/1440, 20 viewports) | reports only; FreeBuff has not viewed any |

### A2UI evaluation (as required)

A2UI 1.0 is cited as **inspiration**, not a dependency: `docs/universal-infinite-card-engine.md:9` and `dinar/src/features/ai/infinite-cards/schema.ts:3` ("Inspired by Google A2UI and MCP Apps").

**Recommendation: do not adopt A2UI as the wire format.**
- The existing contract already provides what A2UI offers for this product: a versioned declarative schema, an allowlisted primitive set, size and cardinality limits, a server-owned envelope, and validation on both build and render.
- Replacing it would touch 49 semantic surfaces, every binder in `dinar/src/features/ai`, and 391 test files, for no user-visible gain.
- Two A2UI ideas are worth borrowing *inside* the current schema: (a) a **component-allowlist manifest** published from the server so the client can reject an unknown primitive before render; (b) an explicit **"update in place"** instruction (patch the existing surface by section id) so «بسّط الرسم» edits the current card instead of creating a new one. Both are additive to version 1.

---

## 6. Concrete changes FreeBuff proposes for this subsystem

| # | Change | Files | Reason |
|---|---|---|---|
| U1 | Import the existing streaming module at the turn route | `routes/ai.ts`, `ai/dual-channel-stream.ts` | streaming exists but is unreachable |
| U2 | Route the composer's voice call through one endpoint | `ChatComposer.tsx`, `routes/ai.ts` or `routes/voice.ts` | two paths, one consumer |
| U3 | Add a server-published primitive allowlist manifest | `surface-composition.ts`, `ComposedSurface.tsx` | A2UI idea (a), cheap |
| U4 | Add section-patch updates for chart edits | `surface-composition.ts`, `display-interaction.ts` | A2UI idea (b), enables scenario 22 follow-ups |
| U5 | Add a `DIAGRAM` primitive limited to boxes and arrows from typed nodes | `surface-composition.ts`, new `DiagramDrawing.tsx` | scenarios 20 and 21 have no primitive today |
| U6 | Persist usage counters and traces | `integrations/usage-counters.ts`, new table | admin truth |
| U7 | Declare a scoped location grant for chat | `lib/auth.ts`, `maps-turn.ts` | enables directions later |

U5 is the only new primitive FreeBuff proposes. It stays declarative: nodes and edges from data, no arbitrary drawing code.
