# JassimAI 1.0 — End-to-End Scenarios: Design and Acceptance Matrix (revised)

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Revision | 2 — Connect removed from scope, Jassim Ads added, financial operations excluded |
| Scope | 27 conversation and platform scenarios (1–27) + 12 Ads scenarios (AD-01..AD-12) = **39** |
| Status | Design and acceptance plan. **No scenario is ACCEPTANCE VERIFIED.** |
| "Now" column | state on `origin/release/jassimai-1.0` `0d781aab`, read from code |

### Status vocabulary

`READY-DESIGN` code path exists, a plan can run once staging exists.
`PARTIAL` some steps exist, at least one does not.
`MISSING` no code path.
`BLOCKED` needs an owner decision, a migration or a credential first.

### Removed from scope

Scenarios 28–31 (Universal Connect) are **removed**. Owner decision: Connect is completely deferred. No Connect activation or integration test runs in this assignment. Numbers are not reused, so older references stay valid.

---

## Part 1 — Conversation and platform (1–27)

| # | Scenario | Now | Main gap |
|---|---|---|---|
| 1 | Arabic PDF catalog import | READY-DESIGN (flag off) | needs staging + flag |
| 2 | Scanned Arabic/English catalog | PARTIAL | OCR models not provisioned |
| 3 | Shoe catalog with images | PARTIAL | image↔item association not proven |
| 4 | Large catalog import | PARTIAL | no queue or progress surface |
| 5 | Vegetable seller onboarding | READY-DESIGN | none known |
| 6 | Sports-shoe store creation | READY-DESIGN | none known |
| 7 | Edit an existing product | READY-DESIGN | saved row must be re-read and shown |
| 8 | PDF import → store catalog | PARTIAL | join between import and publish |
| 9 | Search black sports shoe | READY-DESIGN | real inventory data |
| 10 | Change options on a product | READY-DESIGN | server quote path exists |
| 11 | Compare three products | READY-DESIGN | unknown specs must stay empty |
| 12 | Contextual references | READY-DESIGN | ordinal parser exists |
| 13 | Contact the seller | READY-DESIGN | auth gate and consent |
| 14 | Multi-round negotiation | READY-DESIGN | non-binding language only |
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

Detail for 1–27 is unchanged from revision 1 and remains valid. The blocker, success check and negative cases for each scenario are the ones already recorded in this folder's revision 1, with these two additions:

- Scenario 16: owner decision pending. FreeBuff recommends a server-owned comparison step that reads typed search results, never model text.
- Scenarios 20–21: a declarative `DIAGRAM` primitive (typed nodes and edges only) is the proposal. No free SVG, no image generation.

---

## Part 2 — Jassim Ads (AD-01..AD-12)

Business rules are **not** invented here. Prices, refunds and advertising policies come from the database and from the owner. Every Ads scenario runs with **simulated payment only**.

### AD-01 — Advertiser joins and sees a dashboard
- **Input:** «أريد أن أعلن عن متجري في جاسم.»
- **Understood:** advertiser intent, distinct from a buyer or a plain seller.
- **Steps:** auth → advertiser profile on the existing account and business profile (no second account system) → dashboard with placement catalog for the advertiser's market.
- **Permissions:** authenticated; the advertiser sees only their own campaigns.
- **Success check:** profile row exists; dashboard lists 0 campaigns for a new advertiser; no price is shown that is absent from `promotion_products`.
- **Failure:** user without a published store → told what is missing, no campaign can be created.
- **Now:** MISSING (no advertiser concept).

### AD-02 — Campaign creation with one or more placements
- **Steps:** choose subject (listing or store) → choose placements → choose days within the product's `min_days..max_days` → server quote → review → confirm.
- **Reuse:** `promotion-campaigns.ts`, `/promotion-products`, quote and confirm routes, CMP-02..CMP-05.
- **Success check:** the reviewed total equals the confirmed total; each placement gets its own window; capacity is enforced; nothing serves before the payment state allows it.
- **Failure:** stale or forged quote refused; withdrawn version not sold.
- **Now:** READY-DESIGN (simulation only).

### AD-03 — Creative creation, preview and validation
- **Steps:** creative title, body, image, destination URL → validation → preview in the chosen placement → attach to the campaign.
- **Validation:** lengths, allowed characters, URL host, image type and size, required product photo where the placement shows it (IMG-01), empty prohibited-claims list until the owner supplies the policy.
- **Success check:** an invalid creative cannot reach a servable campaign; the preview uses the same renderer as the live placement.
- **Failure:** typed error per rule, never a silent truncation.
- **Now:** MISSING (no creative module).

