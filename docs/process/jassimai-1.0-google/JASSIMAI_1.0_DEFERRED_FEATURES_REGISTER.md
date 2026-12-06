# JassimAI 1.0: Deferred Features Register

These are binding Owner decisions.

Each feature:
- is **preserved**: code, migrations, branches and documents are kept;
- is **inactive**: its flag is OFF and there are no provider calls;
- **does not affect 1.0**.

## Deferred features

| Feature | Where it lives | Migrations | Off switch | 1.0 proof required |
|---|---|---|---|---|
| Payments (Whop, Whop Platforms, deal payments, wallet, settlement, commissions, paid subscriptions) | base `lib/whop*`, `lib/deal-payments`, `entitlements.ts` (client; G-07 S4) | 0080, 0081, 0082 (applied, inactive) | `DINAR_DEAL_PAYMENTS=false`; Whop keys absent; `DINAR_SELLER_CLASSIFICATION=false` | 0 payment rows; 0 Whop calls; no payment UI |
| Store checkout and cart | base, behind `BDINAR_COMMERCE_MODE=CHECKOUT` | 0086 (needed for options) | Mode unset | Contact-first UI only |
| Jassim Ads (phases 1–2, closure A–D) | base; branches `claude/jassim-ads-*`, `claude/jassim-smart-ads` | 0080, 0084 | `DINAR_JASSIM_ADS=false`, `DINAR_JASSIM_ADS_PAYMENTS=false` | Endpoints disabled; no ad placements |
| Jassim Connect live integrations | base stages 0–5a and 0079; `freebuff/jassim-connect-universal` (`d970467`, not merged) | 0079 | `DINAR_CONNECT_LIVE_CALLS=false` | 0 outbound Connect calls |
| Intelligent commerce payment engine | `google/jassim-intelligent-commerce-payment-engine` | — | Not merged | — |
| `agent/commerce-build` checkout and ads | Branch `c91f912` | **Its own 0084 collides; never merge** | Not merged | — |
| SMS and phone verification | base `phone-verification.ts` | — | `DINAR_PHONE_VERIFICATION_MODE=DEFERRED_WITH_VERIFIED_EMAIL`; no provider | `/readyz` reports `deferred` |
| Resend product and marketing email | `resend-notifications.ts` (OFF by default) | — | Default OFF | Resend used for verification and recovery only |
| Hybrid / semantic search (embeddings) | `hybrid-search` (unwired) | — | Unwired | No embedding spend |
| OCR for scanned PDFs | Planned `claude/pdf-catalog-ocr` | — | Not built | — |
| Multi-agent "generative OS" | `jassim-generative-os.ts` (0 importers) | — | Unwired | — |
| Full logistics or delivery operations | — | — | Not built. 1.0 = approved independent drivers only. | — |
| Arab-market legal approvals | Jordan legal drafts (docs) | 0078 (technical) | — | — |

## Reactivating a deferred feature

Reactivation requires all of the following:
1. A new Owner decision.
2. Its own review.
3. No change to 1.0 behaviour while its flag is OFF.
