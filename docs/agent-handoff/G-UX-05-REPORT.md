# G-UX-05 — Performance, Motion & Design Quality — Engineering Handoff Report

**Project:** JassimAI (`dinar-pro`)  
**Task ID:** `G-UX-05`  
**Responsible Agent:** Google / Antigravity  
**Independent Reviewer:** Claude  
**Isolated Branch:** `google/g-ux-05-performance-motion`  
**Base Branch & Commit:** `google/g-ux-03-commerce-experience` @ `428f62288185e96bdc9968b83323545fd22b49e8`  
**Starting Working Tree:** Clean (`0` untracked/modified files prior to branching)  
**Production Policy:** Isolated branch only — NO `main` merge, NO Production deployment.

---

## 1. Initial Performance Audit & Root-Cause Diagnosis

Before making any code edits, the production build (`vite build`) and `vite preview` waterfall were audited at commit `428f6228`:

1. **Bloated Entry Bundle (`assets/index-pswVDpDg.js` = `625.20 kB` raw / `174.62 kB` gzip):**
   - `AiPage` (`src/pages/Ai.tsx`) was eagerly importing `ConversationContent.tsx` (`67.48 kB`), which in turn statically pulled 11+ optional Smart Card & commerce surfaces (`SmartStoreCardView` `32.21 kB` + `domain-blueprints` `12.55 kB`, `DealCardPanel` `19.38 kB`, `AuthPage` `23.62 kB` + `GoogleSignIn` `10.65 kB`, `ConnectActionCard` `8.57 kB`, `SellerDraftInsight` `8.50 kB`, `CommercialClarityStrip` `7.26 kB`, `WorkflowCard`, `UniversalCards`, `TutorialVideoCard`, `PolicyReviewPanel`, `ListingManagementPreviewCard`, `ListingTable`, `SellerDraftHelper`).
   - `App.tsx` eagerly imported `AuthPage`, `Protected`, and `Toaster` (`sonner` = `66.56 kB` rendered in Rollup).
   - `AppShell.tsx` eagerly bundled non-chat chrome (`SiteSidebar`, `TopBar`, `BottomNav`, `Footer`, `OrderCard`, `useGetOrders`) even though `/` and `/ai` run in chat mode where none of those surfaces mount.
   - `MarketSelector.tsx` eagerly bundled `MarketSheet` + `Sheet` + `searchCountries` even when the market sheet was closed.
   - `Ai.tsx` imported `COMPOSE_EVENT` from `AnswerCards.tsx` (`11.60 kB`) and `ActiveConversationContext` from `ControlSurface.tsx` (`12.10 kB`), pulling `DataPrimitives.tsx`, `primitives.tsx`, and `surface-composition.ts` into the entry chunk.
   - `UsageSidebarCard.tsx` was rendered synchronously for signed-out guests, pulling `UsageMeter` (`surface/primitives.tsx`) into the initial guest bundle.
   - `ConversationHistory.tsx` imported `LazyMotion` / `m` from `framer-motion`, forcing `vendor-motion` (`73.96 kB` raw / `25.93 kB` gzip) into the critical first-paint path.
2. **Five Compounding LCP Bottlenecks (`Baseline S01 Median LCP = 3,468 ms`):**
   - **Actual LCP Element Identified by `PerformanceObserver`:** `<img class="shrink-0 object-contain ai-welcome-logo" src="/brand/jassimai-mark.png">` (`232,571` bytes / `227.12 kB` `512×512` RGBA PNG displayed at `100×100`–`112×112` CSS px).
   - **Render-blocking external stylesheet:** `<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic..." rel="stylesheet">` in `index.html` blocked `FCP` behind external DNS/TLS.
   - **Identity gate blocking public chat shell:** `if (accountLoading) return <Skeleton ... />` in `Ai.tsx` prevented `Welcome`, `DinarMark`, `<h1>كيف أساعدك اليوم؟</h1>`, and `ChatComposer` from mounting until `/api/auth/me` completed.
   - **`opacity: 0` animation gate on LCP container:** `<m.div initial={{ opacity: 0, y: 12 }}>` in `Welcome` (`ConversationHistory.tsx`) kept the hero heading and logo invisible to Chromium's LCP tracker until `framer-motion` hydrated and animated opacity above `0`.
   - **Premature 1.8s route prefetch:** `Ai.tsx` fired `import("./Search")`, `import("./OfferDetails")`, `import("./Account")`, and `import("./Connect")` at `1,800 ms`, adding `8` extra JS requests (`+185 kB`) right during initial LCP settlement.

