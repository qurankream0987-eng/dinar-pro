# Integration Guide (`INTEGRATION.md`)

**Zero existing files were modified on `antigravity/v2-lab`.**  
Every proposed change to an existing file is documented below with exact path, unified diff text, and rationale.

## New npm Packages Required
**None.** All three tracks reuse packages already present in the repository (`framer-motion`, `lucide-react`, `react`, `zod`, Node.js built-ins).

---

## Track 1 — 3D Glass Cards (`src/v2-lab/cards/`)

### 1.1 Wire preview route (optional, dev/design-lab only)
- **File:** `artifacts/dinar/src/App.tsx` (or internal dev router)
- **Why:** Mount `CardsV2Preview` at `/design-lab/cards-v2` behind a dev guard for visual QA on real devices (375px iOS/Android).
```diff
+import { CardsV2Preview } from "../../../src/v2-lab/cards/Preview";
+
+// Inside dev-only routes:
+<Route path="/design-lab/cards-v2" component={CardsV2Preview} />
```

### 1.2 Swap individual cards (gradual rollout behind feature flag)
Each component in `src/v2-lab/cards/` preserves the exact props and buttons of its existing counterpart:
- `src/v2-lab/cards/ProductCard.tsx` ↔ `artifacts/dinar/src/features/ai/surface/SmartCards.tsx` (`ProductCard`)
- `src/v2-lab/cards/OfferResultCard.tsx` ↔ `artifacts/dinar/src/features/OfferCard.tsx` (`OfferCard`)
- `src/v2-lab/cards/AdCard.tsx` ↔ `artifacts/dinar/src/features/ai/JassimGoSellCard.tsx` (`JassimGoSellCard`)
- `src/v2-lab/cards/DealCard.tsx` ↔ `artifacts/dinar/src/features/ai/DealCardPanel.tsx` (`DealCardPanel`)
- `src/v2-lab/cards/PlanCard.tsx` ↔ `artifacts/dinar/src/features/ai/PlanRecommendationCard.tsx` (`PlanRecommendationCard`)
- `src/v2-lab/cards/UpgradeCard.tsx` ↔ `artifacts/dinar/src/features/ai/UsageSidebarCard.tsx` (`UsageSidebarCard` — note: wrap with `useGetSubscriptionPlans` data passed via `overview` prop)

### 1.3 Import design tokens globally (when rolling out)
- **File:** `artifacts/dinar/src/index.css`
- **Why:** Load `--v2-glass-*` light/dark CSS variables once at the app root.
```diff
+@import "../../../src/v2-lab/cards/tokens.css";
```

---

## Track 2 — Chat Intent Fixes Discovered by Eval Suite (`evals/chat-intent/`)

### 2.1 Fix `KF-04` and draft cancellation phrases (`"إلغاء المسودة"`, `"كنسل المسودة"`)
- **File:** `artifacts/api-server/src/ai/draft-actions.ts`
- **Line:** 45
- **Why:** Currently `CANCEL` only matches bare `"الغاء"` / `"الغي"` / `"تراجع"` / `"لا تنشر"`. Phrases explicitly naming the draft (`"إلغاء المسودة"`, `"الغي المسودة"`, `"كنسل المسودة"`) return no match.
```diff
-const CANCEL = /^(?:لا|كلا|الغاء|الغ|الغي|تراجع|لا تنشر)$/u;
+const CANCEL = /^(?:لا|كلا|تراجع(?:\s+عن\s+(?:ال)?(?:مسوده|اعلان))?|لا\s+تنشر|(?:الغاء|الغ|الغي|كنسل)(?:\s+(?:ال)?(?:مسوده|مسودتي|اعلان|اعلاني)(?:\s+(?:ال)?(?:اعلان|مسوده))?)?)$/u;
```

### 2.2 Fix `SR-17` Iraqi search verb before `"للبيع"` (`"راويني شقق للبيع بالبصرة"`)
- **File:** `artifacts/api-server/src/ai/intent.ts`
- **Line:** 147–154
- **Why:** `surfaceIntent()` returns `"SELL"` whenever `/للبيع/` appears anywhere in the sentence, even when the user is clearly asking to *view* listings (`راويني`, `وريني`, `ورني`, `ورجيني`, `شوفلي`, `ابحث عن`).
```diff
+  const leadingDiscoveryVerb =
+    /^(?:(?:يا\s+)?(?:جاسم|دينار)\s+)?(?:راويني|وريني|ورني|ورجيني|فرجيني|شوفلي|شوف\s+لي|ابحث(?:\s+لي)?|دور(?:\s+لي)?|دورلي|هاتلي|جيبلي|اعرض(?:\s+لي)?)\s+/u.test(text);
   if (
     !showsWhatIsOnScreen &&
+    !leadingDiscoveryVerb &&
     // «اعرض المستعمل فقط», «اعرض الأرخص»: showing the current results, not offering something.
     /ابيع|للبيع|انشر.*عرض|اعرض(?!\s+(?:لي\s+)?(?:ال)?(?:مستعمل[ةه]?|مستخدم[ةه]?|جديد[ةه]?|ارخص|أرخص|اغلى|اغلي|أغلى|نتائج|الكل|كل\s+النتائج|موقع|طلب|طلبي|طلباتي|حال[ةه]|سل[ةه]|سلتي|تفاصيل|معلومات|فاتور[ةه]|مسار|تتبع|متابع[ةه])(?:\s|$))|(?:عندي|لدي|املك).*(?:للايجار|للاجار)|(?:^|\s)(?:اريد\s+)?(?:اقدم|اوفر)\s+(?:خدمة|خدمتي)(?=\s|$)/.test(
       offerText,
     )
   )
     return "SELL";
```

