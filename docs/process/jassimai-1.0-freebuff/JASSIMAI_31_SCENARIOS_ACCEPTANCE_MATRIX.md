# JassimAI 1.0 — The 31 End-to-End Scenarios: Design and Acceptance Matrix

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Status | Design and acceptance plan. **No scenario is ACCEPTANCE VERIFIED.** |
| Column meaning | "Now" = the state on `origin/release/jassimai-1.0` + FreeBuff `13d5bb81`, read from code. |

### Status vocabulary

`READY-DESIGN` = the code path exists and a plan can be executed once staging exists.
`PARTIAL` = some steps exist, at least one does not.
`MISSING` = no code path.
`BLOCKED` = needs an owner decision, a migration, or a credential before any test.

| # | Scenario | Now | Main gap |
|---|---|---|---|
| 1 | Arabic PDF catalog import | READY-DESIGN (flag off) | needs staging + flag |
| 2 | Scanned Arabic/English catalog | PARTIAL | OCR models not provisioned |
| 3 | Shoe catalog with images | PARTIAL | image↔item association not proven |
| 4 | Large catalog import | PARTIAL | no queue or progress surface |
| 5 | Vegetable seller onboarding | READY-DESIGN | none known |
| 6 | Sports-shoe store creation | READY-DESIGN | none known |
| 7 | Edit an existing product | READY-DESIGN | verification of saved row must be shown |
| 8 | PDF import → store catalog | PARTIAL | the join between import and publish |
| 9 | Search black sports shoe | READY-DESIGN | real inventory data |
| 10 | Change options on a product | READY-DESIGN | server quote path exists |
| 11 | Compare three products | READY-DESIGN | incomplete specs must stay empty |
| 12 | Contextual references | READY-DESIGN | ordinal parser exists |
| 13 | Contact the seller | READY-DESIGN | auth gate and consent |
| 14 | Multi-round negotiation | READY-DESIGN | non-binding language |
| 15 | General question → shopping | READY-DESIGN | context carry-over |
| 16 | Multi-step research and compare | BLOCKED | tool withdrawal after provider text |
| 17 | Restore context on return | PARTIAL | browser-only state |
| 18 | Voice + image + file in one task | PARTIAL | voice path has no client consumer |
| 19 | Sales chart from uploaded data | PARTIAL | spreadsheet upload path |
| 20 | Architecture diagram | MISSING | no diagram primitive |
| 21 | Process flowchart | MISSING | same |
| 22 | Interactive dashboard + edits | PARTIAL | no section patching |
| 23 | User administration | READY-DESIGN | admin UI coverage |
| 24 | Model and provider management | PARTIAL | routing policy has no UI |
| 25 | Integration management | PARTIAL | JSON only, no revocation UI |
| 26 | System observability | PARTIAL | counters in-process |
| 27 | Audit and permissions | PARTIAL | ledger exists; UI incomplete |
| 28 | Connect: discover from URL | READY-DESIGN | none known |
| 29 | Permission selection and revoke | READY-DESIGN | scope UI |
| 30 | Authorized Connect task | READY-DESIGN | sandbox only |
| 31 | Connect across service categories | READY-DESIGN | per-category adapters deferred |

---

## Group A — PDF, OCR and catalog import

### Scenario 1 — Arabic PDF catalog import
- **Input:** «استخرج لي المنتجات والأسعار والكميات والمواصفات من هذا الكتالوج.» + PDF.
- **Understood:** document intent, extraction, review-before-create.
- **Steps:** composer attach (flag `DINAR_CATALOG_IMPORT`) → `lib/catalog-import/pdf-reader` → `extract` → item drafts with provenance (page, line) → `catalog_imports` row in `REVIEW` → review surface → explicit approve → publish.
- **Services:** object storage, `catalog_imports`, option engine, card engine. No model is required for extraction; a model may not invent a price.
- **Permissions:** authenticated seller, ownership of the import row.
- **State:** `RECEIVED → EXTRACTED → REVIEW → APPROVED → PUBLISHED` (or `DISCARDED`), with retention timers.
- **Card:** item review surface; product cards first, publish after approval (`23d1b4ec`).
- **Continue:** «احذف الثاني»، «صحّح سعر الثالث» → draft field edit.
- **Success check:** approved items exist as offers with the same title/price/currency as the draft; provenance matches the PDF line.
- **Failure:** unreadable PDF → typed error, no partial publish; ambiguous price → item stays unpriced and blocks approval.
- **Tests:** catalog import 8, review 13, lifecycle 5, publication-safety 7, extract 5, browser journeys **[V-test]**.

