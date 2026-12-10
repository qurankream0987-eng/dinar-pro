# PDF, OCR and Intelligent Catalog Import — Acceptance Report

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Scope | Scenarios 1–4 and 8: PDF text, scanned OCR, images, batches, import→store |
| Evidence | File-level and git-level only. **No OCR engine ran. No PDF was processed. No browser was opened.** |

---

## 1. Two implementations exist, and they are complementary

| Concern | Release line `0d781aab` (Claude) | FreeBuff `13d5bb81` |
|---|---|---|
| Read PDF text | `lib/catalog-import/pdf-reader.ts` | `catalog/pdf-intake.ts` |
| Extract items | `lib/catalog-import/extract.ts`, `lines.ts` | `catalog/catalog-parse.ts` (364), `text-layout.ts` (245) |
| OCR | not present | `catalog/ocr-port.ts` (141), local tesseract `ara+eng`, no cloud |
| Draft model | `catalog_imports.items` jsonb | `catalog/catalog-draft.ts` (242), per-field provenance + `edited` |
| Option projection | none | `catalog/smart-catalog-contract.ts` (145), approved-only, engine caps |
| Review UI | conversation blocks + `catalog-imports` routes | none |
| Conversation hook | `a15b6875` "PDF to product drafts in the JassimAI conversation" | none |
| Publish | `23d1b4ec` cards first, publish after approval | none |
| Retention / privacy | `retention.ts` (review expiry, file purge) | none |
| Feature switch | `lib/catalog-import/flag.ts`, `DINAR_CATALOG_IMPORT` off by default (G-13) | none |
| Migration | `0087_catalog_imports.sql` | `0087_catalog_pdf_ocr.sql` — **same number, different file** |

Neither side is complete. The release line owns the product journey; FreeBuff owns the document intelligence and the projection into the option engine.

---

## 2. Merge decision

**Keep the release line as the pipeline. Port three FreeBuff modules into it.**

| Port | From | To | Reason |
|---|---|---|---|
| OCR port | `catalog/ocr-port.ts` | `lib/catalog-import/ocr.ts` | only OCR in the codebase; structurally local-only |
| Layout reconstruction | `catalog/text-layout.ts` | `lib/catalog-import/layout.ts` | turns OCR word boxes into table columns and item blocks |
| Catalog projection | `catalog/smart-catalog-contract.ts` | `lib/catalog-import/projection.ts` | the only bridge from draft to `ListingOptions`; enforces `MAX_OPTION_VALUES` and non-negative deltas |

**Do not port:** `pdf-intake.ts` (release has a reader), `catalog-draft.ts` (release has `catalog_imports.items` + statuses), `catalog-parse.ts` (overlaps `extract.ts`). Keep the files in git history; delete only after the ports are tested.

**Migration:** `0087_catalog_pdf_ocr.sql` is withdrawn as a number. Its additive content becomes `0089_catalog_intake_ocr.sql` against the release row shape. See the architecture proposal §C.

---

## 3. What the merged pipeline does, step by step

1. **Intake.** Seller attaches a PDF in the conversation. Rejected before reading when `DINAR_CATALOG_IMPORT !== "true"` (G-13, `app.ts`).
2. **Classify page.** Digital text layer present → text path. No text layer → OCR path.
3. **Text path.** `pdf-reader` → `lines` → `extract`: items with name, price, currency, quantity, specs, page, line index.
4. **OCR path.** `resolveOcrPort`:
   - `DINAR_OCR_TESSDATA` unset → `OCR_UNAVAILABLE` with a seller-safe reason;
   - missing `ara.traineddata`/`eng.traineddata` → `OCR_UNAVAILABLE` naming the missing files;
   - `tesseract.js` not installed → `OCR_UNAVAILABLE`;
   - otherwise a worker with `ara+eng`, word boxes, mean confidence.
   - `assertLocalOcrEngine` rejects any engine id that is not `tesseract.js/local/`: a document can never be sent to a cloud OCR.
5. **Layout.** Words → lines → columns (`yAxis: "down"`), numeric column detection, item block boundaries. Arabic right-to-left order and English left-to-right order in the same page must both parse.
6. **Draft.** Each item carries provenance (page, line index, engine) and a confidence. A price is never inferred from a neighbouring row; an unreadable price is `null`.
7. **Review.** The conversation shows the item list. The seller edits, deletes, or approves. Approving an unpriced item is refused by the projection (`PRICE_MISSING`).
8. **Projection.** `toSmartCatalogContract` keeps only `APPROVED` items, rejects a missing source, caps groups (8) and values (`MAX_OPTION_VALUES`), rejects a negative delta. `cardPayloadOf` yields price + options together.
9. **Publish.** Offers are created from approved items; product cards appear first; publication follows explicit approval.
10. **Retention.** Review rows expire; files are purged; the source object path is cleared after save.

---

## 4. Acceptance matrix (not yet executed)

| # | Case | Fixture needed | Expected result | Status |
|---|---|---|---|---|
| P1 | Arabic digital PDF, 12 products | hand-written 12-row truth table | 12/12 names and prices exact | NOT RUN |
| P2 | Arabic + English scanned page | 300 dpi scan, both scripts | ≥ 90% field accuracy, confidence per field | **BLOCKED** (models) |
| P3 | Shoe catalogue with photos | 3 pages, 6 items, 6 photos | 6 items, 1 photo each, no crossover | NOT RUN |
| P4 | Table with a merged header | 2-column price table | header mapped, no misread price | NOT RUN |
| P5 | Price on the next line | 1 item | price attached to the right item | NOT RUN |
| P6 | Missing price | 1 item | item unpriced, approval refused | NOT RUN |
| P7 | 120-item catalogue | generated PDF | batched, resumable, 0 duplicates | NOT RUN |
| P8 | Duplicate upload | same file twice | second import detected, no duplicate offers | NOT RUN |
| P9 | Flag off | any PDF | attach refused, `/catalog-imports` 404 | covered by `g13-catalog-import-switch` **[V-test]** |
| P10 | External OCR attempt | injected engine id | `EXTERNAL_OCR_FORBIDDEN` | covered by unit test **[V-test]** |
| P11 | Publish before approval | draft in REVIEW | refused, no offer row | covered by publication-safety **[V-test]** |
| P12 | Import → store catalogue | P1 output | offers + store catalogue surface, no re-typing | NOT RUN |

---

## 5. Honest blockers

| Blocker | Owner action |
|---|---|
| OCR language models are not provisioned (`DINAR_OCR_TESSDATA`) | place `ara.traineddata` and `eng.traineddata` on the host, or accept that OCR stays `OCR_UNAVAILABLE` |
| `DINAR_CATALOG_IMPORT` is off everywhere | owner decision to enable in isolated staging |
| No staging database with `0088` applied | staging provisioning |
| Image↔item association unproven | fixture set + measured score (P3) |
| No queue for large imports | roadmap item (file-processing queue) |

---

## 6. What FreeBuff will not claim

- No PDF was extracted during this audit.
- No OCR engine was executed.
- No seller journey was viewed in a browser.
- The catalog import is therefore **IMPLEMENTED and UNIT/INTEGRATION TESTED behind a switch**, never RUNTIME VERIFIED and never ACCEPTANCE VERIFIED.
