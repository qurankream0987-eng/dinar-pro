# GOOGLE_JASSIMAI_FRONTEND_FINAL_HANDOFF.md
## JassimAI — Master Frontend Engineering Handoff for Claude Independent Review

**Date:** 2026-12-02  
**Responsible Engineering Agent:** Google / Antigravity  
**Independent Engineering Reviewer:** Claude  
**Project Owner Authority:** Sole authority for `main` merge & Production deployment

---

## 1. المستودع والفرع الأساسي (Repository & Base Branch)

- **Repository:** `https://github.com/qurankream0987-eng/dinar-pro.git`
- **Upstream Baseline Branch (Claude Smart Card Engine):** `claude/smart-card-engine`
- **Prior Google Foundation Branch (`G1–G6`):** `google/jassimai-g1-g6-final-handoff` (Draft PR `#7`)

---

## 2. SHA البداية (Starting SHAs)

- **Upstream Claude Baseline SHA:** `d365e0cb0a40d1b8d61174d8a647dfee0b2be7b5` (`claude/smart-card-engine`)
- **Smart Stores & Master Frontend Delegation Starting SHA:** `aaf2340ecb0c4ae571efe313978c569061bd1ff8` (`google/jassimai-g1-g6-final-handoff`)

---

## 3. الفرع النهائي وSHA النهاية (Final Branch & Commit Chain)

- **Final Cumulative Release-Candidate Branch:** `origin/google/g-ux-06-final-frontend-handoff`
- **Pre-Handoff Implementation Parent SHA (`G-UX-05`):** `9161467f44265888e44d27ecaf575dacd67e4f47`
- *(The final `G-UX-06` commit SHA sits directly atop `9161467f44265888e44d27ecaf575dacd67e4f47` on `origin/google/g-ux-06-final-frontend-handoff`; run `git rev-parse origin/google/g-ux-06-final-frontend-handoff` for the exact tip SHA).*
- **Preserved Intermediate Isolated Stage Branches on `origin`:**
  - `origin/google/jassimai-g1-g6-final-handoff` @ `aaf2340ecb0c4ae571efe313978c569061bd1ff8`
  - `origin/google/jassimai-smart-stores-implementation` @ `1d48e59c88b52e3d406eb8f2754464473c5dea91`
  - `origin/google/g-ux-01-unified-conversation` @ `c11b122fe747345f3bb3e7a6097040356ce9f35f`
  - `origin/google/g-ux-02-intelligent-search` @ `abdfdba8d5d449740c75d8dee613ed75373bf888`
  - `origin/google/g-ux-03-commerce-experience` @ `428f62288185e96bdc9968b83323545fd22b49e8`
  - `origin/google/g-ux-05-performance-motion` @ `9161467f44265888e44d27ecaf575dacd67e4f47`
  - `origin/google/g-ux-06-final-frontend-handoff` *(cumulative final handoff)*

---

## 4. قائمة الحزم المنجزة (Completed Work Packages)

