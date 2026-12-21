# Performance Audit — `artifacts/dinar` (`antigravity/v2-lab`)

Measured with a local production build on **2026-12-21**:
```bash
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/dinar build
```
Build completed in **25.52s** with **88 JS chunks**, **2 CSS files**, total `dist/public/assets` = **4.0 MB** raw.

---

## 1. First-Load JS of the Chat Page (`/`)

From `artifacts/dinar/dist/public/index.html` (`<script>` + `<link rel="modulepreload">`):

| Asset | Raw Size | Gzip Size |
|---|---|---|
| `index-ChcCEb3m.js` (app entry + eager `AiPage`) | **484.11 kB** | **137.30 kB** |
| `vendor-react-B5ut1XWs.js` | 208.86 kB | 67.37 kB |
| `vendor-zod-BkcwIGbV.js` | 89.61 kB | 25.58 kB |
| `vendor-radix-PF4GNSmo.js` | 73.85 kB | 24.07 kB |
| `vendor-icons-D8-8oElm.js` | 43.74 kB | 14.17 kB |
| `vendor-query-Dnenvt6o.js` | 35.30 kB | 10.39 kB |
| `vendor-style-7Ic-0Qm7.js` | 27.57 kB | 8.70 kB |
| **Total First-Load JS** | **963.04 kB** | **287.58 kB** |
| `index-Uvwbdlqy.css` | **369.00 kB** | — |

On first active conversation turn, Vite additionally fetches:
- `ConversationContent-5PMae9wj.js`: **146.02 kB** (`44.08 kB` gzip)
- `vendor-motion-Ba0kkXhK.js`: **126.76 kB** (`41.68 kB` gzip)

---

## 2. Largest Chunks / Routes (Top 10)

| # | Chunk / Route | Raw Size | Gzip Size | Notes |
|---|---|---|---|---|
| 1 | `vendor-maplibre-CZ15ILSx.js` | **939.88 kB** | **256.14 kB** | MapLibre GL (plus **68 kB** CSS) |
| 2 | `index-ChcCEb3m.js` (`/` & `/ai`) | **484.11 kB** | **137.30 kB** | Eagerly bundles 3,245-line `Ai.tsx` |
| 3 | `SeriesDrawing-BaeePwz7.js` | **422.60 kB** | **113.93 kB** | Recharts charting chunk |
| 4 | `vendor-react-B5ut1XWs.js` | 208.86 kB | 67.37 kB | React + ReactDOM + scheduler |
| 5 | `ConversationContent-5PMae9wj.js` | 146.02 kB | 44.08 kB | Message/card rendering engine |
| 6 | `vendor-motion-Ba0kkXhK.js` | 126.76 kB | 41.68 kB | `framer-motion` |
| 7 | `vendor-zod-BkcwIGbV.js` | 89.61 kB | 25.58 kB | Zod v4 validation schemas |
| 8 | `vendor-radix-PF4GNSmo.js` | 73.85 kB | 24.07 kB | Radix UI primitives |
| 9 | `useLiveSmartStoreCard-CMNU1aMh.js` | 54.42 kB | 13.93 kB | Smart Store card live hook |
| 10 | `OrderDetails-B5MvoSkv.js` | 51.32 kB | 15.29 kB | Order details route |

Other notable lazy route sizes (raw / gzip):
- `Connect-Zk_LYHuo.js`: 50.53 kB / 13.75 kB
- `AdminLegalReadiness-B4Zpl0sK.js`: 43.80 kB / 9.81 kB
- `CommercialSurface-DAICaFmT.js`: 40.35 kB / 11.09 kB
- `Account-Co8Ua4Da.js`: 38.78 kB / 11.51 kB
- `ConnectDashboard-B8Rz5KKT.js`: 33.90 kB / 10.18 kB
- `BusinessSurface-F8rmz4Lg.js`: 27.43 kB / 8.76 kB
- `AdminMarkets-D7mkN5wt.js`: 26.32 kB / 7.91 kB
- `OfferDetails-ChusfnVT.js`: 21.50 kB / 6.60 kB
- `Search-DRo5z9lY.js`: 17.13 kB / 6.27 kB
- `Cart-DQiLrewU.js`: 10.11 kB / 3.81 kB
- `Checkout-DWE7Vh4o.js`: 9.73 kB / 4.09 kB
- `Home-V2g70Hs0.js`: 9.41 kB / 3.46 kB

---

## 3. Image Audit Summary (`artifacts/dinar/src`)