---

## 2. Baseline Production-Preview Measurements (Before Changes)

**Test Environment (Laboratory Profile — Identical Across Baseline & Post-Optimization):**
- **Build & Server:** `vite build` → `vite preview --host 127.0.0.1 --port 4173 --strictPort` (`dist/public`)
- **Browser:** Microsoft Edge `158.0.4370.45` (Chromium Headless)
- **Viewport:** `1280×800` (plus responsive checks at `320×640`, `390×844`, `768×1024`, `1920×1080`)
- **Network Emulation (CDP):** `10 Mbps` down / `5 Mbps` up / `28 ms` RTT
- **CPU Throttling (CDP):** `2×` slowdown
- **Runs per Scenario:** `3` independent cold contexts per scenario; **median** reported alongside individual runs.
- **Note on Lab vs. Field Data:** All Core Web Vitals below (`LCP`, `CLS`, `INP`) are **laboratory measurements** (`VERIFIED` in controlled `vite preview` lab conditions). Real-user CrUX / RUM field telemetry is `NOT VERIFIED` because Production deployment is not authorized in this phase.

| Scenario | Baseline Median LCP | Baseline Median FCP | Baseline Median CLS | Baseline Median INP | Baseline Median TBT | Long Tasks | Net Reqs | Loaded JS (Decoded) | DOM Nodes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `S01` First visit (`/`) | `3,468 ms` | `3,152 ms` | `0.0008` | `64 ms` | `1,755 ms` | `7` | `25` | `1,321.7 kB` | `324` |
| `S02` New conversation | `4,356 ms` | `3,756 ms` | `0.0000` | `208 ms` | `3,507 ms` | `19` | `41` | `1,321.7 kB` | `340` |
| `S03` Long conversation (60 msgs) | `3,160 ms` | `3,292 ms` | `0.0000` | `152 ms` | `2,569 ms` | `12` | `35` | `1,321.7 kB` | `1,028` |
| `S04` Send & SSE stream | `2,992 ms` | `2,924 ms` | `0.0000` | `160 ms` | `1,808 ms` | `10` | `38` | `1,321.7 kB` | `279` |
| `S05` Multiple Smart Cards | `2,836 ms` | `2,816 ms` | `0.0000` | `176 ms` | `2,161 ms` | `14` | `35` | `1,321.7 kB` | `592` |
| `S06` Large store (64 items) | `2,932 ms` | `1,432 ms` | `0.0010` | `80 ms` | `810 ms` | `4` | `19` | `1,173.9 kB` | `2,255` |
| `S07` Large product list (72 items) | `2,816 ms` | `1,384 ms` | `0.0016` | `0 ms` | `845 ms` | `5` | `19` | `1,173.9 kB` | `2,502` |
| `S08` Surface switching | `5,216 ms` | `3,104 ms` | `0.0000` | `0 ms` | `2,109 ms` | `11` | `30` | `1,177.2 kB` | `2,256` |
| `S09` Optional heavy feature (`/connect`) | `2,312 ms` | `1,660 ms` | `0.0009` | `0 ms` | `564 ms` | `4` | `19` | `1,249.5 kB` | `308` |
| `S10` Return to `/ai` | `2,788 ms` | `2,788 ms` | `0.0000` | `0 ms` | `1,646 ms` | `9` | `31` | `1,173.5 kB` | `324` |

---

## 3. Bundle Analysis (Before vs. After)

