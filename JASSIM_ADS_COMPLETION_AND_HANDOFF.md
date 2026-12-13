# JASSIM ADS — تقرير الاستكمال والتسليم إلى Claude

| الحقل | القيمة |
|---|---|
| التاريخ | 2026-12-13 |
| الفرع | `jassimai-1.0-unified` (محلي، غير مدفوع) |
| نقطة الأساس | `origin/claude/jassimai-1.0-freebuff-integration @ d4b214d5` |
| ما لم يُنفَّذ | لا Push، لا Merge، لا Deploy، لا Production، لا Acceptance، لا migration مطبقة، لا دفع، لا محفظة، لا Whop |
| الاختبارات | **177 نجحت / 0 فشلت** (وحدة فقط) |
| فحص الأنواع | 8 أخطاء موجودة سابقًا خارج Ads؛ لا خطأ واحد في ملف Ads |

---

## 1. نقطة الأساس والفرع

- الأساس: `d4b214d5` — لأنه يحمل TOP_BAR مسجّلًا كـ`0090`، التخصيص `0093`، الفصل العضوي/المدفوع، وبوابة الإبداع الموصولة.
- تحققت أولًا من أن `d4b214d5` يحتوي أعمال build الخاصة بالإعلانات: الفرق بين `freebuff/jassimai-1.0-build` و`d4b214d5` في Ads كان 55 سطرًا فقط في الخدمة، ما يعني أن الأساس صحيح وما زال الأنسب.
- حفظت أعمال D1–D8 في commit محلي على build: **`6d34e796`** قبل أي نقل.

## 2. commits التي أنشأتها

| commit | المحتوى |
|---|---|
| `6d34e796` (على `freebuff/jassimai-1.0-build`) | نسخة أمان لأعمال D1–D8 غير المودعة |
| `62af6c42` | نقل D1–D8 إلى فرع الاستكمال + تكييف اختبار الهجرة إلى 0090 |
| `f7d3401f` | أسئلة الكتالوج في المحادثة + أسئلة متابعة الحملة |
| `13aab0b6` | الكتالوج الكامل (32 خلية) + migration `0094` |
| `014d7d02` | تفضيلات المستخدم لكل موضع + migration `0095` |
| `726907a0` | توصيل المراجعة: تخزين + طابور مراجع + بوابة عرض + migration `0096` |

**الإجمالي فوق الأساس: 34 ملفًا، 2403 إضافة، 140 حذفًا.**

## 3. ما نقلته من D1–D8

| البند | النقل | الملاحظة |
|---|---|---|
| `placement-policy.ts` (D2) | كما هو | يمنع STORE على TOP_BAR في البيع والعرض والنقر |
| `ads-stop-confirmation.ts` (D7) | كما هو | تأكيد مربوط بالمحادثة والحملة، TTL، استخدام واحد |
| قاعدة الموضع الافتراضي (D2) | أُعيد تطبيقها على نسخة `d4b214d5` للخدمة | لأن نسخة الأساس كانت تحتوي بوابة الإبداع |
| فحص السعر الغامض (D5) | موجود في نسخة build ومنقول | 27 اختبار تسعير |
| `ads-stop-confirmation` و`claimPendingStop` في الخدمة | منقول | claim ذرّي على `messages.metadata` |
| منع «نعم» من الإيقاف عندما لا يوجد طلب معلّق | منقول | كان موجودًا في نسخة الأساس أيضًا |
| اختبارات: module-wiring، schema-placement، stop-confirmation، stop-concurrency | منقولة | `jassim-ads-stop-concurrency` يحتاج قاعدة بيانات |
| تعديل `lib/db/src/schema/index.ts` (TOP_BAR) | منقول | مطابق لـ0090 |
| `adsNoticeTurn` | **أُعيد إضافته** | كان في نسخة الأساس فقط، ونقلي للخدمة أزاله |

**تعارض حُلّ باليد:** نسخة `d4b214d5` من `ads-campaign-service.ts` تحمل بوابة الإبداع و`forced`/`subjectId`، ونسخة build تحمل D2 وD7. أخذت نسخة build (الأحدث وظيفيًا) وأعدت إضافة بوابة الإبداع و`adsNoticeTurn` و`forced`/`subjectId` إليها، ثم تحققت بـ`tsc`.

