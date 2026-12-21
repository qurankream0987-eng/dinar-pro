# Whop Payments & Ad Wallet Readiness (`design-lab/WHOP-READINESS.md`)

Read-only audit of all Whop and ad-wallet files on `antigravity/v2-lab`. Zero code changes, zero Whop/server API calls.

---

## 1. Architecture Overview (Two Separate Whop Integrations)

| Integration | Webhook URL Path | Signing Secret Env Var | Purpose |
|---|---|---|---|
| **Subscriptions & Promotions (Billing)** | `POST /api/billing/whop/webhook` | `WHOP_BILLING_WEBHOOK_SECRET` | Jassim Go / Pro / Business plans + one-time Jassim Ads promotions (`lib/billing/whop.ts`) |
| **Marketplace Orders (Platforms)** | `POST /api/whop/webhooks` | `WHOP_WEBHOOK_SECRET` | Dormant buyer↔seller checkout (`lib/whop/webhooks.ts`, gated by `BDINAR_COMMERCE_MODE=CHECKOUT`) |

### Key Files
- **Subscriptions & Ads Billing:** `artifacts/api-server/src/lib/billing/whop.ts`, `subscription-billing.ts`, `subscription-checkout.ts`, `promotion-billing.ts`, `promotion-payments.ts`, `promotion-whop.ts`
- **Platforms (Orders):** `artifacts/api-server/src/routes/whop.ts`, `artifacts/api-server/src/lib/whop/{config,client,checkout,accounts,account-state,commission,countries,errors,refunds,webhooks}.ts`
- **HTTP Mounting & CSRF:** `artifacts/api-server/src/app.ts:233, 248-263`
- **Secrets UI Catalog:** `artifacts/api-server/src/lib/secrets-setup/catalog.ts:226-255`
- **Ad Wallet:** `artifacts/api-server/src/lib/ads/ad-wallet.ts`, `artifacts/api-server/src/routes/commercial.ts`
- **Frontend:** `artifacts/dinar/src/features/WhopPayment.tsx`, `artifacts/dinar/src/features/ai/CommercialSurface.tsx`

---

## 2. Environment Variables Read

### Subscriptions & Promotions (`whopConfigFromEnv()` in `lib/billing/whop.ts:56-76`)
- `DINAR_WHOP_BILLING_ENABLED` — must be exact `"true"`
- `DINAR_WHOP_ENVIRONMENT` — `"production"` or defaults to `"sandbox"`
- `DINAR_LIVE_PROVIDERS_ENABLED` — required `"true"` if `production`
- `WHOP_API_KEY` — Bearer token for Whop REST (`Api-Version-Date: 2026-10-24`)
- `WHOP_BILLING_WEBHOOK_SECRET` — must start with `ws_`
- `WHOP_COMPANY_ID` (or legacy fallback `WHOP_ACCOUNT_ID`) — must match `/^biz_[A-Za-z0-9]+$/`
- `DINAR_WHOP_PLAN_MAP` — JSON map `{"DINAR_GO:30":"plan_...","DINAR_PRO:30":"plan_..."}` (regex validates `DINAR_(GO|PRO|BUSINESS)(:\d{1,3})?` → `plan_...`)
- `DINAR_WHOP_REDIRECT_URL` — optional return URL

### Platforms / Orders (`parseWhopConfig()` in `lib/whop/config.ts:32-66`)
- `WHOP_ENABLED` (default `false`), `WHOP_ENVIRONMENT` (default `sandbox`)
- `WHOP_API_KEY`, `WHOP_WEBHOOK_SECRET`, `WHOP_COMPANY_ID`
- `WHOP_FEE_PERCENT` (default `5`), `WHOP_USD_PER_JOD` (must be positive), `WHOP_BLOCKED_COUNTRIES` (always includes `IQ, IR, KP, SY, CU`)
- **Note:** `BDINAR_COMMERCE_MODE=CHECKOUT` is also required for `/api/whop/seller`, `/api/whop/checkout`, `/api/whop/orders` (`routes/whop.ts:82-89`).

---

## 3. Webhook Signature Verification & Event Handling (`lib/billing/whop.ts`)

