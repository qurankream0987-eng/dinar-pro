# UX Smoothness Review — Chat Experience (`design-lab/UX-SMOOTHNESS.md`)

Read-only audit of `artifacts/dinar/src/pages/Ai.tsx`, `ChatComposer.tsx`, `AiChat.css`, `CommercialSurface.tsx`, `OrderSettlementCard.tsx`, `PlanRecommendationCard.tsx`, and `conversation-scroll.ts`. No existing files were modified.

---

## 1. Scroll Jumps While Streaming

| Location | Issue | Proposed Fix |
|---|---|---|
| `artifacts/dinar/src/pages/Ai.tsx:865-887` | `useLayoutEffect` writes `viewport.scrollTop = viewport.scrollHeight` on every token **and** includes `showJumpToBottom` in its dependency array, causing an extra layout pass whenever the floating button toggles. | Remove `showJumpToBottom` from deps; run scroll-follow inside `requestAnimationFrame`; add `overflow-anchor: auto` on the scroll container in CSS. |
| `artifacts/dinar/src/pages/Ai.tsx:889-907` | `ResizeObserver` on `threadContentRef` and `viewport` writes `viewport.scrollTop = viewport.scrollHeight` independently of `useLayoutEffect`, so late image/card expansion can race against user scroll-up intent. | Respect `Date.now() < userScrollUntil.current` inside the `ResizeObserver` callback before writing `viewport.scrollTop`. |
| `artifacts/dinar/src/pages/Ai.tsx:1887-1905` | `handleConversationScroll` updates React state (`setShowJumpToBottom`, `setCanScrollUp`) on every scroll event rather than only when the boolean flips. | Wrap updates with `prev === next ? prev : next` and throttle with `requestAnimationFrame`. |

---

## 2. Layout Jumps (CLS)

| Location | Issue | Proposed Fix |
|---|---|---|
| `artifacts/dinar/src/features/ai/surface/primitives.tsx:364,385,400` | `<img>` elements without explicit `width`/`height` or `aspect-*` cause message cards to jump vertically when images load mid-stream. | Add `aspect-[16/10]` or explicit `width`/`height` + `decoding="async"` on all card images. |
| `artifacts/dinar/src/features/ai/ChatComposer.tsx:397` | Attached image preview renders `<img>` without fixed aspect/size wrapper. | Wrap preview in a fixed `size-16 shrink-0 overflow-hidden rounded-xl` container. |
| `artifacts/dinar/src/features/ai/JassimBird.tsx:445` | `<img>` lacks explicit dimensions. | Add explicit `width`/`height` matching its rendered box. |
| `artifacts/dinar/src/features/ai/ListingGlimpses.tsx:73` | Thumbnail `<img>` lacks explicit dimensions. | Add `aspect-square w-full` or explicit `width`/`height`. |
| `artifacts/dinar/src/features/ai/AnswerCards.tsx:234` | Streaming/pending answer card renders an empty `.answer-card-pending` div whose height doesn't match the final card, causing a visible jump once JSON completes. | Give `.answer-card-pending` a realistic `min-height: 120px` skeleton placeholder. |

---

## 3. Waiting Without Feedback

| Location | Issue | Proposed Fix |
|---|---|---|
| `artifacts/dinar/src/features/ai/ChatComposer.tsx:223-240` | Voice transcription sets a text `hint` string (`"أحوّل التسجيل إلى نص عربي…"`) in small muted text; on mobile when the keyboard is open or viewport is tight, the hint can scroll out of sight. | Show a crisp inline progress pill inside the composer bar itself while `transcribing === true`. |
| `artifacts/dinar/src/pages/Ai.tsx:269` | `pdfUploading` state shows text notice without a determinate progress indicator or estimated state transition. | Add a compact shimmer bar + `"جارٍ تحليل الملف…"` status row pinned above the composer. |
| `artifacts/dinar/src/features/ai/PlanRecommendationCard.tsx:36-49` | Dismiss button disables while calling `/api/ai/plan-advisor/dismiss` with no visible spinner/label change. | Swap label to `"جارٍ الإخفاء…"` while `state === "DISMISSING"`. |
| `artifacts/dinar/src/features/ai/DealCardPanel.tsx:172-180` | Clicking `"عرض تعليمات الدفع المحمية"` has no loading state between click and endpoint response. | Add a `loading` boolean showing `"جارٍ التحميل…"` and disabling repeat clicks until the response resolves. |

---

## 4. Tap Targets Under 44px (Mobile Usability)

WCAG 2.5.5 / Apple HIG recommend a minimum **44 × 44 px** tap target on touch devices.

| Location | Current Size | Proposed Fix |
|---|---|---|
| `artifacts/dinar/src/features/ai/CommercialSurface.tsx:62` | `h-9` (36px) checkout link (`promotion-checkout-link`) | Change `h-9` → `min-h-11` (44px) |
| `artifacts/dinar/src/features/ai/CommercialSurface.tsx:63` | `h-9` (36px) subscription checkout link (`subscription-checkout-link`) | Change `h-9` → `min-h-11` (44px) |
| `artifacts/dinar/src/features/ai/OrderSettlementCard.tsx:135,144` | `min-h-9` (36px) inline action buttons | Change `min-h-9` → `min-h-11` (44px) |
| `artifacts/dinar/src/features/ai/JassimGoSellCard.tsx:40,63` | `min-h-10` (40px) tab buttons and placement toggle chips | Change `min-h-10` → `min-h-11` (44px) |
| `artifacts/dinar/src/features/ai/PlanRecommendationCard.tsx:81,86,91` | `py-1.5` / `size="sm"` (~32–36px) CTA & dismiss buttons | Add `min-h-11 px-4` |
| `artifacts/dinar/src/features/ai/UsageSidebarCard.tsx:156,199` | `py-1.5` (~30px) trial & open-in-chat buttons | Add `min-h-11` on mobile (`sm:min-h-9`) |
| `artifacts/dinar/src/features/ai/DealCardPanel.tsx:196` | `text-xs underline` hide instructions button (~18px height) | Change to `min-h-11 inline-flex items-center px-2 text-xs underline` |
| `artifacts/dinar/src/features/ai/ChatComposer.tsx:408` | Remove photo `X` button overlaid on corner (small icon button) | Ensure `min-h-11 min-w-11` hit area via padding or pseudo-element on touch devices |

---

## 5. Summary of Highest-Leverage Quick Wins
1. Fix the 3 scroll-anchor interactions in `Ai.tsx` (eliminates jitter while streaming).
2. Add `min-h-11` to the 8 buttons/links above (brings chat core flows to 44px+ mobile touch standard).
3. Add fixed aspect ratios to the 11 unsized `<img>` tags (eliminates CLS during image-heavy search turns).
4. Add visible loading states on Deal protected-instructions & Plan dismiss actions.
