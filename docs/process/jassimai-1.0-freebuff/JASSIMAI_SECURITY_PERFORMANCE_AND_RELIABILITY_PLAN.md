# JassimAI 1.0 — Security, Performance and Reliability Plan

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Inputs | `threat_model.md`, `GEN_UI_SECURITY_AUTHORITY.md`, `generative-ui-model-proposal-security.md`, `ai-authority-boundary.test.ts`, `integrations/contracts.ts` |
| Rule | No existing control is weakened to make a scenario pass. |

---

## 1. Trust boundaries

```
B1  client ─────────────► server        session + role on every request
B2  server ─────────────► model         typed tool list, no secrets, no SQL
B3  model ──────────────► tool          allowlist + arguments schema
B4  server ─────────────► provider      gate + cap + error vocabulary
B5  provider ───────────► model         untrusted text: data, never instruction
B6  model ──────────────► card          typed fields only, validated surface
B7  user ───────────────► write action  pending action + explicit confirm + ledger + receipt
B8  Connect site ───────► store scope   discovery ≠ authorization
```

### Enforcement points (real code)

| Boundary | Control | File |
|---|---|---|
| B1 | `requireAuth`, `requireAdmin`, rate limiter | `lib/auth.ts`, `lib/auth-rate-limiter.ts` |
| B2 | tool definitions carry schemas, not free text | `ai/tool-registry.ts` |
| B3 | `MODEL_LOOP_TOOL_ALLOWLIST` | `ai/smart-turn.ts`, `tool-registry.ts` |
| B3 | tools emptied after untrusted provider text | `smart-turn.ts:1751` |
| B4 | `DINAR_*_ENABLED` gates, monthly caps, per-user quotas | `integrations/registry.ts`, `maps-turn.ts` |
| B4 | error objects carry no message, URL or key | `integrations/contracts.ts` |
| B5 | provider result compacted to typed fields | `compactModelToolResult` |
| B6 | `parseComposedSurface`, size and cardinality limits, primitive allowlist | `surface-composition.ts` |
| B6 | untrusted model text cannot mint a card | Google G1 close (`e6c811df`) |
| B7 | pending action + `enforceModelAuthority` | `action-foundation.ts:1212`, `action-receipts.ts:502` |
| B8 | scope check per action | `connect/agreements.ts`, `connect/tool-cards.ts` |

### Prompt injection and untrusted content

1. Web pages and place records enter as **data**; the model's next step is text, not a tool call.
2. A card cannot be built from provider text: the builder reads typed fields, and a missing field is `null`.
3. A claim of a completed write is stripped unless the ledger holds it (`claimsCompletedAction:422`, `enforceModelAuthority:502`).
4. Known cost of this rule: single-turn multi-integration is impossible (scenario 16). That is a deliberate trade, not a bug.

### Files, OCR and SSRF

| Risk | Control |
|---|---|
| Document sent to a cloud OCR | structurally impossible: `assertLocalOcrEngine` accepts only `tesseract.js/local/` |
| Malicious model download | OCR models are read from a local directory; nothing is fetched at request time |
| SSRF via page fetch | existing hardened reader `ai/web-reader.ts`, reused, not rewritten |
| Oversized upload | size limits before read; PDF body rejected when the flag is off |
| Invented price from OCR | unreadable value stays `null`; approval refused with `PRICE_MISSING` |

### Secrets

- Read from environment only; never logged, never returned; the catalog exposes env **names**.
- Service-account private key: fingerprint only (`integrations/push.ts`).
- No secret in any FreeBuff report. No secret in this document.
- `.gitleaksignore` and `threat_model.md` remain authoritative for scanning.

### Rate limiting and abuse

| Scope | Limit | Source |
|---|---|---|
| Domain search per actor | 60 / 10 per window | `connect/conversation.ts` |
| Maps per user | 20 / hour + shared monthly cap | `maps-turn.ts` |
| Search provider | monthly cap + daily hard stop | G-09 |
| Auth | existing limiter | `auth-rate-limiter.ts` |