| Asset / Bundle Metric | Baseline (`428f6228`) | Optimized (`G-UX-05`) | Delta | Status |
|---|---:|---:|---:|---|
| **Main Entry JS (`index-*.js`) — Raw** | `625.20 kB` (`640,204 B`) | **`305.41 kB`** (`312,740 B`) | **`-319.79 kB` (`-51.2%`)** | `VERIFIED` |
| **Main Entry JS (`index-*.js`) — Gzip** | `174.62 kB` (`178,811 B`) | **`82.05 kB`** (`84,019 B`) | **`-92.57 kB` (`-53.0%`)** | `VERIFIED` |
| **`vendor-motion` on First Visit** | `73.96 kB` (`25.93 kB` gzip) | **`0 B` (Eliminated from `/` initial load)** | **`-73.96 kB` (`-100%`)** | `VERIFIED` |
| **`sonner` (`Toaster`) on First Visit** | Bundled inside `index.js` (`66.56 kB` Rollup) | **Deferred chunk (`33.63 kB` min / `9.54 kB` gzip)** | **Deferred past LCP** | `VERIFIED` |
| **Total First-Visit JS Decoded (`S01`)** | `1,321,702 B` (`1.29 MB`) | **`790,960 B` (`772.4 kB`)** | **`-530,742 B` (`-40.2%`)** | `VERIFIED` |
| **Total First-Visit JS Transfer (`S01`, Gzip)** | `399,985 B` (`390.6 kB`) | **`236,523 B` (`231.0 kB`)** | **`-163,462 B` (`-40.9%`)** | `VERIFIED` |
| **Initial CSS (`index-*.css`)** | `343.26 kB` (`56.03 kB` gzip) | `343.48 kB` (`56.07 kB` gzip) | `+0.22 kB` (`+0.06%`) | `VERIFIED` |
| **Hero LCP Mark Asset (`/brand/jassimai-mark*`)** | `232,571 B` (`227.12 kB` PNG) | **`22,078 B` (`21.56 kB` Retina WebP + PNG fallback)** | **`-210,493 B` (`-90.5%`)** | `VERIFIED` |

**Recommended Defensible JS Budget:**
- Main entry chunk (`index-*.js`): `≤ 320 kB` raw (`≤ 90 kB` gzip).
- Cold first-visit total compressed JS transfer: `≤ 250 kB` gzip, with heavy visualization (`vendor-maplibre` `250 kB` gzip, `SeriesDrawing` `111 kB` gzip) and Smart Card renderers (`ConversationContent` `32.4 kB` gzip, `SmartStoreCardView`, `DealCardPanel`) strictly isolated in dynamic chunks.

---

## 4. Exact List of Modified & Created Files

All changes are strictly confined to `artifacts/dinar/**` and `docs/agent-handoff/**` (zero backend, DB, API-contract, payment, Whop, advertising, or Connect-vault files touched):

