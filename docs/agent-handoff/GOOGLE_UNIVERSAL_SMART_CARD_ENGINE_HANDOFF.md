# JASSIMAI — Universal Smart Card Engine & Intelligent Offers
## Engineering Handoff Report (Google / Antigravity → Claude Independent Review)

- **Branch:** `google/universal-smart-card-engine`
- **Base Branch / Commit:** `google/g-ux-06-final-frontend-handoff` @ `2393631356462e44f6eba83f60dfeab7a752b9e6` (upstream reference: `origin/claude/smart-card-engine` @ `d365e0cb0a40d1b8d61174d8a647dfee0b2be7b5`)
- **Governance:** Isolated branch only. Zero `main` changes. Zero Production deployment. Zero payment/checkout/wallet/Jassim Ads code. Zero modifications to protected backend files (`artifacts/api-server/**`, `lib/db/**`, `lib/api-zod/**`, `lib/api-spec/**`, `lib/api-client-react/**`).

---

## Section A — Existing System Audit

| Area | Status in Repo | Action Taken |
|---|---|---|
| `ComposedSurfaceView`, `UnifiedCardShell`, `CardContinuitySlot`, `ConversationContent.tsx` | Live & active | **Reused** as the visual & continuity foundation |
| `SmartStoreCard` (`smart-store-cards.ts`, `ai.ts:2747`, `MessageSmartStoreCard.tsx`, `SmartStoreCardView.tsx`) | Live in conversation search (`DINAR_SMART_STORE_CARDS=true` in prod, on by default in dev) | **Preserved** intact; zero regression |
| `DraftReviewPanel` (`SellerDraftInsight.tsx`) & `LISTING_RESULTS` (`ConversationContent.tsx`) | Live in conversation | **Integrated** with `adaptDraftReviewToUniversalCard` & `adaptListingToUniversalCard` |
| `StoreBuilderPreviewCard.tsx`, `Search.tsx`, `SearchCompareDrawer.tsx`, `stream-ux.ts` | Live, had Claude review findings (M1, M2, M3, m2, m3) | **Repaired** all 5 findings cleanly |
| `SmartCards.tsx`, `UniversalCardEngine.tsx`, `LayeredStage.tsx`, `infinite-card-adapter.ts`, `MealComposerSection`, `OutfitComposerSection`, `ServiceSchedulerSection`, `PostOrderDeliveryCard`, `UnifiedCommerceCard`, `InChatPaymentCard` | Dev preview `/dev/smart-store` & tests only | **Left disconnected** from prod (not activated without backend contracts) |

---

## Section B — Architecture

All new engine modules live under `artifacts/dinar/src/features/ai/universal-engine/`:

1. **`universal-card-schema.ts`** — Zod-validated, extensible `UniversalCardSpecSchema` (`EntityTypeSchema` supports `PRODUCT`, `STORE`, `RESTAURANT`, `DOCTOR`, `CLINIC`, `PROFESSIONAL`, `FREELANCER`, `COMPANY`, `SERVICE`, `COURSE`, `PROPERTY`, `VEHICLE`, `OFFER`, `WHOLESALE_OFFER`, plus any future uppercase entity identifier), 10 adaptive section kinds, explicit `PublicationStatus`, `PricingClassification`, and strictly allowlisted non-payment actions.
2. **`offer-integrity.ts`** — Strict pricing integrity engine (`classifyOfferPricing`, `classifyOfferSearchIntent`, `selectEligibleOfferCards`, `compareUniversalOffers`). Never invents reference prices; never marks a discount as verified unless `referencePriceVerified === true` and `currentPriceMinor < originalPriceMinor`; distinguishes `VERIFIED_DISCOUNT`, `UNVERIFIED_PROMO_PRICE`, `LOW_PRICE`, `BUNDLE_OFFER`, and `WHOLESALE_PRICE`; rejects expired/invalid offers.
3. **`entitlements.ts`** — Centralized configurable capability layer (`resolveCardCapabilityEntitlement`) for `OFFER_CREATE`, `OFFER_MANAGE`, `WHOLESALE_OFFER_CREATE`. Zero hardcoded prices or invented tiers; never blocks `ORDINARY_SEARCH` or `BASIC_LISTING_DRAFT`.
4. **`conversational-draft-state.ts`** — Deterministic conversational creation & editing lifecycle (`createUniversalDraft`, `applyConversationalDraftPatch`, `validateDraftForPublication`, `buildDraftEditUtterance`) preserving all unrelated fields across edits and enforcing image, contact authorization, price, expiry, quantity, and entitlement validation before confirmation.
5. **`entity-adapters.ts`** — Adapts real server payloads (`DraftReview`, `Listing`, `BusinessPayload`) into validated `UniversalCardSpec` objects (`detectEntityType`, `adaptDraftReviewToUniversalCard`, `adaptListingToUniversalCard`, `adaptBusinessToUniversalCard`).
6. **`UniversalSmartCardRenderer.tsx`** — Single adaptive, RTL/LTR, accessible renderer built on `UnifiedCardShell`. Adapts layout per entity type, supports Draft vs Preview toggle, never renders unsupported actions, and handles malformed specs / loading / error states gracefully.
7. **Live Conversation Integration:**
   - `artifacts/dinar/src/features/ai/SellerDraftInsight.tsx` (`DraftReviewPanel`) — classifies and badges live server drafts via `adaptDraftReviewToUniversalCard`.
   - `artifacts/dinar/src/features/ai/ConversationContent.tsx` (`LISTING_RESULTS`) — surfaces verified offer/wholesale/bundle badges on real listings via `adaptListingToUniversalCard`.

---

## Section C — Implemented Capabilities

