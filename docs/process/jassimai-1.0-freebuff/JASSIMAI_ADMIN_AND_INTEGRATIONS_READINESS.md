# JassimAI 1.0 — Admin and Integrations Readiness

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Branch inspected | `freebuff/integrations-1.0` `13d5bb81`, compared with `origin/release/jassimai-1.0` `0d781aab` |
| Rule | A configured key never means "connected". `RUNTIME_VERIFIED` needs an executed call against the real provider. |

---

## 1. The readiness contract

`artifacts/api-server/src/integrations/contracts.ts`:

```
INTEGRATION_IDS = 12 ids
READINESS_STATES = NOT_IMPLEMENTED · IMPLEMENTED · WIRED · UNIT_TESTED ·
                   INTEGRATION_TESTED · RUNTIME_VERIFIED · ACCEPTANCE_READY · BLOCKED
COST_CLASS = FREE | METERED | UNKNOWN     (UNKNOWN never becomes FREE by assumption)
INTEGRATION_ERROR_CODES = NOT_CONFIGURED · DISABLED · TIMEOUT · RATE_LIMITED ·
   UPSTREAM_UNAVAILABLE · UPSTREAM_REJECTED · INVALID_RESPONSE · BUDGET_REFUSED ·
   POLICY_REFUSED · PERMISSION_DENIED
IntegrationError = { provider, code, httpStatus, retryable }  — fixed message "Provider request failed."
```

`registry.ts` answers two operator questions without reading a secret: **is it configured** (all `requiredEnv` non-empty) and **how far is it proven** (`REACHED` map). Live use needs the key **and** every gate exactly `"true"`.

**Admin routes** (`routes/integrations.ts`):
- `GET /admin/integrations/readiness` (`:46`)
- `GET /admin/integrations/catalog` (`:70`)
- `GET/POST /admin/ai/model-prices` (`:115`, `:119`)

All three are `requireAuth` + `requireAdmin`. They return env **names**, never values.

---

## 2. Integration-by-integration readiness

### 2.1 Vercel AI Gateway
| Column | Value |
|---|---|
| Adapter | `integrations/vercel-ai-gateway.ts` (283): OpenAI-compatible, streaming, retries, fallback, usage |
| Backend routes | none |
| Conversation tool | none |
| Frontend consumer | none |
| Missing wiring | no importer anywhere; not selectable in `model-gateway.ts` |
| Missing DB | none |
| Config | `DINAR_VERCEL_AI_GATEWAY_KEY`, `_MODEL`, `_BASE_URL`, `_ALLOW_PAID`, `_TIMEOUT_MS`, gate `_ENABLED` |
| Provider dependency | Vercel account |
| Testing | unit only; needs a live echo call in staging |
| Cost risk | **METERED**; `_ALLOW_PAID` must stay unset until the owner approves |
| State | `UNIT_TESTED` |

### 2.2 OpenRouter
| Column | Value |
|---|---|
| Adapter | `ai/model-gateway.ts` (1,398), `ai/free-model-policy.ts` |
| Conversation | yes — every non-deterministic turn |
| Config | `OPENROUTER_API_KEY`, `DINAR_APPROVED_FREE_OPENROUTER_MODELS`, `DINAR_FREE_ROUTING_POLICY`, gate `DINAR_LIVE_PROVIDERS_ENABLED` |
| Fail-closed | `:249-303`: a paid model is refused before the request; `:free` refused outside development |
| Cost risk | METERED; free model IDs only |
| State | `INTEGRATION_TESTED` (mock) |