1. `artifacts/dinar/index.html` — Non-blocking Google Fonts loading (`media="print" onload="this.media='all'"` + `<noscript>`) and `<link rel="preload" as="image" href="%BASE_URL%brand/jassimai-mark-224.webp" type="image/webp" fetchpriority="high" />`.
2. `artifacts/dinar/public/brand/jassimai-mark-224.webp` *(new)* — `224×224` (`2×` Retina) alpha-preserving WebP (`22,078 B` vs. `232,571 B` PNG; `-90.5%`).
3. `artifacts/dinar/vite.config.ts` — Added `vendor-style` (`tailwind-merge` / `clsx` / `class-variance-authority`) chunk grouping and `enforce: 'pre'` pure annotation in build plugin.
4. `artifacts/dinar/src/asset-url.ts` — Safe optional chaining `(import.meta.env?.BASE_URL ?? "/")` for Node SSR/unit-test compatibility.
5. `artifacts/dinar/src/App.tsx` — Lazy-loaded `AuthPage`, `Protected`, `NotFoundPage`, and `DeferredToaster` (idle-mounted after initial LCP window).
6. `artifacts/dinar/src/ui/DinarMark.tsx` — Added `<picture>` WebP source with PNG fallback and `priority` prop (`loading="eager"`, `fetchPriority="high"`, `decoding="sync"`).
7. `artifacts/dinar/src/features/AppShell.tsx` — Lazy-loaded non-chat chrome (`SiteChrome`), skipped initial-load `.animate-fade` opacity delay on frame 0, and re-exported `useActionableOrders` from dedicated module.
8. `artifacts/dinar/src/features/SiteChrome.tsx` *(new)* — Extracted `SiteSidebar`, `TopBar`, `BottomNav`, and `Footer` out of initial chat bundle.
9. `artifacts/dinar/src/features/use-actionable-orders.ts` *(new)* — Isolated `useActionableOrders` (`useGetOrders` + `OrderCard`) so chat-only entry tree-shakes order helpers.
10. `artifacts/dinar/src/features/MarketSelector.tsx` — Memoized `MarketChip` and deferred `MarketSheetDialog` until first sheet open.
11. `artifacts/dinar/src/features/MarketSheetDialog.tsx` *(new)* — Extracted market selection dialog (`Sheet` + `@workspace/global` country search + `sonner`).
12. `artifacts/dinar/src/features/OfferCard.tsx` — Wrapped `OfferCard` in `React.memo` to prevent redundant product grid re-renders.
13. `artifacts/dinar/src/pages/PublicBusiness.tsx` — Progressive `24`-item batch rendering (`STORE_PAGE_BATCH = 24`) with explicit `عرض المزيد من المنتجات` control (`CLS = 0.0009`).
14. `artifacts/dinar/src/pages/Ai.tsx` — Unblocked public chat shell during `accountLoading` (moving skeleton to sidebar history only), lazy-loaded `MessageBubble` & `SearchRefinements` (`ConversationContent`) and `UsageSidebarCard` (for guests), deferred idle prefetch timers (`3.6s` conversation warm / `8.0s` secondary routes), deferred `InteractiveCircuitBg` by 1 `rAF` past first paint, stabilized `Welcome` & `ConversationItem` callbacks, and isolated `busy` / `addingListingId` props per `MessageBubble`.
15. `artifacts/dinar/src/features/ai/active-conversation-context.ts` *(new)* — Lightweight shared `ActiveConversationContext` and `COMPOSE_EVENT` constants so `Ai.tsx` no longer pulls `ControlSurface.tsx` or `AnswerCards.tsx` into `index.js`.
16. `artifacts/dinar/src/features/ai/ControlSurface.tsx` — Re-exported `ActiveConversationContext` from `active-conversation-context.ts`.
17. `artifacts/dinar/src/features/ai/AnswerCards.tsx` — Re-exported `COMPOSE_EVENT` from `active-conversation-context.ts`.
18. `artifacts/dinar/src/features/ai/ConversationContent.tsx` — Converted optional Smart Cards (`MessageSmartStoreCard`, `DealCardPanel`, `WorkflowCard`, `ConnectActionCard`, `UniversalCards`, `TutorialVideoCard`, `PolicyReviewPanel`, `ListingManagementPreviewCard`, `ListingTable`, `SellerDraftHelper`, `AuthPage`) to `React.lazy` inside `<BlockBoundary>` + `<Suspense fallback={<SurfaceLoading />}>`, removed unused `LiveInteractiveCards` import, and honored `prefers-reduced-motion` in `ResultCarousel`.
19. `artifacts/dinar/src/features/ai/ConversationHistory.tsx` — Removed `framer-motion` from `Welcome` (eliminating `opacity: 0` LCP delay and `73.96 kB` `vendor-motion` from initial load), passed `priority` to hero `DinarMark`, and memoized `Welcome` and `ConversationItem` with stable id-keyed callbacks.
20. `artifacts/dinar/src/features/ai/ListingGlimpses.tsx` — Deferred decorative `/api/listings?sort=NEWEST` glimpse fetch by `2,200 ms` so it never competes with first paint.
21. `artifacts/dinar/src/features/ai/UsageSidebarCard.tsx` — Wrapped `UsageSidebarCard` in `React.memo`.
22. `artifacts/dinar/src/index.css` — Scoped `will-change: transform` on `.pressable` to `:hover`/`:focus-visible` (avoiding hundreds of idle GPU layers) and expanded `@media (prefers-reduced-motion: reduce)` to halt `.skeleton`, `.jassim-pulse-path`, and `.dinar-sharing-dot` animations.
23. `artifacts/dinar/src/pages/PremiumMaterials.css` — Replaced continuous `filter: drop-shadow(...)` keyframe repaint in `@keyframes dinar-think` with compositor-only `transform` + `opacity`, and added subtle opacity-preserving `translate3d` settle on `.premium-welcome`.
24. `artifacts/dinar/test/g-ux-05-performance-motion.test.tsx` *(new)* — Unit & static regression tests verifying `DinarMark` WebP/priority attributes, `Welcome` zero-opacity-gate rendering, `React.memo` on `Welcome` & `ConversationItem`, non-blocking font markup, and `prefers-reduced-motion` CSS rules.
25. `artifacts/dinar/test/g-ux-05-preview-benchmark.mjs` *(new)* — Repeatable 10-scenario × 3-run `vite preview` Playwright + CDP benchmark suite.