| Package ID | Scope Summary | Branch / Commit | Individual Report | Status |
|---|---|---|---|---|
| **G1–G6** | Unified Card Shell, 7 Canonical Smart Cards, Streaming UX, Deal/Agreement Cards, Arabic Copy Glossary, 20-Viewport Browser Gate | `aaf2340ecb` | `docs/agent-handoff/G6-REPORT.md` | **COMPLETED** |
| **SS00** | GitHub Open-Source Intelligence & Reuse Research (Medusa, Saleor, Vercel Commerce, assistant-ui,shadcn/Radix) | `4947c15` | `docs/agent-handoff/SMART_STORES_GITHUB_REUSE_RESEARCH.md` | **COMPLETED** |
| **SS01** | Conversational Store Builder UX (`StoreBuilderPreviewCard` wired into `BusinessSurface.tsx`, zero `$50` fee gate) | `85305a2` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS02** | Sector-Adaptive Visual Engine (`domain-blueprints.ts`, `StoreThemeScope`, `SmartStoreHeader`, `migrateCardContinuityScope`) | `ec7457f` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS03** | Restaurant & Meal Composition UX (`composition-reducer.ts`, `MealComposerSection` partial slot updates) | `a8eae0a` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS04** | Fashion & Outfit Composition UX (`OutfitComposerSection`, merchant `SizeGuideSheet`, honest `TRY_ON` guard) | `7f55eef` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS05** | Unified Neutral Discovery (`UnifiedCommerceCard`, `FactProvenanceBadge`, `CompatibilityBanner`, zero paid bias) | `33ecdad` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS06** | Services & Appointments UX (`ServiceSchedulerSection`, verified provider slots, zero shipping/stock clutter) | `91f2408` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS07** | Post-Order & Delivery UX (`PostOrderDeliveryCard`, courier vs. service separation, privacy-redacted location) | `f7d8112` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **SS08** | Smart Stores Integration & Preview CWV Baseline | `1d48e59` | `docs/agent-handoff/GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md` | **COMPLETED** |
| **G-UX-01** | Unified Conversation Experience (streaming scroll-anchor fix, honest `ConversationStageSteps`, live offline/verifying banners) | `c11b122` | `docs/agent-handoff/G-UX-01-REPORT.md` | **COMPLETED** |
| **G-UX-02** | Intelligent Search Experience (return filter/query persistence, real-only live suggestions, 24-item paging, 4-item `SearchCompareDrawer` + Ask Jassim bridge) | `abdfdba` | `docs/agent-handoff/G-UX-02-REPORT.md` | **COMPLETED** |
| **G-UX-03** | Commerce & Negotiation Clarity (`CommercialClarityStrip` answering 7 clarity questions; strict `PROPOSED` vs. `CONFIRMED_AGREEMENT` separation; honest `SellerDraftHelper` prompts) | `428f622` | `docs/agent-handoff/G-UX-03-REPORT.md` | **COMPLETED** |
| **G-UX-04** | Connect User Experience & Granular Permissions | — | *(See Section 13)* | **POSTPONED BY OWNER** |
| **G-UX-05** | Performance, Motion & Design Quality (`-51.2%` entry JS, `LCP = 1,744 ms ≤ 2.5s`, Smart Card code-splitting, React render isolation, `prefers-reduced-motion`) | `9161467` | `docs/agent-handoff/G-UX-05-REPORT.md` | **COMPLETED** |
| **G-UX-06** | Final QA, 10-Point Self-Review, 27-Suite Regression Matrix, 20-Viewport Preview QA & Master Handoff | `HEAD` | `docs/agent-handoff/GOOGLE_JASSIMAI_FRONTEND_FINAL_HANDOFF.md` | **COMPLETED** |

---

## 5. جميع الملفات المعدلة والمضافة منذ `aaf2340ecb` (Complete File Inventory)

