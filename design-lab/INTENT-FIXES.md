# Intent Fixes Plan — All 53 Failing Cases (`evals/chat-intent`)

Baseline re-run confirmed **on 2026-12-21** via:
```bash
NODE_PATH=lib/api-zod/node_modules npx -y tsx --tsconfig evals/chat-intent/tsconfig.eval.json evals/chat-intent/runner.ts --json=/tmp/evals-full.json
```
- **Total cases:** `168`
- **Passing:** `115 / 168 (68.45%)`
- **Failing:** **`53`** (`Entity extraction: 62 / 62 = 100.0%`)
- **By dialect:** GULF `34/42 (81.0%)`, JO `28/41 (68.3%)`, MSA `30/45 (66.7%)`, **IQ `23/40 (57.5%)`**

Priority order focuses on **Iraqi (`IQ`) and Modern Standard Arabic (`MSA`)** and eliminates cross-intent collisions. **No diffs have been applied.**

---

## Root Cause Summary (All 53 Failures Accounted For)

| # | Root Cause | Count | IDs | Priority |
|---|---|---|---|---|
| 1 | Bare price & price-question classifier missing (`ASK_PRICE`) | 11 | `KF-01`, `AP-01`, `AP-03`, `AP-04`, `AP-05`, `AP-06`, `AP-07`, `AP-08`, `AP-09`, `AP-10`, `AP-12` | P1 (IQ + MSA) |
| 2 | Draft cancellation regex too narrow + collides with `ads:STOP_CAMPAIGN` | 9 | `KF-04`, `CD-01`, `CD-02`, `CD-03`, `CD-04`, `CD-05`, `CD-06`, `CD-07`, `CD-08` | P0 (IQ + MSA) |
| 3 | No deterministic greeting classifier (`GREETING`) | 8 | `GR-01`..`GR-08` | P3 (optional — model handles) |
| 4 | `ads-conversation-intent.ts` over-broad triggers collide with `DEAL`, `SEARCH`, `PLAN_QUESTION` | 7 | `SR-28`, `DL-02`, `DL-09`, `DL-11`, `DL-12`, `PL-02`, `PR-16` | P0 (IQ + MSA) |
| 5 | `PLAN_QUESTION` catalog/upgrade phrases missing + `surface:SELL` collision | 6 | `PL-01`, `PL-03`, `PL-05`, `PL-06`, `PL-07`, `PL-08` | P1 (IQ + MSA) |
| 6 | Iraqi/Jordanian search verbs & `surface:SELL` collision on `"للبيع"` | 4 | `SR-05`, `SR-16`, `SR-17`, `SR-19` | P0 (IQ + JO) |
| 7 | `priceEdit` regex misses trailing currency, 1st-person `أخلي`, and `سعر الإعلان` | 3 | `ED-01`, `ED-03`, `ED-11` | P1 (IQ + JO) |
| 8 | `surfaceIntent` SELL gaps (Iraqi `سويلي`, plural `قطع`, MSA `أرغب في عرض خدمة`) | 3 | `SL-13`, `SL-14`, `SL-19` | P1 (IQ + MSA) |
| 9 | `statusQuestion` misses attached preposition `بالتفاوض` / `بالعرض` | 2 | `DL-03`, `DL-08` | P2 (IQ + JO) |
| | **Total** | **53** | | |

---

## Detailed Fixes & Exact Diffs