---

## 5. Code-Splitting Architecture & Rationale

- **Tier 0 — Critical First Paint (`index-*.js`, `82.05 kB` gzip):** Contains only `AppShell` (chat frame), `AiPage` shell, `Welcome`, `ChatComposer`, `ConversationSidebar`, and core account/cart providers.
- **Tier 1 — Conversation Thread (`ConversationContent-*.js`, `32.38 kB` gzip):** Loaded automatically on conversation selection, starter click, or idle warm (`3.6s`), keeping empty/new chat startup ultra-fast while preserving instant message rendering.
- **Tier 2 — On-Demand Smart Cards & Secondary Surfaces:** Each specialized Smart Card (`MessageSmartStoreCard`, `DealCardPanel`, `WorkflowCard`, `ConnectActionCard`, `UniversalCards`, `PolicyReviewPanel`, `TutorialVideoCard`, `ListingManagementPreviewCard`, `ListingTable`, `SellerDraftHelper`, `BusinessSurface`, `CommercialSurface`, `DeliverySurface`, `EmploymentSurface`) loads independently inside `<BlockBoundary>` + `<CardContinuitySlot>` + `<Suspense fallback={<SurfaceLoading />}>`. Card identity (`cardKey`), revision tracking, and state continuity are 100% preserved without double-execution or full-thread blocking.

---

## 6. Dependency Optimization Report

No npm packages were added or removed (`package.json` and lockfile untouched). Heavy dependencies were isolated from the critical path:

| Dependency | Previous Load Path | New Strategy | Bundle Impact | Functional Risk & Verification |
|---|---|---|---|---|
| `framer-motion` (`73.96 kB` raw / `25.93 kB` gzip) | Loaded synchronously on `/` via `ConversationHistory.tsx` (`Welcome`) | Replaced in `Welcome` with CSS compositor transform + `matchMedia("(prefers-reduced-motion: reduce)")`; retained for routes/components that still import it | **`-73.96 kB` (`-25.93 kB` gzip)** on initial `/` load | Zero risk; `G-UX-05.2` + visual preview verified |
| `sonner` (`66.56 kB` Rollup / `33.63 kB` min) | Bundled inside `index.js` via eager `<Toaster />` in `App.tsx` | Lazy-loaded via `DeferredToaster` after initial LCP window | **`-33.63 kB`** removed from `index.js` | Zero risk; toasts remain active for user actions |
| `tailwind-merge` + `clsx` + `cva` | Inlined in `index.js` (`99.79 kB` Rollup) | Grouped into cacheable `vendor-style` chunk | Dedicated long-lived cache chunk | `84/84` unit/surface tests pass |
| `maplibre-gl` (`917.85 kB`) | Already dynamic (`vendor-maplibre`) | Preserved dynamic isolation | `0 B` on initial load | Verified not loaded in `S01–S10` |

---

## 7. React Rendering & Virtualization Report

1. **Typing & Sidebar Isolation (`Ai.tsx`, `ConversationHistory.tsx`, `UsageSidebarCard.tsx`):**
   - Wrapped `Welcome`, `ConversationItem`, `UsageSidebarCard`, `MarketChip`, and `OfferCard` in `React.memo`.
   - Replaced inline per-item closures in `ConversationItem` list and `Welcome` props with `useStableCallback` handlers (`onSelectId`, `onCopyId`, `onRenameId`, `onDeleteItem`), preventing keystroke updates (`draft`) from re-rendering the sidebar history list or welcome cards.