### AD-04 — Placement delivery and targeting
- **Reuse:** `promotion-policy.ts`, `promotion-attribution.ts`, TGT-01..05, CTX-01.
- **Success check:** relevance first; every sponsored card is labelled; no viewer identity reaches the advertiser; organic results appear when nothing is relevant.
- **Now:** READY-DESIGN.

### AD-05 — Campaign lifecycle
- **States:** draft → pending payment → active → paused → expired → cancelled, with per-placement status inside one campaign.
- **Success check:** a pause stops serving on the next request; an expiry stops serving at `expires_at`; a partially failing campaign keeps the running placements and flags the failed one.
- **Now:** PARTIAL (states exist; no advertiser-facing control surface).

### AD-06 — Moderation
- **Steps:** new or edited creative enters a moderation queue → approve, reject with a typed reason, or request a change → only approved creative serves.
- **Success check:** no creative serves without an approval record; the advertiser sees the reason; the reviewer identity is in the audit log.
- **Now:** MISSING (no ad moderation queue).

### AD-07 — Impressions and clicks
- **Reuse:** `store_promotion_events`, HMAC viewer key.
- **Success check:** one impression per genuine render; a click is recorded once per viewer and placement window; the viewer key is not reversible to a user.
- **Now:** PARTIAL (events exist; no click contract confirmed end to end — must be verified before building).

### AD-08 — Reporting and analytics
- **Steps:** per campaign and per placement: impressions, clicks, CTR, days served, remaining capacity.
- **Success check:** totals equal the sum of events; a date range filters consistently; no revenue figure is produced while payments are simulated, and any monetary figure is labelled simulated.
- **Now:** MISSING (no reporting endpoint).

### AD-09 — Admin advertising management
- **Reuse:** `AdminAdPlacements`, `AdminPromotions`, `/admin/commercial-products`.
- **Work:** moderation queue view, campaign search, forced pause with reason, reporting view.
- **Success check:** a price change creates a new version and stops the old one; every admin action is audited.
- **Now:** PARTIAL.

### AD-10 — Fraud and invalid traffic
- **Rules (deterministic):** duplicate viewer key inside a window, impossible click timing, burst from one key, self-view by the owner, click with no preceding impression.
- **Success check:** flagged events are excluded from reporting and kept for audit; no legitimate event is dropped without a recorded reason.
- **Now:** MISSING.

### AD-11 — Wallet interfaces and budget controls (no live money)
- **Work:** typed budget contract (total, spent-simulated, remaining), ledger entry shape, fail-closed stubs, gate `DINAR_JASSIM_ADS_PAYMENTS` off.
- **Success check:** with the gate off, no charge path can be reached; contracts compile and are covered by tests; no provider call is made.
- **Now:** PARTIAL (payment state exists; no budget interface).
- **Boundary:** live payments, collection, refunds, subscriptions and settlements are Claude's phase and are not implemented here.

### AD-12 — Ads in the unified conversation, Arabic and RTL
- **Input:** «روّج لمتجري» / «أعلن عن هذا المنتج».
- **Steps:** campaign builder inside the conversation → same campaign APIs as AD-02 → result card.
- **Success check:** one conversation, one campaign, same ids as the dashboard; RTL and LTR at 320/390/768/1440 with no clipped card.
- **Now:** READY-DESIGN (GSFM-01/02).

---

## Acceptance measurements

| Metric | How measured | Target |
|---|---|---|
| Task completion rate | scenario runs / attempts | ≥ 95 % for parts 1 and 2 |
| Extraction accuracy | field-by-field against a hand-written fixture | ≥ 98 % digital, ≥ 90 % OCR |
| Search accuracy | colour and price filter precision | 100 % (deterministic) |
| Context continuity | correct id after reload and reference | 100 % |
| Tool correctness | expected tool called, no extra tool | 100 % |
| Permission enforcement | denied write leaves 0 rows | 100 % |
| Ads serving correctness | only approved, paid-or-simulated, in-window creative serves | 100 % |
| Ads reporting correctness | totals equal event sums | 100 % |
| Invalid traffic | flagged set matches the fixture set exactly | 100 % |
| Card render correctness | schema validation plus snapshot | 100 % |
| Latency | p50/p95 per turn from traces | record, then set |
| Error rate | typed errors / turns | record |
| Recovery | retry after provider failure | 100 % |
| Responsive | 320/390/768/1440, RTL/LTR, light/dark | all render, no clipped card |

Negative cases in every run: unauthorized write, malicious URL, duplicate request, malformed model output, provider 500, provider timeout, cancelled turn, expired draft, invalid creative, creative awaiting moderation, campaign past `expires_at`, flagged traffic.
