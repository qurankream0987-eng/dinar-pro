# التقرير النهائي للتدقيق والإصلاح والتسليم لمراجعة Claude — Jassim Ads & Jassim Connect & Jassim Bird

- **المستودع:** `qurankream0987-eng/dinar-pro`
- **نقطة الأساس (Base Branch & Commit):** `claude/jassim-ads-phase1-integration` @ `344217ab0f48f34a6563a8fc4fdea36a92603690` (PR `#193`)
- **فرع التسليم (Audit Branch):** `claude/jassimai-ads-connect-bird-audit`
- **Pull Request المراجعة:** PR `#194` موجَّه إلى `claude/jassim-ads-phase1-integration` (**للمراجعة المستقلة من Claude فقط — ممنوع الدمج قبل مراجعة Claude وموافقة صاحب المشروع الصريحة**)
- **حالة Railway Acceptance:** **قراءة فقط 100% (`READ-ONLY`)** — لم يُلمس أي متغير بيئة، أو سر، أو نشر، أو قاعدة بيانات، أو سجل في بيئة `acceptance` (`jassimai-acceptance-app`). جميع الاختبارات نُفِّذت حصريًا على قاعدة PostgreSQL 16.6 محلية معزولة ومؤقتة (`127.0.0.1:55432`) مع حارس الشبكة (`outbound=0`).

---

## 1. ملخص تنفيذي وحصيلة الاختبارات (Baseline vs Post-Fix)

| محور الفحص | خط الأساس (`344217ab`) | بعد الإصلاحات (الفرع الحالي) | الدليل والحالة |
|---|---|---|---|
| **فحص الأنواع (`tsc --build`, `api-server`, `dinar`)** | `0 errors` | **`TSC_API=0`, `TSC_WEB=0`** (بعد إصلاح نوع `VERIFY.result` في `jassim-bird-turn.ts` و`useRef` في `JassimBird.tsx`) | `VERIFIED` |
| **اختبارات الوحدات النقية (`9` ملفات Unit)** | `104/104 PASS` | `104/104 PASS` | `VERIFIED` |
| **حزم DB + HTTP/API لـ Jassim Ads** | `10/10` حزم (`103/103 PASS`) | **`11/11` حزمة (`108/108 PASS`, `outbound=0`)** | يشمل `ads-go-sell.test` (`6/6`) + `jassim-ads-audit-fixes.test` (`5/5`) — `VERIFIED` |
| **حزم DB + HTTP/API لـ Jassim Connect** | `8/8` حزم (`41/41 PASS`) | **`9/9` حزم (`44/44 PASS`, `outbound=0`)** | يشمل `connect-audit-fixes.test` (`3/3`) — `VERIFIED` |
| **حزم DB + HTTP/API لـ Jassim Bird** | `7/7` حزم (`71/71 PASS`) | **`8/8` حزم (`74/74 PASS`, `outbound=0`)** | يشمل `jassim-bird-audit-fixes.test` (`3/3`) — `VERIFIED` |
| **إجمالي اختبارات DB + HTTP/API** | `25/25` حزمة (`215/215`) | **`28/28` حزمة (`226/226 PASS`, `0 fail`, `outbound=0`)** | `VERIFIED` |
| **المتصفح الفعلي E2E — Jassim Connect** | `13/13` فحصًا (`320/390/1280px`) | **`13/13 PASS` (`exit=0`, `outbound=0`, `320/390/1280px` RTL, `pageErrors=[]`, `consoleErrors=[]`, `externalRequests=[]`)** | **`VERIFIED IN REAL BROWSER`** |
| **المتصفح الفعلي E2E — Jassim Bird** | `FAIL` عند الفحص #69 (`jassim-bird-save-pass` على Windows Edge) | **`88/88 PASS` (`exit=0`, `outbound=0`, `pageErrors=[]`, `consoleErrors=[]`, `externalRequests=[]`)** متضمنًا تنزيل `jassim-bird-K7E04-48WCP.png` ومسار التاجر والتحقق والاسترداد والمسودة | **`VERIFIED IN REAL BROWSER`** |
| **المتصفح الفعلي E2E — واجهات Jassim Ads الجديدة** | الاختبار القديم فشل لانتظار `commercial-surface` الملغى | **`14/14 PASS` (`exit=0`, `outbound=0`, `320/390/1280px` RTL, `pageErrors=[]`, `consoleErrors=[]`, `externalRequests=[]`)** بعد إصلاح خطأ HTTP 400 في `GET /admin/markets/:marketId/promotion-products` | **`VERIFIED IN REAL BROWSER`** |
| **كاميرا هاتف حقيقي لمسح QR في Jassim Bird** | غير متاح | لا يوجد هاتف فعلي متصل ببيئة الفحص | **`BLOCKED`** (مسجل صراحةً وفق تعليمات القبول) |