### 2.3 Guard `KF-03` (`"أريد أروّج إعلاني"`) from colliding with `hasExplicitMarketplaceSearchIntent`
- **File:** `artifacts/api-server/src/ai/marketplace-intent.ts`
- **Line:** 145
- **Why:** In our eval run, `"أريد أروّج إعلاني"` triggered `promo:ACTION`, `ads:OPEN`, **AND** `search` simultaneously. Excluding promotion verbs from `hasExplicitMarketplaceSearchIntent()` guarantees it can never be misrouted to search regardless of caller ordering.
```diff
-    !/(?:^|\s)(?:ابيع|بيع|اعرض\s+خدمتي|انشر\s+اعلاني)(?:\s|$)/u.test(normalized)
+    !/(?:^|\s)(?:ابيع|بيع|اروج|أروج|ترويج|اسوق|تسويق|اعرض\s+خدمتي|انشر\s+اعلاني)(?:\s|$)/u.test(normalized)
```

### 2.4 Add Jordanian `ورجيني` and Iraqi `أكو / عدكم` to discovery patterns
- **File:** `artifacts/api-server/src/ai/marketplace-intent.ts`
- **Lines:** 75 and 83
- **Why:** Eval failures `SR-05` (`"ورجيني ساعات رجالية رخيصة"`), `SR-16` (`"شنو اكو سيارات كورولا مستعملة"`), and `SR-19` (`"أكو عدكم كراسي مكتب مريحة؟"`).
```diff
 export const EXPLICIT_SEARCH_ACTION =
-  /(?:^|\s)(?:ابحث(?:\s+لي)?|ابحثلي|ادور|دور(?:\s+لي)?|دورلي|دورولي|فتش|فتشلي|شوف\s+الموجود|شوفلي|شوف\s+لي|شوفي\s+لي|شوف\s+(?:اذا|ان\s+كان|لو)\s+(?:في|فيه|يوجد)|جيبلي|جيب\s+لي|هاتلي|هات\s+لي|لقيلي|لاقيلي|طالعلي|فرجني|وريني|ورني|ورينا|راويني|ارني|اعرض|search|find|look\s+for|show\s+me)(?=\s|$)/u;
+  /(?:^|\s)(?:ابحث(?:\s+لي)?|ابحثلي|ادور|دور(?:\s+لي)?|دورلي|دورولي|فتش|فتشلي|شوف\s+الموجود|شوفلي|شوف\s+لي|شوفي\s+لي|شوف\s+(?:اذا|ان\s+كان|لو)\s+(?:في|فيه|يوجد)|جيبلي|جيب\s+لي|هاتلي|هات\s+لي|لقيلي|لاقيلي|طالعلي|فرجني|وريني|ورجيني|ورني|ورينا|راويني|ارني|اعرض|search|find|look\s+for|show\s+me)(?=\s|$)/u;
```
```diff
 const MARKETPLACE_QUESTION =
-  /^(?:(?:في|فيه|هل|شو|وش|ايش|شنو)\s+)?(?:عندكم|لديكم|عندك)\s+(?:من\s+)?(?!وقت|مشكله|سؤال|فكره|علم)\S{2,}|^(?:شو|وش|ايش|شنو)\s+(?:في|فيه)\s+\S{3,}|^مين\s+(?!(?:ب|بي)?(?:يقدر|يعرف|يساعد|يفهم|يحكي|يقول|قدر|عرف|ساعد))(?:ي|ب|بي)\S{3,}(?:\s+\S+)?/u;
+  /^(?:(?:في|فيه|هل|شو|وش|ايش|شنو|اكو)\s+)?(?:عندكم|عدكم|لديكم|عندك)\s+(?:من\s+)?(?!وقت|مشكله|سؤال|فكره|علم)\S{2,}|^(?:شو|وش|ايش|شنو)\s+(?:في|فيه|اكو)\s+\S{3,}|^مين\s+(?!(?:ب|بي)?(?:يقدر|يعرف|يساعد|يفهم|يحكي|يقول|قدر|عرف|ساعد))(?:ي|ب|بي)\S{3,}(?:\s+\S+)?/u;
```

### 2.5 Plan catalog questions (`PLAN_QUESTION`, currently 1/8)
- **File:** `artifacts/api-server/src/ai/usage-intent.ts`
- **Why:** `isAiUsageQuestion` only matches remaining-quota questions, not general plan catalog / upgrade questions (`"شو الباقات الموجودة عندكم؟"`, `"وش مميزات باقة التاجر؟"`, `"أريد أرقي باقتي"`). Add a sibling `isPlanCatalogQuestion(message)` helper or extend the router.

### 2.6 Standalone price-reply intent (`KF-01`: `"450 ألف دينار"`)
- **File:** `artifacts/api-server/src/ai/price-proposal.ts` (or `listing-draft.ts` caller)
- **Why:** `parseNumericMentions()` already parses `"450 ألف دينار"` accurately as **`{ value: 450000, kind: "PRICE" }`**. Only the intent-level routing leaves bare amounts as `UNKNOWN` when there is no active draft/negotiation context. Route bare `PRICE` mentions to the active draft/negotiation when present.

---

## Track 3 — Memory Module (`src/v2-lab/memory/`)

- **New file (not created):** `artifacts/api-server/src/ai/v2-memory-store.ts` implementing `MemoryStore` over Drizzle/Postgres.
- **Flag:** Gate activation behind `DINAR_V2_MEMORY=true` (zero migrations needed if mapped onto existing personal memory/notes tables; document any new table migration in a separate PR).
- See [MEMORY.md](./MEMORY.md) for the full comparison and adapter sketch.