### Production Frontend Files (`artifacts/dinar/`)
- `artifacts/dinar/index.html` *(Modified — non-blocking font stylesheet + Retina WebP preload)*
- `artifacts/dinar/public/brand/jassimai-mark-224.webp` *(Added — `22,078 B` Retina WebP hero mark)*
- `artifacts/dinar/vite.config.ts` *(Modified — `vendor-style` chunk + `enforce: 'pre'` pure build transform)*
- `artifacts/dinar/src/App.tsx` *(Modified — lazy `AuthPage`, `Protected`, `NotFoundPage`, `DeferredToaster`)*
- `artifacts/dinar/src/asset-url.ts` *(Modified — SSR/test-safe `import.meta.env?.BASE_URL`)*
- `artifacts/dinar/src/index.css` *(Modified — scoped `will-change` & global `prefers-reduced-motion`)*
- `artifacts/dinar/src/ui/DinarMark.tsx` *(Modified — `<picture>` WebP + PNG fallback & `priority` LCP attributes)*
- `artifacts/dinar/src/features/AppShell.tsx` *(Modified — lazy `SiteChrome` & zero initial-mount fade delay)*
- `artifacts/dinar/src/features/SiteChrome.tsx` *(Added — extracted non-chat `SiteSidebar`, `TopBar`, `BottomNav`, `Footer`)*
- `artifacts/dinar/src/features/use-actionable-orders.ts` *(Added — isolated order query helper)*
- `artifacts/dinar/src/features/MarketSelector.tsx` *(Modified — memoized `MarketChip` + lazy `MarketSheetDialog`)*
- `artifacts/dinar/src/features/MarketSheetDialog.tsx` *(Added — on-demand market sheet chunk)*
- `artifacts/dinar/src/features/OfferCard.tsx` *(Modified — `React.memo` wrapper)*
- `artifacts/dinar/src/features/ai/active-conversation-context.ts` *(Added — lightweight context & `COMPOSE_EVENT`)*
- `artifacts/dinar/src/features/ai/AnswerCards.tsx` *(Modified — re-export `COMPOSE_EVENT`)*
- `artifacts/dinar/src/features/ai/ControlSurface.tsx` *(Modified — re-export `ActiveConversationContext`)*
- `artifacts/dinar/src/features/ai/BusinessSurface.tsx` *(Modified — integrated `StoreBuilderPreviewCard`)*
- `artifacts/dinar/src/features/ai/CommercialClarityStrip.tsx` *(Added — 7-point commercial clarity & `PROPOSED` vs. `CONFIRMED_AGREEMENT`)*
- `artifacts/dinar/src/features/ai/ConversationContent.tsx` *(Modified — lazy Smart Card splitting & reduced-motion carousel)*
- `artifacts/dinar/src/features/ai/ConversationHistory.tsx` *(Modified — `React.memo` on `Welcome` & `ConversationItem`, zero-opacity-gate hero)*
- `artifacts/dinar/src/features/ai/ConversationStageSteps.tsx` *(Added — honest RTL/LTR turn stage steps)*
- `artifacts/dinar/src/features/ai/conversation-scroll.ts` *(Added — deterministic streaming scroll-anchor)*
- `artifacts/dinar/src/features/ai/ListingGlimpses.tsx` *(Modified — deferred decorative glimpse fetch past LCP)*
- `artifacts/dinar/src/features/ai/SellerDraftHelper.tsx` *(Modified — truthful non-misleading description & fulfilment prompts)*
- `artifacts/dinar/src/features/ai/SmartSurfaces.tsx` *(Modified — mounted `CommercialClarityStrip` in `NegotiationPanel`)*
- `artifacts/dinar/src/features/ai/UsageSidebarCard.tsx` *(Modified — `React.memo` wrapper)*
- `artifacts/dinar/src/features/ai/surface/card-continuity.tsx` *(Modified — `migrateCardContinuityScope` for guest→auth)*
- `artifacts/dinar/src/features/ai/smart-store/domain-blueprints.ts` *(Added — 7 sector blueprints & 6 scoped themes)*
- `artifacts/dinar/src/features/ai/smart-store/StoreThemeScope.tsx` *(Added — scoped CSS variable provider)*
- `artifacts/dinar/src/features/ai/smart-store/SmartStoreHeader.tsx` *(Added — unified store identity header)*
- `artifacts/dinar/src/features/ai/smart-store/SmartStoreCardView.tsx` *(Modified — scoped theme integration)*
- `artifacts/dinar/src/features/ai/smart-store/StoreBuilderPreviewCard.tsx` *(Added — conversational store builder card)*
- `artifacts/dinar/src/features/ai/smart-store/composition-reducer.ts` *(Added — pure slot state machine)*
- `artifacts/dinar/src/features/ai/smart-store/MealComposerSection.tsx` *(Added — restaurant meal composer)*
- `artifacts/dinar/src/features/ai/smart-store/SizeGuideSheet.tsx` *(Added — merchant size guide dialog)*
- `artifacts/dinar/src/features/ai/smart-store/OutfitComposerSection.tsx` *(Added — fashion outfit composer)*
- `artifacts/dinar/src/features/ai/smart-store/ServiceSchedulerSection.tsx` *(Added — service packages & slot picker)*
- `artifacts/dinar/src/features/ai/smart-store/FactProvenanceBadge.tsx` *(Added — explicit fact provenance pill)*
- `artifacts/dinar/src/features/ai/smart-store/CompatibilityBanner.tsx` *(Added — compatibility verification status)*
- `artifacts/dinar/src/features/ai/smart-store/UnifiedCommerceCard.tsx` *(Added — neutral multi-source commerce card)*
- `artifacts/dinar/src/features/ai/smart-store/PostOrderDeliveryCard.tsx` *(Added — post-order & delivery card)*
- `artifacts/dinar/src/features/ai/smart-store/index.ts` *(Added — barrel exports)*
- `artifacts/dinar/src/features/search/search-ux-state.ts` *(Added — search persistence, live suggestions, paging & compare state)*
- `artifacts/dinar/src/features/search/SearchCompareDrawer.tsx` *(Added — side-by-side comparison sheet + Ask Jassim bridge)*
- `artifacts/dinar/src/pages/Ai.tsx` *(Modified — streaming scroll fix, stage banners, guest→auth continuity, render isolation & lazy thread split)*
- `artifacts/dinar/src/pages/PremiumMaterials.css` *(Modified — compositor-only thinking animation & welcome settle)*
- `artifacts/dinar/src/pages/PublicBusiness.tsx` *(Modified — progressive 24-item storefront rendering)*
- `artifacts/dinar/src/pages/Search.tsx` *(Modified — return persistence, live suggestions, paging & compare drawer)*