### Signature Verification (lines 80–108)
- Standard Webhooks format: `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`).
- HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` using literal UTF-8 bytes of `ws_…` secret, compared with `timingSafeEqual`.
- Tolerance: **5 minutes** (`300s`).
- Authority rule: webhook payload is treated **only as a hint**; server re-fetches `/payments/{id}` and `/memberships/{id}` from Whop REST before applying any state change.

### Events Handled & Lifecycle Outcomes
| Whop Event | Action | State / Ledger Effect |
|---|---|---|
| `payment.succeeded` | Fetches payment + membership; verifies `status === "paid"`, `account_id`, pre-tax `subtotal` vs DB snapshot | Subscriptions: `SUBSCRIPTION_ACTIVATED` or `SUBSCRIPTION_RENEWED` (sets `currentPeriodStart`/`End`). Promotions: `PAID`. Out-of-order cancellation reconciled with `${eventId}:cancel`. |
| `payment.failed` | Fetches payment | Initial attempt declined → `IGNORED` (`INITIAL_ATTEMPT_FAILED_RETRY_ALLOWED`, stays `PENDING`). Renewal failed (`billing_reason === "subscription_cycle"`) → `PAYMENT_FAILED` (moves to `PAST_DUE`). Promotions: `FAILED`. |
| `membership.updated` / `.activated` / `.deactivated` | Fetches membership | `canceled`/`expired`/`completed` → `SUBSCRIPTION_ENDED`. `cancel_at_period_end` or `canceling` → `CANCELLATION_SCHEDULED`. `past_due` → `PAYMENT_FAILED`. Activation never granted without paid payment. |
| `refund.created` / `.updated` | Requires `refund.status === "succeeded"`; fetches payment | Partial refund (`refunded < total`) → `IGNORED` (`PARTIAL_REFUND_FOR_REVIEW`). Full refund → **cancels Whop membership immediately** (`POST /memberships/{id}/cancel`, `cancel_at_period_end: false`) before applying `REFUNDED`. Promotions: `REFUNDED`. |
| `dispute.created` / `.updated` / `resolution_center_case.*` | Fetches payment for promotions | Promotions: `DISPUTED` (pauses campaign). Subscriptions: logged & recorded as `IGNORED` (`DISPUTE_RECORDED_FOR_REVIEW`). |

### Idempotency
- Every verified webhook checks `billingWebhookEvents` on `(providerKey="whop", providerEventId=webhook-id)` inside a transaction (`lib/billing/whop.ts:359` & `subscription-billing.ts:161-172`).
- Duplicate deliveries return HTTP `200` with `duplicate: true` and make **no** state or ledger changes.
- Concurrent deliveries serialize on `SELECT ... FOR UPDATE` on `business_subscriptions`.
- Rejected/ignored events are recorded with `onConflictDoNothing()` and return HTTP `200` so Whop does not retry for 3 days.
- Transient Whop API outages throw `WhopUnavailableError` → HTTP `503`, recording nothing so Whop retries later.

---

## 4. Critical Gaps Before Sandbox E2E Test of Go (\$10/mo) & Pro (\$20/mo)

1. **CSRF middleware gap (`artifacts/api-server/src/app.ts:233`):**
   - Line 233 only exempts `/api/whop/webhooks` in `signedWebhook`:
     ```ts
     const signedWebhook = req.path === "/api/whop/webhooks";
     ```
   - `/api/billing/whop/webhook` (line 248) is **not** in `signedWebhook`. If Whop sends `Content-Type: application/json; charset=utf-8` or an unexpected `Origin`/`sec-fetch-site: cross-site` header, the middleware can reject it with `403`.
   - **Fix:** `const signedWebhook = req.path === "/api/whop/webhooks" || req.path === "/api/billing/whop/webhook";`
2. **Body parser mismatch (`app.ts:248` vs `253`):**
   - `/api/billing/whop/webhook` uses `express.raw({ type: "application/json", limit: "128kb" })`, whereas `/api/whop/webhooks` uses `type: "*/*"`. Using `type: "*/*"` avoids `RAW_BODY_REQUIRED` (`400`) if a header omits exact `application/json`.
3. **Secrets catalog blocks billing vars (`secrets-setup/catalog.ts:230,251`):**
   - `DINAR_WHOP_BILLING_ENABLED`, `WHOP_BILLING_WEBHOOK_SECRET`, and `DINAR_WHOP_PLAN_MAP` are intentionally locked/forbidden in `/admin/secrets-setup` and must be set directly in Railway Variables.
4. **Plan mapping & renewal price rule (`lib/billing/whop.ts:46-51`):**
   - Sandbox Go (`$10/mo`) and Pro (`$20/mo`) plans must exist in Whop Sandbox with **`initial_price: 0`** (otherwise Whop charges an extra one-time fee on top of the first period).
   - `DINAR_WHOP_PLAN_MAP` must map both keys (e.g. `{"DINAR_GO:30":"plan_xxx","DINAR_PRO:30":"plan_yyy"}`) and prices must exactly match DB `business_subscriptions` snapshot (`priceMinorSnapshot` / `currencyCodeSnapshot`).
5. **No pre-configured Sandbox webhook secret / URL verification** in Acceptance env until configured in Whop Dashboard pointing to `https://<host>/api/billing/whop/webhook`.

---

## 5. Ad Wallet & Top-Up Code Status

**Yes — the ledger and wallet spend logic already exist** in `artifacts/api-server/src/lib/ads/ad-wallet.ts`:
- Reuses `commercial_accounts` and append-only `commercial_ledger` (no second ledger).
- Implemented: `readAdWallet()`, `payCampaignFromWallet()`, `payStoreCampaignFromWallet()`, `raiseCampaignBudgetFromWallet()`, exclusive category sponsorship advisory lock, seasonal check, and idempotent replay by `idempotencyKey`.
- Existing routes in `artifacts/api-server/src/routes/commercial.ts:100-120`:
  - `POST /api/commercial/topups` (creates top-up intent)
  - `POST /api/commercial/topups/:id/simulate-capture` (sandbox/simulation only!)
  - `POST /api/commercial/topups/webhook` (stubbed canonical receiver)

### What Is Missing to Go Live with Real Ad Wallet Top-Ups
1. **No live payment provider registered** — `adWalletStatus()` (`ad-wallet.ts:49-58`) hardcodes `provider: "PROVIDER_NOT_CONFIGURED"` and `mode: isPromotionSimulationEnabled() ? "SANDBOX" : "DISABLED"`.
2. **No Whop top-up adapter** — `lib/billing/whop.ts` handles `jassim_subscription_id` and `jassim_promotion_id`, **not** `jassim_topup_id` wallet credits.
3. **No real webhook/reconciliation** for `commercial.ts` top-ups into `commercial_ledger` `PAID_CREDIT` entries.
4. **Legal/policy gate** — live top-ups require approved market legal readiness before leaving `SANDBOX` mode.