---

## 2. الالتزام بالقرارات المرجعية المعتمدة (Owner Decisions Respected)

تم الحفاظ الكامل على جميع قرارات Acceptance دون أي تغيير أو إضعاف:
1. **صرف العملات الأجنبية في Jassim Bird (Phase C):** بقاء `bird-fx.ts` وجدول `birdExchangeRates` وتثبيت السعر 30 دقيقة ورفض `NO_RATE` فقط.
2. **تسعير Jassim Bird:** 5 دنانير حتى 72 ساعة، +1 دينار لكل يوم إضافي كامل، +1 دينار لكل ساعة إضافية (مع تقريب جزء الساعة ودمج 24 ساعة في يوم).
3. **تصميم Jassim Bird:** بقاء `JassimBirdStrip` كشريط علوي متحرك فوق المحادثة و`BirdSurface` داخل `PromotionSurface`.
4. **الفاصل الزمني 3 ساعات للطائر:** بقاء الفاصل الزمني التلقائي للمستخدمين المسجلين (بمن فيهم المشتركون) مع استثناء الطلب اليدوي («أريد حملة جاسم الطائر») وعدم تغيير إعدادات الزوار.
5. **زيادة الميزانية:** بقاء `raiseCampaignBudgetFromWallet` مقصورة على حملات `CPC` فقط.
6. **صلاحيات موظف المتجر في Bird:** بقاء `business.bird.redeem` و`business.bird.stats` للإجماليات فقط دون كشف الميزانية أو هويات/أرقام الفائزين.
7. **«جاسم روح بيع لي» (`Go Sell`):** بقاء الطلبات المجمعة المحترمة لعتبة الخصوصية (`DEMAND_PRIVACY_THRESHOLD`) وحملات `DEMAND_CAPTURE` الثابتة (7/10/20/30 يومًا بـ 4/5/9/13 دينارًا).
8. **بنية البطاقات:** البناء على `PromotionSurface` و`ai_result_sets` وعدم إنشاء محرك موازٍ.
9. **عدم إضافة استئناف لحملات المتاجر أو جدولة مستقبلية.**
10. **Jassim Connect Manual Link:** بقاء القرار المعتمد بوصول الرابط في المحادثة دون لوحة تحكم للطلبات اليدوية.
11. **إخفاء بطاقات `workflows` في واجهة Connect (`connect-visibility.ts`).**

---

## 3. المهمة 1 — حالة Jassim Ads بجميع أنواعه والإصلاحات المنفذة (`11/11` حزم ناجحة)

