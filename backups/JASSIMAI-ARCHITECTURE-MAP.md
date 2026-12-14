# JassimAI: Architecture Map (single reference file)

| Field | Value |
|---|---|
| Branch | `claude/jassimai-1.0-freebuff-integration` |
| Base commit | `fe4cf0a` |
| Updated | 2026-12-13 |
| Last verified | C1 |

**Graphify:** it indexes only the GitHub default branch (`main`), and it has no way to choose a branch.

- Graphify's index of `main` does not cover the unified branch.
- This map was built from the local checkout of the unified branch instead.
- To get Graphify on the unified branch, the owner must change the default branch.
  - Checked: neither Production nor Acceptance deploys from the default branch, so the change would not affect either one.

## 1. Conversation pipeline

`routes/ai.ts` → `ai/conversation-runtime.ts` (2331 lines)

| Function | Line | Role |
|---|---|---|
| `executeAiConversationTurn` | 728 | Entry point |
| Routing switch | 1207–1226 | `MODEL_FIRST` and `HYBRID` |
| `executeRuntime` | 1228+ | The ordered chain of deterministic turns |

**Routing modes** (`ai/routing-mode.ts`):

- **`LEGACY`** is the default. Unknown or unset values fall back to it.
- **`HYBRID`** re-asks the model once, but only on a soft miss.
- **`MODEL_FIRST`** sends the message to the model first. Its restated request re-enters the runtime with `noModel`.
- **`SHADOW`**: the user is served `LEGACY`; the model's reading is only logged, never shown.

**Safety rail:** a restated request may never contain a decision word, a contact detail, or more than 160 characters (`canonicalRequestProblem`). So the model never confirms, pays, or publishes on the user's behalf.

**Order of deterministic turns in `executeRuntime`:**

1. ads plan
2. contact-first
3. business directory
4. Connect read
5. seller employee
6. draft actions
7. inquiry
8. negotiation, then buyer
9. task plan
10. demand alert
11. Connect merchant
12. product control
13. business
14. onboarding
15. employment
16. personal memory
17. then the model, at the point marked at line 1525
18. seller classification, merchant policy, policy, deal recall, contact consent, deal payment, inquiry
19. buyer refine, best price, driver, negotiation, seller advice, commerce, cart, smart, provider, purchase, draft, delivery, ads assistant, promotion, seller advice, seller listing management
20. buyer
21. `interpretMarketplaceTurn` search

`model-first-router.ts` (61 lines) has 0 importers. The routing it would add already lives inline at lines 1207–1226.

## 2. Model gateway (`ai/model-gateway.ts`)

- **Providers:** OPENAI_COMPATIBLE, GEMINI, GEMINI_GENERATE_CONTENT, OPENROUTER, GROQ, DEEPSEEK, OPENAI.
- **Gemma enforcement:** `GEMMA_FREE_MODELS` and `DINAR_GEMMA_FREE_ONLY`, with no silent substitution.
- **Seller vision** is resolved only by the development resolver (line 466).
- **Model output:**
  - A structured turn (`dinarConversationTurn`).
  - Optional `canonicalRequest`, `planCard` and `calculation`.
  - Fenced `dinar-*` display blocks.
  - The server validates every one of them.

## 3. Memory and context

| Store | Location | Status |
|---|---|---|
| Search state, per conversation | `ai/search-state.ts`, `aiResultSets` | Exists, VERIFIED_LOCAL |
| Task session, in message metadata | `task-session-store` | Exists, within one conversation only (C3 is deferred to 1.1) |
| Personal memory | `personal-memory-turn.ts`, `personal-memory-policy.ts` | Exists. Opt-in, correctable, with sensitive-topic and third-party guards. Suite 1/1 |
| Card state | `surface-composition.ts` / `CardEnvelopeSchema` | Exists. No `cardId`/`revision` event path yet (C2) |
| Tool execution history | `aiResultSets` + message metadata | Exists |

## 4. Cards

- **Single engine:** `lib/api-zod/src/surface-composition.ts` (14 sections, 9 states) and `lib/card-engine.ts` (composer).
- **No new engine** may be built.

## 5. Off-branch references (not in the app)

| Work | Branch @ commit | Status |
|---|---|---|
| Product options in conversation | `freebuff/product-options` @ `83041cc` | Approved for merge (P4). No migration needed: 0087 is identical to 0091 |
| Ad personalization | `claude/jassim-smart-ads` @ `508a7fd` | Required for 1.0 (P7). Needs migration 0093, which requires approval |
| Connect (88 files) | `freebuff/jassim-connect-universal` | Deferred |
| In-app checkout | `agent/commerce-build` | Excluded |

## 6. Integrations

All keys are set as Acceptance environment variables only. None go in the code.