### Test Suites & Documentation Added
- `artifacts/dinar/test/ss01-store-builder.test.tsx` through `ss07-order-delivery.test.tsx`, `ss08-preview-cwv-browser.mjs`
- `artifacts/dinar/test/g-ux-01-unified-conversation.test.tsx`, `g-ux-02-intelligent-search.test.tsx`, `g-ux-03-commerce-experience.test.tsx`, `g-ux-05-performance-motion.test.tsx`, `g-ux-05-preview-benchmark.mjs`, `g-ux-06-self-review-guards.test.tsx`, `g-ux-06-final-qa-browser.mjs`
- `docs/agent-handoff/SMART_STORES_GITHUB_REUSE_RESEARCH.md`, `GOOGLE_SMART_STORES_IMPLEMENTATION_HANDOFF.md`, `G-UX-01-REPORT.md`, `G-UX-02-REPORT.md`, `G-UX-03-REPORT.md`, `G-UX-05-REPORT.md`, `GOOGLE_JASSIMAI_FRONTEND_FINAL_HANDOFF.md`

---

## 6. الاعتماديات المضافة وأسبابها (Added Dependencies)

- **Added npm packages:** **`0`**
- **Removed npm packages:** **`0`**
- **Rationale:** All UI primitives (`@radix-ui/*`), icons (`lucide-react`), styling (`tailwindcss`, `tailwind-merge`), routing (`wouter`), and query caching (`@tanstack/react-query`) already present in `artifacts/dinar/package.json` were reused directly, keeping supply-chain risk and bundle overhead minimal.

---

## 7. نتائج البحث في GitHub (GitHub Open-Source Intelligence Summary)

Documented in full in `docs/agent-handoff/SMART_STORES_GITHUB_REUSE_RESEARCH.md`:
- **MedusaJS & Saleor Storefront Patterns:** Adopted discriminated-union product/modifier option groups and pure reducer slot patching (`composition-reducer.ts`) while keeping final quote calculation strictly server-side.
- **`assistant-ui` & Vercel AI SDK UI:** Adopted deterministic user-scroll-intent detection during token streaming (`conversation-scroll.ts`) and non-blocking `CardContinuitySlot` tool-card Suspense boundaries.
- **Radix UI / Vaul / Embla Patterns:** Reused accessible Radix `Dialog` / `DropdownMenu` portals with RTL-safe logical CSS properties (`ps-*`, `pe-*`, `start-*`, `end-*`, `inset-inline-*`).

