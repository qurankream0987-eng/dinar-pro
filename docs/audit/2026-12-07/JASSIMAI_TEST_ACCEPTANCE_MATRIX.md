# JassimAI 1.0 — Test and acceptance matrix

## 1. Status of the 32 suites that were failing at the handoff (345 total; 313 passing at `afbf902`)

Sources:
- **[H]** Claude handoff (`docs/process/jassimai-1.0-google/evidence/handoff/`).
- **[G]** Google report at `33f4926` (REPORTED; Windows; runner not committed).
- **[R]** Claude re-run at `0f85d6b` (Linux, PG16; logs in the reviewer's session).

| Suite | [H] class | Latest evidence | Status now | Owner / next step |
|---|---|---|---|---|
| wave04-d10-d12-acceptance | executed fail (count 29→30) | [R] 20/20 | **PASSED** | — |
| wave05-d13-load-baseline | executed fail | [R] 7/7 | **PASSED** | — |
| w06-d16-adversarial | runner-induced | [R] 19/19 | **PASSED** | — |
| wave3-acceptance | outdated assumption | [R] 10/11 | **FAILED: test assumption** (consented-phone assertion remains) | Google B-03 |
| wave05-d15-money-model | conflicts with contact-first | not re-run | FAILED: outdated (checkout-only) | Google: mark checkout-only |
| wave09-policy-consent-compliance | conflicts with contact-first | not re-run | FAILED: outdated (checkout-only) | Google: mark checkout-only |
| conversation-stream-recovery-browser-journey | UI/defect | not re-run | **FAILED: code defect or UI**, unresolved | Google T-03 |
| w02u3-card-accessibility-browser-journey | a11y | not re-run | **FAILED: code defect** (status region) | Google T-04 |
| command-e-ui | motion at 390/844 | not re-run | FAILED: UI defect | Google U-01 |
| g3-ui | status text | not re-run | FAILED: UI expectation | Google U-02 |
| experience-upgrade-acceptance | in-chat sign-in, phone signup | not re-run | FAILED: unresolved (phone signup is deferred) | Google T-05 |
| welcome-ads-browser | CSP | [G] inline handler fixed; image-host fixture remains | PARTIAL | Google U-03 |
| google-oauth-public-pages-browser | policy version | not re-run | FAILED: outdated assumption | Google U-04 |
| contact-browser-microclosure | 404 contact | not re-run | FAILED: likely outdated (consent) | Google T-06 |
| contact-first-browser-journey, core-entity-cards-browser-journey | Playwright launch | not re-run | NOT EXECUTED: test infrastructure | Google B-04 (runner) |
| block-d-acceptance, g-final, g1-provider | need `BDINAR_LOG_SCAN=1` | [G] runner sets it | REPORTED fixed; UNVERIFIED | B-04 |
| personal-intelligence | needs its own DB URL | — | NOT EXECUTED: infrastructure | B-04 |
| listing-image-policy-review | OCR | [G] tesseract absent | BLOCKED_BY_ENVIRONMENT (OCR deferred) | not 1.0 |
| listing-image-publication-acceptance, fresh-environment, phase1, phase2-commission, pre-switch | guards | — | NOT EXECUTED: infrastructure | B-04 |
| model-tiers, listing-pricing-invariants, market-legal-acceptance, wave4-payment-acceptance, market-capability-registry | guards / no TAP | [G] pass | REPORTED pass; UNVERIFIED on Linux | B-04 |
| whop-platform | disposable guard | — | NOT EXECUTED (deferred feature) | not 1.0 |
| g33-docker-acceptance | Docker | [G] no Docker | BLOCKED_BY_ENVIRONMENT | B-04 (run in CI with Docker) |
| premium-ux-browser-journey | intermittent | — | INTERMITTENT | T-04 |
| **jiq-1.0** (passed at [H]) | — | **[R] 1/2** | **NEW REGRESSION** from `83033d1` | Google B-01 |

Real-provider tests: **none executed** (no approved keys): OpenRouter, Resend, Firebase, Google Sign-In, S3.

## 2. Acceptance journeys (must pass in a browser, AR and EN, 390 and 1440, on staging with real providers)

| ID | Journey | Pass criteria |
|---|---|---|
| J1 | Guest starts a conversation, keeps context, signs in inside the chat | Context preserved across reload and sign-in; no data loss |
| J2 | General question | Real Gemma 4 answer, streamed, in the user's language |
| J3 | Real search | Web/marketplace results with sources; no fabricated listings |
| J4 | Compare products | Comparison card; respects a stated budget; complements are never alternatives |
| J5 | Smart card interaction | Actions execute via confirmation; announced to assistive technology |
| J6 | Seller creates and publishes a listing | Draft → edit → re-review → one confirmation publishes; image and consented phone required |
| J7 | Buyer discovers the listing | Appears in search and the store |
| J8 | Buyer contacts the seller | Only the consented phone/WhatsApp shown; paused store and out-of-stock withhold it |
| J9 | Negotiation | Proposal card; both parties approve explicitly |
| J10 | Email verification and notifications | Resend test-mode code verifies; Firebase test-project push delivered; opt-out respected |
| J11 | Errors, cancellation, recovery | Stop mid-stream; network drop recovery; provider error shows an honest message |