| Capability | Status | Evidence |
|---|---|---|
| Universal card rendering | **Implemented & Tested** | `UniversalSmartCardRenderer.tsx`, `universal-smart-card-engine.test.tsx` (A1–A2) |
| Product cards | **Implemented & Integrated** | `adaptListingToUniversalCard`, `ConversationContent.tsx`, `SmartStoreCardView.tsx` |
| Professional / Doctor / Freelancer cards | **Implemented & Integrated** | `UniversalSmartCardRenderer.tsx`, `SellerDraftInsight.tsx`, tests A1, B1, B2, D2 |
| Service cards | **Implemented & Integrated** | `detectEntityType`, `SPECIALTY_SERVICES`, `SellerDraftInsight.tsx` |
| Restaurant cards | **Implemented & Tested** | `MENU_ITEMS`, `StoreBuilderPreviewCard.tsx`, tests A1, SS01 |
| Conversational card creation | **Implemented (Frontend + Live Draft Adapter)** | `createUniversalDraft`, `adaptDraftReviewToUniversalCard` in `DraftReviewPanel` |
| Conversational card editing | **Implemented (Pure Reducer + Utterance Bridge)** | `applyConversationalDraftPatch` (B1–B3); server draft mutation remains via `onSend` |
| Preview lifecycle | **Implemented & Integrated** | `ENTER_PREVIEW` + `draft-preview-toggle` in `UniversalSmartCardRenderer` & `DraftReviewPanel` |
| Publication integration | **Implemented (Server-Gated)** | `validateDraftForPublication` + `StoreBuilderPreviewCard` (M1 fixed: `allowedActions` only) |
| Offer creation | **Implemented (Frontend Engine; Server Contract Pending)** | `classifyOfferPricing`, `createUniversalDraft("OFFER")`, `entitlements.ts` |
| Offer editing | **Implemented (Frontend State + Validation)** | `applyConversationalDraftPatch` (B3: shampoo 5→3.5→3 JOD, limit 50, free loofah, remove limit) |
| Offer search | **Implemented (Client Classifier + Live Badge; Server Index Pending)** | `classifyOfferSearchIntent`, `selectEligibleOfferCards`, `ConversationContent.tsx` |
| Wholesale offers | **Implemented & Integrated** | `WHOLESALE_PRICE`, `WHOLESALE_TIERS`, `adaptListingToUniversalCard`, tests A1, C2, D2 |
| Existing card regression | **Verified (0 Regressions)** | All 28 test files = **140/140 PASS** |

---

## Section D — Testing Evidence

Executed from `artifacts/dinar` on Node `v20.19.0`:
1. **Unit & Integration Tests (28 files):**
   - Command: `..\..\scripts\node_modules\.bin\tsx.cmd --tsconfig test/tsconfig.surfaces.json --test test/*.test.*`
   - Result: **140 passed, 0 failed, 0 skipped (`TEST_EXIT=0`)**.
2. **TypeScript Typecheck:**
   - Command: `node ..\..\node_modules\typescript\bin\tsc -p tsconfig.json --noEmit`
   - Result: **0 errors (`TSC_EXIT=0`)**.
3. **Production Build:**
   - Command: `PORT=5173 BASE_PATH=/ .\node_modules\.bin\vite.cmd build`
   - Result: **PASS (`BUILD_EXIT=0`)**, main entry `index-*.js` ~`315.76 kB` (`85.27 kB` gzip).
4. **Protected Files Diff Check:**
   - Command: `git diff --name-only origin/claude/smart-card-engine..HEAD -- artifacts/api-server lib/db lib/api-zod lib/api-spec lib/api-client-react`
   - Result: **0 protected files modified**.

**Explicitly Untested / Pending Backend Integration:**
- End-to-end live database persistence for dedicated Offer/Wholesale/Doctor/Freelancer schemas (requires backend contracts listed in Section F).

---

## Section F — Remaining Gaps (Backend & Product Decisions)

1. **Missing Backend Contracts (Claude Scope):**
   - Persisted Offer / Wholesale Offer fields on `offers` (`originalPriceMinor`, `referencePriceVerified`, `minOrderQuantity`, `quantityLimit`, `startsAt`, `expiresAt`, `bundleExtras`, `conditions`) and server-side offer search filter (`offersOnly`, `verifiedDiscountsOnly`, `wholesaleOnly`).
   - Structured entity-specific draft storage (clinic services, freelancer skills/portfolio, restaurant menu items) inside `listing-draft.ts` / `business-turn.ts` so multi-field edits persist server-side beyond flat listing `attributes`.
   - Server-side `sellerKind` (`INDIVIDUAL | BUSINESS`) on search listing responses so `SearchCompareDrawer` can show verified seller type when available.
2. **Pending Product / Entitlement Decisions:**
   - Final mapping of `OFFER_CREATE`, `OFFER_MANAGE`, and `WHOLESALE_OFFER_CREATE` across `FREE` / `DINAR_GO` / `DINAR_PRO` / `DINAR_BUSINESS` in `commercial_policies`.

---

## Section G — Claude Independent Review Handoff

To reproduce and review independently:
```bash
git fetch origin
git checkout google/universal-smart-card-engine
git diff --name-only origin/claude/smart-card-engine..HEAD -- artifacts/api-server lib/db lib/api-zod lib/api-spec lib/api-client-react
pnpm --filter @workspace/dinar run typecheck
pnpm --filter @workspace/dinar run build
```
Run the 28-file suite from `artifacts/dinar` using `../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/*.test.*`.
Verify specifically:
- Claude's prior M1, M2, M3, m2, m3 findings are resolved in `StoreBuilderPreviewCard.tsx`, `Search.tsx`, `SearchCompareDrawer.tsx`, and `stream-ux.ts`.
- `universal-engine/` has zero payment/checkout/ads logic, zero invented discounts, and safe Zod validation on all inputs.
