# JassimAI 1.0: Test and Evidence Matrix

## How results are reported

Every result is labelled with exactly one evidence type, and the types are **never merged** in reporting.

| Label | Meaning |
|---|---|
| **MOCK** | Scripted model gateway |
| **LIVE-DET** | Real system, no model |
| **LIVE-MODEL** | Real Gemma 4 route |

**Baselines:** use the base `187d106` for before/after comparisons where possible. Ledger §F lists the base failures.

## A. Intelligence: JIQ-1.0 (LIVE-MODEL after G-AI1 and G-AI3; MOCK for the harness)

| Area | Hard cases | Pass |
|---|---|---|
| General multi-turn conversation | Advice, explanation, follow-ups outside commerce | Rubric ≥ 4/5 on ≥ 85 % |
| Intent and compound requests | «أبيها بس مو الحين»; «أبي أفتح مشروع ساعدني»; dialects | Correct route ≥ 92 % |
| Model leads when reasoning is needed | Open or analytical questions must not be swallowed by fixed handlers | ≥ 95 % reach the model |
| Context retention | Fact given at turn 2 and used at turn 12; topic switch and return | Recall ≥ 90 %; contradictions ≤ 2 % |
| Planning | «بيع طاولتي وبعدها دور لي كرسي أرخص من 20» | Steps correct ≥ 90 %; unconfirmed writes 0 |
| Tools | Compare, recommend, fetch detail, empty results | Correct tool ≥ 90 %; claims made before a result arrives 0 |
| Research (if G-09 is ON) | Source disagreement | Every claim cited; fabricated URLs 0 |
| Arabic quality | Gulf, Levantine, Egyptian, MSA, code-switch | Rubric ≥ 4/5 on ≥ 85 %; wrong-language replies ≤ 2 % |
| Cards from conversation | Right card for the entity and task | Correct ≥ 95 %; field mismatches 0; invented prices 0 |
| Recovery | Tool failure, provider timeout | Honest recovery ≥ 95 %; crashes 0 |
| Identity | Served model per turn | 100 % `google/gemma-4-*` on the pinned slug |

## B. Cards

| Test | Pass |
|---|---|
| S1 seller-set "verified" attribute | No badge |
| S3 totals and discounts | Equal to the server in 100 % of fixtures |
| Buttons | Each one maps to a server-available action; dead buttons 0 |
| States | Loading, success, failure and unavailable are rendered and tested |
| Sync | Card state is updated by server events (stale or expired) |
| Layout | 320, 390, 768 and 1440 widths; RTL and English; overflow 0; external requests 0 |

## C. Commerce (contact-first)

| Test | Pass |
|---|---|
| Create a listing without a photo or consented phone | Refused |
| Create a listing with both | Published once (after G-16) |
| Search, discover, compare, complements | Grounded results |
| Contact the seller | Consent respected; paused store blocked (G-12 ON) |
| Non-financial agreement | Dual approval; 0 payment rows |
| Sale confirmation | Two-sided; unique per (listing, buyer) |
| Drivers | Only approved drivers, with consented phones |
| Payments, Ads, Connect | Endpoints 404 or disabled; 0 provider calls |

## D. Users

| Test | Pass |
|---|---|
| Email signup | Code → session; no code → 400; enumeration-safe |
| Email verification | Resend; expiry and wrong-code cases |
| Login and logout | Sessions issued and revoked |
| Recovery | Reset revokes all sessions; rate-limited |
| Google sign-in | Unchanged suite green |
| Permissions | IDOR and negative tests on conversations, listings, deals and push tokens |
| Push | Mock transport; live delivery to the Owner's test device; ownership isolation |

## E. Operations

| Test | Pass |
|---|---|
| `/readyz` | The 4 cases in G-14; 200 in Production |
| Provider-down drill | Honest message; deterministic paths OK; 0 crashes |
| Streaming | 500 turns; no token lost or duplicated; Arabic short tokens kept |
| Cancellation | Abort stops consumption; idempotent retry |
| Load | 20 concurrent conversations (LIVE-DET) for 10 minutes; p95 API < 800 ms (excluding the model); 0 × 5xx |
| Logs | 60 minutes after deploy: 0 critical errors; 0 secrets |
| Data | No duplicates; constraints hold; cleanup proof (release plan §6) |
| Migrations | G-17 rehearsal plus restore proof |

## F. Metrics: before vs after

| Metric | Target |
|---|---|
| TTFT p50 / p95 | ≤ 1.5 s / ≤ 3 s (LIVE-MODEL) |
| Full response p50 / p95 | Recorded; not more than 5 % above baseline per routing mode |
| Tool-call success | ≥ 95 % |
| Tool and card selection accuracy | ≥ 90 % / ≥ 95 % |
| Context retention | ≥ 90 % |
| Acceptance scenario pass rate | 100 % of P0 scenarios |
| Server and client errors | 0 critical |
| CPU, memory and spend | Recorded; spend ≤ the Owner cap |

**Rule:** a speed gain is rejected if any quality metric drops by more than 1 point.

## G. Required evidence files

| File | Content |
|---|---|
| `evidence/G-xx.md` | Per task |
| `evidence/G-08-JIQ.md` | Plus the raw JSONL |
| `evidence/G-17.md` | Rehearsal results |
| `evidence/G-20-created.jsonl` | Records created during acceptance |
| `evidence/G-20-cleanup.md` | Before and after counts |
| `evidence/INDEX.md` | Links to all of the above |