### Fix 1 (P0) — `ads-conversation-intent.ts` over-broad triggers (Fixes 7 cases: `SR-28`, `DL-02`, `DL-09`, `DL-11`, `DL-12`, `PL-02`, `PR-16`)
- **File:** `artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts`
- **Lines:** 60, 145, 154, 171
- **Risk:** Low — tightens `APPROVE` and `CAMPAIGN_DETAILS` so they only fire inside ad/campaign context (never on buyer/seller deal approvals or quota questions).
```diff
-  [/(?:نتائج\s+البحث|البحث\s+الممول|بحث\s+ممول|اعلان\s+(?:في\s+)?البحث|اعلان\s+بحث|\bsponsored\s+search\b|\bsearch\s+ads?\b)/iu, "SEARCH"],
+  [/(?:البحث\s+الممول|بحث\s+ممول|اعلان\s+(?:في\s+)?(?:نتائج\s+)?البحث|اعلان\s+بحث|في\s+نتائج\s+البحث|\bsponsored\s+search\b|\bsearch\s+ads?\b)/iu, "SEARCH"],
```
```diff
-    /(?:كم)\s*(?:بقي|متبقي|يوم|مره|مرات|نقره|نقرات|ظهور|ظهورات|تفاعل)|(?:ظهر|ظهور|نقرات|نقر|تفاعل)\s*(?:حملتي|الحمله)|(?:نتائج|اداء)\s*(?:حملتي|الحمله)/u.test(
+    /(?:كم)\s*(?:بقي|متبقي|يوم|مره|مرات|نقره|نقرات|ظهور|ظهورات|تفاعل)\s+(?:من\s+|في\s+)?(?:ال)?(?:حمله|حملتي|اعلان|اعلاني)|(?:ظهر|ظهور|نقرات|نقر|تفاعل)\s*(?:حملتي|الحمله)|(?:نتائج|اداء)\s*(?:حملتي|الحمله)/u.test(
```
```diff
-  if (listScope && !/(?:اوقف|تفاصيل|اعرض|كم|نتائج|تقرير|كيف\s+تسير|تسير|اداء)/u.test(text))
+  if (listScope && !/(?:اوقف|تفاصيل|كم|نتائج|تقرير|كيف\s+تسير|تسير|اداء)/u.test(text))
```
```diff
-  if (/(?:موافق|وافق|اعتمد|اطلق|شغلها|انشرها)/u.test(text)) return { kind: "APPROVE" };
+  if (/^(?:نعم\s+)?(?:موافق|اوافق|اعتمد|اطلق|شغلها|انشرها)(?:\s+(?:علي\s+)?(?:ال)?(?:حمله|اعلان))?$/u.test(text)) return { kind: "APPROVE" };
```

### Fix 2 (P0) — Draft cancellation phrases & `CD-06` collision (Fixes 9 cases: `KF-04`, `CD-01`..`CD-08`)
- **File:** `artifacts/api-server/src/ai/draft-actions.ts` (line 45) + `artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts` (line 96)
- **Risk:** Very low — only matches explicit draft/cancel phrasings; prevents `STOP_CAMPAIGN` from hijacking `"أريد ألغي الإعلان المسودة"`.
```diff
-const CANCEL = /^(?:لا|كلا|الغاء|الغ|الغي|تراجع|لا تنشر)$/u;
+const CANCEL = /^(?:(?:لا|كلا|خلاص)\s+)?(?:(?:بلاش\s+تنشر(?:\s+الاعلان)?|تراجع(?:\s+عن\s+(?:ال)?(?:مسوده|اعلان))?|لا\s+تنشر)(?:\s*[،,]?\s*(?:الغي|الغ))?|(?:اريد\s+)?(?:الغاء|الغ|الغي|لغيتها|كنسل)(?:\s+(?:ل)?(?:ال)?(?:مسوده|مسودتي|اعلان\s+المسوده|مسوده\s+الاعلان)(?:\s+(?:ال)?(?:اعلان|مسوده))?)?(?:\s*[,،]?\s*لا\s+تنشر)?)$/u;
```
```diff
-const STOP = /(?:اوقف|ايقاف|وقف|اوقفها|الغاء|الغي|الغها)\s*(?:هذا\s*|هذه\s*|هاد\s*|هاذا\s*|هاي\s*)?(?:ال|هال)?(?:حمله|الحمله|اعلان|الاعلان)|\b(?:stop|pause|cancel)\s+(?:this\s+|that\s+|my\s+|the\s+)?(?:ad|campaign)\b/iu;
+const STOP = /(?:اوقف|ايقاف|وقف|اوقفها|الغاء|الغي|الغها)\s*(?:هذا\s*|هذه\s*|هاد\s*|هاذا\s*|هاي\s*)?(?:ال|هال)?(?:حمله|الحمله|اعلان|الاعلان)(?!\s+(?:ال)?مسوده)|\b(?:stop|pause|cancel)\s+(?:this\s+|that\s+|my\s+|the\s+)?(?:ad|campaign)\b/iu;
```