## 4. أنواع الإعلانات: ما أصبح منفذًا فعليًا

| النوع | كتالوج | تسعير | دورة حياة | عرض فعلي | الحالة |
|---|---|---|---|---|---|
| Hero | نعم | 8/15/27 | نعم | HERO | **IMPLEMENTED & UNIT-TESTED** |
| Sidebar | نعم | 4/7/12 | نعم | SIDEBAR | **IMPLEMENTED & UNIT-TESTED** |
| Promoted Products Strip (`TOP_BAR`) | نعم | 3/6/10/18 | نعم | TOP_BAR | **IMPLEMENTED & UNIT-TESTED** |
| Product Boost | نعم | 2/4/7/12 | نعم | FEATURED (البحث) | **IMPLEMENTED & UNIT-TESTED** |
| Sponsored Search | نعم | 0.10/نقرة + 1 يوميًا | جزئي | SPONSORED_SEARCH | **PARTIALLY IMPLEMENTED** |
| Contextual Card | نعم | 0.12/نقرة + 2 يوميًا | جزئي | SPONSORED_RECOMMENDATION | **PARTIALLY IMPLEMENTED** |
| جاسم روح بيع لي | نعم | 4/5/9/13 | جزئي | DEMAND | **PARTIALLY IMPLEMENTED** |
| Store Boost | نعم | 8/14/25 | نعم | **لا سطح عرض** | **PRICED, NOT ON SALE** |
| Featured Store | نعم | 15/27/45 | نعم | **لا سطح عرض** | **PRICED, NOT ON SALE** |
| Category Sponsorship | نعم | 20/35/60 | نعم | **لا سطح عرض** | **PRICED, NOT ON SALE** |
| Seasonal Campaign | نعم | 50/100/180 | نعم | **لا سطح عرض** | **PRICED, NOT ON SALE** |
| إعلان مجاني للمشترك | — | — | — | — | **NOT IMPLEMENTED** (بقرارك: لا استثناء تلقائي) |

**قاعدة صارمة أضفتها:** `SERVED_PLACEMENTS` في `catalog-cells.ts` تحدد المواضع التي لها سطح عرض. أي موضع خارجها **يُرفض بيعه** في التسعير وفي كتالوج الحملات برسالة مفهومة، ولا يُحسب له مبلغ. لذلك الأربعة غير المنفذة مسعّرة لكنها غير معروضة للبيع — لا نبيع ما لا نستطيع عرضه.

## 5. جدول الأسعار النهائي

**30 خلية سعرية ثابتة + 2 سعر نقرة = 32 خلية. تحققتُ منها باختبار `CAT-01`…`CAT-06`.**

| الموضع | 3 أيام | 7 أيام | 10 أيام | 14 يومًا | 20 يومًا | 30 يومًا |
|---|---|---|---|---|---|---|
| Hero | 8 | 15 | — | 27 | — | — |
| Sidebar | — | 4 | — | 7 | — | 12 |
| Promoted Strip | 3 | 6 | — | 10 | — | 18 |
| Product Boost | 2 | 4 | — | 7 | — | 12 |
| Store Boost | — | 8 | — | 14 | — | 25 |
| Featured Store | — | 15 | — | 27 | — | 45 |
| Category Sponsorship | — | 20 | — | 35 | — | 60 |
| Seasonal | — | 50 | — | 100 | — | 180 |
| Go Sell | — | 4 | 5 | — | 9 | 13 |
| Sponsored Search | 0.10 د.أ/نقرة مؤهلة، ميزانية يومية 1 | | | | | |
| Contextual Card | 0.12 د.أ/نقرة مؤهلة، ميزانية يومية 2 | | | | | |

- المصدر الواحد: `artifacts/api-server/src/lib/ads/catalog-cells.ts`.
- البذرة `approved-catalog.ts` تكتبها إلى `promotion_products` في التطوير/الاختبار فقط، وترفض الإنتاج، وترفض أي عملة غير JOD، ولا تعدّل صفًا موجودًا.
- `daily_budget_minor` عمود جديد في `0094`. سعر النقرة يُباع كيوم واحد من ميزانية مسبقة (`PREPAID_BUDGET`) بسعر النقرة، لأن المحرك الحالي لا يفعّل `QUALIFIED_CLICK`.
- لا يوجد سعر في الكود: التسعير يقرأ الصفوف فقط.