| النوع / المكون | الحالة قبل العمل | الأخطاء والنواقص المكتشفة | الإصلاح المنفذ | حالة التحقق |
|---|---|---|---|---|
| **Hero (`HERO_BANNER` / `HERO`)** | منفذ خلفيًا، غير مركب في صفحة المحادثة | `<HeroSponsored />` غير مركب في `Ai.tsx`؛ `displayPlacementEngagement` يفتقد فحص `isServingCampaign` ويقبل نقرات المعلن نفسه ويسجل النقرات المرفوضة بـ IVT في الإسناد | تركيب `<HeroSponsored />` أعلى حاوية تمرير المحادثة النشطة فقط (مع إبقاء شاشة البداية الفارغة بلا إعلانات وفق قرار 2026-12-13) + إصلاح بوابات `displayPlacementEngagement` | `VERIFIED` (DB/HTTP `ADS-FIX-02`) |
| **Sidebar (`SIDEBAR_AD` / `SIDEBAR`)** | مركب ويعمل على سطح المكتب | ثغرة بوابات النقرات وسباق التزامن في `recordAdClick` | قفل استشاري ذري `pg_advisory_xact_lock` داخل معاملة `recordAdClick` + بوابة `verdict.qualified` قبل `recordAttributionEvent` | `VERIFIED` (`ADS-FIX-02` Burst 5 clicks) |
| **Promoted Strip (`TOP_BAR`)** | مركب ويعمل (`<PromotedStrip />`) | نفس ثغرة بوابات النقرات والتزامن | أُصلحت في `welcome-ads.ts` و`ad-click-store.ts` | `VERIFIED` |
| **Product Boost (`PRODUCT_BOOST`)** | يعمل في البحث والتوصيات | مفتاح إخفاء `PRODUCT_BOOST` في تفضيلات المشاهد لم يكن يُفلتر نتائج `PRODUCT_BOOST` عند بقاء `SPONSORED_SEARCH` / `SPONSORED_RECOMMENDATION` مفعّلين؛ وكان يمر في `displayPlacementEngagement` | فلترة تفضيلات المشاهد لكل موضع إعلاني في `marketplace-listings.ts` و`recommendations.ts` واستبعاده من `displayPlacementEngagement` | `VERIFIED` (`ADS-FIX-04` + `AU-06` + `AU-09`) |
| **Sponsored Search (`SPONSORED_SEARCH`)** | يعمل (CPC + Catalog) | سباق التزامن في `recordAdClick` وملح التجزئة الافتراضي في الإنتاج | قفل المعاملة وإلغاء fallback الملح الثابت في الإنتاج في `ad-click-store.ts` | `VERIFIED` |
| **Contextual Card (`SPONSORED_RECOMMENDATION`)** | يعمل في المحادثة | سباق التزامن في `recordAdClick` | أُصلح في `ad-click-store.ts` | `VERIFIED` |
| **Welcome Sponsored (`WELCOME`)** | معطل افتراضيًا بقرار المالك، يعمل خلف العلم | غياب `sponsoredToken` موقع من `WelcomeCard` ورفض `recordTokenEvent` لـ `pl="WELCOME"` | إصدار `sponsoredToken` موقع في `welcome-ads.ts`، ربط نقرة `WelcomeSponsored.tsx` بـ `/commercial/attribution`، وقبول `WELCOME -> SPONSORED_RECOMMENDATION` مع `recordedPlacement: "WELCOME"` في `promotion-attribution.ts` | `VERIFIED` (`ADS-FIX-05`) |
| **«جاسم روح بيع لي» (`DEMAND_CAPTURE` / `ADS_GO_SELL`)** | المحرك الخلفي يعمل (`ads-go-sell.ts`) | دورة `ADS_GO_SELL` ترجع نصًا فقط بلا بطاقة وبلا حفظ في `ai_result_sets`، وحذف `adsCard` عبر `GetAiConversationResponse.parse` عند تحديث المحادثة | حفظ وإرجاع بطاقة `ADS_GO_SELL` في `ai_result_sets`، عرضها في `PromotionSurface.tsx` دون ادعاء ضمان البيع، وتوسيع `openapi.yaml` و`api-zod` لدعم `adsCard` | `VERIFIED` (`ads-go-sell.test` 6/6 + `ADS-FIX-05`) |
| **Store Boost / Featured Store / Category Sponsorship / Seasonal** | الخلفية ورفوف المحادثة تعمل | نقص `PLACEMENT_WHERE` في التقارير، غياب الأنواع الستة من `AdminAdPlacements.tsx`، وإسقاط بطاقة `ADS_SHELF` في الواجهة | استكمال `PLACEMENT_WHERE`، دعم الأنواع الستة في `AdminAdPlacements.tsx`، وعرض بطاقة `ADS_SHELF` في `PromotionSurface.tsx` | `VERIFIED` (`ADS-FIX-01` + `jassim-ads-season-category.test` 8/8) |
| **تفضيلات الإعلانات (`ADS_PREFERENCES`)** | الخلفية تعمل جزئيًا | نقص 5 مواضع من `parsePreferenceCommand`، عكس المواضع الإضافية (`JASSIM_BIRD`) في `placementAllowedForViewer`، عدم رسم البطاقة في الواجهة وعدم تحديثها حيًا عند إعادة فتح المحادثة | دعم المواضع الـ 12 نصيًا، إصلاح `placementAllowedForViewer`، رسم مفاتيح التبديل في `PromotionSurface.tsx`، وتحديثها حيًا في `GET /api/ai/conversations/:id` | `VERIFIED` (`ADS-FIX-01` + `ADS-FIX-05` + `ads-preferences.test` 9/9) |
| **مراجعة الإبداعات (`CreativeReviewQueue`)** | المسارات الخلفية فقط | غياب التفاؤل التزامني (`seq`) في `decideCreativeReview` وغياب واجهة المراجعة في الإدارة، **وخطأ HTTP 400 حقيقي في `GET /api/admin/markets/:marketId/promotion-products`** عند وجود صفوف Jassim Ads (`HERO`/`SIDEBAR`/`PRODUCT_BOOST`) في جدول `promotion_products` | فرض شرط `eq(adCreativeReviews.seq, current.seq)` (`REVIEW_CONFLICT`)، ربط `<CreativeReviewQueue />` في `AdminPromotions.tsx`، وفلترة استجابة `GET /admin/markets/:marketId/promotion-products` عبر `GetAdminPromotionProductsResponseItem.safeParse(row).success` في `routes/promotions.ts` | **`VERIFIED IN REAL BROWSER`** (`ADS-FIX-03` + `jassim-ads-surface-browser-journey` `14/14 PASS`, `consoleErrors=[]`) |
| **بطاقة بناء الحملات (`ADS_CAMPAIGN`) والخيارات (`ADS_OPTIONS`)** | الخلفية تعمل | إسقاط `normalizeBlock` في `ai-api.ts` لكتل `adsCampaign`/`adsCard` وتضييق شرط `releasePendingStopClaim` | تمرير ورسم `adsCampaign` و`adsCard` في `PromotionSurface.tsx` (مع إبقاء `payload.promotion === undefined` حفاظًا على عقد `ads-path-parity.test`) وتضييق `releasePendingStopClaim` | `VERIFIED` (`ads-path-parity.test` 11/11 + `jassim-ads-stop-concurrency.test` 3/3) |