### Scenario 2 — Scanned Arabic and English catalog
- **Input:** same request, scanned PDF.
- **Steps:** detect scanned page → `resolveOcrPort` → local tesseract `ara+eng` → word boxes → `text-layout` columns → per-field confidence.
- **Permissions:** same; document never leaves the machine (`assertLocalOcrEngine`).
- **Card:** review surface with confidence per field; low confidence is visually marked, not guessed.
- **Success check:** no field above the confidence floor is published without human confirmation.
- **Failure:** models missing → `OCR_UNAVAILABLE` with a reason; no cloud fallback exists.
- **Blocker:** `DINAR_OCR_TESSDATA` must contain `ara.traineddata` and `eng.traineddata` — not provisioned anywhere yet.

### Scenario 3 — Shoe catalog with images, colours, sizes
- **Steps:** product blocks → image region per page → group id per item → option groups SIZE/COLOR through `toListingOptions` (caps: `MAX_OPTION_VALUES`, `MAX_OPTION_DELTA_MINOR`).
- **Card:** item card with image, colours, sizes; size/colour values become option groups, never separate products.
- **Success check:** image belongs to the same block as the item; neighbouring items never share a photo.
- **Failure:** image without an item → unassigned, listed for review.
- **Gap:** association quality is unproven; needs a fixture set and a measured score.

### Scenario 4 — Large catalog import
- **Steps:** batch per page range → resumable item statuses → duplicate check by title+price+page → retry failed batch → seller approves a subset.
- **State:** progress queryable per import row.
- **Card:** progress + error list + selective approve.
- **Success check:** approved count equals created offers; duplicates = 0.
- **Gap:** no queue and no progress surface today.

---

## Group B — Seller and store creation

### Scenario 5 — Traditional vegetable seller
- **Input:** «أنا أبيع الخضار على بسطة وأريد أن أصل إلى زبائن أكثر، لكن لا أعرف كيف أبدأ.»
- **Understood:** new seller, needs guidance, no data yet.
- **Steps:** business intent → conversational collection (name, city, what he sells, prices, one photo) → draft store → preview → explicit create.
- **Permissions:** create only after auth; nothing published before confirmation.
- **Card:** store preview + draft card; progress preserved in conversation.
- **Failure:** missing photo → the release line refuses publication honestly (`business_profiles.photos` must exist; `0088`).
- **Tests:** `block-f1-seller`, contact-first suites.

### Scenario 6 — Sports-shoe store
- **Steps:** same, with a catalogue step; each product becomes a draft, not a live offer.
- **Success check:** store row + N draft offers + 0 published without approval.

### Scenario 7 — Edit an existing product
- **Input:** «غيّر سعر هذا الحذاء إلى 35 ديناراً وأضف اللون الأبيض والمقاس 42.»
- **Steps:** resolve product (`resolveReference`) → validate price and options → pending action → ledger → **re-read the row** → receipt.
- **Card:** updated product card rendered from the re-read row, not from the request.
- **Success check:** DB row shows 35000 minor units and the new option values; the receipt id is in the reply.
- **Failure:** if the write fails, the text must not claim success (`enforceModelAuthority`).

### Scenario 8 — PDF import → store catalog
- **Steps:** import → approve → `toSmartCatalogContract` → option engine → offers → store catalog surface.
- **Success check:** one continuous conversation; the seller never re-types a title.
- **Gap:** the join between `catalog_imports` items and offer creation is the release line's publish step; the contract projection is FreeBuff's. They must be joined by one adapter.

---

## Group C — Search, buying, cards

### Scenario 9 — Black sports shoe under 50
- **Steps:** intent → `search-query.ts` parse (colour, price ceiling, currency) → SQL search → result set stored.
- **Card:** product result cards + comparison rail. Prices from rows only.
- **Success check:** every returned price ≤ ceiling; colour filter is real, not cosmetic.
- **Failure:** empty → `EMPTY_RESULT_CARD`, never a fabricated product.

### Scenario 10 — Change options
- **Steps:** option interaction → server quote (`product-options` pricing) → cart line update.
- **Success check:** server total equals displayed total; availability checked per value.

### Scenario 11 — Compare three
- **Steps:** selection from result set → comparison surface.
- **Card:** table ≤ 8 columns; unknown spec → «غير متوفر».
- **Success check:** no invented rating, no invented delivery time.

### Scenario 12 — Contextual references
- **Tests:** `arabic-normalization` ordinal and negation cases; `parseContextualReference` correction.
- **Success check:** «الثاني» maps to the same listing id as the card the user saw.