Automated scan across all `.tsx`/`.jsx` files:
- Total `<img>` tags: **22**
- Missing `loading="lazy"`: **7**
- Missing explicit `width`/`height` or aspect/size class (CLS risk): **11**

Key locations:
- `artifacts/dinar/src/features/ai/ChatComposer.tsx:397` (`lazy=false`, `size=false`)
- `artifacts/dinar/src/features/ai/JassimBird.tsx:445` (`lazy=false`, `size=false`)
- `artifacts/dinar/src/features/ai/surface/primitives.tsx:364` (`lazy=false`, `size=false`), `:385` (`size=false`), `:400` (`size=false`)
- `artifacts/dinar/src/ui/Media.tsx:40` (`size=false`), `:98` (`lazy=false`, `size=false`)
- `artifacts/dinar/src/features/ai/ListingGlimpses.tsx:73` (`size=false`)
- `artifacts/dinar/src/features/ai/smart-store/SmartStoreCardView.tsx:104,197` (`size=false`)
- `artifacts/dinar/src/features/ai/smart-store/SmartStage.tsx:240` (`size=false`)

---

## 4. Top 10 Performance Problems Ranked by Impact

### #1 — `draft` state lives at root of 3,245-line `AiPage` (re-renders whole chat on every keystroke)
- **File:** `artifacts/dinar/src/pages/Ai.tsx:238`
- **Measured:** `Ai.tsx` is **3,245 lines (132.5 kB source)**; every keypress in the composer triggers reconciliation of sidebar, header, thread, and derived memos.
- **Fix (diff):** Move `draft` into `ChatComposer` (or a small ref-synced local state) and notify `AiPage` only on submit:
```diff
-  const [draft, setDraft] = useState("");
+  const draftRef = useRef("");
+  const handleDraftChange = useCallback((value: string) => {
+    draftRef.current = value;
+  }, []);
```

### #2 — Entry chunk `index-ChcCEb3m.js` is **484.11 kB** (`137.30 kB` gzip) on first load
- **File:** `artifacts/dinar/src/App.tsx:10` & `artifacts/dinar/vite.config.ts:98`
- **Measured:** Chat `/` downloads **963.04 kB raw / 287.58 kB gzip** JS before interactive.
- **Fix (diff):** Split non-critical surfaces (`JassimBird`, `Admin*`, `Connect`, secondary dialogs) out of the entry graph and verify chunk budget in `vite.config.ts`:
```diff
-  build: {
+  build: {
+    chunkSizeWarningLimit: 350,
```
And dynamically import `JassimBird` / heavy surfaces from `Ai.tsx` only when triggered.

### #3 — `index-Uvwbdlqy.css` is **369 kB** single blocking stylesheet
- **File:** `artifacts/dinar/src/pages/AiChat.css` (115.6 kB) + `artifacts/dinar/src/pages/PremiumMaterials.css` (73.2 kB)
- **Measured:** **369 kB** render-blocking CSS in `<head>` of `index.html`.
- **Fix (diff):** Import `PremiumMaterials.css` lazily alongside the premium/store cards that use it rather than globally in the root chat entry.

### #4 — Unthrottled synchronous layout read/write inside `useLayoutEffect` on every streamed token
- **File:** `artifacts/dinar/src/pages/Ai.tsx:865-887`
- **Measured:** Dependency `messages.at(-1)?.body` fires on every token chunk, reading `viewport.scrollHeight`, writing `viewport.scrollTop`, and calling `setShowJumpToBottom` / `setCanScrollUp` synchronously.
- **Fix (diff):** Batch scroll updates into a single `requestAnimationFrame` callback and remove `showJumpToBottom` from the `useLayoutEffect` deps:
```diff
-    if (shouldAutoFollow.current) {
-      viewport.scrollTop = viewport.scrollHeight;
-      setShowJumpToBottom(false);
-    }
-    setCanScrollUp(viewport.scrollTop > 72);
-  }, [messages.length, messages.at(-1)?.body, messages.at(-1)?.blocks.length, streaming, stage, visibleMessages.length, showJumpToBottom]);
+    if (shouldAutoFollow.current) {
+      const raf = requestAnimationFrame(() => {
+        viewport.scrollTop = viewport.scrollHeight;
+        setShowJumpToBottom((prev) => (prev ? false : prev));
+      });
+      return () => cancelAnimationFrame(raf);
+    }
+    setCanScrollUp((prev) => {
+      const next = viewport.scrollTop > 72;
+      return prev === next ? prev : next;
+    });
+  }, [messages.length, messages.at(-1)?.body, messages.at(-1)?.blocks.length, streaming, stage, visibleMessages.length]);
```