---

## 4. المهمة 2 — حالة Jassim Connect والإصلاحات المنفذة (`9/9` حزم ناجحة)

| الجزء / المسار | الحالة قبل العمل | الأخطاء المكتشفة | الإصلاح المنفذ | حالة التحقق |
|---|---|---|---|---|
| **محرك الشبكة والحماية من SSRF (`ConnectNetwork`)** | قوي جدًا (فحص DNS، منع IP الخاص، منع إعادة التوجيه) | الدالة الفعلية `native()` تفرض حدًا ثابتًا `131072` بايت وتتجاهل `options.maxBytes` (حتى 2 MiB) و`options.truncateAt`، مع احتمال تسوية مزدوجة عند تدمير المقبس | تمرير `{ maxBytes, truncateAt }` إلى `native()` مع حارس `settled` واستخدام `req.on("error")` | **`VERIFIED`** (`CONN-FIX-01` + `connect-network.test` 4/4) |
| **أصل التطبيق وفحص التضمين (`routes/connect.ts`)** | ثغرة ترويسة `Host` | بناء أصل فحص CSP `frame-ancestors` من `req.get("host")` في `/connect/outbound` و`/connect/public-cart` واستخدام `process.env.APP_ORIGIN!` دون فحص في `/connect/oauth/callback` | إضافة `configuredConnectAppOrigin()` المتحقق من `APP_ORIGIN` (`https://` نظيف) والإغلاق الآمن (`fail-closed`) عند غيابه أو تزوير `X-Forwarded-Host` | **`VERIFIED`** (`CONN-FIX-02`) |
| **الرابط اليدوي وسائقو جاسم (`manual-link.ts` + `jassim-drivers.ts`)** | مكتمل ومتوافق مع قرار عدم وجود لوحة تحكم | مقارنة تجزئة رمز التسليم `handoverCode` لم تكن ثابتة الزمن | استبدالها بـ `timingSafeEqual` عبر `safeHexEqual` على بايتات الـ hex | **`VERIFIED`** (`CONN-FIX-03` + `connect-jassim-drivers.test` 3/3 + `connect-manual-capabilities.test` 2/2) |
| **واجهة الشريك (`Connect.tsx`)** | تعمل واجتازت E2E على 320/390/1280px | مسح `modeDraft` حتى عند فشل الحفظ بسبب `.then(() => setModeDraft(null))` خارج `run()` | نقل `setModeDraft(null)` إلى داخل الدالة غير المتزامنة بعد نجاح `api(...)` مباشرة | **`VERIFIED IN REAL BROWSER`** (`TSC_WEB=0` + `connect-modes-browser-journey.test` `13/13 PASS`, `outbound=0`) |
| **الاشتراك والصلاحيات والـ OAuth والـ Webhooks والـ UCP** | مكتملة وسليمة | عزل صارم للملكية، تشفير AES-256-GCM، التحقق من توقيع Webhook، وإخفاء `workflows` بقرار المالك | سليمة دون تغيير | **`VERIFIED`** (`connect-access-gate.test` 8/8، `connect-catalog-pull.test` 4/4، `connect-mcp-catalog.test` 8/8، `connect-pick.test` 10/10) |

