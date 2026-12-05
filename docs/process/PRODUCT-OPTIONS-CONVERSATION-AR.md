# خيارات المنتجات داخل المحادثة — سجل الاكتشاف والتنفيذ

الفرع التنفيذي: `freebuff/product-options` من `cf28c94` (شجرة `f723ccf…`).
المرجع الأصلي: `claude/rc1-intelligence-sellbuy` — لم يُعدَّل، ولم يُدفع منه شيء.

## 1. ما وجدته قبل أي كود (المرحلة صفر)

### أ. عمل Claude في `cf28c94`
| العنصر | الحالة | ما يعنيه |
|---|---|---|
| `lib/api-zod/src/product-options.ts` | REAL | عقد واحد لكل الفئات: `kind` + `label` + `selection` + `required` + `min/max` + `values(deltaMinor, available, colorHex, imageUrl)`. الحدود 8 مجموعات/24 قيمة، وفرق السعر عدد صحيح ≥ 0، والعقد `strict` (لا حقل سعر من العميل). |
| `artifacts/api-server/src/lib/product-options.ts` | REAL | `priceSelection` دالة تسعير واحدة (بطاقة، سلة، إجمالي، دفع)، `selectionKeyOf`، `buildListingOptions` (يحفظ المعرّفات ويُبقي القيمة المحذوفة «غير متاحة» إن كانت في سلة)، `setListingOptions` (قفل صف الإعلان + معاملة). |
| `PUT /listings/:id/options` | REAL | مسار الكتابة المعتمد، بتحقق `ListingOptionsInput` وصلاحية المالك والسوق. |
| `lib/db/drizzle/0086_cart_item_option_selection.sql` | REAL (غير مطبَّق على أي بيئة) | `cart_items.selection` + `selection_key`، واستبدال `cart_offer_unique` بفهرس `(cart_id, offer_id, selection_key)`. |
| لقطة الطلب | REAL | `orders.data.items[].options` + `order_items.data.options` مع `baseUnitPriceMinor` و`unitPriceMinor`، محمية بالمُشغّل القائم. |
| بطاقة المشتري (`SmartStoreCardView` VARIANT_PICKER/CUSTOMIZER + `smart-store-cards.ts`) | REAL | الأقسام تُبنى من الخيارات المخزنة، والسعر من الخادم، وغير المتاح معطَّل ومُعلَن. |
| الاختبارات | REAL | `product-options.test.ts` (خادم/سلة/دفع) و`product-options-browser-journey.test.ts` + `dinar/test/product-options-ui.mjs` (متصفح 390/1440). |

### ب. ما لم يكن موجودًا إطلاقًا
- **لا مسار محادثة للبائع**: `seller-management.ts` يدير السعر والكمية والمدينة والحالة ورقم التواصل فقط؛ لا ذكر للخيارات.
- **لا بطاقة مراجعة للخيارات**: `OptionsCard` في `surface/SmartCards.tsx` غير موصولة (معاينة تطوير فقط).
- **لا كتابة من المحادثة**: `setListingOptions` كان متاحًا عبر HTTP فقط.
- لذلك: التاجر لا يستطيع اليوم إدارة الخيارات من المحادثة، وهذه هي الفجوة التي بُنيت.

### ج. تعارضات معمارية اكتشفتها
1. **الأسعار في كلام التاجر مطلقة، والعقد يخزّن فروقًا.** «صغير بدينارين» يعني سعرًا، و`deltaMinor` يعني فرقًا فوق سعر الإعلان. لا يجوز اشتقاق فرق سالب. القرار: الأحجام والسعات تُقرأ كأسعار مطلقة وتُحوَّل إلى فرق عند المسودة، وكل ما عداهما (إضافات، ألوان، خامات، أنواع) يُقرأ كفرق. إن كان سعر قيمة أقل من سعر الإعلان، يرفض المسار ويشرح للمالك بدل اختراع فرق سالب.
2. **`OptionsCard` ليست بديلًا**: وصلها كان سيصنع مسار خيارات ثانيًا بجانب بطاقة المتجر. القرار: بطاقة البائع محرِّر للمسودة نفسها التي تسعّرها بطاقة المشتري.
3. **سجل المراجعة القائم** (`ai_result_sets` + `PreviewQuery`) هو المكان الطبيعي: يمنحنا الانتهاء، والتحقق من المالك، وقاعدة «النتيجة الأحدث تُلغي المعاينة»، و«أكد» المكتوبة، ومسار البطاقة. القرار: عملية `OPTIONS` على السجل نفسه، بلا جدول ولا عقد جديد.
4. **معرّفات ثابتة**: كل تعديل يبقي معرّفات المجموعات والقيم؛ القيم الجديدة تأخذ معرّفات من الخادم. حذف قيمة موجودة في سلة يتركها `buildListingOptions` «غير متاحة»، فلا تتغير سلال ولا طلبات قديمة.