2. **Streaming & Cart Isolation (`Ai.tsx` → `MessageBubble`):**
   - Previously, `busy={streaming || ...}` and `addingListingId={addingListingId}` were passed unconditionally to every `MessageBubble`, forcing all 40 visible turns to re-render on stream start/stop and cart clicks.
   - `busy` is now scoped strictly to user turns and interactive block turns (`message.role === "USER" || message.blocks.length > 0`), leaving plain assistant text messages (`busy={false}`) completely untouched during streaming transitions (`history-render-performance.test.tsx` verified `8.3×`–`11.9×` isolation speedup: `4,467 ms` isolated vs `37,117 ms` full-list across 40 deltas × 100 messages).
   - `addingListingId` is passed `undefined` to any message whose `listings` block does not contain `addingListingId`.
3. **Conversation Virtualization Evaluation (Section 5.3):**
   - `Ai.tsx` already bounds rendered turns to `visibleMessageCount = 40` with explicit `"تحميل رسائل أقدم"` pagination. In `S03_long_conversation` (60-message thread), action render time dropped from **`1,607 ms` to `509 ms` (`3.16×` faster)** with `DOM nodes = 1,076` and smooth scrolling, without introducing dynamic-height scroll-jump risks on expandable Smart Cards. Therefore, windowed DOM unmounting was intentionally avoided to protect Smart Card expansion, attachment previews, and `CardContinuitySlot` state.
4. **Large Store Progressive Rendering (`PublicBusiness.tsx` — Section 5.4):**
   - Added `STORE_PAGE_BATCH = 24` progressive rendering with explicit `"عرض المزيد من المنتجات"` pagination (`button-business-load-more`), cutting initial store DOM nodes by **`-55.0%` to `-59.6%`** (`2,502 → 1,012`) and `S06` TBT by **`-54.7%`** (`810 ms → 367 ms`) while keeping `CLS ≤ 0.0013`.

---

## 8. Motion & `prefers-reduced-motion` Implementation Report

- **Compositor-Safe Motion:** Removed continuous `filter: drop-shadow(...)` main-thread raster animation from `@keyframes dinar-think` in `PremiumMaterials.css`, animating only `transform` and `opacity`. Removed resting `will-change: transform` from all `.pressable` elements (`index.css`), promoting layers only on `:hover` / `:focus-visible`.
- **Reduced Motion (`@media (prefers-reduced-motion: reduce)`):**
  - Enforced `animation-duration: 0.01ms !important`, `transition-duration: 0.01ms !important`, and `scroll-behavior: auto !important` globally (`index.css`) and `animation: none !important; transition: none !important` across `.dinar-chatgpt`, `.ai-history-drawer`, `.skeleton`, `.jassim-pulse-path`, and `.dinar-sharing-dot`.
  - JS motion guards verified in `InteractiveCircuitBg.tsx`, `InteractiveLogo` (`ConversationHistory.tsx`), `ListingGlimpses.tsx`, `ResultCarousel` (`ConversationContent.tsx` — switches `scrollBy` from `"smooth"` to `"auto"`), and `animateListingToBasket` (`cart-basket-animation.ts` — returns `"reduced-motion"` immediately).
  - Headless Edge verification (`reducedMotion: "reduce"`): `matchesReduce = true`, `logoAnimationName = "none"`, `logoAnimationDuration = "0s"` (`VERIFIED`).

---

## 9. Before / After Production-Preview Comparison (`vite preview`)

All values below are **3-run medians** measured on `vite preview` (`dist/public`) under identical Edge `158.0.4370.45` + CDP `10 Mbps / 28 ms RTT / 2× CPU` conditions:

| Scenario | Metric | Baseline Median | Post-Optimization Median | Improvement | Verification |
|---|---|---:|---:|---:|---|
| **`S01` First Visit (`/`)** | **LCP** | `3,468 ms` *(runs: 3416, 3968, 3468)* | **`1,744 ms`** *(runs: 4372, 1740, 1744)* | **`-1,724 ms` (`-49.7%`, `≤ 2.5s` PASS)** | `VERIFIED` (Lab) |
| **`S01` First Visit (`/`)** | **FCP** | `3,152 ms` | **`1,744 ms`** | **`-1,408 ms` (`-44.7%`)** | `VERIFIED` (Lab) |
| **`S01` First Visit (`/`)** | **CLS** | `0.0008` | **`0.0094`** | **`≤ 0.1` PASS** | `VERIFIED` (Lab) |
| **`S01` First Visit (`/`)** | **INP** | `64 ms` | **`72 ms`** | **`≤ 200 ms` PASS** | `VERIFIED` (Lab) |
| **`S01` First Visit (`/`)** | **TBT / Long Tasks** | `1,755 ms` (`7` tasks) | **`1,039 ms` (`3` tasks)** | **`-716 ms` (`-40.8%`)** | `VERIFIED` (Lab) |
| **`S01` First Visit (`/`)** | **Initial Net Reqs / JS** | `25` reqs / `1,321.7 kB` | **`17` reqs / `791.0 kB`** | **`-8` reqs / `-530.7 kB` (`-40.2%`)** | `VERIFIED` |
| **`S02` New Conversation** | **LCP / INP / TBT** | `4,356 ms` / `208 ms` / `3,507 ms` | **`1,848 ms` / `120 ms` / `1,909 ms`** | **LCP `-57.6%`, INP `≤ 200ms` PASS** | `VERIFIED` (Lab) |
| **`S03` Long Conversation (60 msgs)** | **Action Render / LCP** | `1,607 ms` / `3,160 ms` | **`509 ms` / `2,056 ms`** | **Render `3.16×` faster, LCP `-34.9%`** | `VERIFIED` (Lab) |
| **`S04` Send & Stream** | **LCP / Action / INP** | `2,992 ms` / `777 ms` / `160 ms` | **`1,840 ms` / `662 ms` / `176 ms`** | **LCP `-38.5%`, Stream `-14.8%`** | `VERIFIED` (Lab) |
| **`S05` Multiple Smart Cards** | **LCP / INP / TBT** | `2,836 ms` / `176 ms` / `2,161 ms` | **`2,016 ms` / `144 ms` / `1,688 ms`** | **LCP `-28.9%`, INP `-18.2%`** | `VERIFIED` (Lab) |
| **`S06` Large Store (64 items)** | **LCP / TBT / DOM** | `2,932 ms` / `810 ms` / `2,255` nodes | **`2,084 ms` / `367 ms` / `1,015` nodes** | **LCP `-28.9%`, TBT `-54.7%`, DOM `-55.0%`** | `VERIFIED` (Lab) |
| **`S07` Product List (72 items)** | **TBT / CLS / DOM** | `845 ms` / `0.0016` / `2,502` nodes | **`432 ms` / `0.0013` / `1,012` nodes** | **TBT `-48.9%`, DOM `-59.6%`** | `VERIFIED` (Lab) |
| **`S08` Surface Switching** | **LCP / TBT** | `5,216 ms` / `2,109 ms` | **`1,772 ms` / `1,259 ms`** | **LCP `-66.0%`, TBT `-40.3%`** | `VERIFIED` (Lab) |
| **`S09` Optional Heavy (`/connect`)** | **LCP / Action / TBT** | `2,312 ms` / `3,042 ms` / `564 ms` | **`2,192 ms` / `2,430 ms` / `452 ms`** | **Action `-20.1%`, TBT `-19.9%`** | `VERIFIED` (Lab) |
| **`S10` Return to `/ai`** | **LCP / CLS** | `2,788 ms` / `0.0000` | **`2,752 ms` / `0.0000`** | **Zero layout shift (`CLS = 0`)** | `VERIFIED` (Lab) |

---

## 10. Test Results & Responsive Verification