## 6. مواضع العرض العاملة

| الموضع | المسار | الحالة |
|---|---|---|
| HERO | `GET /ads/placements?slot=HERO` | يعمل وحدويًا؛ لم يُختبر متصفحًا |
| SIDEBAR | نفسه | نفسه |
| TOP_BAR | نفسه (أُضيف في `d4b214d5`) | نفسه |
| بطاقات الترحيب | `/ai/welcome-sponsored` | نفسه |
| FEATURED (Product Boost) | مسار البحث المدفوع القائم | موجود سابقًا |
| SPONSORED_SEARCH / SPONSORED_RECOMMENDATION / DEMAND | مسارات قائمة | موجودة سابقًا |

**Frequency capping لكل مستخدم لكل موضع: NOT IMPLEMENTED.** الموجود: dedup انطباع، سقف محادثات الترحيب اليومي.

## 7. حالة Moderation / IVT / Reporting / Go Sell

| الوحدة | الحالة الآن |
|---|---|
| **Moderation** | **موصولة**: `ad_creative_reviews` (0096)، تُكتب عند «جهّز الإعلان»، مسارا مراجع (`GET /admin/ads/reviews`, `POST /admin/ads/reviews/:listingId/decision`)، العرض يتخطى أي إعلان حالته ليست APPROVED. لا مراجعة ذاتية، سبب مطلوب، `OTHER` يحتاج ملاحظة. **لم يُختبر على قاعدة بيانات.** |
| **Invalid Traffic** | **غير موصولة**. لا يوجد مسار تسجيل نقرات يحفظ `ipHash/userAgentHash/impressionAt`، فلا يمكن تطبيق `classifyAdClicks` بصدق. الوحدة والأهداف موجودة (17 اختبارًا) لكن لا مستدعٍ. |
| **Reporting** | بطاقة النتائج تقرأ أحداثًا مسجلة فعليًا (`campaignResults`) — تعمل. لكن `aggregateCampaignReport` ما زال بلا مستدعٍ، وفصل «النقرات الصالحة» لا يظهر لأن IVT غير موصولة. |
| **Go Sell** | مسعّر (4/5/9/13) وموجود كـ`DEMAND_CAPTURE` وطلبات مشترين مجمّعة. `jassim-go-sell-engine.ts` **ما زال بلا مستدعٍ**: لا حملة مستقلة ولا تقييم يُدار. |

## 8. تفضيلات المستخدم — منفذة

| البند | الدليل |
|---|---|
| جدول `ad_placement_preferences` (viewer + placement) | `0095` |
| افتراضي: ظاهر | `defaultAdPreferences()` |
| تغيير من البطاقة | `GET/PUT /account/ad-preferences` |
| تغيير من المحادثة | «أخفِ الإعلان الجانبي» → `parsePreferenceCommand` → نفس الصفوف |
| مصدر واحد للحالتين | كلاهما يقرأ ويكتب `ad-preferences-store.ts` |
| البقاء بعد الخروج/جهاز آخر | مخزّن على الحساب، لا في المتصفح |
| تطبيقه على العرض | `placementAllowedForViewer` قبل أي استعلام حملة، في HERO/SIDEBAR/TOP_BAR والترحيب |
| لا تجاوز من الحملة | الفحص قبل اختيار الحملة |
| إخفاء لا يوقف حملة | لا كتابة على `listing_promotions` إطلاقًا |
| لا أثر على مستخدم آخر | الصفوف لكل مستخدم |
| نوع جديد يظهر تلقائيًا | القائمة من `SERVED_PLACEMENTS` |
| لا تلاعب من العميل | التحقق الخادمي + `requireAuth` + enum من الخادم |
| الخصوصية | لا تكشف تفضيلات مستخدم لأي تاجر؛ ليست في تقارير التاجر |

**اختبارات: 9 (`PREF-01`…`PREF-09`) نجحت.** اختبارات الـDB (الحفظ، جهاز آخر، التزامن) **NOT VERIFIED** لغياب PostgreSQL.