---

## 8. الاختبارات وأوامر تشغيلها (Test Matrix & Exact Commands)

Run from `artifacts/dinar`:

```bash
# 1. TypeScript Strict Typecheck
node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit

# 2. Full 27-File Automated Unit, Component, Surface, Smart-Store & G-UX Regression Matrix (130 tests)
../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test \
  test/g-ux-06-self-review-guards.test.tsx \
  test/g-ux-05-performance-motion.test.tsx \
  test/g-ux-03-commerce-experience.test.tsx \
  test/g-ux-02-intelligent-search.test.tsx \
  test/g-ux-01-unified-conversation.test.tsx \
  test/ss01-store-builder.test.tsx \
  test/ss02-visual-engine.test.tsx \
  test/ss03-restaurant-ux.test.tsx \
  test/ss04-fashion-ux.test.tsx \
  test/ss05-unified-discovery.test.tsx \
  test/ss06-services-ux.test.tsx \
  test/ss07-order-delivery.test.tsx \
  test/g1-unified-card-shell.test.tsx \
  test/g2-smart-cards-options.test.tsx \
  test/g3-conversation-streaming.test.tsx \
  test/g4-deal-agreement-cards.test.tsx \
  test/g5-copy-glossary.test.tsx \
  test/composed-surface.test.tsx \
  test/wave02-card-lifecycle.test.tsx \
  test/wave03-card-envelope.test.tsx \
  test/w02u3-card-sync.test.ts \
  test/checkout-request.test.ts \
  test/history-render-performance.test.tsx \
  test/deepseek-stream-render.test.tsx \
  test/rich-text-emoji.test.ts \
  test/answer-cards.test.ts \
  test/guest-handoff-decision.test.ts

# 3. Production Vite Build
PORT=5173 BASE_PATH=/ node ./node_modules/vite/bin/vite.js build --config vite.config.ts

# 4. 20-Viewport RTL/LTR + Light/Dark WCAG 2.2 AA + Reduced-Motion QA on `vite preview`
node test/g-ux-06-final-qa-browser.mjs

# 5. 10-Scenario × 3-Run Performance & CWV Benchmark on `vite preview`
node test/g-ux-05-preview-benchmark.mjs after
```

---

## 9. النتائج الفعلية لكل اختبار ومراجعة الـ 10 نقاط (Actual Test Results & 10-Point Self-Review)

### 9.1 Verified Test Matrix Results (All 17 Categories)