---

## 5. المهمة 3 — حالة Jassim Bird والإصلاحات المنفذة (`8/8` حزم ناجحة + `88/88` فحصًا متصفحيًا)

| الجزء / القاعدة | الحالة قبل العمل | الأخطاء المكتشفة | الإصلاح المنفذ | حالة التحقق |
|---|---|---|---|---|
| **بطاقة إحصاءات الموظف (`STAFF_STATS`)** | الخلفية و`BirdSurface` موجودان | غياب `"STAFF_STATS"` من `BIRD_CARD_KINDS` في `promotion-types.ts:74` فكانت البطاقة تُسقط ولا تُعرض للموظف المفوض | إضافة `"STAFF_STATS"` إلى `BIRD_CARD_KINDS`، واستدعاء `settleEnded` في `birdStaffCampaignStats` لتسوية الحملات المنتهية عند القراءة دون أي كشف لميزانية أو بيانات فائزين | **`VERIFIED`** (`BIRD-FIX-01` + `BIRD-FIX-02`) |
| **تصنيف نوع الجائزة النصي (`parseBirdFields`)** | يخلط القسائم المحملة بمبلغ مع النقد | عبارة مثل «الجائزة قسيمة خصم بقيمة 5 دنانير» أو «بطاقة هدايا رقمية 10 دنانير» كانت تُصنَّف `CASH` لسبق فحص `دينار|دنانير` | فحص كلمات النقد الصريحة (`نقد|نقدي|كاش`) أولًا، ثم `COUPON`، ثم `DIGITAL`، ثم الرجوع لمبلغ العملة المجرد كـ `CASH` | **`VERIFIED`** (`BIRD-FIX-01` + `jassim-bird-conversation.test` 11/11) |
| **حفظ بطاقة الجائزة PNG على سطح المكتب (`savePassPicture`)** | **فشل متصفحي فعلي** على Windows Edge | استدعاء `nav.share` على متصفحات سطح المكتب التي تعرّف Web Share API فيفتح نافذة مشاركة النظام بدل تنزيل ملف PNG | قصر فتح نافذة المشاركة على الأجهزة اللمسية `(pointer: coarse)` أو المحاكاة الصريحة `Object.hasOwn(nav, "share")` وتنزيل ملف PNG مباشرة على سطح المكتب | **`VERIFIED IN REAL BROWSER`** (`jassim-bird-browser-journey.test`: `88/88 PASS`، تم تنزيل `jassim-bird-K7E04-48WCP.png` واجتياز فحص إلغاء المشاركة ومسار التاجر والاسترداد والمسودة) |
| **بطاقة التحقق للموظف والتاجر (`VerifyCard` + `verifyTurn`)** | تعمل عبر الإدخال داخل البطاقة فقط | التحقق النصي في المحادثة لم يكن يمرر `status` و`canRedeem` و`verifiedCode` لزر «تأكيد التسليم»، وإعادة تحميل المحادثة تعيد حالة قديمة، ومسح QR غير تابع للطائر يستهلك محاولة تحقق | تمرير `status` و`canRedeem` و`verifiedCode` في `verifyTurn`، تهيئة `VerifyCard` منها، إعادة ضبط بطاقة `VERIFY` عند إعادة التحميل، إيقاف الكاميرا عند الإدخال اليدوي، فحص بادئة `JASSIM-BIRD:` محليًا قبل طلب الخادم، وإظهار ملاحظة واضحة عند عدم دعم المتصفح لـ `BarcodeDetector` | **`VERIFIED`** (`BIRD-FIX-02` + `JBC-04`) |
| **الدفع الخارجي وتثبيت الصرف وتحرير المسودة (`BUG-06`)** | يعمل في المسار السعيد | `lockBirdDraftPrice` قد يكتب فوق لقطة `priceBreakdown` أثناء انتظار مزود الدفع؛ وعند فشل بدء الحملة بعد الدفع (`birdFailure`) أو `releaseAbandoned` يبقى `draft.campaignId` محجوزًا على حملة ملغاة | حماية `priceBreakdown` عند وجود `draft.campaignId` في `lockBirdDraftPrice` و`birdMerchantCard`، وتصفير `birdCampaigns.campaignId = null` عند `releaseAbandoned` وعند فشل بدء المسودة بعد الدفع | **`VERIFIED`** (`BIRD-FIX-03` + `jassim-bird-provider-payment.test` 5/5 + `jassim-bird-phase-c.test` 6/6) |
| **حماية فهرس المراحل وإغلاق الجولات (`BUG-07` & `BUG-08`)** | يعمل مع حواف غير مقيدة | عدم تقييد `stage` عند تقليص مراحل الحملة، وبقاء `exposureViewFor` يعيد عرض جولة لحملة أُوقفت، وعدم تنظيف مؤقتات `leaveTimer` و`birdContactSweep` عند الإغلاق | تقييد `stage` في `questionView` و`answerBird`، التحقق من حالة الحملة والإعلان في `exposureViewFor`، وتنظيف المؤقتات في `JassimBirdStrip` و`index.ts` | **`VERIFIED`** (`BIRD-FIX-02` + `jassim-bird.test` 31/31) |
| **اختبار كاميرا هاتف حقيقي لمسح QR** | غير متاح في البيئة | لا يوجد هاتف فعلي متصل ببيئة الاختبار | لم يُدَّعَ نجاحه؛ سُجِّل صراحةً **`BLOCKED`** | **`BLOCKED`** |