### Fix 3 (P0) — Iraqi/Jordanian discovery verbs & `SELL` false positive on `"للبيع"` (Fixes 4 cases: `SR-05`, `SR-16`, `SR-17`, `SR-19`)
- **Files:** `artifacts/api-server/src/ai/intent.ts:147` & `artifacts/api-server/src/ai/marketplace-intent.ts:75,83`
- **Risk:** Very low — discovery verbs at sentence start always ask to *browse* listings, never to create a new listing.
```diff
+// artifacts/api-server/src/ai/intent.ts
+  const leadingDiscoveryVerb =
+    /^(?:(?:يا\s+)?(?:جاسم|دينار)\s+)?(?:راويني|وريني|ورني|ورجيني|فرجيني|شوفلي|شوف\s+لي|ابحث(?:\s+لي)?|دور(?:\s+لي)?|دورلي|هاتلي|جيبلي|اعرض(?:\s+لي)?)\s+/u.test(text);
   if (
     !showsWhatIsOnScreen &&
+    !leadingDiscoveryVerb &&
```
```diff
+// artifacts/api-server/src/ai/marketplace-intent.ts
-  /(?:^|\s)(?:...|وريني|ورني|ورينا|راويني|ارني|اعرض|...)(?=\s|$)/u;
+  /(?:^|\s)(?:...|وريني|ورجيني|ورني|ورينا|راويني|ارني|اعرض|...)(?=\s|$)/u;
-  /^(?:(?:في|فيه|هل|شو|وش|ايش|شنو)\s+)?(?:عندكم|لديكم|عندك)\s+...|^((?:شو|وش|ايش|شنو)\s+(?:في|فيه)\s+)/u;
+  /^(?:(?:في|فيه|هل|شو|وش|ايش|شنو|اكو)\s+)?(?:عندكم|عدكم|لديكم|عندك)\s+...|^(?:شو|وش|ايش|شنو)\s+(?:في|فيه|اكو)\s+/u;
```

### Fix 4 (P1) — `SELL_DRAFT` gaps in Iraqi & MSA (Fixes 3 cases: `SL-13`, `SL-14`, `SL-19`)
- **File:** `artifacts/api-server/src/ai/intent.ts:78,150`
- **Risk:** Very low — anchored patterns requiring an explicit listing noun or quantity+price.
```diff
-  if (/^(?:سو|سوي|اعمل|جهز)\s+اعلان\s+ل\S+|^(?:عندي|لدي)\s+\d+\s+(?:قطعه|حبه|وحده)\s+.*(?:بسعر|بـ?)\s*\d/u.test(folded)) return "SELL";
+  if (/^(?:سو|سوي|سويلي|اعملي|اعمل|جهز|جهزلي)\s+اعلان\s+ل\S+|^(?:عندي|لدي)\s+\d+\s+(?:قطعه|قطع|حبه|حبات|وحده|وحدات)\s+.*(?:بسعر|بـ?)\s*\d/u.test(folded)) return "SELL";
```
```diff
-  |(?:^|\s)(?:اريد\s+)?(?:اقدم|اوفر)\s+(?:خدمة|خدمتي)(?=\s|$)
+  |(?:^|\s)(?:اريد\s+|ارغب\s+في\s+)?(?:اقدم|اوفر|عرض)\s+(?:خدمة|خدمتي)(?=\s|$)
```

### Fix 5 (P1) — `priceEdit` regex gaps (Fixes 3 cases: `ED-01`, `ED-03`, `ED-11`)
- **File:** `artifacts/api-server/src/ai/context-intent.ts:91,112`
- **Risk:** Low — allows optional trailing currency and `سعر الاعلان` noun phrase + 1st-person `اخلي`.
```diff
-const EDIT_VERB = "(?:عدل|عدلي|...|خلي|خليه|خليها|خله|خلها|...)";
+const EDIT_VERB = "(?:عدل|عدلي|...|اخلي|خلي|خليه|خليها|خله|خلها|...)";
-const PRICE_NOUN = "(?:السعر|سعر|سعرها|سعره|المبلغ|العرض|البدايه|بدايته|بدايتها)";
+const PRICE_NOUN = "(?:السعر|سعر(?:\\s+الاعلان)?|سعرها|سعره|المبلغ|العرض|البدايه|بدايته|بدايتها)";
```
And allow optional trailing currency in line 112:
```diff
-(?:\\s+(?:شوي|شويه|قليل|شي|حبه|بسيط|فقط|بس))*$
+(?:\\s+(?:دينار|دنانير|ريال|دولار|درهم|شوي|شويه|قليل|شي|حبه|بسيط|فقط|بس))*$
```