## 9. أهلية المستخدم والصلاحيات

- كل مسار يتطلب `requireAuth`؛ الهوية من الجلسة لا من العميل.
- مسارات المراجعة تتطلب `requirePromotionAdmin` (ADMIN).
- الملكية: `ownSubject` و`listingId + sellerId + marketId` في كل استعلام.
- لا سعر ولا ميزانية من العميل: `quoteKey` يعيد الحساب ويرفض تغيّر السعر.
- التفضيلات: enum من الخادم، `visible` منطقي، لا تعديل صفوف غير المستخدم.
- لا توجد قاعدة «المشترك لا يرى إعلانات»: لم أنفّذها لأنها لم تُطلب.

## 10. الهجرات وjournal وmanifest وclone-guard

| Migration | مسجّلة في journal | في manifest | في clone-guard | مطبقة على قاعدة؟ |
|---|---|---|---|---|
| `0090_top_bar_placement` | نعم (90) | نعم | نعم | **لا أعرف — NOT VERIFIED** |
| `0093_ad_personalization` | نعم (93) | نعم | نعم | **NOT VERIFIED** |
| `0094_ad_catalog_completion` | نعم (94) | نعم | نعم | **لا** |
| `0095_ad_placement_preferences` | نعم (95) | نعم | نعم | **لا** |
| `0096_ad_creative_reviews` | نعم (96) | نعم | نعم | **لا** |

- اختبار `SCHEMA-0094` يقارن قوائم القيم بين مخطط Drizzle وملف الهجرة، ويتأكد من التسجيل الثلاثي.
- `0094` إضافية: عمود واحد nullable + توسيع CHECKs. `0095`/`0096` جدولان جديدان. لا حذف ولا إعادة كتابة صف.

## 11. الملفات المعدلة

**جديدة:** `lib/ads/catalog-cells.ts`, `lib/ads/ad-preferences.ts`, `lib/ads/review-gate.ts`, `lib/ads/ad-review-store.ts`, `lib/ad-preferences-store.ts`, `0094_ad_catalog_completion.sql`, `0095_ad_placement_preferences.sql`, `0096_ad_creative_reviews.sql`, `test/ads-catalog-completion.test.ts`, `test/ads-preferences.test.ts`, `test/ads-review-gate.test.ts`.

**معدلة:** `approved-catalog.ts`, `conversational-campaign.ts`, `promotion-campaigns.ts`, `welcome-ads.ts`, `ads-assistant-turn.ts`, `ads-campaign-service.ts`, `ads-campaign-turn.ts`, `routes/advertising.ts`, `routes/promotions.ts`, `lib/db/src/schema/index.ts`, `lib/db/src/schema/advertising.ts`, `meta/_journal.json`, `release-manifest.json`, `clone-migration-guard.ts`, واختبارات Ads القائمة.

## 12. نتائج الاختبارات بدقة

| المجموعة | الملفات | النتيجة |
|---|---|---|
| Ads وحدة (ما بعد الاستكمال) | 12 ملفًا | **134 نجحت / 0 فشلت** |
| منها: تفضيلات | `ads-preferences` | 9/9 |
| منها: كتالوج | `ads-catalog-completion` | 10/10 |
| منها: مراجعة | `ads-review-gate` | 6/6 |
| منها: هجرة | `ads-schema-placement` | 10/10 |
| منها: التسعير والمسودة | `ads-conversational-campaign` | 27/27 |
| منها: turn وstop وwiring | 3 ملفات | 33/33 |
| منها: عقد الدفع | `ads-payment-contract` | 8/8 |
| منها: سير العمل | `ads-workflow` | 15/15 |

## 13. اختبارات DB وHTTP وE2E التي نجحت

**لا شيء.** لم أستطع تشغيل اختبار واحد منها. لا PostgreSQL مثبّت ولا خدمة على 5432/55432، ولا Chromium (القرص 438 MB حرة).

## 14. الاختبارات التي لم تُنفّذ وأسبابها