---

## 6. قائمة جميع الملفات في هذا الفرع (40 ملفًا)

### أولًا — ملفات Jassim Ads والمنصة المشتركة (24 ملفًا):
- `artifacts/api-server/src/lib/welcome-ads.ts`
- `artifacts/api-server/src/lib/promotion-attribution.ts`
- `artifacts/api-server/src/lib/ads/ad-click-store.ts`
- `artifacts/api-server/src/lib/ads/ad-review-store.ts`
- `artifacts/api-server/src/lib/ads/ad-preferences.ts`
- `artifacts/api-server/src/lib/ad-preferences-store.ts`
- `artifacts/api-server/src/lib/marketplace-listings.ts`
- `artifacts/api-server/src/lib/recommendations.ts`
- `artifacts/api-server/src/lib/promotion-campaigns.ts`
- `artifacts/api-server/src/routes/promotions.ts`
- `artifacts/api-server/src/ai/task-session/ads-campaign-service.ts`
- `artifacts/api-server/src/ai/ads-assistant-turn.ts`
- `artifacts/api-server/src/ai/conversation-runtime.ts`
- `artifacts/api-server/src/routes/ai.ts`
- `lib/api-spec/openapi.yaml`
- `lib/api-zod/src/generated/api.ts`
- `lib/api-client-react/src/generated/api.schemas.ts`
- `artifacts/dinar/src/features/ai/ai-api.ts`
- `artifacts/dinar/src/features/ai/ConversationContent.tsx`
- `artifacts/dinar/src/features/ai/PromotionSurface.tsx`
- `artifacts/dinar/src/features/ai/WelcomeSponsored.tsx`
- `artifacts/dinar/src/pages/Ai.tsx`
- `artifacts/dinar/src/pages/admin/AdminAdPlacements.tsx`
- `artifacts/dinar/src/pages/admin/AdminPromotions.tsx`

### ثانيًا — ملفات Jassim Connect (4 ملفات):
- `artifacts/api-server/src/connect/network.ts`
- `artifacts/api-server/src/routes/connect.ts`
- `artifacts/api-server/src/connect/manual-link.ts`
- `artifacts/dinar/src/pages/Connect.tsx`

### ثالثًا — ملفات Jassim Bird والخادم (5 ملفات):
- `artifacts/api-server/src/lib/ads/jassim-bird.ts`
- `artifacts/api-server/src/ai/jassim-bird-turn.ts`
- `artifacts/api-server/src/index.ts`
- `artifacts/dinar/src/features/ai/promotion-types.ts`
- `artifacts/dinar/src/features/ai/JassimBird.tsx`