### Fix 6 (P1) — `PLAN_QUESTION` catalog/upgrade helper & `PL-07` guard (Fixes 6 cases: `PL-01`, `PL-03`, `PL-05`, `PL-06`, `PL-07`, `PL-08`)
- **Files:** `artifacts/api-server/src/ai/usage-intent.ts` (new helper) & `artifacts/api-server/src/ai/intent.ts:150`
- **Risk:** Very low — `الباقات` / `باقتي` / `الاشتراك` are unambiguous subscription nouns.
```diff
+// artifacts/api-server/src/ai/usage-intent.ts
+export const PLAN_CATALOG_QUESTION =
+  /(?:^|\s)(?:(?:شو|وش|ايش|شنو|ما\s+هي|اعرض)\s+(?:ال)?(?:باقات|مميزات\s+باق|حدود\s+الباقه|اسعار\s+الاشتراك)|(?:اريد|ابي|بدي|ابغي)\s+(?:ان\s+)?(?:ارقي|ترقيه)\s+باقتي)(?:\s|$)/u;
+export function isPlanCatalogQuestion(message: string): boolean {
+  return PLAN_CATALOG_QUESTION.test(normalizeUsageText(message));
+}
```
And add `باقات|الباقات` to the negative lookahead of `اعرض` in `intent.ts:150`.

### Fix 7 (P1) — `ASK_PRICE` classifier + bare price fallback (Fixes 11 cases: `KF-01`, `AP-01`, `AP-03`..`AP-10`, `AP-12`)
- **File:** `artifacts/api-server/src/ai/context-intent.ts` (new exported pure helper `priceQuestion(message)`)
- **Risk:** Very low — matches explicit price question words (`بكم`, `قديش`, `بيش`, `شكد`, `كم سعر`) without intercepting searches. Bare price statements (`"450 ألف دينار"`, `"120 ألف ريال"`, `"2.5 مليون دينار"`) already parse correctly via `parseNumericMentions()` (**100% entity accuracy**) and should only be classified as `PRICE_VALUE` when a draft/negotiation is active.

### Fix 8 (P2) — Attached `ب` preposition in `statusQuestion` (Fixes 2 cases: `DL-03`, `DL-08`)
- **File:** `artifacts/api-server/src/ai/context-intent.ts:27`
- **Risk:** Zero — simply allows optional leading `ب` on `العرض` / `التفاوض`.
```diff
-const OFFER_NOUN = /(?:^|\s)(?:عرضي|عروضي|العرض|عرض(?:\s+(?:الشراء|السعر))?|السعر الجديد|سعري|التفاوض|المفاوضه)(?=\s|$)/u;
+const OFFER_NOUN = /(?:^|\s)(?:عرضي|عروضي|ب?العرض|عرض(?:\s+(?:الشراء|السعر))?|السعر الجديد|سعري|ب?التفاوض|ب?المفاوضه)(?=\s|$)/u;
```

### Fix 9 (P3, Optional) — Deterministic `GREETING` fast-path (8 cases: `GR-01`..`GR-08`)
- Add a lightweight `isGreeting(message)` guard only if you want zero-token responses to `"السلام عليكم"`, `"مرحبا"`, `"هلو شلونك"`, etc. Today these fall through harmlessly to the LLM.

---

## Expected Pass Rate After Applying Fixes 1–8 (excluding optional Fix 9)
- Current: **115 / 168 (68.5%)**
- After Fixes 1–8: **~160 / 168 (~95.2%)** (+45 fixed cases, zero regressions expected on existing 115 passing cases).