### #5 — Re-computing `[...messages].reverse().find(...)` twice on every render
- **File:** `artifacts/dinar/src/pages/Ai.tsx:1907-1914`
- **Measured:** Copies and reverses the full `messages` array **twice** per keystroke and per streamed token.
- **Fix (diff):**
```diff
-  const latestResultMessageId = [...messages]
-    .reverse()
-    .find((item) =>
-      item.blocks.some((block) => block.type === "LISTING_RESULTS"),
-    )?.id;
-  const latestWorkflowMessageId = [...messages]
-    .reverse()
-    .find((item) => item.blocks.some((block) => block.type === "SURFACE"))?.id;
+  const { latestResultMessageId, latestWorkflowMessageId } = useMemo(() => {
+    let resId: string | undefined;
+    let wfId: string | undefined;
+    for (let i = messages.length - 1; i >= 0 && (!resId || !wfId); i--) {
+      const item = messages[i]!;
+      if (!resId && item.blocks.some((b) => b.type === "LISTING_RESULTS")) resId = item.id;
+      if (!wfId && item.blocks.some((b) => b.type === "SURFACE")) wfId = item.id;
+    }
+    return { latestResultMessageId: resId, latestWorkflowMessageId: wfId };
+  }, [messages]);
```

### #6 — `SeriesDrawing` (Recharts) chunk is **422.60 kB** (`113.93 kB` gzip)
- **File:** `dist/public/assets/SeriesDrawing-BaeePwz7.js`
- **Measured:** **422.60 kB raw** solely for line/donut charts in chat answer cards.
- **Fix:** Ensure `SeriesDrawing` stays strictly dynamic-imported and consider replacing simple bar/donut/line answer charts with lightweight SVG primitives (saving ~100 kB gzip when charts open).

### #7 — `vendor-maplibre` is **939.88 kB** (`256.14 kB` gzip) + **68 kB** CSS
- **File:** `artifacts/dinar/vite.config.ts:100` / `DinarMap-B9ieE-zI.js`
- **Measured:** Largest single asset in the entire build (**939.88 kB** raw).
- **Fix:** Verify `DinarMap` is never statically imported from chat cards and keep MapLibre CSS scoped only inside the lazy map route/component.

### #8 — 29 `backdrop-filter` / `animation` / `will-change` rules in `AiChat.css`
- **File:** `artifacts/dinar/src/pages/AiChat.css:977,1138,1220,2833,2919,3100`
- **Measured:** Heavy `backdrop-filter: blur(14px)` (line 2919) and continuous `jassimCircuitPulse` SVG stroke animation (line 2833) running simultaneously with token streaming on mid-range mobile GPUs.
- **Fix (diff):** Cap mobile blur to `8px` and pause continuous SVG pulse while `.is-streaming` is active:
```diff
+@media (max-width: 640px) {
+  .jassim-pulse-path { animation: none; }
+}
```

### #9 — 11 images missing explicit dimensions (CLS risk) + 7 missing `loading="lazy"`
- **Files:** `artifacts/dinar/src/features/ai/surface/primitives.tsx:364`, `artifacts/dinar/src/ui/Media.tsx:98`, `artifacts/dinar/src/features/ai/ChatComposer.tsx:397`, `artifacts/dinar/src/features/ai/JassimBird.tsx:445`
- **Measured:** 11/22 `<img>` tags lack `width`/`height` or aspect/size classes; 7/22 lack `loading="lazy"`.
- **Fix (diff):** Add `loading="lazy" decoding="async"` and explicit `aspect-[...]` or `width`/`height` on every non-hero `<img>`.

### #10 — `handleConversationScroll` calls React `setState` unthrottled on every scroll event
- **File:** `artifacts/dinar/src/pages/Ai.tsx:1887-1905`
- **Measured:** Calls `setShowJumpToBottom` and `setCanScrollUp` synchronously on every pixel scrolled.
- **Fix (diff):** Gate updates to boolean changes only (bail out when unchanged) and throttle geometry reads via `requestAnimationFrame`:
```diff
-    setShowJumpToBottom(decision.showJumpToLatest);
-    setCanScrollUp(current.top > 72);
+    setShowJumpToBottom((prev) =>
+      prev === decision.showJumpToLatest ? prev : decision.showJumpToLatest,
+    );
+    setCanScrollUp((prev) => {
+      const next = current.top > 72;
+      return prev === next ? prev : next;
+    });
```