### رابعًا — ملفات الاختبارات والتوثيق الجديدة (7 ملفات):
- `artifacts/api-server/test/jassim-ads-audit-fixes.test.ts` (`5/5 PASS`)
- `artifacts/api-server/test/connect-audit-fixes.test.ts` (`3/3 PASS`)
- `artifacts/api-server/test/jassim-bird-audit-fixes.test.ts` (`3/3 PASS`)
- `artifacts/api-server/test/jassim-ads-surface-browser-journey.test.ts` + `artifacts/dinar/test/jassim-ads-surface-ui.mjs` (`14/14 PASS`, `exit=0`, `outbound=0`)
- `artifacts/dinar/test/sc-ui-session.mjs` (معالجة `ECONNRESET` العابرة أثناء إعادة التحميل والتنقل في Playwright)
- `docs/audits/JASSIM_ADS_CONNECT_BIRD_AUDIT_2026-12-26.md`

---

## 7. قائمة المراجعة المستقلة المطلوبة من Claude وخطوات إعادة الاختبار

يرجى من **Claude** إجراء مراجعة مستقلة وشاملة للكود والأمان والاختبارات والتكاملات وعدم الاعتماد على هذا التقرير وحده، وتحديدًا:
1. **مراجعة معمارية البطاقات الإعلانية (`PromotionSurface.tsx`, `ai-api.ts`, `openapi.yaml`):** التحقق من أن فصل `adsCampaign` و`adsCard` عن `payload.promotion` يحافظ على عقد `ads-path-parity.test` ويحدّث `ADS_PREFERENCES` حيًا عند إعادة فتح المحادثة.
2. **مراجعة تزامن النقرات والمراجعات (`ad-click-store.ts`, `welcome-ads.ts`, `ad-review-store.ts`):** التحقق من القفل الاستشاري `pg_advisory_xact_lock` وعدم احتساب النقرات المرفوضة بـ IVT في الإسناد وشرط `seq` في طابور المراجعة.
3. **مراجعة أمان وشبكة Connect (`connect/network.ts`, `routes/connect.ts`, `manual-link.ts`):** مراجعة حدود `maxBytes`/`truncateAt` في `native()`، ودالة `configuredConnectAppOrigin()` (تأكد من ضبط `APP_ORIGIN` في البيئات التي تفعّل `DINAR_CONNECT_INLINE_CHECKOUT`)، والمقارنة ثابتة الزمن لـ `handoverCode`.
4. **مراجعة Jassim Bird (`jassim-bird.ts`, `jassim-bird-turn.ts`, `JassimBird.tsx`, `promotion-types.ts`):** مراجعة دعم `STAFF_STATS`، تصنيف الجوائز النصي، حماية لقطة مزود الدفع وتحرير `campaignId` عند الفشل، وتنزيل PNG على سطح المكتب مقابل نافذة المشاركة على الهاتف.
5. **أوامر إعادة الاختبار لـ Claude (على قاعدة PostgreSQL مؤقتة معزولة):**
   ```bash
   bash artifacts/api-server/test/isolation/local-suite.sh \
     jassim-ads-audit-fixes.test \
     ads-go-sell.test \
     ads-path-parity.test \
     ads-audience-serving.test \
     connect-audit-fixes.test \
     connect-pick.test \
     connect-jassim-drivers.test \
     jassim-bird-audit-fixes.test \
     jassim-bird.test \
     jassim-bird-conversation.test \
     jassim-bird-provider-payment.test \
     jassim-bird-phase-c.test

   # اختبارات المتصفح الفعلية (Playwright Chromium):
   bash artifacts/api-server/test/isolation/local-suite.sh connect-modes-browser-journey.test
   bash artifacts/api-server/test/isolation/local-suite.sh jassim-bird-browser-journey.test
   bash artifacts/api-server/test/isolation/local-suite.sh jassim-ads-surface-browser-journey.test
   ```
6. **ملاحظة توجيه لـ Claude (أُبقيت دون تعديل حفاظًا على العقود القائمة):** العبارة `"ما خيارات الترويج المتاحة؟"` يلتقطها `commerce-turn.ts:1074` (`PROMOTION_TYPE_OPTIONS`) قبل وصولها إلى `ads-assistant-turn.ts`. كما أن عبارة `"جاسم روح بيع لي"` عندما يملك التاجر أكثر من منتج تفتح اختيار المنتج لحملة `DEMAND` مباشرة، بينما `"أريد زبائن أكثر"` تفتح بطاقة فرص `ADS_GO_SELL`.
7. **شرط القبول المعلق:** تنفيذ اختبار مسح QR بكاميرا هاتف حقيقي على بيئة اختبار مخصصة قبل اعتبار بند الكاميرا مكتملًا (`BLOCKED` حاليًا لعدم توفر هاتف فعلي).