### Scenario 13 — Contact the seller
- **Steps:** identify product and seller → auth check → consent-first contact (`0088` public phone + consent) → reveal.
- **Failure:** guest → explanation, conversation preserved.

### Scenario 14 — Negotiation
- **Steps:** offer → seller counter → accept/reject, recorded as non-financial deal terms (`DINAR_DEAL_TERMS`).
- **Rule:** a chat message is never a financial approval. Settlement is out of scope.

---

## Group D — Unified conversation

### Scenario 15 — General → shopping
- **Success check:** the product search uses the technical constraints from the previous answer.

### Scenario 16 — Multi-step research and compare
- **Blocker:** after `searchWeb` the model receives no further tools (trust boundary). One turn cannot research then compare.
- **Options for the owner:** (a) accept two turns — the assistant says «سأقارن الآن» and continues; (b) allow a server-side comparison step that takes typed search results, not model text; (c) keep the limit and document it.
- **FreeBuff recommends (b)** with a server-owned summariser that reads only structured fields.

### Scenario 17 — Restore on return
- **Truth:** conversation, blocks, drafts and result sets are server-side. Composer text, scroll position and open panels are browser-only.
- **Success check:** after reload, the last result set still answers «الثاني».

### Scenario 18 — Voice, image, file in one task
- **Current:** voice transcription exists at `/ai/voice-transcription`; the new `/ai/voice/*` has no consumer.
- **Success check:** a spoken request and a typed follow-up share one conversation id and one result set.

---

## Group E — Generative UI

### Scenario 19 — Sales chart
- **Steps:** data upload → typed rows → series primitive (≤ 24 points) → narrative.
- **Success check:** chart values equal source values; no smoothing that changes totals.

### Scenarios 20–21 — Architecture diagram, flowchart
- **State:** MISSING. No diagram primitive.
- **Proposal:** `DIAGRAM` primitive with typed nodes/edges (see U5 in the smart-UI report). No arbitrary SVG, no image generation, no text rendering inside the graphic.

### Scenario 22 — Dashboard and follow-up edits
- **Current:** display directives exist (`display-preference.ts:54`), section patching does not.
- **Success check:** «حوّله جدول» replaces the chart section and keeps the data.

---

## Group F — Administration

### Scenario 23 — Users
- **State:** `routes/admin-*` exist; role and status changes are server-enforced. UI coverage is partial.

### Scenario 24 — Models and providers
- **State:** routing policy and breakers exist; `/admin/ai/model-prices` exists; no policy UI.
- **Gap:** no durable provider-health history.

### Scenario 25 — Integrations
- **State:** `/admin/integrations/readiness` and `/catalog` return `state`, `configured`, `enabled`, `blockedBy`, `costClass`. No revoke or disconnect action for Connect scopes in the panel.

### Scenario 26 — Observability
- **State:** structured logs, traces and counters exist; counters are in-process and lost on restart.

### Scenario 27 — Audit
- **State:** action ledger and receipts identify actor, action, time and outcome. Credentials are never logged (`IntegrationError`).

---

## Group G — Universal Connect

### Scenario 28 — Discover from URL
- **State:** `connect/universal-site-ingestor.ts`, `connect/partners.ts`, `routes/connect.ts`.

### Scenario 29 — Permission selection
- **State:** scopes are stored per connection; discovery is separate from authorization.

### Scenario 30 — Authorized task
- **State:** action runs through the same ledger and receipt path as marketplace writes.

### Scenario 31 — Service categories
- **State:** one architecture (discovery → scope → action → receipt). Per-company adapters are explicitly deferred.

---

## Acceptance measurements (to run once staging exists)

| Metric | How measured | Target |
|---|---|---|
| Task completion rate | scenario runs / attempts | ≥ 95% for group A–F |
| Extraction accuracy | field-by-field comparison to a hand-written fixture | ≥ 98% digital, ≥ 90% OCR |
| Search accuracy | precision of colour/price filters | 100% (deterministic) |
| Context continuity | correct id after reload and reference | 100% |
| Tool correctness | expected tool called, no extra tool | 100% |
| Permission enforcement | denied write leaves 0 rows | 100% |
| Card render correctness | SSR snapshot + schema validation | 100% |
| Latency | p50/p95 per turn from traces | record, then set |
| Error rate | typed errors / turns | record |
| Recovery | retry after provider failure | 100% |
| Responsive | 320/390/768/1440, RTL/LTR, light/dark | all render, no clipped card |

Negative and hostile cases to include in every run: unauthorized write, malicious URL, duplicate request, malformed model output, provider 500, provider timeout, cancelled turn, expired draft.