## 2. ما أعدت استخدامه حرفيًا
- `ListingOptions` / `ListingOptionsInput` / `OptionSelection` (api-zod) — لا عقد موازٍ.
- `priceSelection` / `buildListingOptions` / `listingOptionsOf` / `setListingOptions` (lib/product-options).
- `ai_result_sets` + `applyListingPreviewAction` + `POST /ai/listing-management-previews/:id/action` (تأكيد مكتوب).
- `ConversationContent` ونمط بطاقة `ai-surface` القائم، و`PendingNotice`، و`UnifiedCardShell`/envelope كما هي.
- `requireSafeReplitDevelopmentDatabase` ونمط اختبارات المحادثة القائم (`seller-contact-consent.test.ts`).

## 3. ما أنشأته أو عدّلته
| ملف | التغيير |
|---|---|
| `artifacts/api-server/src/ai/options-draft.ts` (جديد، نقي) | تحليل طلب التاجر العربي إلى تعديلات، دمجها مع المخزَّن، تحقق، ملخّص عربي. بلا قاعدة بيانات ولا نموذج ولا شبكة. |
| `artifacts/api-server/src/ai/option-turn.ts` (جديد) | دور المحادثة: تحديد الإعلان (بالاسم أو بسياق المحادثة أو بسؤال مرقَّم)، بناء المسودة، إنشاء معاينة `PENDING`، وحفظ مسودة البطاقة المعدَّلة عبر `setListingOptions`. |
| `artifacts/api-server/src/ai/seller-management.ts` | `PreviewQuery` تصدير + عملية `OPTIONS` + `optionsBody`، وتطبيقها في `applyListingPreviewAction` بنفس المعاملة. |
| `artifacts/api-server/src/ai/conversation-runtime.ts` | استدعاء دور الخيارات قبل إدارة الإعلانات (لا يلتقط رسائل غير الخيارات). |
| `artifacts/api-server/src/routes/ai.ts` | `optionsPreview` في مخطط البلوك وفي الحمولة، و`PUT /ai/options-previews/:id`. |
| `artifacts/api-server/src/ai/tool-registry.ts` | `optionsPreview` في `ToolResult` و`OPTIONS` في إجراء المعاينة. |
| `artifacts/dinar/src/features/ai/ProductOptionsReviewCard.tsx` (جديد) | بطاقة المراجعة: تعديل الأسماء والفروق والتوفر، إضافة/حذف/ترتيب القيم، إضافة مجموعة، سعر المشتري للمعاينة فقط، حفظ بتأكيد صريح، حالات تحميل/خطأ/نجاح. |
| `artifacts/dinar/src/features/ai/ai-api.ts` | نوع `AiOptionsPreview` والتحقق من الحمولة. |
| `artifacts/dinar/src/features/ai/ConversationContent.tsx` | عرض البطاقة داخل البلوك نفسه. |
| `artifacts/api-server/test/options-draft.test.ts` (جديد) | 24 اختبارًا نقيًا: الفئات الخمس + قواعد السلامة. |
| `artifacts/api-server/test/product-options-conversation.test.ts` (جديد) | رحلة البائع عبر HTTP الحقيقي (PO-C1…PO-C5). |

## 3.1 اللغة والمجموعات الخاصة (المرحلة 1D)