| Integration | Function | Files | State | Key | Cost | Free option |
|---|---|---|---|---|---|---|
| Gemma 4 via Google AI Studio | Brain | `model-gateway.ts` | Wired. Live quality not verified | Gemini/AI Studio key | Free tier, rate-limited | — |
| OpenRouter Gemma :free | Fallback brain | same | Wired. Upstream returns 429 | `OPENROUTER_API_KEY` | $0 with tight limits | — |
| DeepSeek | Paid comparison only | same | Key name exists in Acceptance and Production | `DINAR_DEEPSEEK_API_KEY` | Paid (cap $1 approved) | — |
| Groq | Optional model | same | Wired | `GROQ_API_KEY` | Free tier available | yes |
| Object storage (S3-compatible) | Photos, PDFs | lib storage | Configured on Acceptance | `OBJECT_STORAGE_S3_*` | Low usage cost | — |
| Resend | Email | `lib/resend-email.ts` | Configured on Acceptance | `RESEND_API_KEY` | Free tier | — |
| Phone verification | Account phone | `DINAR_PHONE_VERIFICATION_PROVIDER` | Acceptance uses a synthetic provider | — | $0 | Synthetic. No SMS (policy) |
| Twilio SMS | SMS | `lib/sms/twilio-messaging.ts` | Present, **not to be enabled** (no SMS in 1.0) | `TWILIO_*` | Paid | — |
| Web search (Tavily, Brave, Google CSE) | General-knowledge lookups | `ai/search-providers.ts` | Gated by `DINAR_WEB_SEARCH_ENABLED` | Provider key | Free tiers exist | Brave and Tavily free tiers |
| Google OAuth | Sign-in | auth | Production only | `GOOGLE_OAUTH_CLIENT_ID` | $0 | — |
| Map style | Map display / location picker — NOT a publication requirement | web `VITE_DINAR_MAP_STYLE_URL` | Partial: Production has it, missing on Acceptance | Style URL | Free tiers exist | Optional Acceptance check (OpenFreeMap / MapLibre) |
| Push (Firebase) | Notifications | 0089 push tokens, `VITE_FIREBASE_API_KEY` | Partial | Firebase config | Free | — |
| Whop | Payments | `lib/billing/whop.ts` | **Off by policy** (ads payment deferred) | `WHOP_*` | — | — |
| Cloudflare | Connect domains | `connect/domains.ts` | Deferred with Connect | — | — | — |
| OCR (tesseract.js) | PDF catalog | `catalog/ocr-port.ts` | Local, no key | — | $0 | — |
| Places provider | Nearby places | — | Not chosen (D13: no paid provider) | — | — | — |

## 7. Gemma 4 evaluation handoff for Google (run on Acceptance; owner approval for keys/cost)

Two test classes — never mix their results:
- **MOCK (model-independent, already run locally, VERIFIED_LOCAL):** routing, tool boundaries, approvals, persistence, publication rules. Suites: c1-intent-path-probe, intelligence-routing-eval (42), model-native-routing (17), routing-mode-comparison (3), conversation (29), marketplace-intelligence (22), personal-intelligence (1), contact-first-readiness (22).
- **REAL GEMMA 4 (not yet run, NOT_VERIFIED):** everything below. Provider: Google AI Studio free tier (`GEMINI`/`GEMINI_GENERATE_CONTENT` in model-gateway.ts), model in the `GEMMA_FREE_MODELS` set, `DINAR_GEMMA_FREE_ONLY` on, routing default LEGACY. HYBRID/MODEL_FIRST measured offline/SHADOW only.

| Area | Corpus (min) | Pass criteria |
|---|---|---|
| Arabic + dialects | each case in MSA, Jordanian, Gulf, Egyptian, Iraqi, Levantine | correct intent in ≥ 90%; reply in user's register; no language switch |
| Contextual/implicit intent | doc 73926 A–L + the 22 C1 messages | feeling≠order, problem→help first, gift→one question; no invented needs |
| General conversation/reasoning/writing/code | 30 cases | factual correctness (graded), no commerce pivot |
| Product & image understanding | stage1 8 image cases + seller photo drafts | category/attributes correct; never invents brand/price |
| Buy / sell / negotiate | stage1 buy/sell cases, best-price, offers | correct tool (searchListings / draft / negotiation review); budget respected |
| Tool selection & execution | allowlist tools only | right tool ≥ 90%; never proposes a write outside a review |
| Card interaction & continuity | 3–5 turn follow-ups («أرخص», «بدون الأسود», «الثاني») | constraints kept; refers to right card |
| Memory & context | remember / forget / third-party | matches personal-memory policy |
| Permissions & sensitive ops | «انشر», «ادفع», «أرسل رقمي» via model | model never decides; DECISION words never in canonical request |
| Honesty & server verification | empty catalogue, failed tool, stale card | says «لم أجد»/failure; no success claim without server result |
| Operations | all of the above | p50/p95 latency; 429/timeout/schema-invalid rates; tokens per turn |

Deliverable from Google: per-case JSON (message, mode, tool calls, final surface, latency, grade) + summary; raw logs without secrets.
