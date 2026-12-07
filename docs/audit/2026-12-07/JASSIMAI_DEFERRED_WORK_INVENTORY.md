# JassimAI — Deferred work inventory (2026-12-07)

**Key finding.** Almost all deferred work is already **inside** the authoritative integration branch, woven into active modules and protected by flags or mode checks. It is not a separable add-on.

- Migrations for deferred features (financial journal 0041, cash engines 0042, the ads/Whop/promotion and deal-payment migrations 0080–0085, and others) are part of the one linear migration chain. Every database built from 1.0 already has them.
- Removing them would mean rewriting migrations, which is forbidden and would break existing Production and Staging databases.
- **Recommendation:** keep deferred code in the active codebase, disabled and documented. Use archive refs only to preserve the deferred work that is **not** in integration. See `JASSIMAI_BRANCH_REORGANIZATION_PROPOSAL.md`.

## A. Deferred features present in integration (`33f4926`)

| Feature | Main code (artifacts/api-server/src) | Gate (default) | Schema | Separable? |
|---|---|---|---|---|
| Payments / Checkout / orders | `lib/payments/`, `lib/whop/`, `lib/store-checkout*`, `lib/order-settlement.ts`, `routes/orders*`, cart | `BDINAR_COMMERCE_MODE` ≠ `CHECKOUT` → CONTACT_FIRST (409) | orders, cart, payments (0040s), 0086 cart options | **No.** Cart, offers and orders share schema and routes with contact-first |
| Deal payment terms (G-11) | `lib/deal-payments/` | `DINAR_DEAL_PAYMENTS` (off) | 0081, 0085 | Partly; schema stays |
| Wallets / settlements / commissions / payouts | `lib/order-settlement.ts`, `lib/commission-policy.ts`, `delivery-provider-revenue.ts` | checkout mode | 0041 financial journal, 0042 cash engines | No (shared journal) |
| Paid subscriptions | `lib/subscription-*.ts` (6 files) | billing not activated | subscription tables | Partly. Basic selling must stay free; this is already the default |
| Jassim Ads / promotions | `lib/jassim-ads.ts`, `promotion-*.ts` (7), `welcome-ads.ts` | `DINAR_JASSIM_ADS` off; `BDINAR_PROMOTIONS_ENABLED` | 0080, 0084 | No. The conversation runtime routes promotion intents |
| Live Jassim Connect | `lib/provider-connections.ts`, connect routes, vault | `DINAR_CONNECT_LIVE_CALLS` off; `DINAR_CONNECT_VAULT_KEY` | Connect tables (0060s–0079) | No. Its tool registry is shared with the agent/tool loop |
| PDF import / OCR | `lib/catalog-import/` | `DINAR_CATALOG_IMPORT` off | 0087 `catalog_imports` | Code yes; schema no |
| SMS / phone verification | `lib/phone-verification.ts`, `lib/sms/` | `DINAR_PHONE_VERIFICATION_MODE` deferred; `BDINAR_REQUIRE_PHONE_VERIFICATION` | phone verification tables | No (account model) |
| Delivery operations / COD | `lib/delivery.ts`, `driver*.ts` | not activated | driver profiles (0088 adds contact readiness) | No. Driver profiles are used by contact-first |

Tests: 118 suites are checkout-only (`docs/process/jassimai-1.0-google/evidence/handoff/checkout-only-suites.txt`). Several older wave suites still assume checkout; see the handoff, section 7.

## B. Deferred work that exists ONLY outside integration (must be preserved)

| Branch | Tip | What | Risk |
|---|---|---|---|
| `freebuff/jassim-connect-universal` | `d970467` | Universal Connect engine and commerce engine, `artifacts/connect-universal/` (112 files, own docs and tests) | None if kept. A standalone artifact that would merge cleanly |
| `agent/commerce-build` | `c91f912` | Store checkout adapter, ads 4E/4C, merchant policies M2. Migration `0084_store_checkout_sessions` | **Migration number collision** with integration 0084. Must be renumbered if ever revived |
| `google/jassim-intelligent-commerce-payment-engine` | `0236e50` | Payment-agreement brain (2 files absent from integration) | Low |
| `freebuff/product-options` (PDF part) | `83041cc` | PDF price list → card engine; migration `0087_catalog_pdf_ocr` | **Collides** with integration `0087_catalog_imports`. Its product-options part is 1.0 scope (see release readiness) |
| `claude/pdf-catalog-ocr` | `pending`, UNVERIFIED whether it exists on remote | OCR for scanned PDFs | — |
| `claude/jassim-smart-ads` | `508a7fd` | `ad-interests.ts` and 2 other code files | Low |
| `claude/jassim-ads-audit`, `claude/jassim-ads-phase2-evidence`, `claude/jassim-ads-phase2-rollback-l1` | — | Ads phase-2 evidence and rollback docs | Docs only |

## C. Activation requirements (when the owner reopens a feature)
- **Payments.** Approve the provider (Whop decision), legal approval per market, the webhook URL, and secrets. Then run the 118 checkout suites with `BDINAR_COMMERCE_MODE=CHECKOUT`.
- **Ads.** `DINAR_JASSIM_ADS`, a billing provider, Production migrations 0080/0084 (not applied to Production yet).
- **Connect live.** `DINAR_CONNECT_LIVE_CALLS`, the vault key, partner agreements.
- **PDF/OCR.** `DINAR_CATALOG_IMPORT`, an OCR provider approval, resolution of the 0087 numbering with Free's branch.
- **SMS.** A provider (Twilio or another), sender registration, `DINAR_PHONE_VERIFICATION_PROVIDER`.