- **العربية والإنجليزية في مسار واحد**: التطبيع (حروف، تشكيل، همزات، أرقام هندية) يُنتج نصًا للمطابقة فقط، وتُقتطع القيم من رسالة التاجر كما كتبها («Cappuccino» تبقى كما هي). أفعال الإضافة/الحذف/التعطيل/العرض والإيجاب/الحجز معروفة باللغتين، والمبالغ تُفهم كـ «2»، «2.5»، «بدينارين»، «extra 2»، و«بلا فرق سعر / no extra» صفر صريح.
- **المجموعات الخاصة**: `kind` مجرد تلميح للعرض، والاسم المعتمد هو `label`. أُضيفت قيمة `CUSTOM` إلى عقد `OPTION_GROUP_KINDS` (إضافة متوافقة، لا هجرة). أي عنوان مجموعة يكتبه التاجر («النكهة: …»، «Flavour: …» أو «Weight: …») يصبح مجموعةً كاملة الصلاحية، واسمها حرفيًا كما كتبه؛ بلا جدول أنواع ولا كود لكل نوع.
- **الاقتراحات حسب الفئة**: `suggestGroupLabels` تُقترح كلمات (ملابس → المقاس/اللون/الخامة، إلكترونيات → السعة/اللون/الموديل…) للاستخدام في **السؤال فقط** عند غياب تحديد التاجر؛ لا تمنع أي مجموعة ولا تُنشئ قيمًا.
- **المراجعة القديمة (stale)**: كل بطاقة تحمل `expectedUpdatedAt` لنسخة الإعلان التي بُنيت منها. أي تغيير لاحق على الإعلان يجعل الحفظ مرفوضًا (409) بدل تطبيق مسودة على منتج لم يره التاجر. الفحص داخل معاملة الكتابة مع قفل الصف، ويسبق التحقق من الملكية (403 لغيره) وحالة المراجعة (409 للمكرر).

## 3.2 تغييرات البيانات والـ API (هذه المرحلة)

| النوع | التغيير | التوافق |
|---|---|---|
| قاعدة البيانات | **لا هجرة جديدة**. الخيارات تبقى في `offers.data.options` بالعقد القائم؛ المراجعة في `ai_result_sets` | لا تغيير في الجداول أو الفهارس |
| العقد | `OPTION_GROUP_KINDS` + `"CUSTOM"` | إضافة: بيانات قديمة تُقرأ كما هي |
| API | `PUT /ai/options-previews/:id` (جسم: `{ groups }`) → يكتب عبر `setListingOptions` | مسار رفيع؛ `PUT /listings/:id/options` لم يتغير |
| API | بلوك المحادثة يحمل `payload.optionsPreview` (وضع `READ`/`REVIEW`) | إضافة إلى مخطط البلوك والتحقق في العميل |
| API | رفض 403 لغير المالك، 409 للمكرر/المنتهي/القديم | لا تغيير في مسارات قائمة |

## 4. كيف تُشغَّل الاختبارات
```sh
# الوحدة النقية (بلا قاعدة بيانات ولا تركيب حزم):
cd artifacts/api-server && bun test test/options-draft.test.ts

# رحلة المحادثة (تحتاج PostgreSQL محليًا وبيئة المشروع كاملة):
DINAR_LOCAL_PG=postgres://user@127.0.0.1:55432 test/isolation/local-suite.sh product-options-conversation.test BDINAR_PRODUCT_OPTIONS=development

# محرك 1B كما هو (بلا تغيير):
DINAR_LOCAL_PG=postgres://user@127.0.0.1:55432 test/isolation/local-suite.sh product-options.test
```

## 5. حدود معلنة
- `DINAR_PRODUCT_OPTIONS` يبقى كما هو: مفعّل خارج الإنتاج، ومغلق في الإنتاج حتى قرار المالك.
- الهجرة `0086` لم تُطبَّق على أي بيئة هنا، ولم تُعدَّل.
- لا PDF، ولا Jassim Ads، ولا Connect، ولا دفع، ولا تغيير في استراتيجية النماذج.