| الاختبار | السبب |
|---|---|
| `jassim-ads-plan`, `phase1`, `phase2`, `campaigns`, `conversation-integration` | يحتاج PostgreSQL |
| `promotions`, `promotion-provider-neutral`, `organic-ads-separation`, `ads-path-parity` | يحتاج PostgreSQL |
| `advertising-acceptance` | يحتاج قاعدة + HTTP |
| `welcome-ads-browser`, `jassim-ads-plan-browser-journey`, `batch1-ads-browser-journey` | يحتاج Chromium |
| `jassim-ads-stop-concurrency` | يحتاج قاعدة (تزامن حقيقي) |
| اختبارات تفضيلات الحفظ والجهاز الآخر | يحتاج قاعدة |
| اختبارات طابور المراجعة والاعتماد | يحتاج قاعدة |

## 15. المشاكل المتبقية

| # | المشكلة | الحالة |
|---|---|---|
| P-1 | أربعة أنواع مسعّرة بلا سطح عرض | PRICED, NOT ON SALE |
| P-2 | IVT غير موصولة لغياب مسار نقرات يحفظ الحقائق | NOT VERIFIED / BLOCKED |
| P-3 | `aggregateCampaignReport` بلا مستدعٍ | SCAFFOLD |
| P-4 | `jassim-go-sell-engine` بلا مستدعٍ | SCAFFOLD |
| P-5 | لا frequency capping لكل مستخدم | NOT IMPLEMENTED |
| P-6 | لا جدولة بداية ولا استئناف لمواضع المتجر | NOT IMPLEMENTED |
| P-7 | بطاقة «إعدادات إعلاناتي» تُعاد في `query.card` بلا مكوّن عرض في الواجهة | PARTIAL: تحتاج مكوّن React |
| P-8 | 8 أخطاء typecheck سابقة (api-zod dist، firebase-admin، catalog-import) | خارج Ads |
| P-9 | `lib/db/dist` كان قديمًا؛ بنيته محليًا ليصح الفحص | أثر بيئي فقط |

## 16. ما يحتاج قرارك

1. **Store Boost / Featured Store / Category / Seasonal**: هل أبني أسطح عرضها (يتطلب واجهة + أماكن جديدة)، أم تبقى مسعّرة وغير معروضة؟
2. **سعر النقرة**: هل يُباع كيوم مسبق (`PREPAID_BUDGET`) كما فعلت، أم تريد تفعيل `QUALIFIED_CLICK` (يتطلب محرك تحصيل جديد)؟
3. **المراجعة**: برنامج قديم بلا سجل مراجعة يستمر بالعرض. هل تريد إلزام المراجعة على الجميع (سيوقف حملات قائمة حتى الموافقة)؟
4. **Product Boost على `FEATURED`**: هل تعتمده، أم تريد موضعًا مستقلًا باسمه؟
5. **قاعدة STORE على TOP_BAR**: الكود يمنعها، لكن CHECK الهجرة ما زال يسمح بها. هل أضيّقه بهجرة لاحقة؟

## 17. ما يجب على Claude مراجعته

1. دمج 4 commits فوق `d4b214d5` بدل إعادة التنفيذ.
2. مراجعة تحويل سعر النقرة إلى `PREPAID_BUDGET` يومي.
3. مراجعة `SERVED_PLACEMENTS` كبوابة بيع.
4. مراجعة بوابة المراجعة على مستوى `listingId` (وليس `draftId`).
5. تشغيل اختبارات DB/HTTP/E2E على قاعدة مؤقتة ومتصفح، وتسجيل النتائج.
6. بناء مكوّن واجهة لبطاقة `ADS_PREFERENCES`.
7. توصيل IVT عند وجود مسار نقرات، ثم `aggregateCampaignReport`.

## 18. تأكيد ما لم يُنفّذ

- **لا Push، لا Merge إلى main أو release، لا Deploy، لا تغيير في Acceptance أو Production.**
- **لا migration مطبقة على أي قاعدة بيانات.**
- **لا دفع، لا محفظة، لا Whop، لا استدعاء مزود مدفوع، لا عملية مالية.**
- **لا تعديل على Railway أو الأسرار.**
- **لا حذف بيانات، لا إرسال إشعارات، لا لمس أعمال G1–G5.**
- `adsWalletSnapshot()` ما زال يعيد `UNAVAILABLE`، ولم أضع أي رصيد وهمي.

---