| # | Category | Suite(s) Executed | Actual Result | Status |
|---|---|---|---|---|
| 1 | TypeScript | `tsc -p tsconfig.json --noEmit` | `0` errors (`exit 0`) | `VERIFIED` |
| 2–4 | Unit, Component & Interaction Tests | `ss01..ss07`, `g1..g5`, `g-ux-01..06` | **`130 / 130 PASSED`** (`0` failed, `0` skipped) | `VERIFIED` |
| 5 | State Restoration | `g-ux-02`, `ss02`, `guest-handoff-decision` | Search query/filters, card hide/restore, and guest→auth continuity preserved | `VERIFIED` |
| 6–7 | RTL/LTR & Responsive (`320–1920px`) | `g-ux-06-final-qa-browser.mjs` | **`20 / 20` viewports** (`10` widths × RTL & LTR) with `overflowX = false` | `VERIFIED` |
| 8–9 | WCAG 2.2 AA & Light/Dark Visual Stability | `g-ux-06-final-qa-browser.mjs` | Light contrast **`15.45:1`**, Dark contrast **`17.02:1`**, touch targets **`>= 44px`** (`44px` / `91px`), keyboard `Enter` composer focus `PASS`, `CLS <= 0.0094` | `VERIFIED` |
| 10 | Browser Compatibility | Headless Microsoft Edge `158.0.4370.45` (Chromium) | `PASS` (`0` console/page errors); Safari/Firefox not installed on Windows host | `PARTIALLY VERIFIED` |
| 11 | Performance | `g-ux-05-preview-benchmark.mjs` + `history-render-performance` | Entry JS `-51.2%`, Cold `LCP = 1,744 ms ≤ 2.5s`, `INP = 72 ms ≤ 200ms`, `CLS = 0.0094 ≤ 0.1` | `VERIFIED` (Lab) |
| 12–13 | Regression & Contract Tests | `composed-surface`, `wave02-card-lifecycle`, `wave03-card-envelope`, `w02u3-card-sync`, `deepseek-stream-render` | All strict Zod envelopes, capability IDs, and stream parsers `PASS` | `VERIFIED` |
| 14 | Error / Loading / Empty / Unavailable States | `G-UX-06.3..06.5`, `G-UX-01.4`, `SS04.2`, `SS06.2` | Deterministic rendering and safe recovery verified | `VERIFIED` |
| 15 | Conversation Continuity | `g-ux-01`, `guest-handoff-decision`, `G-UX-06.6` | Draft, scroll anchor, and guest→auth card scope verified | `VERIFIED` |
| 16 | Duplicate Action Prevention | `wave02-card-lifecycle`, `wave03-card-envelope`, `R3D` | Terminal envelopes strip `SEND` actions; first terminal SSE event is final | `VERIFIED` |
| 17 | Real vs. Fixture Separation | `G-UX-06.1` static scan across `src/**` | `0` fixture imports or mock leaks in production source | `VERIFIED` |

### 9.2 Mandatory 10-Point Self-Review Answers

1. **Duplicate components?** None — all new Smart Store & clarity views compose over `UnifiedCardShell`, `CardContinuitySlot`, and `ComposedSurfaceView`.
2. **Business/pricing logic in frontend?** None — zero client-side price/fee/discount/commission computation; `CommercialClarityStrip` and Smart Store cards render server figures only, and `CONFIRMED_AGREEMENT` requires `status === "ACCEPTED"`.
3. **Mock data exposed to users?** None — verified statically by `G-UX-06.1` across all production `src/**` files.
4. **Unnecessary dependencies?** None — `0` packages added.
5. **Unhandled UI states?** Loading, empty, offline, interrupted stream, stale card, and unavailable option/courier states are all explicitly handled in Arabic & English.
6. **RTL issues?** None — logical CSS properties enforced; `20/20` RTL/LTR viewport checks passed (`320–1920px`).
7. **Performance bottlenecks?** Resolved in `G-UX-05`: main entry chunk reduced from `625.20 KiB` to `305.41 KiB` (`82.05 KiB` gzip), `LCP` improved from `3,468 ms` to `1,744 ms`.
8. **Overlap with Claude's backend work?** Zero — backend contracts (`CL-SS-01..06`) are cleanly isolated behind optional TypeScript interfaces without touching `artifacts/api-server/**` or `lib/**`.
9. **Out-of-scope files modified?** Zero — verified via `git diff --name-only d365e0cb0a..HEAD` against the protected-file regex (`0` matches).
10. **Maintainability?** Small, focused, strongly typed modules with deterministic pure state helpers (`conversation-scroll.ts`, `search-ux-state.ts`, `composition-reducer.ts`) and dedicated unit tests per stage.

---

## 10. قياسات الأداء (Production Preview Performance Summary)