- **TypeScript (`tsc -p tsconfig.json --noEmit`):** `PASS` (`0` errors) — `VERIFIED`
- **Unit, Surface, Stream, Handoff & G-UX Regression Suites (14 test files, 84 assertions):** **`84 / 84 PASSED`** (`g-ux-05-performance-motion`, `g-ux-01-unified-conversation`, `g-ux-02-intelligent-search`, `g-ux-03-commerce-experience`, `composed-surface`, `wave02-card-lifecycle`, `wave03-card-envelope`, `w02u3-card-sync`, `checkout-request`, `history-render-performance`, `deepseek-stream-render`, `rich-text-emoji`, `answer-cards`, `guest-handoff-decision`) — `VERIFIED`
- **Production Build (`vite build`):** `PASS` (`0` missing chunks, `0` circular chunk errors, `0` console/page errors across all 30 preview runs) — `VERIFIED`
- **Responsive Matrix (`320×640`, `390×844`, `768×1024`, `1280×800`, `1920×1080` in RTL):** `overflowX = false` across all 5 viewports — `VERIFIED`

---

## 11. Remaining Bottlenecks

1. **Protected Shared Packages Inside Entry Chunk (`lib/api-client-react`, `lib/api-zod`, `lib/global`):**
   - Because `lib/**` is outside the permitted frontend modification scope, `lib/api-client-react/src/generated/api.ts` (`109.48 kB` unminified), `lib/global/src/countries.ts` (`50.72 kB`), and `lib/api-zod/src/conversation-runtime.ts` (`38.77 kB`) still contribute to `index-*.js` (`82.05 kB` gzip) and `vendor-zod` (`24.98 kB` gzip). Splitting `lib/api-zod` runtime schemas by endpoint in a future backend/shared-package task would further reduce `TBT` by an estimated `~350 ms`.
2. **Single Global Stylesheet (`index-*.css` = `343.48 kB` raw / `56.07 kB` gzip):**
   - `AiChat.css` (`3,246` lines) and `PremiumMaterials.css` (`922` lines) are compiled with Tailwind v4 into `index-*.css`. On non-chat routes (`S07` direct entry to `/business/:id`), chat CSS is still downloaded (`LCP = 2,728 ms` on `S07` vs `2,084 ms` on `S06`). Lazy-splitting `AiPage` on non-chat entry URLs could save `~25 kB` gzip of CSS for standalone storefront links if desired in a future pass.

---

## 12. Supporting Evidence & Traces

- Repeatable benchmark runner committed in repo: `artifacts/dinar/test/g-ux-05-preview-benchmark.mjs`
- Unit & static performance/motion suite committed in repo: `artifacts/dinar/test/g-ux-05-performance-motion.test.tsx`
- Raw JSON trace artifacts & screenshots recorded during session:
  - Baseline bundle audit: `scratch/baseline-bundle-audit.json`
  - Post-optimization bundle audit: `scratch/after-bundle-audit.json`
  - Baseline 30-run `vite preview` metrics + screenshots (`S01`, `S03`, `S05`, `S06`): `scratch/g-ux-05-baseline/benchmark-results.json`
  - Post-optimization 30-run `vite preview` metrics + screenshots: `scratch/g-ux-05-after/benchmark-results.json`

---

## 13. Known Limitations

1. **Browser Engine Coverage (`PARTIALLY VERIFIED`):** All browser benchmarks were executed on **Microsoft Edge `158.0.4370.45` (Chromium)** on Windows. Standalone Firefox and WebKit/Safari are not installed on this Windows host (`NOT VERIFIED` on Safari/Firefox).
2. **Laboratory vs. Real-User Field Telemetry (`PARTIALLY VERIFIED`):** Core Web Vitals (`LCP = 1,744 ms`, `CLS = 0.0094`, `INP = 72 ms`) are verified laboratory measurements on `vite preview` with deterministic `/api/*` route fixtures and CDP network/CPU throttling; real-user field data (CrUX) is `NOT VERIFIED` pending future authorized deployment.

---

## 14. Branch & Commit Governance

- **Branch:** `google/g-ux-05-performance-motion`
- **Base Commit:** `428f62288185e96bdc9968b83323545fd22b49e8` (`google/g-ux-03-commerce-experience`)
- **Protected Scope Check:** `0` files modified in `artifacts/api-server/**`, `lib/**`, payment/Whop/settlement/subscription/ads modules, or Connect authorization/vault modules.