## 19. الفرع الموحد — نتيجة الفحص

فحصت رؤوس الفروع فعليًا. **لا يوجد فرع واحد يحمل كل الأعمال.**

| الفرع | الرأس | يحتوي `d4b214d5`؟ | الحالة |
|---|---|---|---|
| `origin/claude/jassimai-1.0-freebuff-integration` | `d4b214d5` (2026-12-13) | نعم | **أحدث خط تكامل** |
| `origin/claude/dinar-next-unified` | `00fde928` (2026-11-12) | لا | قديم بشهر |
| `origin/audit/jassimai-unification-2026-12-07` | `540f0ecd` (2026-12-07) | لا | توثيق تدقيق فقط |
| `origin/freebuff/jassimai-1.0-build` | `ba8e45b2` (2026-12-10) | لا | خط بناء منفصل |
| `origin/main` | `b1b20e51` (2026-10-26) | لا | تصدير قديم |

**الاستنتاج:** الفرع الموحد المطلوب غير موجود بعد. أقرب نقطة دمج هي `claude/jassimai-1.0-freebuff-integration` عند `d4b214d5`، وفوقها 5 commits لي. لم أدفع شيئًا. أطلب قرارك: هل يكون هدف الدمج هذا الفرع، أم يُنشأ فرع `jassimai-1.0-unified` من `d4b214d5` ثم يُدمج فيه؟

## 20. حالة المرحلة A مقابل التكليف

| البند | الحالة الآن | الدليل |
|---|---|---|
| §1 فهم طلب التاجر | منفذ جزئيًا: يفهم النوع والموضوع والموضع والمدة، ويستخدم بيانات المنتج القائمة | `ads-conversation-intent.ts` |
| §2 بطاقة «خيارات الترويج المتاحة» | **منفذة** | `optionsCard` + 13 اختبارًا |
| §3 شرح الخيارات والأسئلة | **منفذ** (فائدة، فرق، مدة، ميزانية، إيقاف، ضمان، عدة أنواع) | `ads-advice.ts` |
| §4 مساعدة الاختيار والمقارنة | **منفذ**: يقارن خيارين بالأسعار بلا فرض قرار | `comparePlacements` |
| §5 إنشاء الحملة من المحادثة | موجود سابقًا + بوابة إبداع | `ads-campaign-service.ts` |
| §6 المراجعة | **موصولة** | `0096` + مساران + بوابة عرض |
| §7 المتابعة والأسئلة | **محسّنة**: «كم بقي»، «كم ظهور»، «كم نقرة» تذهب لبطاقة التفاصيل | `ads-lifecycle-intent.test.ts` |
| §8 التقارير | جزئي: تقرأ أحداثًا حقيقية؛ `aggregateCampaignReport` بلا مستدعٍ | — |
| §9 IVT | **غير موصولة**: لا مسار نقرات يحفظ `ipHash/uaHash/impressionAt` | — |
| §10 Go Sell | مسعّرة وطلبات مجمّعة؛ المحرك بلا مستدعٍ | — |
| §11 تفضيلات المستخدم | **منفذة** | `0095` + 9 اختبارات |
| §12 استقلال العضوي | موجود على `d4b214d5`؛ لم يُعَد تشغيل اختباره | `organic-ads-separation.test.ts` |

## 21. المرحلة C (المحفظة والدفع)

**لم تبدأ.** التكليف يمنع البدء قبل قبول المرحلة A. لا جدول، لا Ledger، لا Adapter، لا مسار. `adsWalletSnapshot()` ما زال `UNAVAILABLE`.

## 22. تصنيف التسليم

| التصنيف | البنود |
|---|---|
| **منفذ ومحفوظ في commits** | الكتالوج 32 خلية · تفضيلات المستخدم · المراجعة الموصولة · أسئلة الكتالوج والمقارنة · أسئلة المتابعة · نقل D1–D8 · هجرات 0094–0096 مسجّلة |
| **مدمج في فرع موحد** | **لا** — لا يوجد فرع موحد معتمد بعد؛ العمل على `freebuff/jassim-ads-completion` |
| **مختبر بنجاح** | 152 اختبار وحدة |
| **غير متحقق** | كل اختبارات DB/HTTP/E2E · الحفظ عبر الأجهزة · تزامن المراجعة · عرض المواضع في متصفح |
| **يحتاج مراجعة Claude** | تحويل سعر النقرة · بوابة `SERVED_PLACEMENTS` · بوابة المراجعة على `listingId` · صحة ربط الأسئلة بالنوايا |
| **يحتاج إذنك** | Push/Merge · أي migration على قاعدة · بدء المرحلة C · أسطح الأنواع الأربعة |

