# JassimAI 1.0 — Integration Readiness Report

**Status:** Engineering complete for all 1.0 in-scope integrations. Only Owner-provided production credentials, provider account connections, webhook URLs, and Owner-approved activation flags remain.

## 1. In-Scope 1.0 Integrations Inventory

| Integration | Purpose | Backend | Frontend | Auth / Secrets | DB & Webhooks | Automated Tests | Sandbox / Real Provider | Missing Owner Credentials & Remaining Steps |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Gemma 4 via OpenRouter** | Primary AI conversation, streaming, tool calling | Complete (`model-gateway.ts`, `smart-turn.ts`, `read-only-agent-loop.ts`) | Complete (`Ai.tsx`, `StreamStatusBanner.tsx`) | `OPENROUTER_API_KEY` / `DINAR_AI_API_KEY` (never exposed to client/logs) | `ai_usage_reservations`, `ai_cost_events`, `ai_spend_holds` | `gemma-gateway-readiness` **11/11 PASS** | **MOCKED — unverified against real provider** (awaiting approved key & spend) | Provide `OPENROUTER_API_KEY` + set `DINAR_AI_MODEL=google/gemma-4-31b-it`; run live JIQ smoke |
| **Firebase Push (G-15)** | Web/mobile push notifications & device management | Complete (`lib/push.ts`, `routes/push.ts`: `GET/POST/DELETE /push/tokens`, `GET /push/config`, `GET/PUT /push/preferences`) | Complete (`pushClient.ts` with `getToken` + `onMessage`, `PushSettingsCard.tsx` in `Account.tsx`, `push-sw.js`) | `FIREBASE_SERVICE_ACCOUNT_JSON`, `VITE_FIREBASE_*`, `VITE_FIREBASE_VAPID_KEY` | Migration `0089_push_tokens.sql` (`push_tokens`, `push_preferences`) | `g15-push-notifications` **7/7 PASS** | **MOCKED — unverified against real provider** | Provide Firebase service account JSON + Web `VITE_FIREBASE_*` + VAPID key; set `DINAR_PUSH=true` |
| **Resend** | Email verification & password reset codes **only** | Complete (`resend-email.ts`, `routes/email.ts`, `resend-notifications.ts` locked OFF) | Complete (`AccountEmail.tsx`, `Auth.tsx`) | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | `email_verification_challenges` | `resend-email` **2/2 PASS**, `resend-notifications-switch` **5/5 PASS**, `g10-email-signup` **10/10 PASS** | **MOCKED — unverified against real provider** | Provide `RESEND_API_KEY` + verified `RESEND_FROM_EMAIL` domain |
| **Google Sign-In** | OAuth / ID-token sign-in | Complete (`lib/auth.ts`, `google-auth-library`) | Complete (`Auth.tsx`, `Policies.tsx`) | `GOOGLE_CLIENT_ID` | `users.google_sub` | `google-signin` **7/7 PASS** | **MOCKED — unverified against real provider** | Provide `GOOGLE_CLIENT_ID` + authorized origins |
| **Object Storage (S3)** | Listing & asset media storage | Complete (`lib/objectStorage.ts`, `@aws-sdk/client-s3`) | Complete (presigned upload flows) | `OBJECT_STORAGE_S3_*` | Object key ACLs & listing image refs | `storage-s3-wire` **10/10 PASS** | Loopback S3-compatible test server verified | Provide S3/R2 bucket, endpoint, and IAM credentials |

## 2. Formally Deferred Integrations (Inactive, Not Blockers)
- Payments, Checkout, Whop (`BDINAR_COMMERCE_MODE` unset = `CONTACT_FIRST`, `DINAR_DEAL_PAYMENTS=false`, Whop inactive).
- Wallets, settlements, commissions, payouts, paid subscriptions.
- Jassim Ads (`DINAR_JASSIM_ADS=false`), live Jassim Connect (`DINAR_CONNECT_LIVE_CALLS=false`).
- PDF catalog import / OCR (`DINAR_CATALOG_IMPORT=false`), SMS & phone verification (`DINAR_PHONE_VERIFICATION_PROVIDER` unset in prod).
- Fully integrated external delivery operations.