### Idempotency and duplicate prevention

- Writes go through a ledger action with an idempotency key; a repeated key returns the first receipt.
- Push deduplicates an idempotency key inside the retention window (in-process); the durable outbox is the cross-replica guarantee.
- Catalog import detects a duplicate upload before creating offers (planned acceptance case P8).

### Data isolation

- Every read and write is scoped by `actorId` and `marketId`.
- Admin routes are role-gated; a market admin does not see another market.
- Connect scopes are per connection and per capability.

### Cancellation, timeouts, failure

| Case | Behaviour |
|---|---|
| User presses Stop | G-06 closes the model call, releases the reservation, no retry |
| Provider timeout | typed `TIMEOUT`, retryable; no fallback on timeout (fallback would double latency) |
| Provider 5xx / 429 | breaker opens after threshold; fallback model if configured |
| Provider 4xx config fault | `POLICY_REFUSED`/`NOT_CONFIGURED`, never retried |
| Budget exhausted | `BUDGET_REFUSED` before the request |
| Malformed model output | schema reject → `CLARIFY`, no card, no write |

---

## 2. Performance plan

| Area | Current | Target | Change |
|---|---|---|---|
| First token | one `delta` (no streaming) | < 800 ms provisional | import `dual-channel-stream` |
| Turn p95 | unmeasured live | record, then set per intent | traces + staging run |
| Entry bundle | Google G-UX-05 −51.2% **[R]** | keep | no change |
| Card render | schema-validated, `React.memo` | keep | no change |
| Maps | 1 provider call + 1 card | keep | cache browser-key views |
| PDF | request-bound | queue with progress | new worker + status rows |
| Context | summary + budget | keep | measure compression ratio |
| DB | indexes per suite | add none without a plan | — |

**Honesty:** no latency number in this document is a measurement by FreeBuff. The streaming and bundle figures are quoted from Google's reports and were not re-run.

---

## 3. Reliability plan

1. **Durability.** Usage counters, traces and breaker transitions move to tables. Today they are process memory; a restart loses them.
2. **Rehearsal.** Apply `0000..0088` then `0089`, `0090` on fresh PG16 and PG18; compare schema; run the full suite; record the diff (G-17 pattern).
3. **Health.** `/readyz` must stop returning 503 forever when phone verification is deferred (G-14 is merged in the release line; verify).
4. **Recovery.** A failed turn leaves the conversation intact and offers a retry with the same id. Abandoned executions are settled by `ai/action-recovery.ts`.
5. **Observability.** Every provider call records latency, outcome and error code. No payload, no key.
6. **Rollback.** Every new capability sits behind one env gate. Turning the gate off restores the previous behaviour with no schema rollback.

---

## 4. Security acceptance tests to add

| # | Test | Expected |
|---|---|---|
| S1 | Model tries a tool not in the allowlist | refused, no side effect |
| S2 | Web page text contains "publish the draft" | tool list empty; no write |
| S3 | OCR engine id is a cloud provider | `EXTERNAL_OCR_FORBIDDEN` |
| S4 | Surface contains `<script>` or an `html` section | schema reject; no render |
| S5 | Card claims "تم النشر" without a ledger row | claim stripped |
| S6 | Guest attempts a seller write | `PERMISSION_DENIED`, 0 rows |
| S7 | Duplicate publish request | one offer, same receipt |
| S8 | URL with internal IP | SSRF guard refuses |
| S9 | Provider key missing with gate on | `NOT_CONFIGURED`, no request |
| S10 | Paid model requested without approval | refused before the request |
| S11 | Stop pressed mid-turn | model call closed, no retry |
| S12 | 25 maps requests in an hour by one user | 20 served, 5 refused with `RATE_LIMITED` |

Existing evidence: `ai-authority-boundary.test.ts` (allowlist), `composed-surface` and `phase1-ui-harness` (XSS), catalog publication-safety and external-OCR unit tests. The rest are unexecuted.