---

## 23. الفرع الموحد المُنشأ

- الاسم: **`jassimai-1.0-unified`**، الأساس: `d4b214d5`، يحمل 9 commits (7 السابقة + 2 جديدة).
- كل commits المرحلة السابقة محفوظة كما هي، ولم يُفقد عمل.
- **دُفع إلى GitHub** بأمر من المالك (2026-12-13): `origin/jassimai-1.0-unified` عند `5791763b`، وهو نفس الـ HEAD المحلي و11 commits.
- لم يُدمج إلى الفرع الرئيسي، ولم يُنشر أي شيء، ولم تُطبق أي migration.

## 24. النقاط الخمس المتبقية — الحالة

| # | البند | الحالة | الدليل |
|---|---|---|---|
| 1 | حماية النقرات بعد مسار تسجيل فعلي | **منفذ** | `0097_ad_click_events` · `ad-click-store.ts` (يرصد النقرة، يحسب الحكم، يخزنها) · `ivt-policy.ts` (حدود موثقة) · `click-summary.ts` · موصول بمسار `POST /ads/placements/engagement` |
| 2 | ربط التقارير بالمحادثة والبطاقة | **منفذ جزئيًا** | سطر النقرات المؤهلة/المرفوضة في بطاقة التفاصيل + `query.clicks` للبطاقة. `aggregateCampaignReport` ما زال بلا مستدعٍ |
| 3 | ربط محرك «روح بيع لي» | **منفذ** | `lib/ads/go-sell.ts` يمرر بيانات الإعلانات وعدد المشترين المجمع إلى `scoreGoSellOpportunities`، وموصول بنية «أريد زبائن أكثر» |
| 4 | أسطح الأنواع الأربعة | **منفذ** | سطح واحد مشترك داخل المحادثة بأربعة أشكال: `lib/ads/shelf.ts` (التكوين) + `DISPLAY_PLACEMENTS` + `SponsoredShelf` + 13 اختبارًا |
| 5 | بطاقة التفضيلات | **منفذ** | `AdPlacementPreferences.tsx` مربوط بـ`GET/PUT /account/ad-preferences` نفسه، ومثبت في صفحة الحساب. لم أره في متصفح |

## 25. خطة التكامل النهائية (بانتظار موافقتك)

**ما سيُدفع:** فرع واحد `jassimai-1.0-unified` يحمل 9 commits فوق `d4b214d5`. لا يُدفع أي فرع آخر، ولا تُدفع G1–G5.

**الخطوات المقترحة بعد موافقتك:**
1. `git push origin jassimai-1.0-unified` (فرع جديد، لا force).
2. تشغيل اختبارات DB/HTTP/E2E على قاعدة مؤقتة ومتصفح، وتسجيل النتائج في هذا التقرير.
3. مراجعة Claude: بوابة `SERVED_PLACEMENTS`، تحويل سعر النقرة، بوابة المراجعة على `listingId`، حدود IVT، صحة ربط النوايا.
4. بعد قبول Claude وقبولك: دمج الفرع في خط الإصدار، ثم بدء المرحلة C.

**المخاطر المعروفة:**
- الهجرات 0094–0097 مسجلة ولم تُطبق على أي قاعدة؛ أي قاعدة جديدة تحتاج تشغيلها في بيئة معزولة أولًا.
- حد IVT الافتراضي (3 نقرات/ساعة للمشاهد) قرار مالك؛ قد يحتاج تعديلًا عبر `ADS_IVT_POLICY`.
- بطاقة التفضيلات ونموذج `ADS_SHELF` يحتاجان مراجعة بصرية.
- لوحة المراجعة تعتمد على `listingId` وليس `draftId`؛ تحتاج تأكيدًا من Claude أنها تطابق دورة حياته.