Measured on `vite preview` (`dist/public`, Edge `158.0.4370.45`, `1280×800`, `10 Mbps / 28ms RTT / 2× CPU` CDP lab profile, 3-run medians):
- **Main Entry Chunk (`index-*.js`):** `625.20 KiB` (`174.62 KiB` gzip) → **`305.41 KiB` (`82.05 KiB` gzip) (`-51.2%` raw / `-53.0%` gzip)**
- **First-Visit Total JS Transfer (`S01`):** `399.99 kB` → **`236.52 kB` (`-40.9%`)**
- **First-Visit `LCP` (`S01`):** `3,468 ms` → **`1,744 ms` (`-49.7%`, target `≤ 2,500 ms` PASS)**
- **First-Visit `FCP` (`S01`):** `3,152 ms` → **`1,744 ms` (`-44.7%`)**
- **First-Visit `TBT` (`S01`):** `1,755 ms` → **`1,039 ms` (`-40.8%`)**
- **`CLS` (`S01–S10`):** **`0.0000 – 0.0308`** (target `≤ 0.1` PASS across all 10 scenarios)
- **`INP` (`S01–S10`):** **`72 ms – 176 ms`** (target `≤ 200 ms` PASS)
- **Long Conversation Render (`S03`, 60 turns):** `1,607 ms` → **`509 ms` (`3.16×` faster)**
- **Large Store DOM Footprint (`S06/S07`):** `2,502` nodes → **`1,012` nodes (`-59.6%`)**

---

## 11. ملاحظات الأمان وحدود الصلاحيات (Security & Authority Notes)

- **Untrusted Model Output Isolation:** All assistant text and structured compositions pass through `RichText` / `LiveInteractiveCards` / `ComposedSurfaceView` / `SmartStoreCard.safeParse` as inert text and strict schemas — never `dangerouslySetInnerHTML`.
- **Action Authority:** Frontend buttons emit only typed `CardEvent` payloads or explicit user-visible conversation utterances governed by `CardEnvelope` capability allowlists (`wave03-card-envelope`).
- **Session & Identity Privacy:** Tab-visibility identity revalidation (`data-private-session-check`), guest-handoff cross-account isolation (`guest-handoff-decision.test.ts`), and location coordinate redaction (`PostOrderDeliveryCard`) remain 100% intact.
- **Protected Financial / Connect Vault Files:** `0` modifications to `lib/payments/**`, `lib/whop/**`, `WhopPayment.tsx`, `InChatPaymentCard.tsx`, `OrderSettlementCard.tsx`, `JassimGoSellCard.tsx`, `DisplaySponsored.tsx`, `WelcomeSponsored.tsx`, `PromotionSurface.tsx`, `seller/{Payouts,Dues}.tsx`, or `connect/{binding,credential-vault,oauth}.ts`.

---

## 12. العقود الخلفية المطلوبة من Claude (Backend Contracts Owned by Claude)

1. **`CL-SS-01` (`lib/api-zod/src/smart-store-card.ts`):** Extend `SmartStoreCard` schema with `"SERVICES"` & `"GROCERY"` verticals, optional `theme`, `provenance`, `SERVICE_SCHEDULER` section, and `PATCH_COMPOSITION` event.
2. **`CL-SS-02` (DB Migration + Cart/Order Snapshots):** Persist modifier groups, compatibility rules, service appointment slots, and immutable order option price snapshots.
3. **`CL-SS-03` (`business-turn.ts`):** Emit progressive `BUSINESS_STORE_PREVIEW` draft state during merchant store setup.
4. **`CL-SS-04` (`conversation-runtime.ts`):** Wire deterministic natural-language single-slot patching (`"غيّر اللحم إلى دجاج"`) to `PATCH_COMPOSITION`.
5. **`CL-SS-05` (`routes/ai.ts` `guest-handoff`):** Persist server-side active Smart Store card selections across guest→authenticated handoff alongside `migrateCardContinuityScope`.
6. **`CL-SS-06` (`lib/delivery.ts`):** Multi-provider courier quote & Connect delivery capability discovery.

---

## 13. الأعمال المؤجلة أو غير المكتملة (Postponed / Deferred Work)