### 2.3 Web search and fetch
| Column | Value |
|---|---|
| Adapters | **two**: Google G-09 (`dadcae8a`, Brave/Tavily/SearXNG/Google CSE, release line) and FreeBuff `integrations/web-search.ts` |
| Conversation | `ai/web-research.ts` tool `searchWeb`; `ai/web-reader.ts` SSRF-safe reader |
| Config | `DINAR_WEB_SEARCH_API_KEY`, `_PROVIDER`, `_MONTHLY_QUERY_CAP`; gates `DINAR_WEB_SEARCH_ENABLED`, `DINAR_WEB_READ_ENABLED` |
| Missing | provider not registered by default; no live call |
| Duplication | **must be resolved to one stack** (recommendation: Google's) |
| Cost risk | METERED, daily hard stop exists in G-09 |
| State | `UNIT_TESTED` |

### 2.4 Google Maps
| Column | Value |
|---|---|
| Adapter | `integrations/google-maps.ts` (279): place search, details, geocoding, routes |
| Conversation | `ai/maps-turn.ts` tool `findNearbyPlaces`; card `NEARBY_PLACES` |
| Constraint | the model gets **no further tools** after a Maps read |
| Config | `DINAR_GOOGLE_MAPS_API_KEY`, `_MONTHLY_REQUEST_CAP`, `_REGION`, gate `DINAR_MAPS_ENABLED` |
| Missing | directions/ETA need an origin; no general chat location grant |
| Tests | C-01..C-09 (9), W-01..W-03 (3) **[V-test]** |
| Cost risk | METERED; shared monthly cap + 20/hour per user |
| State | `UNIT_TESTED` |

### 2.5 Voice STT/TTS
| Column | Value |
|---|---|
| Adapter | `integrations/voice.ts` (179) |
| Routes | `routes/voice.ts` (98), mounted `routes/index.ts:56` |
| Frontend consumer | **none**; the product uses `POST /ai/voice-transcription` (`routes/ai.ts:950`) |
| Config | `DINAR_VOICE_STT_API_KEY`, `_TTS_API_KEY`, models, `DINAR_VOICE_RETENTION_HOURS`, gate `DINAR_VOICE_ENABLED` |
| Missing | one client path; retention job |
| Cost risk | METERED |
| State | `UNIT_TESTED`, `IMPLEMENTED_NOT_WIRED` from the user's view |

### 2.6 Files and storage
| Column | Value |
|---|---|
| Adapter | `lib/objectStorage.ts` (existing), `S3_ENDPOINT`, `S3_BUCKET` |
| Routes | `routes/listing-photos.ts`, `routes/profile-avatar.ts`, catalog intake |
| Missing | queue for large files; virus/format validation beyond the current checks |
| State | in use, INTEGRATION_TESTED by existing suites |

### 2.7 PDF and OCR
| Column | Value |
|---|---|
| Pipeline | release `lib/catalog-import/*` + FreeBuff `catalog/ocr-port.ts`, `text-layout.ts` |
| Routes | `/catalog-imports` behind `DINAR_CATALOG_IMPORT` |
| Conversation | yes in release line; flag off |
| Missing DB | `0087_catalog_pdf_ocr` withdrawn → `0089` |
| Missing | OCR models not provisioned |
| State | `INTEGRATION_TESTED` behind a switch |

### 2.8 Intelligent catalog import
| Column | Value |
|---|---|
| Projection | `catalog/smart-catalog-contract.ts` — approved-only, engine caps, `PRICE_MISSING` refusal |
| Missing | queue, progress surface, image↔item score |
| State | `PARTIAL` |

### 2.9 Resend email
| Column | Value |
|---|---|
| Adapter | `lib/resend-email.ts`, `lib/resend-notifications.ts`, outbox `lib/notification-email-outbox.ts` |
| Routes | `routes/email.ts` (355): verification at `:70`, resend at `:176` |
| Conversation | none — email is not a conversation turn |
| Config | `RESEND_API_KEY`, `RESEND_FROM`, `DINAR_EMAIL_REPLY_TO`, gate `DINAR_EMAIL_ENABLED` |
| Missing | a conversational "resend my verification" path with a rate limit (proposal) |
| State | `INTEGRATION_TESTED` |

### 2.10 Firebase FCM and in-app notifications
| Column | Value |
|---|---|
| Adapter | `integrations/push.ts` (197): HTTP v1, service-account JWT, `INVALID_TOKEN`, in-process dedup, template key + record ids only |
| In-app | `lib/notifications.ts` remains the source of truth |
| Missing DB | **`push_tokens`** — on no branch. Google's G-15 adds `0089`; not merged |
| Config | `DINAR_FCM_PROJECT_ID`, `_CLIENT_EMAIL`, `_PRIVATE_KEY`, `_DRY_RUN`, gate `DINAR_PUSH_ENABLED` |
| State | `IMPLEMENTED`, `BLOCKED` on storage |

### 2.11 Monitoring and observability
| Column | Value |
|---|---|
| Components | `lib/monitoring.ts`, `lib/logger.ts`, `integrations/tracing.ts` (74) |
| Exposure | admin JSON; no traces UI |
| Missing | durable store; alert routing |
| State | `INTEGRATION_TESTED` (in-process) |

### 2.12 Security and permissions
| Column | Value |
|---|---|
| Components | `lib/auth.ts`, `lib/auth-rate-limiter.ts`, `integrations/abuse-guard.ts`, `threat_model.md` |
| Enforcement | server-side on every mutation; model cannot bypass |
| State | `INTEGRATION_TESTED` |

### 2.13 Technical usage and cost metering
| Column | Value |
|---|---|
| Components | `lib/ai-spend.ts`, `lib/ai-usage.ts`, `integrations/usage-counters.ts` (51) |
| Scope | per user, per service, per operation; no double counting |
| Missing | durability |
| Boundary | technical metering only; **never user billing** |
| State | `INTEGRATION_TESTED` |

### 2.14 Universal Connect
| Column | Value |
|---|---|
| Modules | 19 files, 7,918 lines: partners, network, api-connector, oauth, agreements, finance, workflows, tool-cards, catalog-pull, universal-site-ingestor, diagnostics, domains |
| Routes | `routes/connect.ts` (700) |
| Conversation | partner search and domain lookup, read-only surfaces |
| Missing | admin UI for revoke/disconnect; per-category adapters (deferred) |
| State | `INTEGRATION_TESTED` |

### 2.15 Integration with the unified conversation and smart cards
| Column | Value |
|---|---|
| Conversation reaches | search (`smart-turn.ts:2355`), maps (`:2363`), catalog blocks (flag), connect surfaces |
| Card reaches | every result goes through `buildCardEnvelope` and `ComposedSurfaceView` |
| Missing | voice, email, push have no turn; Vercel gateway unreachable |
| State | `PARTIAL` |

---

## 3. Admin readiness gaps

| Gap | Impact | Fix |
|---|---|---|
| No UI for `/admin/integrations/*` | operator must call JSON | small admin panel, read-only first |
| No revoke/disconnect for Connect scopes | a scope can be granted but not withdrawn in the panel | add revoke, audited |
| No provider-health history | breaker state is in memory | persist transitions with timestamps |
| No routing-policy editor | policy is code and env | read-only view first |
| Counters lost on restart | usage totals drift | table + periodic flush |
| No alert routing | failures are logged, not raised | define owner channel (not built here) |

---

## 4. Owner actions required before any integration can rise above `UNIT_TESTED`

| # | Action | Integrations affected |
|---|---|---|
| 1 | Push `13d5bb81` to GitHub (or merge it into the release line) | all FreeBuff work becomes reviewable |
| 2 | Approve and provision an isolated staging database with `0088` | all |
| 3 | Provide provider keys with their own caps: search, maps, voice | 2.3, 2.4, 2.5 |
| 4 | Approve Vercel AI Gateway spend explicitly, or keep `_ALLOW_PAID` unset | 2.1 |
| 5 | Enable `DINAR_CATALOG_IMPORT` in staging only | 2.7, 2.8 |
| 6 | Approve migration `0089` (`push_tokens`) | 2.10 |
| 7 | Place OCR language models on the host | 2.7 |
| 8 | Decide the scoped chat location grant | 2.4 directions |

No paid service is activated by this report. No key appears in it.