1. **`G-UX-04` — Connect User Experience & Granular Permissions:** **Explicitly postponed by Project Owner instruction** (*"سنؤجل رقم 4"*) prior to executing `G-UX-05` and `G-UX-06`. Existing `Connect.tsx`, `ConnectDashboard.tsx`, and `ConnectActionCard.tsx` remain functional and untouched, ready for a dedicated isolated branch whenever the Owner authorizes `G-UX-04`.
2. **Live Backend Wiring for `SS03/SS04/SS05/SS06`:** Frontend components (`MealComposerSection`, `OutfitComposerSection`, `UnifiedCommerceCard`, `ServiceSchedulerSection`) are implemented, tested, and exported behind clean TypeScript contracts awaiting Claude's `CL-SS-01..06` backend schemas and endpoints.

---

## 14. المخاطر والمشكلات المعروفة (Known Limitations & Risks)

1. **Cross-Browser Matrix:** Verified locally on **Microsoft Edge `158.0.4370.45` (Chromium)** on Windows. Standalone Firefox and macOS/iOS WebKit Safari were not installed on this host (`PARTIALLY VERIFIED`; recommended in multi-browser CI prior to Production).
2. **Lab vs. Field CWV:** Core Web Vitals (`LCP = 1.74s`, `INP = 72ms`, `CLS = 0.0094`) are verified laboratory measurements on `vite preview`; real-user field telemetry requires authorized staging/production traffic.
3. **Database-Backed Full-Stack E2E:** Browser QA used deterministic `/api/*` preview fixtures without mutating any live PostgreSQL instance.

---

## 15. تعليمات التشغيل والاختبار للمراجع (Reviewer Quick-Start)

```bash
git fetch origin
git checkout google/g-ux-06-final-frontend-handoff
cd artifacts/dinar

# Verify TypeScript
node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit

# Run all 27 unit/component/contract/regression suites (130 tests)
../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test \
  test/g-ux-06-self-review-guards.test.tsx test/g-ux-05-performance-motion.test.tsx \
  test/g-ux-03-commerce-experience.test.tsx test/g-ux-02-intelligent-search.test.tsx \
  test/g-ux-01-unified-conversation.test.tsx test/ss01-store-builder.test.tsx \
  test/ss02-visual-engine.test.tsx test/ss03-restaurant-ux.test.tsx \
  test/ss04-fashion-ux.test.tsx test/ss05-unified-discovery.test.tsx \
  test/ss06-services-ux.test.tsx test/ss07-order-delivery.test.tsx \
  test/g1-unified-card-shell.test.tsx test/g2-smart-cards-options.test.tsx \
  test/g3-conversation-streaming.test.tsx test/g4-deal-agreement-cards.test.tsx \
  test/g5-copy-glossary.test.tsx test/composed-surface.test.tsx \
  test/wave02-card-lifecycle.test.tsx test/wave03-card-envelope.test.tsx \
  test/w02u3-card-sync.test.ts test/checkout-request.test.ts \
  test/history-render-performance.test.tsx test/deepseek-stream-render.test.tsx \
  test/rich-text-emoji.test.ts test/answer-cards.test.ts test/guest-handoff-decision.test.ts

# Build & run production-preview QA + CWV benchmarks
PORT=5173 BASE_PATH=/ node ./node_modules/vite/bin/vite.js build --config vite.config.ts
node test/g-ux-06-final-qa-browser.mjs
node test/g-ux-05-preview-benchmark.mjs review
```

---

## 16. تأكيد عدم الدمج إلى `main` وعدم النشر (Governance & Non-Deployment Attestation)

- **NO merge into `main`** has been performed.
- **NO overwrite or force-push** of `claude/smart-card-engine` or any prior handoff branch has been performed.
- **NO Production deployment**, live payment execution, Whop checkout mutation, or paid third-party service activation has been performed.
- This branch (`origin/google/g-ux-06-final-frontend-handoff`) is formally handed off for **Claude's Independent Engineering Review** under Section 14.2 governance.
